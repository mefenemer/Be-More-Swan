-- db/z-blog-default-feature-image.sql — one feature image for every article that has none of its own (FR#83).
--
-- A customer asked (support #TK-13) whether they could set one feature image that is used automatically
-- for every blog article, instead of choosing one in Blog Studio each time. Blog setup ▸ "Default feature
-- image" (and the Blog Writing Assistant's chat card) now save it here.
--
-- How it is used (src/utils/blog-default-picture.ts, src/utils/blog-publish.ts buildPublishedPayload):
--   - an article with its OWN feature image keeps it — the default never overrides a choice;
--   - an article without one is published with this picture as its banner (and social preview);
--   - changing or clearing the default rebuilds the live copy of every published article that has no
--     picture of its own, so the blog changes at once.
--
--   organisation_id            one row per workspace (the blog is workspace-wide, like Blog setup)
--   default_feature_asset_id   content_assets.id — ON DELETE SET NULL: deleting the picture from
--                              My Content just means "no default", never a lost row or article
--   updated_by / updated_at    who last changed it
--
-- Not declared in db/schema.ts; read raw behind try/catch, so code that reaches a database without this
-- table behaves exactly as before (no default). Additive and idempotent: run on BOTH DBs.

BEGIN;

CREATE TABLE IF NOT EXISTS blog_settings (
    organisation_id          INTEGER     PRIMARY KEY REFERENCES organisations(id) ON DELETE CASCADE,
    default_feature_asset_id INTEGER     REFERENCES content_assets(id) ON DELETE SET NULL,
    updated_by               INTEGER     REFERENCES users(id) ON DELETE SET NULL,
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;

-- Check (expect 1):
-- SELECT count(*) FROM information_schema.tables WHERE table_name = 'blog_settings';
