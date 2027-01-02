-- db/z-client-goal.sql — the monthly income goal on the Clients page (src/config/client-goal.ts).
-- Drizzle mirror: db/schema.ts.
--
-- One row each time the goal changes: it holds from that month until the next row. So a past month keeps the goal
-- it had. pence 0 = the goal was removed from that month on.
--
-- Behind the `client_work` feature flag. APPLY MANUALLY, staging and prod separately, BEFORE the code deploys
-- (the workspace data export reads this table for everyone). Idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS work_income_goals (
    organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    from_month       TEXT NOT NULL,
    pence            INTEGER NOT NULL,
    updated_at       TIMESTAMP NOT NULL DEFAULT now(),
    PRIMARY KEY (organisation_id, from_month)
);

COMMIT;

-- Check: expect 4.
-- SELECT count(*) FROM information_schema.columns WHERE table_name = 'work_income_goals';
