-- db/z-busywork-buster-benefits-2026-11-29.sql — two stale benefit lines on Be More Swan's own
-- Busywork Buster listing in Products & Services (owner, 2026-11-29). The drafting assistants and the
-- Mystery Shopper read these lines, so a stale claim gets repeated.
--
--   • "The In-House Editor reviews every draft": the feature is The Quality Reviewer and checks SOCIAL
--     posts only. db/z-quality-reviewer-copy-2026-10-27.sql only matched the exact line
--     "The In-House Editor", so this longer wording was missed.
--   • "Advanced Analytics & Time-Saved Dashboard": every plan sees the same dashboard and the
--     advanced_reporting row was switched off (db/z-plan-copy-matches-code.sql), so it is not a
--     Busywork Buster extra. Line removed.
--
-- Only rows on bemoreswan.com named The Busywork Buster. Safe to re-run; RETURNs what it changed.

BEGIN;

UPDATE org_products
   SET benefits = regexp_replace(benefits, '^[ \t]*the in-house editor reviews every draft[ \t]*$',
                                 'The Quality Reviewer checks every social post before it reaches you', 'gin'),
       updated_at = now()
 WHERE name = 'The Busywork Buster'
   AND url ILIKE '%bemoreswan.com%'
   AND benefits ~* '(^|\n)[ \t]*the in-house editor reviews every draft[ \t]*(\r?\n|$)'
RETURNING id, organisation_id, benefits;

UPDATE org_products
   SET benefits = btrim(regexp_replace(benefits, '^[ \t]*advanced analytics & time-saved dashboard[ \t]*(\r?\n|$)', '', 'gin'), E'\n'),
       updated_at = now()
 WHERE name = 'The Busywork Buster'
   AND url ILIKE '%bemoreswan.com%'
   AND benefits ~* '(^|\n)[ \t]*advanced analytics & time-saved dashboard[ \t]*(\r?\n|$)'
RETURNING id, organisation_id, benefits;

COMMIT;

-- Read back:
-- SELECT id, benefits FROM org_products WHERE url ILIKE '%bemoreswan.com%' AND name = 'The Busywork Buster';
