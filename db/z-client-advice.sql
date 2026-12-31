-- db/z-client-advice.sql — the Clients page's Advice tab (src/utils/client-advice.ts).
--
--   1. mentor_jobs may hold a third kind of job, 'client_advice': the Business Mentor's suggestions for each
--      project and for the business as a whole. result = { summary, suggestions: [...] } (src/config/client-advice.ts).
--   2. Its starting cost, 1 task, so a super admin can see and change it in Admin → Money → Task costs.
--      The same row is in db/z-task-costs.sql for a new database.
--
-- APPLY MANUALLY, staging and prod separately, AFTER db/z-business-mentor-phase-2.sql and db/z-task-costs.sql.
-- Idempotent. Until it is applied, asking for advice says it isn't switched on yet; nothing else changes.

BEGIN;

ALTER TABLE mentor_jobs DROP CONSTRAINT IF EXISTS mentor_jobs_kind_check;
ALTER TABLE mentor_jobs ADD CONSTRAINT mentor_jobs_kind_check CHECK (kind IN ('research', 'strategy_draft', 'client_advice'));

-- One at a time for each workspace, so two presses at the same moment are never charged twice.
CREATE UNIQUE INDEX IF NOT EXISTS mentor_jobs_one_client_advice ON mentor_jobs (organisation_id)
    WHERE kind = 'client_advice' AND status IN ('queued', 'running');

INSERT INTO task_cost_change_items (change_id, cost_key, new_units)
SELECT 1, 'client_advice', 1 WHERE EXISTS (SELECT 1 FROM task_cost_changes WHERE id = 1)
ON CONFLICT DO NOTHING;

COMMIT;

-- Check: the constraint should name client_advice, and the cost should be 1.
-- SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'mentor_jobs_kind_check';
-- SELECT new_units FROM task_cost_change_items WHERE cost_key = 'client_advice';
