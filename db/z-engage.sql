-- db/z-engage.sql — the Social Media assistant's Engage tab: other people's posts worth commenting on,
-- each with a comment the assistant drafts and a PERSON posts from their own account, plus a daily
-- follower snapshot for the tab's weekly report. docs/engage-tab-plan.md.
-- src/config/engage.ts (pure rules), src/lib/engage-triage.ts (the model), src/utils/engage.ts (the one
-- server path), netlify/functions/engage.ts (the tab), run-engage-scan-background.ts (the worker),
-- dispatch-engage-scans.ts (the daily scan). Drizzle mirror: db/schema.ts (engageWatches,
-- engageSuggestions, engageSnapshots).
--
-- Nothing here posts anywhere. Posts are FOUND (LinkedIn: Google `site:linkedin.com/posts`) and linked
-- to; the comment is copied by the user and posted by them. LinkedIn and Meta both ban automated
-- comments on other people's posts, so that is the design, not a phase-1 shortcut.
--
-- Behind the `engage_tab` feature flag (feature_flags; owner 2026-12-20: on for the owner's workspace
-- first). APPLY MANUALLY (npm run db:migrate:apply), staging and prod separately, BEFORE the code
-- deploys — until it runs the tab says "not set up yet" and no scan starts. Idempotent.
--
-- ── engage_watches (one per assistant) ─────────────────────────────────────
-- topics: plain-English subjects the business's audience posts about. accounts: people or Pages whose
-- posts it wants to be seen under, as `linkedin:<handle>` or `instagram:<username>` (src/config/engage.ts
-- normaliseAccounts). places: Facebook groups and Pages, as clean https URLs — listed to open, never read.
-- daily_limit: most new suggestions kept per scan. scan_status / scan_started_at / last_scan as for
-- discussion_watches.
--
-- ── engage_suggestions (one per post per assistant) ────────────────────────
-- platform: linkedin | instagram | facebook. url is normalised so the same post found twice is one row.
-- reason: why it is worth a comment (in_niche | watched_account | conversation | pasted — the user pasted
-- the post in and asked for a comment). goal_metric: the SMART goal key the scan was leaning toward, when there was one.
-- status: new | commented | dismissed. decided_at doubles as "when commented" for the weekly report.
--
-- ── engage_snapshots (one per assistant per day) ───────────────────────────
-- followers: { "<platform>": <count> } as the app already holds them (the connections' cached
-- follower counts, or the figure the user typed in). The weekly report compares today with ~7 days ago.

BEGIN;

CREATE TABLE IF NOT EXISTS engage_watches (
    id               SERIAL PRIMARY KEY,
    organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    ai_assistant_id  INTEGER NOT NULL REFERENCES ai_assistants(id) ON DELETE CASCADE,
    topics           TEXT[] NOT NULL DEFAULT '{}',
    accounts         TEXT[] NOT NULL DEFAULT '{}',
    daily_limit      INTEGER NOT NULL DEFAULT 8 CHECK (daily_limit BETWEEN 1 AND 20),
    enabled          BOOLEAN NOT NULL DEFAULT true,
    scan_status      TEXT NOT NULL DEFAULT 'idle' CHECK (scan_status IN ('idle', 'running')),
    scan_started_at  TIMESTAMP,
    last_scanned_at  TIMESTAMP,
    last_scan        JSONB,
    created_at       TIMESTAMP NOT NULL DEFAULT now(),
    updated_at       TIMESTAMP NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS engage_watches_assistant_uq ON engage_watches (ai_assistant_id);
CREATE INDEX IF NOT EXISTS engage_watches_org_idx ON engage_watches (organisation_id);

CREATE TABLE IF NOT EXISTS engage_suggestions (
    id               SERIAL PRIMARY KEY,
    organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    ai_assistant_id  INTEGER NOT NULL REFERENCES ai_assistants(id) ON DELETE CASCADE,
    platform         TEXT NOT NULL CHECK (platform IN ('linkedin', 'instagram', 'facebook')),
    url              TEXT NOT NULL,
    title            TEXT NOT NULL,
    snippet          TEXT,
    author           TEXT,
    posted_label     TEXT,
    matched          TEXT,
    reason           TEXT NOT NULL DEFAULT 'in_niche' CHECK (reason IN ('in_niche', 'watched_account', 'conversation')),
    score            INTEGER NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
    why              TEXT,
    draft_comment    TEXT,
    goal_metric      TEXT,
    status           TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'commented', 'dismissed')),
    decided_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at       TIMESTAMP,
    created_at       TIMESTAMP NOT NULL DEFAULT now(),
    updated_at       TIMESTAMP NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS engage_suggestions_assistant_url_uq ON engage_suggestions (ai_assistant_id, url);
CREATE INDEX IF NOT EXISTS engage_suggestions_assistant_status_idx ON engage_suggestions (ai_assistant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS engage_suggestions_org_idx ON engage_suggestions (organisation_id);

-- Step 2 (Instagram and Facebook). Written to run on a database that already has step 1's tables.
ALTER TABLE engage_watches ADD COLUMN IF NOT EXISTS places TEXT[] NOT NULL DEFAULT '{}';
-- Widens the allowed reasons (adds 'pasted'); every existing value stays allowed.
ALTER TABLE engage_suggestions DROP CONSTRAINT IF EXISTS engage_suggestions_reason_check;
ALTER TABLE engage_suggestions ADD CONSTRAINT engage_suggestions_reason_check CHECK (reason IN ('in_niche', 'watched_account', 'conversation', 'pasted'));

CREATE TABLE IF NOT EXISTS engage_snapshots (
    id               SERIAL PRIMARY KEY,
    organisation_id  INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    ai_assistant_id  INTEGER NOT NULL REFERENCES ai_assistants(id) ON DELETE CASCADE,
    taken_on         DATE NOT NULL,
    followers        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at       TIMESTAMP NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS engage_snapshots_assistant_day_uq ON engage_snapshots (ai_assistant_id, taken_on);

-- The feature flag, off for everyone. The owner adds workspace ids to allowed_workspace_ids in
-- Admin → Feature flags (or here) to switch the tab on for them first.
INSERT INTO feature_flags (key, enabled, rollout_percentage, description)
VALUES ('engage_tab', false, 0, 'Engage tab (Social Media): posts worth commenting on, drafted comments and a weekly engagement report. Nothing is posted for the user.')
ON CONFLICT (key) DO NOTHING;

COMMIT;

-- Check: expect 3 rows, then 1.
-- SELECT table_name FROM information_schema.tables WHERE table_name IN ('engage_watches', 'engage_suggestions', 'engage_snapshots');
-- SELECT key, enabled, allowed_workspace_ids FROM feature_flags WHERE key = 'engage_tab';
