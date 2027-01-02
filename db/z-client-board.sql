-- db/z-client-board.sql — the task board on the Clients page, and notes on a project.
-- Rules: src/config/client-board.ts. Drizzle mirror: db/schema.ts.
--
-- work_boards.columns     = the workspace's own columns, in order: [{ id, name }]. No row = the standard four. 'done' is always last.
-- work_tasks.board_column = the column someone moved the task to. Empty = the board places it. A finished task is in
--                           Done by its status, and keeps this, so un-ticking it puts it back where it was.
-- work_projects.notes     = the user's own notes.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-work.sql and
-- BEFORE the code deploys (the workspace data export reads these for everyone). Idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS work_boards (
    organisation_id  INTEGER PRIMARY KEY REFERENCES organisations(id) ON DELETE CASCADE,
    columns          JSONB NOT NULL,
    updated_at       TIMESTAMP NOT NULL DEFAULT now()
);
ALTER TABLE work_tasks ADD COLUMN IF NOT EXISTS board_column TEXT;
ALTER TABLE work_projects ADD COLUMN IF NOT EXISTS notes TEXT;

COMMIT;

-- Check: expect 3.
-- SELECT count(*) FROM information_schema.columns WHERE (table_name, column_name) IN (('work_boards', 'columns'), ('work_tasks', 'board_column'), ('work_projects', 'notes'));
