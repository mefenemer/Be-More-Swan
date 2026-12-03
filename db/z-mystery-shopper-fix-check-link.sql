-- db/z-mystery-shopper-fix-check-link.sql — Mystery Shopper: which score check a suggested fix puts right
-- (owner, 2026-12-03). The shopper names the check when it writes the fix, and the code keeps the name only when the
-- page really failed that check (site-audit.ts). With it, a missed check shows its own fix in the same card.
-- NULL = not linked (every fix written before this, or a fix that answers no failed check).
--
-- APPLY BEFORE DEPLOYING the code: the check worker's insert into site_audit_fixes and the Website tab's read name
-- this column, and neither works without it. Additive and idempotent: one nullable column, nothing else changes.

ALTER TABLE site_audit_fixes ADD COLUMN IF NOT EXISTS check_id TEXT;

SELECT column_name, data_type, is_nullable FROM information_schema.columns
WHERE table_name = 'site_audit_fixes' AND column_name = 'check_id';
