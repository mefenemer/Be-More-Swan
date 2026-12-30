-- db/z-segment-email-flows.sql
-- Email flows for ONE segment or tag (src/utils/newsletter-segment-flow.ts). Requires db/audience-tags.sql,
-- db/newsletter-sequences.sql and db/z-shop-first-order-flow.sql.
--
-- A fourth thing that can start an email flow by itself: somebody JOINING a chosen segment or tag, whenever that
-- happens — at sign-up or months later (a free player who starts paying). Any number may be on at once.
--
--   segment_id       who starts the flow (trigger_event = 'segment'). NULL after the segment is deleted: starts nobody.
--   stop_on_leave    a 'segment' flow stops for somebody who is no longer in that segment (default on).
--   stop_segment_id  ANY flow can also stop for somebody who joins this segment — the free-player emails stop on "Paying".
--   newsletter_sequence_baseline   people who were ALREADY in the segment when the flow was switched on. They are not
--                    started, so switching a flow on never emails a whole existing list unless the owner asks for that.
--                    A row goes when its person leaves the segment, so joining again counts as joining.
--
-- Safe to re-run. Additive: new nullable/defaulted columns, one new table, two checks widened (every existing row still
-- passes). MANUAL — ⚠️ APPLY BEFORE DEPLOYING THE CODE: reads of newsletter_sequences name every column.

ALTER TABLE newsletter_sequences
  ADD COLUMN IF NOT EXISTS segment_id INTEGER REFERENCES audience_segments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS stop_on_leave BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS stop_segment_id INTEGER REFERENCES audience_segments(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'newsletter_sequences_trigger_check'
       AND pg_get_constraintdef(oid) NOT LIKE '%segment%'
  ) THEN
    ALTER TABLE newsletter_sequences DROP CONSTRAINT newsletter_sequences_trigger_check;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'newsletter_sequences_trigger_check') THEN
    ALTER TABLE newsletter_sequences ADD CONSTRAINT newsletter_sequences_trigger_check
      CHECK (trigger_event IN ('subscribed', 'form', 'first_order', 'segment'));
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'newsletter_sequence_enrolments_halt_check'
       AND pg_get_constraintdef(oid) NOT LIKE '%left_segment%'
  ) THEN
    ALTER TABLE newsletter_sequence_enrolments DROP CONSTRAINT newsletter_sequence_enrolments_halt_check;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'newsletter_sequence_enrolments_halt_check') THEN
    ALTER TABLE newsletter_sequence_enrolments ADD CONSTRAINT newsletter_sequence_enrolments_halt_check
      CHECK (halt_reason IS NULL OR halt_reason IN ('unsubscribed','bounced','complained','suppressed','consent_check_failed','no_route','send_failed','sequence_disabled','no_steps','manual','left_segment','joined_stop_segment'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS newsletter_sequence_baseline (
  sequence_id INTEGER NOT NULL REFERENCES newsletter_sequences(id) ON DELETE CASCADE,
  contact_id  INTEGER NOT NULL REFERENCES audience_contacts(id) ON DELETE CASCADE,
  created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
  PRIMARY KEY (sequence_id, contact_id)
);

CREATE INDEX IF NOT EXISTS newsletter_sequences_segment_on_idx
  ON newsletter_sequences (organisation_id) WHERE trigger_event = 'segment' AND is_enabled;
