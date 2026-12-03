-- db/z-feature-status-email-sends.sql — each feature request email reaches each person once (owner, 2026-12-03).
--
-- src/utils/feature-status-email.ts emails a request's submitter and voters when its card moves (Planned, In
-- Progress, On Hold, Released, Declined) and when it is merged into another request. Without a record, a card
-- moved away and back (Released → Open → Released) emailed everyone the same news again. Each send now claims
-- its row first (INSERT … ON CONFLICT DO NOTHING); no row claimed = already told = no email. A send that
-- fails gives its row back, so a later move can still tell them.
--
--   feature_id  feature_requests.id the email was about
--   kind        the status it announced ('planned', 'in_progress', 'on_hold', 'released', 'declined'), or
--               'merged:<id>' for the Merge email (per request it joined)
--   user_id     who it went to
--   sent_at     when the row was claimed (just before the send)
--
-- Platform-global (no organisation_id), read and written only by server code via getDb(), so no RLS.
-- Not declared in db/schema.ts; read raw behind featureEmailSendsReady(). Until this runs, emails still go out,
-- just without the once-each guard. Additive and idempotent: run on BOTH DBs.

BEGIN;

CREATE TABLE IF NOT EXISTS feature_status_email_sends (
    feature_id INTEGER     NOT NULL REFERENCES feature_requests(id) ON DELETE CASCADE,
    kind       TEXT        NOT NULL,
    user_id    INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sent_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (feature_id, kind, user_id)
);

COMMIT;

-- Check (expect 1):
-- SELECT count(*) FROM information_schema.tables WHERE table_name = 'feature_status_email_sends';
