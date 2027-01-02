-- db/z-client-files.sql — files and links on the Clients page, for a client or one of their projects.
-- src/utils/client-files.ts is the one reader and writer. Drizzle mirror: db/schema.ts (workFiles).
--
-- Kept apart from workspace_assets and content_assets on purpose: assistants read those two.
-- url or r2_key = a link, or an upload in our storage. Never both.
-- status        = pending until the upload is seen in storage; deleted until the nightly clean-up
--                 (storage-lifecycle-cleanup.ts) has removed the stored file, and then the row goes.
-- Deleting a client empties client_id, so the row outlives it until its file is gone.
--
-- storage_usage.used_bytes was a 32-bit number, which stops at 2 GB per workspace.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-work.sql and
-- BEFORE the code deploys (the workspace data export reads this table for everyone). Idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS work_files (
    id               SERIAL PRIMARY KEY,
    organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    client_id        INTEGER REFERENCES work_clients(id) ON DELETE SET NULL,
    project_id       INTEGER REFERENCES work_projects(id) ON DELETE SET NULL,
    added_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
    name             TEXT NOT NULL,
    url              TEXT,
    r2_key           TEXT,
    mime_type        TEXT,
    size_bytes       INTEGER,
    status           TEXT NOT NULL DEFAULT 'pending',
    created_at       TIMESTAMP NOT NULL DEFAULT now(),
    updated_at       TIMESTAMP NOT NULL DEFAULT now(),
    CONSTRAINT work_files_status_check CHECK (status IN ('pending','ready','deleted')),
    CONSTRAINT work_files_place_check CHECK ((url IS NULL) <> (r2_key IS NULL))
);
CREATE INDEX IF NOT EXISTS work_files_org_idx ON work_files (organisation_id, status);

ALTER TABLE storage_usage ALTER COLUMN used_bytes TYPE BIGINT;

COMMIT;

-- Check: expect work_files and bigint.
-- SELECT to_regclass('work_files'), data_type FROM information_schema.columns WHERE table_name = 'storage_usage' AND column_name = 'used_bytes';
