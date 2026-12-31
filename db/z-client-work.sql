-- db/z-client-work.sql — the Clients page: the business's own clients, their projects, one task list and
-- the invoices to send or chase. src/config/client-work.ts (pure rules), src/utils/client-work.ts (the one
-- server path), netlify/functions/client-work.ts (the page). Drizzle mirror: db/schema.ts (workClients,
-- workProjects, workTasks, workInvoices).
--
-- ⚠️ NOT `audience_contacts` (a mailing list keyed by email), NOT `leads` / `contact_tasks` (Be More Swan's
-- own sales CRM) and NOT `invoices` (Be More Swan's own billing). Nothing here emails a client, takes a
-- payment or raises an invoice: an invoice row is a reminder that one needs sending or chasing.
--
-- Behind the `client_work` feature flag, off for everyone. APPLY MANUALLY, staging and prod separately,
-- BEFORE the code deploys. Idempotent.
--
-- work_tasks.owed_by: 'me' = the business owes it, 'them' = the business is waiting for it (waiting_on says
-- who). source 'meeting' = an action item from an approved Note Taker meeting; `status` 'dropped' keeps a
-- deleted one from coming back when the meeting is sent again. meeting_text is the meeting's own wording,
-- kept apart from title so a renamed task isn't added a second time.
-- Money is in pence, pounds only.

BEGIN;

CREATE TABLE IF NOT EXISTS work_clients (
    id               SERIAL PRIMARY KEY,
    organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    name             TEXT NOT NULL,
    contact_name     TEXT,
    email            TEXT,
    notes            TEXT,
    status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past')),
    created_at       TIMESTAMP NOT NULL DEFAULT now(),
    updated_at       TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_clients_org_idx ON work_clients (organisation_id, status);

CREATE TABLE IF NOT EXISTS work_projects (
    id               SERIAL PRIMARY KEY,
    organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    client_id        INTEGER NOT NULL REFERENCES work_clients(id) ON DELETE CASCADE,
    name             TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_hold', 'done')),
    due_date         DATE,
    fee_pence        INTEGER CHECK (fee_pence >= 0),
    hours_spent      NUMERIC(8, 2) CHECK (hours_spent >= 0),
    created_at       TIMESTAMP NOT NULL DEFAULT now(),
    updated_at       TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_projects_org_idx ON work_projects (organisation_id, status);
CREATE INDEX IF NOT EXISTS work_projects_client_idx ON work_projects (client_id);

CREATE TABLE IF NOT EXISTS work_tasks (
    id                 SERIAL PRIMARY KEY,
    organisation_id    INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    client_id          INTEGER REFERENCES work_clients(id) ON DELETE CASCADE,
    project_id         INTEGER REFERENCES work_projects(id) ON DELETE SET NULL,
    title              TEXT NOT NULL,
    owed_by            TEXT NOT NULL DEFAULT 'me' CHECK (owed_by IN ('me', 'them')),
    waiting_on         TEXT,
    priority           TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal', 'low')),
    due_date           DATE,
    due_note           TEXT,
    status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
    source             TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'meeting')),
    meeting_record_id  INTEGER REFERENCES assistant_records(id) ON DELETE SET NULL,
    meeting_text       TEXT,
    completed_at       TIMESTAMP,
    created_at         TIMESTAMP NOT NULL DEFAULT now(),
    updated_at         TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_tasks_org_idx ON work_tasks (organisation_id, status, due_date);
CREATE UNIQUE INDEX IF NOT EXISTS work_tasks_meeting_text_uq ON work_tasks (meeting_record_id, meeting_text);

CREATE TABLE IF NOT EXISTS work_invoices (
    id               SERIAL PRIMARY KEY,
    organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    client_id        INTEGER NOT NULL REFERENCES work_clients(id) ON DELETE CASCADE,
    project_id       INTEGER REFERENCES work_projects(id) ON DELETE SET NULL,
    reference        TEXT,
    amount_pence     INTEGER NOT NULL CHECK (amount_pence > 0),
    status           TEXT NOT NULL DEFAULT 'to_send' CHECK (status IN ('to_send', 'sent', 'paid')),
    send_on          DATE,
    due_date         DATE,
    paid_at          TIMESTAMP,
    created_at       TIMESTAMP NOT NULL DEFAULT now(),
    updated_at       TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_invoices_org_idx ON work_invoices (organisation_id, status, due_date);

-- The feature flag, off for everyone. Add workspace ids to allowed_workspace_ids in Admin → Feature flags.
INSERT INTO feature_flags (key, enabled, rollout_percentage, description)
VALUES ('client_work', false, 0, 'Clients page: clients, projects, one task list, invoices to send or chase, and a Today view. The Business Mentor reads it too.')
ON CONFLICT (key) DO NOTHING;

COMMIT;

-- Check: expect 4 rows, then 1.
-- SELECT table_name FROM information_schema.tables WHERE table_name IN ('work_clients', 'work_projects', 'work_tasks', 'work_invoices');
-- SELECT key, enabled, allowed_workspace_ids FROM feature_flags WHERE key = 'client_work';
