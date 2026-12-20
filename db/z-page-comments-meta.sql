-- db/z-page-comments-meta.sql
-- Comments tab: Facebook Page and Instagram comments as well as LinkedIn (docs/engage-tab-plan.md step 4).
-- Only used while META_COMMENTS_ENABLED=true (src/utils/meta-comments.ts). Idempotent. Widens two
-- CHECKs (drop + re-add). The migration runner runs files alphabetically, so this one can run before
-- db/z-page-comments.sql on a fresh database: it then does nothing, and z-page-comments.sql's own
-- table is created with the narrow CHECKs — re-run this file after it in that case.

DO $$
BEGIN
    IF to_regclass('public.page_comments') IS NULL THEN
        RAISE NOTICE 'page_comments does not exist yet — apply db/z-page-comments.sql, then this file again';
        RETURN;
    END IF;
    ALTER TABLE page_comments DROP CONSTRAINT IF EXISTS page_comments_platform_check;
    ALTER TABLE page_comments ADD CONSTRAINT page_comments_platform_check
        CHECK (platform IN ('linkedin', 'facebook', 'instagram'));
    ALTER TABLE page_comments DROP CONSTRAINT IF EXISTS page_comments_replied_via_check;
    ALTER TABLE page_comments ADD CONSTRAINT page_comments_replied_via_check
        CHECK (replied_via IN ('app', 'linkedin', 'facebook', 'instagram'));
END $$;
