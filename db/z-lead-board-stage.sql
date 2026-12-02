-- db/z-lead-board-stage.sql — Leads board, step 1: each lead's board group, stored.
-- docs/lead-board-plan.md §2 + §3 Phase 1. Code: src/config/lead-board-stage.ts (the rule),
-- src/lib/lead-board-stage.ts (the refresher). Drizzle mirror: db/schema.ts
-- (assistantRecords.board*, leadBoardDirty).
--
-- APPLY MANUALLY as the DB owner, to BOTH environments, BEFORE the code deploys. Idempotent.
--   npm run db:migrate:apply -- --only z-lead-board-stage.sql                              (staging)
--   npm run db:migrate:apply -- --only z-lead-board-stage.sql --url-var DATABASE_URL_PROD  (prod)
--
-- ── What it adds ───────────────────────────────────────────────────────────
-- assistant_records.board_stage / board_group / board_needs_attention — a cached copy of
-- leadBoardStage()'s answer for each LEAD row (NULL on every other record type, and on a lead not
-- yet refreshed). Nothing reads them until the board ships (step 3); nothing user-visible changes.
--
-- lead_board_dirty — one row per lead whose cached stage may be out of date.
--
-- ── Why triggers mark leads dirty, instead of every writer recomputing ─────
-- The stage depends on four inputs in three tables (assistant_records.approval_status + data,
-- lead_threads.state, sequence_enrolments.state/halt_reason/last_error), and dozens of code paths
-- write them. A writer that forgot to recompute would leave a lead in the wrong group silently.
-- Triggers cannot forget. They only MARK the lead (the rule lives in TypeScript and is not
-- duplicated here); src/lib/lead-board-stage.ts recomputes marked leads — on board reads and in
-- the nightly lead sweep.
--
-- Marks go to a separate table rather than a column on assistant_records so a thread or enrolment
-- update never takes a row lock on the lead (no new lock ordering between those tables), and so a
-- mark that lands while the refresher is working is not lost: the refresher deletes a mark only if
-- marked_at is still the value it read.
--
-- Backfill: every existing lead is marked at the end of this file; the nightly sweep (or
-- scripts/refresh-lead-board-stages.ts) drains them.

BEGIN;

ALTER TABLE assistant_records ADD COLUMN IF NOT EXISTS board_stage text;
ALTER TABLE assistant_records ADD COLUMN IF NOT EXISTS board_group text;
ALTER TABLE assistant_records ADD COLUMN IF NOT EXISTS board_needs_attention boolean NOT NULL DEFAULT false;

DO $$ BEGIN
    ALTER TABLE assistant_records ADD CONSTRAINT assistant_records_board_stage_check
        CHECK (board_stage IS NULL OR board_stage IN ('new','to_approve','emailed','replied','won','closed','deleted'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The board's queries: one assistant's leads in one group.
CREATE INDEX IF NOT EXISTS assistant_records_board_stage_idx
    ON assistant_records (organisation_id, ai_assistant_id, board_stage)
    WHERE record_type = 'lead';

CREATE TABLE IF NOT EXISTS lead_board_dirty (
    record_id  integer PRIMARY KEY REFERENCES assistant_records(id) ON DELETE CASCADE,
    marked_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Mark one lead. Ignores NULL ids and non-lead records.
--
-- ⚠️ SECURITY DEFINER + its own search_path: the triggers below run as whoever wrote the lead —
-- the owner connection today, app_user under withTenant() — and a lead write must never fail
-- because that role cannot see or insert into lead_board_dirty (RLS, or a grant missed on one
-- environment). Running as the function's owner removes both.
--
-- ⚠️ Never aborts the caller: a failure here is logged as a WARNING and the lead write goes on.
-- Losing one mark costs a stale group until the lead's next change; failing the write would cost
-- an approval, a send record or a reply. The nightly sweep logs how many marks it drained, and the
-- board's own read refreshes, so a silent gap shows as a lead in the wrong group, not lost data.
CREATE OR REPLACE FUNCTION lead_board_mark(rec_id integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF rec_id IS NULL THEN RETURN; END IF;
    INSERT INTO lead_board_dirty (record_id, marked_at)
    SELECT r.id, clock_timestamp() FROM assistant_records r
     WHERE r.id = rec_id AND r.record_type = 'lead'
    ON CONFLICT (record_id) DO UPDATE SET marked_at = EXCLUDED.marked_at;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'lead_board_mark(%) failed: %', rec_id, SQLERRM;
END $$;

-- Mark the lead a thread belongs to. Same guard and owner rights as lead_board_mark: the lookup
-- runs inside the guard, so a failure here can never abort the enrolment write (a send, halt or
-- cancel) that fired it.
CREATE OR REPLACE FUNCTION lead_board_mark_by_thread(thread_id integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF thread_id IS NULL THEN RETURN; END IF;
    PERFORM lead_board_mark((SELECT t.assistant_record_id FROM lead_threads t WHERE t.id = thread_id));
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'lead_board_mark_by_thread(%) failed: %', thread_id, SQLERRM;
END $$;

-- assistant_records: a new lead, or a change to what the stage reads. The refresher's own write
-- (board_* columns only) changes neither, so it never re-marks the lead it just cleared.
CREATE OR REPLACE FUNCTION lead_board_mark_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.record_type <> 'lead' THEN RETURN NULL; END IF;
    -- INSERT handled on its own: OLD is not a row there, so never compare against it.
    IF TG_OP = 'INSERT' THEN
        PERFORM lead_board_mark(NEW.id);
        RETURN NULL;
    END IF;
    IF NEW.approval_status IS DISTINCT FROM OLD.approval_status
       OR NEW.data IS DISTINCT FROM OLD.data
       OR NEW.record_type IS DISTINCT FROM OLD.record_type THEN
        PERFORM lead_board_mark(NEW.id);
    END IF;
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS lead_board_mark_record_trg ON assistant_records;
CREATE TRIGGER lead_board_mark_record_trg
    AFTER INSERT OR UPDATE ON assistant_records
    FOR EACH ROW WHEN (NEW.record_type = 'lead') EXECUTE FUNCTION lead_board_mark_record();

-- lead_threads: the thread's state, which lead it belongs to, or which thread is newest
-- (updated_at — the refresher reads the newest thread per lead, as lead-threads.ts `board` does).
CREATE OR REPLACE FUNCTION lead_board_mark_thread() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM lead_board_mark(NEW.assistant_record_id);
    ELSIF TG_OP = 'DELETE' THEN
        PERFORM lead_board_mark(OLD.assistant_record_id);
    ELSIF NEW.state IS DISTINCT FROM OLD.state
       OR NEW.assistant_record_id IS DISTINCT FROM OLD.assistant_record_id
       OR NEW.updated_at IS DISTINCT FROM OLD.updated_at THEN
        PERFORM lead_board_mark(NEW.assistant_record_id);
        IF NEW.assistant_record_id IS DISTINCT FROM OLD.assistant_record_id THEN
            PERFORM lead_board_mark(OLD.assistant_record_id);
        END IF;
    END IF;
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS lead_board_mark_thread_trg ON lead_threads;
CREATE TRIGGER lead_board_mark_thread_trg
    AFTER INSERT OR UPDATE OR DELETE ON lead_threads
    FOR EACH ROW EXECUTE FUNCTION lead_board_mark_thread();

-- sequence_enrolments: the follow-up plan's state, why it stopped, and a send error (which is what
-- raises needs_attention). Marks the lead through the enrolment's own link AND its thread's.
CREATE OR REPLACE FUNCTION lead_board_mark_enrolment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    r sequence_enrolments%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW.state IS NOT DISTINCT FROM OLD.state
           AND NEW.halt_reason IS NOT DISTINCT FROM OLD.halt_reason
           AND NEW.last_error IS NOT DISTINCT FROM OLD.last_error THEN
            RETURN NULL;
        END IF;
    END IF;
    PERFORM lead_board_mark(r.assistant_record_id);
    PERFORM lead_board_mark_by_thread(r.lead_thread_id);
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS lead_board_mark_enrolment_trg ON sequence_enrolments;
CREATE TRIGGER lead_board_mark_enrolment_trg
    AFTER INSERT OR UPDATE OR DELETE ON sequence_enrolments
    FOR EACH ROW EXECUTE FUNCTION lead_board_mark_enrolment();

-- Backfill: mark every lead that has no stage yet. Re-running only re-marks unrefreshed leads.
INSERT INTO lead_board_dirty (record_id)
SELECT id FROM assistant_records WHERE record_type = 'lead' AND board_stage IS NULL
ON CONFLICT (record_id) DO NOTHING;

COMMIT;
