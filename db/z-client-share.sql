-- db/z-client-share.sql — a client's private page for one project: /client/<project>-<signature>
-- (src/utils/client-share.ts, netlify/functions/client-project.ts). Drizzle mirror: db/schema.ts.
--
-- work_projects.share_key   = part of what the link is signed with. Empty = no link. Turning the link off empties it and turning
--                             it on again makes another, so an old link never comes back. Useless without the app's secret.
-- work_tasks.client_view    = empty: the client never sees it. 'see' = on the page. 'approve' = on the page, asking for approval.
-- work_tasks.client_answer  = their latest answer: { answer: 'approved' | 'changes', by, note, at, title }. `by` is the name they typed.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-repeat.sql and
-- BEFORE the code deploys (the workspace data export reads these for everyone). Idempotent.

BEGIN;

ALTER TABLE work_projects ADD COLUMN IF NOT EXISTS share_key TEXT;
ALTER TABLE work_tasks
    ADD COLUMN IF NOT EXISTS client_view   TEXT CONSTRAINT work_tasks_client_view_check CHECK (client_view IN ('see', 'approve')),
    ADD COLUMN IF NOT EXISTS client_answer JSONB;

COMMIT;

-- Check: expect 3.
-- SELECT count(*) FROM information_schema.columns WHERE (table_name, column_name) IN (('work_projects', 'share_key'), ('work_tasks', 'client_view'), ('work_tasks', 'client_answer'));
