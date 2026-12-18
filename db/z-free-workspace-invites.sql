-- db/z-free-workspace-invites.sql — "Create a free workspace" (Admin → Workspaces).
-- Code: netlify/functions/admin-free-workspaces.ts, src/utils/free-workspace-invites.ts.
-- Drizzle mirror: db/schema.ts (freeWorkspaceInvites).
--
-- APPLY MANUALLY as the DB owner, to BOTH environments, BEFORE the code that reads it deploys.
-- Idempotent: safe to re-run.
--   npm run db:migrate:apply -- --only z-free-workspace-invites                              (staging)
--   npm run db:migrate:apply -- --only z-free-workspace-invites --url-var DATABASE_URL_PROD  (prod)
--
-- ORDER: register.ts and verify.ts read this table, but both treat a missing table as "no invite",
-- so sign-up and login keep working if the code lands first. The admin button cannot save until it exists.
--
-- One row per company an admin has invited for free. The free part is an ordinary 100%-off,
-- single-use coupon (billing_coupons → Stripe); this row says who it is for, which plan, and whether
-- they have signed up yet. The invited email may register while registration is locked.

BEGIN;

CREATE TABLE IF NOT EXISTS free_workspace_invites (
    id                  SERIAL PRIMARY KEY,
    email               TEXT NOT NULL,
    company_name        TEXT NOT NULL,
    contact_first_name  TEXT,
    tier_key            TEXT NOT NULL,
    coupon_id           INTEGER NOT NULL REFERENCES billing_coupons(id),
    livemode            BOOLEAN NOT NULL,
    created_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at          TIMESTAMP NOT NULL DEFAULT now(),
    last_sent_at        TIMESTAMP,
    registered_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    registered_at       TIMESTAMP,
    cancelled_at        TIMESTAMP
);

-- One open invite per address in one Stripe account.
CREATE UNIQUE INDEX IF NOT EXISTS free_workspace_invites_open_email_uniq
    ON free_workspace_invites (lower(email), livemode) WHERE cancelled_at IS NULL;

COMMIT;
