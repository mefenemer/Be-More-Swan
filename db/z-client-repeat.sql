-- db/z-client-repeat.sql — repeating tasks on the Clients page. Rules: src/config/client-repeat.ts. Drizzle mirror: db/schema.ts.
--
-- work_tasks.repeat      = how often ('weekday' | 'week' | 'fortnight' | 'month' | 'quarter' | 'year'). Empty = once. Only the open
--                          task of a series has it: finishing one makes the next, which takes it over.
-- work_tasks.repeat_day  = the day of the month the user chose, so the 31st is 28 February and then 31 March.
-- work_tasks.repeat_of   = the finished task this one followed, so un-ticking that one takes this one away again.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-work.sql and
-- BEFORE the code deploys (the workspace data export reads these for everyone). Idempotent.

BEGIN;

ALTER TABLE work_tasks ADD COLUMN IF NOT EXISTS repeat TEXT;
ALTER TABLE work_tasks ADD COLUMN IF NOT EXISTS repeat_day INTEGER;
ALTER TABLE work_tasks ADD COLUMN IF NOT EXISTS repeat_of INTEGER;

COMMIT;

-- Check: expect 3.
-- SELECT count(*) FROM information_schema.columns WHERE table_name = 'work_tasks' AND column_name IN ('repeat', 'repeat_day', 'repeat_of');
