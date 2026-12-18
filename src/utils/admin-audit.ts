/**
 * src/utils/admin-audit.ts
 *
 * US-ADM-5.1.1: Append-Only Admin Action Audit Log
 *
 * Utility for inserting rows into admin_audit_log.
 * This is the ONLY way admin audit rows should be written — never update or delete.
 */

import { getDb } from '../../db/client';
import { adminAuditLog } from '../../db/schema';
import { pseudonymiseIp } from './ip-pseudonymise';
import { runWithEnvironment } from './env-context';

export type AdminAction =
    | 'impersonate_start'
    | 'impersonate_end'
    | 'password_reset'
    | 'account_lock'
    | 'account_unlock'
    | 'email_change'
    | 'tier_change'
    | 'comp_credit'
    | 'refund_issued'
    | 'kill_switch_toggle'
    | 'gamification_config_update'
    | 'feature_flag_toggle'
    | 'gdpr_erasure'
    | 'admin_role_change'
    | 'dunning_override'
    | 'trial_extension'
    | 'account_delete'
    | 'sar_export'
    | 'security_incident_detected'
    | 'emergency_token_revocation'
    | 'regulator_notification_submitted'
    | 'assistant_state_change'
    | 'assistant_showcase_update'
    | 'assistant_model_change'
    | 'record_delete'
    | 'retry_failed_post'
    | 'sandbox_purge'
    | 'sandbox_seed'
    | 'email_template_edit'
    | 'email_template_restore'
    | 'notification_template_edit'
    | 'notification_template_restore'
    | 'notification_sent'
    // Growth → Broadcast: a test copy to the admin, the send started, and the worker's final counts.
    | 'broadcast_test'
    | 'task_cost_draft_saved'
    | 'task_cost_draft_discarded'
    | 'task_cost_test'
    | 'task_cost_announced'
    | 'task_cost_resent'
    | 'task_cost_cancelled'
    | 'task_cost_set_unused'
    | 'broadcast_started'
    | 'broadcast_finished'
    | 'session_timeout_config_update'
    // Admin ▸ Inbox: a support request moved between the helpdesk and the fix pipeline (support-inbox.ts).
    | 'support_request_reroute'
    | 'inbox_dismiss'
    | 'inbox_undismiss'
    // The Swan Index: an editorial decision published under a customer's byline on our masthead.
    // Auditable for the same reason a tier change is — the author can ask why, and "an editor
    // rejected it" is only an answer if we can say which editor, when, and on what note.
    | 'swan_index_curation'
    | 'swan_index_profile_change'
    // Music library: withdrawing a track (often one a customer shared with the community) or
    // correcting how it is listed. Same reasoning as the Index — "who took it down, and why".
    | 'music_library_curation'
    // AI Visibility: editing the question list, opening or deleting a run, starting an API fetch.
    // Per-cell answers are not logged — they are the admin's own notes, not a change to anything.
    | 'ai_visibility_change'
    | 'trigger_poll_run'
    // Admin ▸ Search trends (admin-search-trends.ts): "Run now", and "Fetch again" on one term.
    | 'search_trends_run'
    | 'search_trends_retry'
    // Deleting a track outright (bulk, from the admin list). Records whether its file was removed
    // or kept because a workspace's post still plays it.
    | 'music_library_delete'
    // Admin ▸ Site Styles: "Set as the Be More Swan standard" restyles every page for everyone.
    | 'site_theme_publish'
    // The weekly "What's new" email: approving it emails every customer, so who pressed the button
    // (and what the copy said at that moment) must be answerable afterwards.
    | 'product_update_edit'
    | 'product_update_approve'
    | 'product_update_discard'
    // Coupons (Admin → Money → Coupons): each one changes what customers pay, in Stripe.
    | 'coupon_create'
    | 'coupon_update'
    | 'coupon_delete'
    // Free workspaces (Admin → Workspaces → Create a free workspace): a 100%-off code + an email.
    | 'free_workspace_invite'
    | 'free_workspace_resend'
    | 'free_workspace_cancel'
    // End of beta (Admin → Customers → Beta testers): emails customers and decides when they pause.
    | 'beta_ending_update'
    | 'beta_notice_sent'
    | 'beta_reminder_sent'
    // Reviews of Be More Swan (admin-platform-reviews.ts, admin-beta.ts review_request)
    | 'platform_review_requested'
    | 'platform_review_published'
    | 'platform_review_hidden'
    | 'platform_review_pending'
    | 'review_destinations_update'
    // Hosted sites (Admin → Customers → Hosted sites): taking a customer's public website offline, or
    // putting it back, and closing the reports that led there — "who took it down, and why".
    | 'hosted_site_moderation'
    // Affiliate partners (Admin → Money → Partners): commission rates and who may earn cash —
    // money owed to people outside the company, so every change needs a name against it.
    | 'partner_rates_change'
    | 'partner_settings_update'
    | 'partner_decision'
    | 'partner_create'
    | 'partner_ledger_change'     // a commission cancelled, or a bonus added
    | 'partner_payout'            // a payout run created / exported (decrypts bank details) / paid / cancelled
    | 'partner_code_change'       // a partner's memorable partner code turned on, changed or off
    // Plan moves (Admin → Customers → Plan moves): changes what many customers pay, in Stripe.
    | 'plan_move_run'
    | 'plan_move_cancel';

export interface AdminAuditParams {
    adminId: number;
    action: AdminAction;
    targetType?: string;
    targetId?: string | number;
    previousState?: Record<string, unknown>;
    newState?: Record<string, unknown>;
    ipAddress?: string;
    userAgent?: string;
    reason?: string;
    metadata?: Record<string, unknown>;
}

/**
 * Write one row to admin_audit_log.
 * Non-blocking — errors are logged but never thrown to the caller.
 */
export async function insertAdminAuditLog(params: AdminAuditParams): Promise<void> {
    try {
        // Admin audit is a compliance record of what the admin DID — it must always
        // land in the live database, even when the admin was operating in sandbox
        // mode (env-context.ts). Force the live connection regardless of the active
        // request environment.
        const db = await runWithEnvironment('live', async () => getDb());
        await db.insert(adminAuditLog).values({
            adminId:       params.adminId,
            action:        params.action,
            targetType:    params.targetType ?? null,
            targetId:      params.targetId != null ? String(params.targetId) : null,
            previousState: params.previousState ?? null,
            newState:      params.newState ?? null,
            ipAddress:     pseudonymiseIp(params.ipAddress) ?? null,
            userAgent:     params.userAgent ?? null,
            reason:        params.reason ?? null,
            metadata:      params.metadata ?? null,
        });
    } catch (err) {
        console.error('[admin-audit] Failed to write audit log row:', err);
        // Never re-throw — audit failure must not block the primary action
    }
}

/**
 * Extract IP address from Netlify event headers.
 */
export function getAdminIp(headers: Record<string, string | undefined>): string | undefined {
    return headers['x-forwarded-for']?.split(',')[0]?.trim()
        || headers['x-real-ip']
        || undefined;
}
