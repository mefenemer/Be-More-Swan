-- db/z-client-items.sql — which client a piece of assistants' work is for, on the Clients page.
-- src/utils/client-items.ts is the one reader and writer. Drizzle mirror: db/schema.ts (workClientItems).
--
-- item_key    = the activity item's id (src/utils/role-activity.ts, team-activity.ts) without its state, so a meeting
--               written up (rec-12) and then approved (rec-ok-12) is one piece of work. One client each.
-- title       = the activity feed's own words when it was linked. Never anything from a connected calendar.
-- client_id   = empty once the user unlinks it, so an approved meeting isn't linked again by its title.
-- Deleting the client removes the link; deleting the assistant keeps it.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-work.sql and
-- BEFORE the code deploys (the workspace data export reads this table for everyone). Idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS work_client_items (
    id               SERIAL PRIMARY KEY,
    organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    client_id        INTEGER REFERENCES work_clients(id) ON DELETE CASCADE,
    ai_assistant_id  INTEGER REFERENCES ai_assistants(id) ON DELETE SET NULL,
    item_key         TEXT NOT NULL,
    title            TEXT NOT NULL,
    happened_at      TIMESTAMP NOT NULL,
    created_at       TIMESTAMP NOT NULL DEFAULT now(),
    UNIQUE (organisation_id, item_key)
);
CREATE INDEX IF NOT EXISTS work_client_items_client_idx ON work_client_items (organisation_id, client_id, happened_at);

COMMIT;

-- Check: expect 1 row.
-- SELECT table_name FROM information_schema.tables WHERE table_name = 'work_client_items';
