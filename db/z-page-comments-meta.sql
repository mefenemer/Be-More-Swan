-- db/z-page-comments-meta.sql
-- Comments tab: Facebook Page and Instagram comments as well as LinkedIn (docs/engage-tab-plan.md step 4).
-- Only used while META_COMMENTS_ENABLED=true (src/utils/meta-comments.ts). Idempotent; run after
-- db/z-page-comments.sql.

ALTER TABLE page_comments DROP CONSTRAINT IF EXISTS page_comments_platform_check;
ALTER TABLE page_comments ADD CONSTRAINT page_comments_platform_check
    CHECK (platform IN ('linkedin', 'facebook', 'instagram'));

ALTER TABLE page_comments DROP CONSTRAINT IF EXISTS page_comments_replied_via_check;
ALTER TABLE page_comments ADD CONSTRAINT page_comments_replied_via_check
    CHECK (replied_via IN ('app', 'linkedin', 'facebook', 'instagram'));
