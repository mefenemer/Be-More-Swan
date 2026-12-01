-- db/z-mystery-shopper-extra-pages.sql — Mystery Shopper scores several pages each week, plus an overall
-- score (feature request #76, from fix pipeline #109/#110). Code: src/utils/site-audit.ts,
-- src/utils/site-audit-setup.ts, netlify/functions/site-audits.ts.
--
-- APPLY to BOTH environments BEFORE the code deploys — the code reads and writes these columns, and
-- every select of site_audits fails without them. Additive and idempotent: safe to re-run.
--   npm run db:migrate:apply -- --only z-mystery-shopper-extra-pages.sql                              (staging)
--   npm run db:migrate:apply -- --only z-mystery-shopper-extra-pages.sql --url-var DATABASE_URL_PROD  (prod)
--
-- site_audits.extra_pages   — the other pages it scores, after "The page it scores" (url). Up to 4.
-- site_audits.page_hashes   — each extra page's last read hashes ({ page: { site, <competitor>: hash } }),
--                             so an extra page that hasn't changed keeps its score, free — as url does
--                             with last_hashes.
-- site_audits.overall_score — the average of each listed page's latest score. current_score stays the
--                             main page's own score (the pipeline compares against it). NULL until the next
--                             scored check or settings save; readers use coalesce(overall_score, current_score).
-- site_audit_runs.page_url  — the page a check read. NULL on checks before this change = the audit's
--                             page at the time (scores.url says which).
-- site_audit_runs.single_page — true for "Check if this is done": that item's page only, the next page
--                             doesn't follow.

BEGIN;

ALTER TABLE site_audits ADD COLUMN IF NOT EXISTS extra_pages JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE site_audits ADD COLUMN IF NOT EXISTS page_hashes JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE site_audits ADD COLUMN IF NOT EXISTS overall_score INTEGER;
ALTER TABLE site_audit_runs ADD COLUMN IF NOT EXISTS page_url TEXT;
ALTER TABLE site_audit_runs ADD COLUMN IF NOT EXISTS single_page BOOLEAN NOT NULL DEFAULT false;

COMMIT;
