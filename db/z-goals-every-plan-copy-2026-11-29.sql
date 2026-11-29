-- db/z-goals-every-plan-copy-2026-11-29.sql — goals that correct themselves are on every plan
-- (owner, 2026-11-29; GOAL_AI_TIERS.autonomous in src/config/goal-metrics.ts now includes saver).
--
--   • The Busywork Buster card blurb (master_plans.description) said "Includes goal tracking", which
--     read as a Tier 2 extra. It now names what Tier 2 really adds: AI video and The Quality Reviewer.
--     Products & Services shows this same text for our own plan rows (plan-products.ts).
--   • Be More Swan's own plans in Products & Services: the "Autonomous Goal Tracking" benefit line
--     moves from The Busywork Buster to The Workflow Saver as "Goals That Correct Themselves" (the
--     drafting assistants and the Mystery Shopper read these rows). Only rows on bemoreswan.com.
--
-- Run on staging and prod (Neon SQL editor). Safe to re-run: every statement is guarded on the old
-- value and RETURNs what it changed.

BEGIN;

UPDATE master_plans
   SET description = 'Every assistant, working as one team on your social media, blog, email and leads. Includes AI video and The Quality Reviewer.'
 WHERE tier_key = 'buster'
   AND description ILIKE '%goal tracking%'
RETURNING tier_key, description;

UPDATE org_products
   SET benefits = btrim(regexp_replace(benefits, '^[ \t]*autonomous goal tracking[ \t]*(\r?\n|$)', '', 'gin'), E'\n'),
       updated_at = now()
 WHERE name = 'The Busywork Buster'
   AND url ILIKE '%bemoreswan.com%'
   AND benefits ~* '(^|\n)[ \t]*autonomous goal tracking[ \t]*(\r?\n|$)'
RETURNING id, organisation_id, benefits;

UPDATE org_products
   SET benefits = CASE WHEN COALESCE(btrim(benefits), '') = '' THEN 'Goals That Correct Themselves'
                       ELSE benefits || E'\nGoals That Correct Themselves' END,
       updated_at = now()
 WHERE name = 'The Workflow Saver'
   AND url ILIKE '%bemoreswan.com%'
   AND COALESCE(benefits, '') !~* 'goals? that correct themselves'
RETURNING id, organisation_id, benefits;

COMMIT;

-- Read back:
-- SELECT tier_key, description FROM master_plans WHERE tier_key = 'buster';
-- SELECT name, benefits FROM org_products WHERE url ILIKE '%bemoreswan.com%' AND name IN ('The Workflow Saver', 'The Busywork Buster');
