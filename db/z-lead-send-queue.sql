-- db/z-lead-send-queue.sql
-- Leads board Phase 1b (docs/lead-board-plan.md §4 decision 6): a daily cap on FIRST outreach emails
-- (50 per workspace per day) and "Approve & send" over 50 leads as a background run.
--
--   lead_send_jobs  — one row per background "Approve & send" (progress, pause, stop).
--   lead_send_queue — one row per lead waiting to send: a background run's leads, and any single
--                     send that hit the day's cap (job_id NULL). The worker (process-lead-sends.ts)
--                     sends each through lead-generation's send_outreach, in-process, so every gate
--                     still applies at send time.
--
-- Additive and idempotent: safe to re-run. Apply to BOTH databases BEFORE the code deploys
-- (db.select() names every column).

CREATE TABLE IF NOT EXISTS lead_send_jobs (
  id               SERIAL PRIMARY KEY,
  organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  ai_assistant_id  INTEGER NOT NULL REFERENCES ai_assistants(id) ON DELETE CASCADE,
  -- Who approved the batch. The worker sends as this person (and re-checks they are still a member).
  created_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'running',
  -- Why it paused (a workspace-wide problem: inbox disconnected, no postal address, task allowance…).
  pause_reason     TEXT,
  pause_detail     TEXT,
  total            INTEGER NOT NULL DEFAULT 0,
  sent             INTEGER NOT NULL DEFAULT 0,
  skipped          INTEGER NOT NULL DEFAULT 0,
  created_at       TIMESTAMP NOT NULL DEFAULT now(),
  updated_at       TIMESTAMP NOT NULL DEFAULT now(),
  finished_at      TIMESTAMP
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lead_send_jobs_status_check') THEN
    ALTER TABLE lead_send_jobs ADD CONSTRAINT lead_send_jobs_status_check
      CHECK (status IN ('running','paused','stopped','done'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS lead_send_jobs_assistant_idx ON lead_send_jobs (ai_assistant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS lead_send_queue (
  id                   SERIAL PRIMARY KEY,
  organisation_id      INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  ai_assistant_id      INTEGER NOT NULL REFERENCES ai_assistants(id) ON DELETE CASCADE,
  assistant_record_id  INTEGER NOT NULL REFERENCES assistant_records(id) ON DELETE CASCADE,
  job_id               INTEGER REFERENCES lead_send_jobs(id) ON DELETE SET NULL,
  created_by           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status               TEXT NOT NULL DEFAULT 'queued',
  -- The send_outreach reason when skipped ('do_not_contact', 'suppressed', …) and its detail.
  reason               TEXT,
  detail               TEXT,
  -- The user confirmed "Email a named individual?" for this lead when it was queued; passed on at send.
  confirm_personal     BOOLEAN NOT NULL DEFAULT false,
  attempts             INTEGER NOT NULL DEFAULT 0,
  next_attempt_at      TIMESTAMP NOT NULL DEFAULT now(),
  -- Claimed by a worker tick until this time; a crashed tick's rows return to 'queued' after it.
  lease_until          TIMESTAMP,
  created_at           TIMESTAMP NOT NULL DEFAULT now(),
  updated_at           TIMESTAMP NOT NULL DEFAULT now(),
  sent_at              TIMESTAMP
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lead_send_queue_status_check') THEN
    ALTER TABLE lead_send_queue ADD CONSTRAINT lead_send_queue_status_check
      CHECK (status IN ('queued','sending','sent','skipped','cancelled'));
  END IF;
END $$;

-- A lead waits in the queue at most once: a second "send" while it waits is a no-op, never a second email.
CREATE UNIQUE INDEX IF NOT EXISTS lead_send_queue_waiting_uidx
  ON lead_send_queue (assistant_record_id) WHERE status IN ('queued','sending');
CREATE INDEX IF NOT EXISTS lead_send_queue_due_idx
  ON lead_send_queue (organisation_id, next_attempt_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS lead_send_queue_job_idx ON lead_send_queue (job_id, status);
