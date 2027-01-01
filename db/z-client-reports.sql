-- db/z-client-reports.sql — hours by month for the Clients page's Reports tab (src/config/client-report.ts).
-- Drizzle mirror: db/schema.ts.
--
-- work_projects.hours_spent is one running total, so on its own it can't say which month the hours were worked.
-- work_projects.hours_log = each change to it: [{ on: 'YYYY-MM-DD' (UK date), hours: the difference }].
-- Hours typed in when a project is first added are not logged: they may be from earlier months.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-work.sql and
-- BEFORE the code deploys (the workspace data export reads this column for everyone). Idempotent.

BEGIN;

ALTER TABLE work_projects ADD COLUMN IF NOT EXISTS hours_log JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMIT;

-- Check: expect 1.
-- SELECT count(*) FROM information_schema.columns WHERE table_name = 'work_projects' AND column_name = 'hours_log';
