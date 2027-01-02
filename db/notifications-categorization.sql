-- Dynamic Communications Engine — Intelligent Notification Routing & Categorization (Phase 1).
-- Adds the category model to the notifications table:
--   category       text  — one of the five strict values (CHECK-enforced)        [AC1.1]
--   priority       int   — hidden sort weight derived from category               [AC2.1]
--   is_dismissible bool  — only critical_action is locked (false)                 [AC3.1/3.2]
--   resolved_at    ts    — true "closed" signal, distinct from is_read ("seen")   [AC2.3]
--
-- The canonical type→category map lives in src/utils/notification-actions.ts; this file
-- mirrors it so the DB can (a) backfill existing rows and (b) stamp the columns on INSERT
-- via a trigger, covering all ~50 code insert sites without editing each one.
--
-- APPLY THIS FILE (Neon SQL editor / psql as the owner) — do NOT use `drizzle-kit push`.
-- RLS policies live in raw SQL (db/rls/) and are invisible to Drizzle, so a push can propose
-- DISABLE ROW LEVEL SECURITY / DROP POLICY. These plain ALTERs cannot touch RLS; new columns
-- inherit the table's grants + row policies automatically. Idempotent — safe to re-run.

-- 1. Columns ------------------------------------------------------------------
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS category       text;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS priority       integer;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS is_dismissible boolean;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS resolved_at    timestamp;

-- 2. CHECK constraint: category must be one of the five strict values (or NULL pre-backfill).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notifications_category_check') THEN
    ALTER TABLE notifications ADD CONSTRAINT notifications_category_check
      CHECK (category IS NULL OR category IN
        ('critical_action','suggested_action','state_change','informational','celebratory'));
  END IF;
END $$;

-- 3. type → category mapping (mirror of TYPE_CATEGORY in notification-actions.ts).
CREATE OR REPLACE FUNCTION notification_category_for_type(p_type text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_type
    -- critical_action
    WHEN 'billing_payment_failed' THEN 'critical_action'
    WHEN 'missing_stripe_sub' THEN 'critical_action'
    WHEN 'stripe_cancelled_but_db_active' THEN 'critical_action'
    WHEN 'subscription_paused' THEN 'critical_action'
    WHEN 'assistants_paused_downgrade' THEN 'critical_action'
    WHEN 'trial_expired' THEN 'critical_action'
    WHEN 'tier_mismatch' THEN 'critical_action'
    WHEN 'run_budget_suspended' THEN 'critical_action'
    WHEN 'task_limit_reached' THEN 'critical_action'
    WHEN 'billing_cancelled' THEN 'critical_action'
    WHEN 'security' THEN 'critical_action'
    WHEN 'agent_anomaly' THEN 'critical_action'
    WHEN 'goal_data_disconnected' THEN 'critical_action'  -- SMART Goals AC4.3.3
    -- suggested_action
    WHEN 'onboarding_prompt' THEN 'suggested_action'
    WHEN 'onboarding_incomplete' THEN 'suggested_action'
    WHEN 'hitl_approval_required' THEN 'suggested_action'
    WHEN 'email_needs_you' THEN 'suggested_action'          -- Email Assistant: time-critical email (call site passes category)
    WHEN 'review_red_urgency' THEN 'suggested_action'
    WHEN 'trial_expiring_soon' THEN 'suggested_action'
    WHEN 'task_limit_warning' THEN 'suggested_action'
    WHEN 'workspace_access_request' THEN 'suggested_action'  -- Abuse Prevention US2
    WHEN 'domain_join_request' THEN 'suggested_action'  -- Abuse Prevention US4
    WHEN 'run_cost_warning' THEN 'suggested_action'
    WHEN 'social_oauth_revoked' THEN 'suggested_action'
    WHEN 'instagram_token_refresh_failed' THEN 'suggested_action'
    WHEN 'instagram_rate_limited' THEN 'suggested_action'
    WHEN 'integration_alert' THEN 'suggested_action'
    WHEN 'newsletter_sequence_blocked' THEN 'suggested_action'  -- automated emails queued, no way to send
    WHEN 'post_publish_failed' THEN 'suggested_action'
    WHEN 'post_missed' THEN 'suggested_action'
    WHEN 'post_generation_failed' THEN 'suggested_action'
    WHEN 'content_library_empty' THEN 'suggested_action'  -- Empty-Library Draft Fallback
    WHEN 'library_files_expiring' THEN 'suggested_action'  -- My Content files due to be deleted (2026-11-10)
    WHEN 'risk_assessment_submitted' THEN 'suggested_action'
    WHEN 'billing_renewal_due' THEN 'suggested_action'
    WHEN 'billing_alert' THEN 'suggested_action'
    WHEN 'action_rejected' THEN 'suggested_action'
    WHEN 'action_expired' THEN 'suggested_action'
    -- Added 2026-08-16, closing a drift between this CASE and TYPE_CATEGORY that had reached
    -- thirteen types. Each of these was already suggested_action in notification-actions.ts and
    -- fell to the ELSE here, so the DB stamped 'informational' while the code said otherwise —
    -- and because the client reads the STORED column for styling/sort (notifications.js `catOf`)
    -- while the server counts action items from the CODE map (kindOf), every one of them appeared
    -- in the Action-required count while rendering as a low-priority informational notice.
    WHEN 'x_token_refresh_failed' THEN 'suggested_action'
    WHEN 'linkedin_token_refresh_failed' THEN 'suggested_action'
    WHEN 'facebook_token_refresh_failed' THEN 'suggested_action'
    WHEN 'autopilot_schedule_unreadable' THEN 'suggested_action'
    WHEN 'autopilot_setup_blocked' THEN 'suggested_action'
    WHEN 'blog_content_decay' THEN 'suggested_action'
    WHEN 'assistant_archived' THEN 'suggested_action'  -- Issue #191 — 14-day reinstate window
    WHEN 'strategy_proposal_pending' THEN 'suggested_action'
    WHEN 'campaign_decision_pending' THEN 'suggested_action'
    -- Added 2026-08-17 WITH the code change that emits them, not after it. These are the exact shape
    -- the 2026-08-16 note above describes: a new type that the code maps to suggested_action and this
    -- CASE does not falls to the ELSE, so the row is stamped 'informational' — the insert succeeds,
    -- the CHECK is satisfied, and the notification simply arrives at the bottom of the bell rendered
    -- as a low-priority notice while the server counts it as an action item.
    --
    -- ⚠️ For 'lead_reply_received' that failure is the whole feature: a prospect writing back is the
    -- most time-critical event in the Lead Generator, and mis-stamping it produces precisely the
    -- silence the notification was built to end.
    WHEN 'lead_reply_received' THEN 'suggested_action'   -- a prospect replied to outreach
    WHEN 'site_enquiry_received' THEN 'suggested_action' -- someone sent a message from the website's contact form (call site passes category)
    WHEN 'social_message_received' THEN 'suggested_action' -- someone messaged the Facebook Page / Instagram account (call site passes category)
    WHEN 'social_message_window_closing' THEN 'suggested_action' -- 4 hours left to answer a Facebook / Instagram message (call site passes category)
    WHEN 'site_booking_received' THEN 'suggested_action' -- a booking from the website; state_change when confirmed instantly (call site passes category)
    WHEN 'site_booking_changed' THEN 'state_change'      -- a customer cancelled or moved their booking (call site passes category)
    WHEN 'site_review_received' THEN 'suggested_action'  -- a customer sent a review that waits for approval (call site passes category)
    WHEN 'leads_expiring_soon' THEN 'suggested_action'   -- leads about to leave the Outreach queue
    WHEN 'lead_send_skipped' THEN 'suggested_action'     -- one waiting outreach email was not sent; back in To approve (call site passes category)
    WHEN 'lead_send_job_paused' THEN 'suggested_action'  -- background Approve & send paused: reconnect the inbox etc. (call site passes category)
    WHEN 'watch_list_news' THEN 'suggested_action'       -- Watch list: Companies House news on a watched company
    -- state_change
    WHEN 'goal_autonomous_adjustment' THEN 'state_change'  -- SMART Goals AC3.3.3
    WHEN 'billing_renewed' THEN 'state_change'
    WHEN 'billing_payment_received' THEN 'state_change'
    WHEN 'payment_confirmation' THEN 'state_change'
    WHEN 'plan_upgraded' THEN 'state_change'
    WHEN 'downgrade_scheduled' THEN 'state_change'
    WHEN 'downgrade_cancelled' THEN 'state_change'
    WHEN 'instagram_connected' THEN 'state_change'
    WHEN 'linkedin_connected' THEN 'state_change'
    WHEN 'x_connected' THEN 'state_change'
    WHEN 'post_published' THEN 'state_change'
    WHEN 'post_revised' THEN 'state_change'
    WHEN 'post_draft_ready' THEN 'state_change'
    WHEN 'blog_draft_ready' THEN 'state_change'  -- Blog Autopilot's long-form equivalent
    -- Added WITH the code change that emits them, per the 2026-08-17 note above. ⚠️ Both call sites
    -- ALSO pass an explicit `category` to createNotification, so these two are correct even on a
    -- database this file has not been re-run against — this CASE is the belt to that braces, and
    -- what keeps a fresh apply and the backfill consistent with src/utils/notification-actions.ts.
    WHEN 'newsletter_issue_ready' THEN 'state_change'  -- an issue is drafted and waiting for approval
    WHEN 'newsletter_issue_sent' THEN 'state_change'   -- an approved issue finished sending
    WHEN 'assistant_reinstated' THEN 'state_change'  -- Issue #191 follow-up — reinstate took effect
    WHEN 'post_generation_queued' THEN 'state_change'
    WHEN 'provisioning_complete' THEN 'state_change'
    WHEN 'profile_sync_complete' THEN 'state_change'
    WHEN 'draft_horizon_expanded' THEN 'state_change'
    WHEN 'draft_horizon_shrunk' THEN 'state_change'
    WHEN 'org_invite_accepted' THEN 'state_change'
    WHEN 'org_joined' THEN 'state_change'
    WHEN 'risk_assessment_decision' THEN 'state_change'
    WHEN 'risk_reclassification' THEN 'state_change'
    WHEN 'account_update' THEN 'state_change'
    WHEN 'assistant_task' THEN 'state_change'
    WHEN 'assistant_ready' THEN 'state_change'
    WHEN 'assistant_kickoff_complete' THEN 'state_change'  -- Issue #115 — Kick Off Meeting confirmed
    WHEN 'feature_status_change' THEN 'state_change'  -- Feature Requests US06 — a backed request moved status
    WHEN 'search_signals_published' THEN 'state_change'  -- a saved search finished with companies to review
    WHEN 'review_link_response' THEN 'state_change'      -- a guest responded to a review link (call site also passes category)
    WHEN 'site_audit_ready' THEN 'state_change'          -- a Mystery Shopper check finished (call site also passes category)
    WHEN 'site_audit_competitor_change' THEN 'state_change'  -- a competitor changed its page (call site passes category)
    WHEN 'site_audit_goal_met' THEN 'state_change'       -- the website reached its target score (call site passes category)
    WHEN 'site_draft_ready' THEN 'state_change'          -- a Website Assistant draft is ready (call site passes category)
    WHEN 'mentor_research_ready' THEN 'state_change'     -- Business Mentor research ready (call site passes category)
    WHEN 'mentor_draft_ready' THEN 'state_change'        -- Business Mentor strategy draft ready (call site passes category)
    WHEN 'mentor_weekly_review' THEN 'state_change'      -- Business Mentor weekly review written (call site passes category)
    WHEN 'mentor_morning_summary' THEN 'state_change'    -- Business Mentor morning summary (call site passes category)
    WHEN 'email_morning_digest' THEN 'state_change'      -- Email Assistant morning note (call site passes category)
    WHEN 'site_order_received' THEN 'state_change'       -- someone paid on the website (call site passes category)
    WHEN 'client_invoice_paid' THEN 'state_change'       -- a client paid an invoice by card (call site passes category)
    WHEN 'client_project_answer' THEN 'state_change'     -- a client approved something (call site passes category)
    WHEN 'client_change_requested' THEN 'suggested_action' -- a client asked for a change (call site passes category)
    WHEN 'client_quote_answer' THEN 'state_change'       -- a quote was accepted or declined (call site passes category)
    WHEN 'client_quote_change' THEN 'suggested_action'   -- a change to a quote was asked for (call site passes category)
    WHEN 'site_payments_ready' THEN 'state_change'       -- Stripe connected and able to take payments (call site passes category)
    -- celebratory
    WHEN 'setup_complete' THEN 'celebratory'
    WHEN 'milestone_unlock' THEN 'celebratory'
    WHEN 'referral_reward' THEN 'celebratory'
    WHEN 'feature_released' THEN 'celebratory'  -- Feature Requests US06 — a backed request shipped
    WHEN 'roi_milestone' THEN 'celebratory'  -- Issue #84 — ROI/break-even milestone (replaces persistent banner)
    -- informational (explicit + default)
    ELSE 'informational'
  END;
$$;

-- 4. category → priority (AC2.1) and → is_dismissible (AC3.2).
CREATE OR REPLACE FUNCTION notification_priority_for_category(p_category text)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_category
    WHEN 'critical_action' THEN 1
    WHEN 'suggested_action' THEN 2
    WHEN 'state_change' THEN 3
    WHEN 'celebratory' THEN 3
    ELSE 4
  END;
$$;

-- 5. BEFORE INSERT trigger: stamp category/priority/is_dismissible from type when not
--    explicitly provided. Covers every insert site automatically.
CREATE OR REPLACE FUNCTION notifications_stamp_category()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.category IS NULL THEN
    NEW.category := notification_category_for_type(NEW.type);
  END IF;
  IF NEW.priority IS NULL THEN
    NEW.priority := notification_priority_for_category(NEW.category);
  END IF;
  IF NEW.is_dismissible IS NULL THEN
    NEW.is_dismissible := (NEW.category <> 'critical_action');
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_notifications_stamp_category ON notifications;
CREATE TRIGGER trg_notifications_stamp_category
  BEFORE INSERT ON notifications
  FOR EACH ROW EXECUTE FUNCTION notifications_stamp_category();

-- 6. Backfill existing rows (only those not yet categorized).
UPDATE notifications
SET category       = notification_category_for_type(type),
    priority       = notification_priority_for_category(notification_category_for_type(type)),
    is_dismissible = (notification_category_for_type(type) <> 'critical_action')
WHERE category IS NULL;

-- 7. Re-stamp rows whose type was added to notification_category_for_type() after the initial
--    backfill (e.g. Feature Requests' feature_status_change/feature_released, previously
--    absent from the CASE and so mis-stamped 'informational'). Safe to re-run: recomputes
--    from type and only touches rows where that recomputed value actually differs.
UPDATE notifications
SET category       = notification_category_for_type(type),
    priority       = notification_priority_for_category(notification_category_for_type(type)),
    is_dismissible = (notification_category_for_type(type) <> 'critical_action')
WHERE type IN (
    'workspace_access_request', 'domain_join_request', 'content_library_empty',
    'assistant_kickoff_complete', 'feature_status_change', 'feature_released',
    -- Added 2026-08-16. Every row of these types ever written was stamped 'informational',
    -- because each was absent from the CASE above. The nine suggested_action ones are the
    -- consequential half: they were being counted as action items by the server while rendering
    -- and sorting as informational in the client.
    'search_signals_published',
    'x_token_refresh_failed', 'linkedin_token_refresh_failed', 'facebook_token_refresh_failed',
    'autopilot_schedule_unreadable', 'autopilot_setup_blocked', 'blog_content_decay',
    'assistant_archived', 'strategy_proposal_pending', 'campaign_decision_pending',
    'blog_draft_ready', 'assistant_reinstated'
  )
  AND category IS DISTINCT FROM notification_category_for_type(type);
