-- db/z-client-invoice-pay.sql — paying a client's invoice by card (src/utils/client-invoice-pay.ts, the public page
-- /pay/<invoice>-<signature> in netlify/functions/invoice-pay.ts). Drizzle mirror: db/schema.ts.
--
-- The money goes to the workspace's OWN Stripe account (stripe_connect_accounts, shared with its shop and booking
-- deposits). Be More Swan takes no fee and never holds it.
--
-- work_invoice_settings.card_payments  = an owner or admin has turned it on.
-- work_invoices.pay_session_id         = the Stripe Checkout Session last opened for it, so a second visit gets the same one.
-- work_invoices.card_payments          = what has arrived: [{ id (payment intent), pence, at, refundedPence, extra }].
--                                        extra = it came after the invoice was already paid or cancelled.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, AFTER db/z-client-invoicing.sql
-- and BEFORE the code deploys (the workspace data export reads these columns for everyone). Idempotent.

BEGIN;

ALTER TABLE work_invoice_settings ADD COLUMN IF NOT EXISTS card_payments BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE work_invoices
    ADD COLUMN IF NOT EXISTS pay_session_id TEXT,
    ADD COLUMN IF NOT EXISTS card_payments  JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMIT;

-- Check: expect 3.
-- SELECT count(*) FROM information_schema.columns WHERE (table_name, column_name) IN (('work_invoice_settings','card_payments'), ('work_invoices','pay_session_id'), ('work_invoices','card_payments'));
