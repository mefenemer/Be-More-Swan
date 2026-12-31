// Admin → Workspaces → one workspace: everything an admin needs to understand it on one page.
// Read by admin-api?resource=workspace-detail&id=N (view_workspaces). Read-only: no writes here.
//
// Every section is its own small query run in parallel. Nothing secret leaves this file: no vault
// keys, tokens, scopes or the Stripe card fingerprint (only the yes/no billing-review flag).
import { sql, type SQL } from 'drizzle-orm';
import { siteAddresses } from './site-hosting';
import { getPeriodStart } from './atomic-cap-check';
import { WORK_KIND_LABELS, type WorkKind } from '../config/task-weights';
import { AWAITING_REVIEW_STATUSES, BOOKED_STATUSES, NEEDS_ATTENTION_STATUSES } from '../config/post-status';
import { serviceAutoRefreshes } from './workspace-integrations';
import type { SubscriptionTerms } from './admin-workspace-stripe';

/** Social accounts whose ~2h tokens refresh-social-tokens renews every 30 minutes. LinkedIn is not here:
 * it renews only when LinkedIn issued a refresh token, so its 60-day date can still need a reconnect. */
const SOCIAL_AUTO_REFRESH = new Set(['x']);

export type ExpiryState = 'not_active' | 'auto_renews' | 'no_expiry' | 'expired' | 'expiring' | 'ok';
/** Days before a token expiry the page warns. Meta/LinkedIn refresh at 14 days, so ≤7 means the refresh is not working. */
export const EXPIRY_WARN_DAYS = 7;

/**
 * What an admin should read from a connection's token expiry. A raw access-token date misled:
 * Google tokens last an hour (always "today"), and Asana/Jira showed a past date while active
 * because they renew on next use. Only a date someone must act on is worth showing.
 */
export function expiryState(c: { service: string; active: boolean; expiresAt: string | null; autoRenews: boolean }, now: Date = new Date()): ExpiryState {
    if (!c.active) return 'not_active';
    if (c.autoRenews) return 'auto_renews';
    if (!c.expiresAt) return 'no_expiry';
    const ms = new Date(c.expiresAt).getTime() - now.getTime();
    if (ms < 0) return 'expired';
    return ms <= EXPIRY_WARN_DAYS * 86_400_000 ? 'expiring' : 'ok';
}

// Post counts use the same status families as the customer's Review page (src/config/post-status.ts).
const inList = (list: readonly string[]) => sql.join(list.map((v) => sql`${v}`), sql`, `);

type Row = Record<string, unknown>;
type Exec = (q: SQL) => Promise<Iterable<Row>>;

const iso = (v: unknown): string | null => {
    if (v == null) return null;
    const d = v instanceof Date ? v : new Date(String(v));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const num = (v: unknown): number => (v == null || v === '' ? 0 : Number(v)) || 0;
const str = (v: unknown): string | null => (v == null ? null : String(v));

/** Shortened for the page: the admin opens the ticket / report itself for the whole text. */
export function snippet(text: unknown, max = 140): string {
    const s = String(text ?? '').replace(/\s+/g, ' ').trim();
    return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Stripe dashboard link for a customer, in the mode the id belongs to (test ids exist on staging). */
export function stripeCustomerUrl(customerId: string | null, liveMode: boolean): string | null {
    if (!customerId || !/^cus_[A-Za-z0-9]+$/.test(customerId)) return null;
    return `https://dashboard.stripe.com/${liveMode ? '' : 'test/'}customers/${customerId}`;
}

/** Social handles are stored as { platform: handle-or-url }. Anything else is dropped. */
export function cleanHandles(v: unknown): Record<string, string> {
    let obj = v;
    if (typeof obj === 'string') { try { obj = JSON.parse(obj); } catch { return {}; } }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(obj as Record<string, unknown>)) {
        if (typeof val === 'string' && val.trim()) out[k] = val.trim();
    }
    return out;
}

export async function loadWorkspaceDetail(
    exec: Exec,
    orgId: number,
    opts: { stripeLive: boolean; subscriptionTerms?: (subscriptionId: string) => Promise<SubscriptionTerms | null>; now?: Date },
) {
    const now = opts.now ?? new Date();
    const rows = async (q: SQL) => [...(await exec(q))];
    const periodIso = getPeriodStart().toISOString();
    const [orgRows] = await Promise.all([rows(sql`
        SELECT id, name, slug, website_url, industry, business_description, business_domain, allow_domain_join,
               social_handles, created_at, onboarding_completed, compliance_accepted_at, data_training_opt_in,
               ai_disclosure_footer_enabled, ai_video_label_enabled, beta_access, billing_review_required,
               bonus_assistants, bonus_referral_tokens
        FROM organisations WHERE id = ${orgId}`)]);
    const o = orgRows[0];
    if (!o) return null;

    const [members, plans, payments, assistants, connections, socials, posts, sites, storage, tasks, aiCost, tickets, issues, features] = await Promise.all([
        rows(sql`
            SELECT uo.user_id, uo.role, uo.joined_at, u.first_name, u.last_name, u.email, u.status,
                   (SELECT MAX(le.created_at) FROM login_events le WHERE le.user_id = uo.user_id) AS last_sign_in_at
            FROM user_organisations uo JOIN users u ON u.id = uo.user_id
            WHERE uo.organisation_id = ${orgId}
            ORDER BY (uo.role = 'owner') DESC, (uo.role = 'invited') ASC, uo.joined_at ASC`),
        rows(sql`
            SELECT id, plan_name, plan_type, status, started_at, expires_at, grace_period_ends_at, cancelled_at,
                   stripe_customer_id, stripe_subscription_id, created_at
            FROM plans WHERE organisation_id = ${orgId}
            ORDER BY (status IN ('active', 'past_due', 'cancelling', 'downgrading')) DESC, created_at DESC
            LIMIT 10`),
        rows(sql`
            SELECT id, amount, currency, status, description, created_at
            FROM payments WHERE organisation_id = ${orgId}
            ORDER BY created_at DESC LIMIT 10`),
        rows(sql`
            SELECT id, name, ai_assistant_job_role, is_active, archived_at, lifecycle_status, created_at
            FROM ai_assistants WHERE organisation_id = ${orgId}
            ORDER BY (archived_at IS NULL) DESC, created_at ASC`),
        rows(sql`
            SELECT provider, external_account_name, status, expires_at, updated_at
            FROM workspace_integrations WHERE organisation_id = ${orgId}
            ORDER BY provider`),
        // Social accounts (LinkedIn, X, Facebook, Instagram, Threads, YouTube …) live in system_connections,
        // one row per assistant. Never vault_ref_key, scopes or metadata.
        rows(sql`
            SELECT sc.service_name, sc.external_user_id, sc.status, sc.is_active, sc.token_expires_at, sc.updated_at,
                   a.name AS assistant_name
            FROM system_connections sc
            LEFT JOIN ai_assistants a ON a.id = sc.assistant_id
            WHERE sc.organisation_id = ${orgId}
            ORDER BY sc.is_active DESC, sc.service_name, a.name`),
        rows(sql`
            SELECT
                COUNT(*) FILTER (WHERE status = 'published' AND published_at >= now() - interval '30 days')::int AS published_30d,
                COUNT(*) FILTER (WHERE status IN (${inList(BOOKED_STATUSES)}))::int AS scheduled,
                COUNT(*) FILTER (WHERE status IN (${inList(AWAITING_REVIEW_STATUSES)}))::int AS waiting_approval,
                COUNT(*) FILTER (WHERE status IN (${inList(NEEDS_ATTENTION_STATUSES)}))::int AS needs_attention
            FROM scheduled_posts WHERE organisation_id = ${orgId}`),
        rows(sql`
            SELECT s.id, s.slug, s.status, s.published_at, d.domain, d.status AS domain_status
            FROM sites s
            LEFT JOIN LATERAL (
                SELECT sd.domain, sd.status FROM site_domains sd
                WHERE sd.site_id = s.id ORDER BY sd.created_at DESC LIMIT 1
            ) d ON TRUE
            WHERE s.organisation_id = ${orgId}
            ORDER BY s.published_at DESC NULLS LAST, s.id DESC`),
        rows(sql`SELECT used_bytes FROM storage_usage WHERE organisation_id = ${orgId}`),
        // Tasks spent this allowance period, counted as the customer's usage page does (get-usage-summary.ts).
        rows(sql`
            SELECT kind, SUM(units)::int AS units FROM task_ledger
            WHERE organisation_id = ${orgId} AND period_start = ${periodIso} AND source = 'work'
            GROUP BY kind HAVING SUM(units) <> 0 ORDER BY units DESC`),
        rows(sql`
            SELECT COALESCE(SUM(cost_usd), 0) AS cost_usd, COUNT(*)::int AS calls
            FROM ai_usage_log WHERE workspace_id = ${orgId} AND created_at >= now() - interval '30 days'`),
        rows(sql`
            SELECT id, subject, status, priority, created_at
            FROM support_tickets WHERE organisation_id = ${orgId}
            ORDER BY (status IN ('resolved', 'closed')) ASC, created_at DESC LIMIT 10`),
        rows(sql`
            SELECT id, description, status, created_at
            FROM issue_reports WHERE organisation_id = ${orgId}
            ORDER BY created_at DESC LIMIT 10`),
        rows(sql`
            SELECT id, title, status, item_type, created_at
            FROM feature_requests WHERE organisation_id = ${orgId}
            ORDER BY created_at DESC LIMIT 10`),
    ]);

    const p = posts[0] || {};
    const currentPlan = plans[0];
    // Renewal date and what is actually billed live in Stripe, not in plans.
    const subId = str(currentPlan?.stripe_subscription_id);
    const terms = subId && opts.subscriptionTerms ? await opts.subscriptionTerms(subId) : null;
    return {
        workspace: {
            id: num(o.id), name: String(o.name ?? ''), slug: str(o.slug), websiteUrl: str(o.website_url),
            industry: str(o.industry), businessDescription: snippet(o.business_description, 400) || null,
            businessDomain: str(o.business_domain), allowDomainJoin: o.allow_domain_join === true,
            socialHandles: cleanHandles(o.social_handles), createdAt: iso(o.created_at),
            bonusAssistants: num(o.bonus_assistants), bonusReferralTokens: num(o.bonus_referral_tokens),
        },
        compliance: {
            onboardingCompleted: o.onboarding_completed === true,
            complianceAcceptedAt: iso(o.compliance_accepted_at),
            dataTrainingOptIn: o.data_training_opt_in === true,
            aiDisclosureFooterEnabled: o.ai_disclosure_footer_enabled === true,
            aiVideoLabelEnabled: o.ai_video_label_enabled === true,
            betaAccess: o.beta_access === true,
            billingReviewRequired: o.billing_review_required === true,
        },
        members: members.filter((m) => m.role !== 'invited').map(memberOut),
        invites: members.filter((m) => m.role === 'invited').map(memberOut),
        plan: currentPlan ? {
            name: str(currentPlan.plan_name), type: str(currentPlan.plan_type), status: str(currentPlan.status),
            startedAt: iso(currentPlan.started_at), expiresAt: iso(currentPlan.expires_at),
            gracePeriodEndsAt: iso(currentPlan.grace_period_ends_at), cancelledAt: iso(currentPlan.cancelled_at),
            stripeCustomerId: str(currentPlan.stripe_customer_id),
            stripeCustomerUrl: stripeCustomerUrl(str(currentPlan.stripe_customer_id), opts.stripeLive),
            hasSubscription: !!currentPlan.stripe_subscription_id,
            // null when there is no subscription, or Stripe did not answer (stripeChecked false).
            stripeChecked: !!terms,
            stripeStatus: terms?.status ?? null,
            renewsAt: terms?.renewsAt ?? null,
            endsAt: terms?.endsAt ?? null,
            billedMonthly: terms ? terms.billed.monthly : null,
            billingCurrency: terms?.billed.currency ?? null,
            billingInterval: terms?.billed.interval ?? null,
            billingDiscount: terms?.billed.discount ?? null,
            trialEndsAt: terms?.trialEndsAt ?? null,
        } : null,
        planHistory: plans.map((r) => ({
            name: str(r.plan_name), type: str(r.plan_type), status: str(r.status),
            startedAt: iso(r.started_at), cancelledAt: iso(r.cancelled_at),
        })),
        payments: payments.map((r) => ({
            id: num(r.id), amount: num(r.amount), currency: String(r.currency || 'GBP'), status: str(r.status),
            description: snippet(r.description, 100) || null, createdAt: iso(r.created_at),
        })),
        assistants: assistants.map((r) => ({
            id: num(r.id), name: String(r.name ?? ''), jobRole: str(r.ai_assistant_job_role),
            active: r.is_active === true && r.archived_at == null, archivedAt: iso(r.archived_at),
            lifecycleStatus: str(r.lifecycle_status), createdAt: iso(r.created_at),
        })),
        connections: connections.map((r) => {
            const provider = String(r.provider ?? '');
            const autoRenews = serviceAutoRefreshes(provider);
            const expiresAt = iso(r.expires_at);
            return {
                provider, accountName: str(r.external_account_name), status: str(r.status),
                expiresAt, updatedAt: iso(r.updated_at), autoRenews,
                expiryState: expiryState({ service: provider, active: r.status === 'active', expiresAt, autoRenews }, now),
            };
        }),
        socialAccounts: socials.map((r) => {
            const service = String(r.service_name ?? '');
            const status = r.is_active === false && r.status === 'active' ? 'disconnected' : str(r.status);
            const autoRenews = SOCIAL_AUTO_REFRESH.has(service);
            const tokenExpiresAt = iso(r.token_expires_at);
            return {
                service, externalUserId: str(r.external_user_id), assistantName: str(r.assistant_name), status,
                tokenExpiresAt, updatedAt: iso(r.updated_at), autoRenews,
                expiryState: expiryState({ service, active: status === 'active', expiresAt: tokenExpiresAt, autoRenews }, now),
            };
        }),
        posts: {
            published30d: num(p.published_30d), scheduled: num(p.scheduled),
            waitingApproval: num(p.waiting_approval), needsAttention: num(p.needs_attention),
        },
        sites: sites.map((r) => {
            const a = siteAddresses(str(r.slug), r.domain ? { domain: String(r.domain), status: String(r.domain_status) } : null);
            return { id: num(r.id), status: str(r.status), publishedAt: iso(r.published_at), url: a.url, hostedUrl: a.hostedUrl, ownDomain: a.ownDomain };
        }),
        usage: {
            storageBytes: num(storage[0]?.used_bytes),
            taskPeriodStart: periodIso,
            tasksUsed: tasks.reduce((n, r) => n + num(r.units), 0),
            tasksByKind: tasks.slice(0, 8).map((r) => ({ kind: String(r.kind ?? ''), label: WORK_KIND_LABELS[r.kind as WorkKind] ?? String(r.kind ?? ''), units: num(r.units) })),
            aiCostUsd30d: Math.round(num(aiCost[0]?.cost_usd) * 100) / 100,
            aiCalls30d: num(aiCost[0]?.calls),
        },
        support: {
            tickets: tickets.map((r) => ({ id: num(r.id), subject: snippet(r.subject, 100), status: str(r.status), priority: str(r.priority), createdAt: iso(r.created_at) })),
            issues: issues.map((r) => ({ id: num(r.id), description: snippet(r.description), status: str(r.status), createdAt: iso(r.created_at) })),
            features: features.map((r) => ({ id: num(r.id), title: snippet(r.title, 100), status: str(r.status), type: str(r.item_type), createdAt: iso(r.created_at) })),
        },
    };
}

function memberOut(m: Row) {
    const name = `${(m.first_name as string | null) ?? ''} ${(m.last_name as string | null) ?? ''}`.trim() || null;
    return {
        userId: num(m.user_id), name, email: str(m.email), role: str(m.role), status: str(m.status),
        joinedAt: iso(m.joined_at), lastSignInAt: iso(m.last_sign_in_at),
    };
}

export type WorkspaceDetail = NonNullable<Awaited<ReturnType<typeof loadWorkspaceDetail>>>;
