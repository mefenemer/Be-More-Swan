-- db/z-client-invoicing.sql — real invoices on the Clients page: item lines, VAT, a number, a PDF, and sending
-- or chasing one from the business's own email address. src/config/client-invoice.ts (pure rules),
-- src/utils/client-invoice.ts (the one server path), src/lib/invoice-pdf.ts (the PDF). Drizzle mirror:
-- db/schema.ts (workClients, workInvoices, workInvoiceSettings).
--
-- ⚠️ NOT `invoices` (Be More Swan's own billing). No payment is taken here.
--
-- work_invoices.issued is the invoice as the client received it, frozen: who from, who to, lines, VAT, dates and
-- how to pay. NULL = a draft, or one kept track of here but sent from another app. An issued invoice is never
-- edited or deleted, only paid or cancelled, and its number (reference) is unique in the workspace.
-- work_invoice_settings.payment_details is the text printed under "How to pay"; owners and admins edit it.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-work.sql
-- and BEFORE the code deploys. Idempotent.

BEGIN;

ALTER TABLE work_clients ADD COLUMN IF NOT EXISTS billing_address TEXT;

ALTER TABLE work_invoices
    ADD COLUMN IF NOT EXISTS lines        JSONB,
    ADD COLUMN IF NOT EXISTS supplied_on  DATE,
    ADD COLUMN IF NOT EXISTS note         TEXT,
    ADD COLUMN IF NOT EXISTS issued       JSONB,
    ADD COLUMN IF NOT EXISTS issued_at    TIMESTAMP,
    ADD COLUMN IF NOT EXISTS emailed_at   TIMESTAMP,
    ADD COLUMN IF NOT EXISTS emailed_to   TEXT,
    ADD COLUMN IF NOT EXISTS reminded_at  TIMESTAMP,
    ADD COLUMN IF NOT EXISTS reminders    INTEGER NOT NULL DEFAULT 0;

ALTER TABLE work_invoices DROP CONSTRAINT IF EXISTS work_invoices_status_check;
ALTER TABLE work_invoices ADD CONSTRAINT work_invoices_status_check CHECK (status IN ('to_send', 'sent', 'paid', 'cancelled'));

CREATE UNIQUE INDEX IF NOT EXISTS work_invoices_number_uq ON work_invoices (organisation_id, lower(reference)) WHERE issued IS NOT NULL;

CREATE TABLE IF NOT EXISTS work_invoice_settings (
    organisation_id  INTEGER PRIMARY KEY REFERENCES organisations(id) ON DELETE CASCADE,
    business_name    TEXT NOT NULL,
    legal_name       TEXT,
    address          TEXT NOT NULL,
    email            TEXT,
    phone            TEXT,
    company_number   TEXT,
    vat_number       TEXT,
    payment_details  TEXT NOT NULL,
    terms_days       INTEGER NOT NULL DEFAULT 30 CHECK (terms_days BETWEEN 0 AND 365),
    number_prefix    TEXT NOT NULL DEFAULT 'INV-',
    next_number      INTEGER NOT NULL DEFAULT 1 CHECK (next_number > 0),
    updated_at       TIMESTAMP NOT NULL DEFAULT now()
);

COMMIT;

-- Check: expect 9, 1, 1, then a status check that names 'cancelled'.
-- SELECT count(*) FROM information_schema.columns WHERE table_name = 'work_invoices' AND column_name IN ('lines','supplied_on','note','issued','issued_at','emailed_at','emailed_to','reminded_at','reminders');
-- SELECT count(*) FROM information_schema.tables WHERE table_name = 'work_invoice_settings';
-- SELECT count(*) FROM pg_indexes WHERE indexname = 'work_invoices_number_uq';
-- SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'work_invoices_status_check';
