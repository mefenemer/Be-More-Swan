-- db/z-client-share-files.sql — files the owner has chosen to show on a client's private page
-- (src/utils/client-share.ts). Drizzle mirror: db/schema.ts (workFiles).
--
-- work_files.client_sees = on its project's page for the client, while that has a link. Every file starts off it.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-files.sql and
-- BEFORE the code deploys (the workspace data export reads it for everyone). Idempotent.

ALTER TABLE work_files ADD COLUMN IF NOT EXISTS client_sees BOOLEAN NOT NULL DEFAULT false;

-- Check: expect 1.
-- SELECT count(*) FROM information_schema.columns WHERE table_name = 'work_files' AND column_name = 'client_sees';
