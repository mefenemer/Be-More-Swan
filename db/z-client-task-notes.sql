-- db/z-client-task-notes.sql — the user's own notes on a task (Clients page). Drizzle mirror: db/schema.ts.
-- Private to the workspace: never on a client's project page (src/config/client-share.ts).
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-share.sql and
-- BEFORE the code deploys (the workspace data export reads it for everyone). Idempotent.

BEGIN;

ALTER TABLE work_tasks ADD COLUMN IF NOT EXISTS notes TEXT;

COMMIT;

-- Check: expect 1.
-- SELECT count(*) FROM information_schema.columns WHERE table_name = 'work_tasks' AND column_name = 'notes';
