-- db/z-client-quotes.sql — quotes on the Clients page, and how the business sends them (Business Information ▸ Quotes).
-- src/utils/client-quote.ts is the one reader and writer. Drizzle mirror: db/schema.ts (workQuotes, workQuoteSettings).
--
-- client_id     = null while the quote is for someone who isn't a client yet (to_*). Accepting it makes them one.
-- issued        = the quote as they were sent it, frozen; null = a draft, or one being changed after it went out.
-- share_key     = signs its private page, /quote/<id>-<signature>.
-- answer        = what they said on that page: { answer, by, note, at }.
-- invoice_id    = the invoice made from it, once.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-invoicing.sql and
-- BEFORE the code deploys (the workspace data export reads both tables for everyone). Idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS work_quote_settings (
    organisation_id INTEGER PRIMARY KEY REFERENCES organisations(id) ON DELETE CASCADE,
    enabled         BOOLEAN NOT NULL DEFAULT false,
    valid_days      INTEGER NOT NULL DEFAULT 30,
    chase_days      INTEGER NOT NULL DEFAULT 7,
    number_prefix   TEXT NOT NULL DEFAULT 'QU-',
    next_number     INTEGER NOT NULL DEFAULT 1,
    terms           TEXT,
    updated_at      TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS work_quotes (
    id              SERIAL PRIMARY KEY,
    organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    client_id       INTEGER REFERENCES work_clients(id) ON DELETE CASCADE,
    project_id      INTEGER REFERENCES work_projects(id) ON DELETE SET NULL,
    to_name         TEXT,
    to_contact      TEXT,
    to_email        TEXT,
    to_address      TEXT,
    title           TEXT NOT NULL,
    reference       TEXT,
    amount_pence    INTEGER NOT NULL,
    lines           JSONB NOT NULL,
    note            TEXT,
    valid_until     DATE,
    status          TEXT NOT NULL DEFAULT 'draft',
    issued          JSONB,
    issued_at       TIMESTAMP,
    share_key       TEXT,
    emailed_at      TIMESTAMP,
    emailed_to      TEXT,
    reminded_at     TIMESTAMP,
    reminders       INTEGER NOT NULL DEFAULT 0,
    answer          JSONB,
    answered_at     TIMESTAMP,
    invoice_id      INTEGER REFERENCES work_invoices(id) ON DELETE SET NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT now(),
    updated_at      TIMESTAMP NOT NULL DEFAULT now(),
    CONSTRAINT work_quotes_status_check CHECK (status IN ('draft','sent','changes','accepted','declined','withdrawn')),
    CONSTRAINT work_quotes_to_check CHECK (client_id IS NOT NULL OR to_name IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS work_quotes_org_idx ON work_quotes (organisation_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS work_quotes_number_uq ON work_quotes (organisation_id, lower(reference)) WHERE reference IS NOT NULL;

COMMIT;
