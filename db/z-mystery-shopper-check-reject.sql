-- db/z-mystery-shopper-check-reject.sql — Mystery Shopper: "Reject" on a line of "Why your score isn't higher"
-- (owner, 2026-12-03). A rejected line is saved as site_audit_check_work.status = 'dismissed': it leaves To review,
-- shows in Archived, and "Bring back" deletes the row (as Undo does). Additive: widens the status CHECK only.
--
-- Run on BOTH databases (staging first). Safe before or after the code: until it runs, Reject on a score check
-- says it isn't switched on yet; everything else works. Idempotent. No semicolons inside string literals.

BEGIN;

ALTER TABLE site_audit_check_work DROP CONSTRAINT IF EXISTS site_audit_check_work_status_check;
ALTER TABLE site_audit_check_work ADD CONSTRAINT site_audit_check_work_status_check
    CHECK (status IN ('accepted', 'done', 'dismissed'));

COMMIT;

SELECT conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint WHERE conname = 'site_audit_check_work_status_check';
