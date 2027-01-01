-- db/z-client-contacts.sql — which Audience contacts belong to which client on the Clients page.
-- src/utils/client-contacts.ts is the one reader and writer. Drizzle mirror: db/schema.ts (workClientContacts).
--
-- One client can have several contacts (people at one company); a contact belongs to one client. Deleting
-- either side removes only the link: the client keeps its projects and invoices, the contact keeps its
-- place in the Audience and its consent. Being linked never changes whether someone may be emailed.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER
-- db/z-client-work.sql and BEFORE the code deploys. Idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS work_client_contacts (
    contact_id       INTEGER PRIMARY KEY REFERENCES audience_contacts(id) ON DELETE CASCADE,
    client_id        INTEGER NOT NULL REFERENCES work_clients(id) ON DELETE CASCADE,
    organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    created_at       TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_client_contacts_client_idx ON work_client_contacts (organisation_id, client_id);

COMMIT;

-- Check: expect 1 row.
-- SELECT table_name FROM information_schema.tables WHERE table_name = 'work_client_contacts';
