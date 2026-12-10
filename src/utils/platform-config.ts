/**
 * src/utils/platform-config.ts
 *
 * US-ADM-3.2.1: Platform Kill Switches & Emergency Controls
 *
 * getPlatformConfig() — fetches platform_config from DB with a 30-second
 * in-process cache so AI calls add zero per-request DB latency.
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { platformConfig } from '../../db/schema';

// ── Kill switch / config keys used across the platform ────────────────────────
export const CONFIG_KEYS = {
    GLOBAL_AI_DISABLED:     'global_ai_disabled',         // boolean — kills all AI calls
    DISABLED_MODELS:        'disabled_models',             // string[] — per-model kill list
    MAINTENANCE_MODE:       'maintenance_mode',            // boolean
    MAINTENANCE_MESSAGE:    'maintenance_message',         // string — shown to users
    NEW_REGISTRATION_LOCK:  'new_registration_lock',       // boolean — blocks new sign-ups
    // string — public key (aud_…) of the Email Marketing sign-up form that /waitlist renders while
    // registration is locked. A form in Be More Swan's OWN workspace, so the waitlist runs through
    // the same form → contact → email campaign path a customer's does, end to end.
    WAITLIST_FORM_KEY:      'waitlist_form_key',
    // string — public key of the SEPARATE "become a beta tester" form that /beta renders. Kept apart
    // from the waitlist so testers (who get access) and waiters (who get told later) never mix.
    BETA_FORM_KEY:          'beta_form_key',
    // Per-workspace rate limit overrides are stored as a JSON map under this key:
    //   { [workspaceId: string]: { limit: number, expiresAt?: string } }
    WORKSPACE_RATE_LIMITS:  'workspace_rate_limits',
    // Per-workspace suspension: { [workspaceId: string]: { reason: string, suspendedAt: string } }
    SUSPENDED_WORKSPACES:   'suspended_workspaces',
    // ── Gamification & Engagement (admin-editable; AC4.1.1 / AC4.2.3) ──
    GAMIFICATION_TIME_MULTIPLIERS: 'gamification.time_multipliers', // { leads_generated, content_drafted, tasks_completed } minutes
    GAMIFICATION_MILESTONES:       'gamification.milestones',       // { leads_for_token, hours_for_beta }
    GAMIFICATION_REWARDS_PAUSED:   'gamification.rewards_paused',   // boolean — emergency stop
    // ── AI-regulatory compliance overrides (AC4.1; defaults in src/config/compliance.ts) ──
    COMPLIANCE_EU_EXTRA_COUNTRIES:  'compliance.eu_extra_countries',    // string[] — extra ISO codes added to the EU jurisdiction set
    COMPLIANCE_SYSTEMIC_RISK_FLOPS: 'compliance.systemic_risk_flops',   // number — GPAI systemic-risk compute trigger (FLOPs)
    // ── Session inactivity timeout (issue #127; admin-editable in Admin Portal) ──
    SESSION_INACTIVITY_TIMEOUT_MINUTES: 'session.inactivity_timeout_minutes', // number — idle minutes before the "stay signed in" countdown appears
    SESSION_COUNTDOWN_MINUTES:          'session.countdown_minutes',          // number — minutes the countdown gives the user before auto-logout
    // ── Strategy Agent (Phase 5a §7) ──
    // The last weekly run's outcome: { at, clusters, proposed, skipped, expired, notified,
    // skipReasons[], truncated }. Written by the background worker, read by the Strategy tab's
    // empty state — which is the DEFAULT state for months, so "is this thing even running?" has to
    // be answerable without the function logs. It is also the only place that answer survives now
    // that the run is a background function and its HTTP response is just an ack.
    STRATEGY_AGENT_LAST_RUN: 'strategy_agent.last_run',
    // ── Goals that correct themselves (autonomous-goal-optimizer) ──
    // The last nightly run: { at, scanned, adjusted, failed, pages, truncated, resumeAfterId, durationMs }.
    // Written by the background worker. ⚠️ `resumeAfterId` is READ BACK: a run that hit its time
    // budget starts the next night after that assistant id (and wraps round), so nobody is starved.
    GOAL_OPTIMIZER_LAST_RUN: 'goal_optimizer.last_run',
    // The run lock: { runId, releasedAt? }. Taken atomically at the start of a run, released at the end,
    // stale after 16 minutes. Keeps a retried / re-dispatched / manual run from overlapping the nightly
    // one and overwriting its resume point. Not a setting — never edit it by hand.
    GOAL_OPTIMIZER_LOCK: 'goal_optimizer.lock',
    // ── Paid-campaign optimiser (Phase C) ──
    // The sweep's own heartbeat marker: { at, examined, pausedTotal, haltedTotal }. Written by
    // optimise-paid-campaigns, read by check-optimiser-health and by campaigns.ts `list`.
    // ⚠️ This is the ONLY evidence that ad spend is being supervised. A dead sweep is invisible
    // by nature — nothing happens — so this row is what turns its silence into something a human
    // can be told about.
    PAID_OPTIMISER_LAST_RUN:   'paid_optimiser.last_run',
    // When we last emailed a human about the sweep being unhealthy, so an ongoing incident does
    // not send an alert on every scheduled run.
    PAID_OPTIMISER_LAST_ALERT: 'paid_optimiser.last_alert',
    // ── Meta app block ──
    // When Meta last refused the whole app ({ at, platform }). Written by both Meta publishers the
    // moment they see "API access blocked.", cleared by the next successful publish.
    // ⚠️ This is the ONLY evidence a Meta outage is in force. The publishers deliberately HOLD
    // posts and stay silent per-post during one — which is right, but it means the outage itself
    // has no other voice. Without this row a block is indistinguishable from a quiet week.
    META_APP_BLOCK_SINCE:      'meta.app_block_since',
    // When we last emailed a human about it, so an ongoing block does not alert every ten minutes.
    META_APP_BLOCK_LAST_ALERT: 'meta.app_block_last_alert',
    // ── Content generation health ──
    // When we last emailed a human about drafting failing across the platform, so an ongoing
    // incident does not alert on every scheduled run.
    // ⚠️ This exists because nothing watched content generation at all. Between 2026-09-17 and
    // 09-28 every AI draft on prod failed — 1,829 jobs across all five organisations — and the only
    // signal was each workspace owner's own notification feed. Eleven days, four customers, no
    // alert. A failure that is only ever reported to the person it happened to is not reported.
    CONTENT_GEN_LAST_ALERT:    'content_generation.last_alert',
    // ── Provider balances ──
    // Per provider, when we last emailed about it and at what severity: { fal?: { at, severity },
    // anthropic?: { at, severity } }. Written by check-provider-balances. Lets an escalation
    // (low → down) alert at once while an unchanged incident waits out its cooldown.
    PROVIDER_BALANCE_LAST_ALERT: 'provider_balance.last_alert',
    // ── Monitor heartbeats ──
    // { content_generation?: { at, problems, warnings, alertFailed }, provider_balances?: … }.
    // Stamped by every run of the two checks above, read by platform-watchdog. Without it a check
    // that stopped running is indistinguishable from one that found nothing. See monitor-heartbeat.ts.
    MONITOR_HEARTBEAT:         'monitoring.heartbeat',
    // { trustpilot?: string, g2?: string } — Be More Swan's OWN "write a review" links, offered to
    // everyone who reviews us in the app (src/utils/platform-reviews.ts). Set in Admin → Reviews.
    REVIEW_DESTINATIONS:       'reviews.destinations',
    // string[] — the assistant roles whose chat sends its system prompt with prompt caching, e.g.
    // ["social_media_manager"]. Missing/empty = off for every role. src/utils/prompt-cache.ts.
    CHAT_PROMPT_CACHE_ROLES:   'chat_prompt_cache_roles',
    // string[] — the background jobs whose model calls send their system prompt with prompt caching, e.g.
    // ["lead_scoring", "discussion_triage", "mystery_shopper"]. Missing/empty = off. src/utils/prompt-cache.ts.
    BACKGROUND_PROMPT_CACHE_JOBS: 'background_prompt_cache_jobs',
} as const;

export type ConfigKey = typeof CONFIG_KEYS[keyof typeof CONFIG_KEYS];

/**
 * Rows a job writes about THIS database: last runs, heartbeats, alert cooldowns, outage markers, locks.
 * A seed must never copy them between environments — staging's last run would read as prod's, a copied
 * lock blocks the other environment's run, a copied resume point is another database's assistant id.
 * ⚠️ A job that writes a new row of its own must add its key here (tests/goal-optimizer-background
 * checks every setPlatformConfig caller).
 */
export const RUNTIME_STATE_KEYS: readonly string[] = [
    CONFIG_KEYS.STRATEGY_AGENT_LAST_RUN,
    CONFIG_KEYS.GOAL_OPTIMIZER_LAST_RUN,
    CONFIG_KEYS.GOAL_OPTIMIZER_LOCK,
    CONFIG_KEYS.PAID_OPTIMISER_LAST_RUN,
    CONFIG_KEYS.PAID_OPTIMISER_LAST_ALERT,
    CONFIG_KEYS.META_APP_BLOCK_SINCE,
    CONFIG_KEYS.META_APP_BLOCK_LAST_ALERT,
    CONFIG_KEYS.CONTENT_GEN_LAST_ALERT,
    CONFIG_KEYS.PROVIDER_BALANCE_LAST_ALERT,
    CONFIG_KEYS.MONITOR_HEARTBEAT,
    'campaign_agent.last_run',       // autonomous-campaign-agent.ts LAST_RUN_KEY
    'campaign_reconciler.last_run',  // reconcile-campaigns.ts LAST_RUN_KEY
];
/**
 * Key PREFIXES of per-database rows whose name carries an id. `pending_role_change:<uuid>` is a 4-eyes
 * super_admin promotion (admin-api.ts) naming a users.id: copied to another database, approving it there
 * would promote whoever has that id in THAT database.
 */
export const ROLE_CHANGE_REQUEST_PREFIX = 'pending_role_change:';
export const RUNTIME_STATE_PREFIXES: readonly string[] = [ROLE_CHANGE_REQUEST_PREFIX];
export const isRuntimeStateKey = (key: unknown): boolean => typeof key === 'string'
    && (RUNTIME_STATE_KEYS.includes(key) || RUNTIME_STATE_PREFIXES.some(p => key.startsWith(p)));

/**
 * The subset Admin and Master Data must not write or delete by hand (they may still READ them, which is
 * how an operator sees a skipped goal-optimizer run). An edited lock or resume point silently stops or
 * misdirects the nightly run. The other runtime rows stay hand-editable on purpose: clearing an alert
 * cooldown or a stuck Meta block marker by hand is a legitimate operator action.
 */
export const JOB_OWNED_KEYS: readonly string[] = [CONFIG_KEYS.GOAL_OPTIMIZER_LAST_RUN, CONFIG_KEYS.GOAL_OPTIMIZER_LOCK];
export const isJobOwnedKey = (key: unknown): boolean => typeof key === 'string' && JOB_OWNED_KEYS.includes(key);

/**
 * A pending 4-eyes super_admin promotion. Only request-role-change (manage_admin_roles) may create one
 * and only approve-role-change may remove it. A hand-written row would be a forged request: any
 * initiator, any target, any role — so the generic platform-config editors refuse the whole prefix.
 */
export const isRoleChangeRequestKey = (key: unknown): boolean =>
    typeof key === 'string' && key.trim().toLowerCase().startsWith(ROLE_CHANGE_REQUEST_PREFIX);

/**
 * The stored request, whatever shape the driver hands back. request-role-change writes JSON TEXT into the
 * jsonb column, and drizzle's jsonb reader parses it again on the way out — so the row arrives as an
 * OBJECT, and the old `JSON.parse(value as string)` threw on every approval (no promotion could ever be
 * approved). Older rows, or another driver, may still give the text. null = not a request object.
 */
export function readRoleChangeRequest(value: unknown): Record<string, unknown> | null {
    let v = value;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

// ── In-process cache ──────────────────────────────────────────────────────────
const CACHE_TTL_MS = 30_000;  // 30 seconds

interface CacheEntry {
    value: unknown;
    expiresAt: number;
}

const configCache = new Map<string, CacheEntry>();

/**
 * Retrieve a single config value.
 * Returns null if the key doesn't exist.
 * Uses a 30-second in-process cache per key to avoid per-request DB round-trips.
 */
export async function getPlatformConfig(key: ConfigKey): Promise<unknown> {
    const now = Date.now();
    const cached = configCache.get(key);
    if (cached && cached.expiresAt > now) {
        return cached.value;
    }

    const db = getDb();
    const [row] = await db
        .select({ value: platformConfig.value })
        .from(platformConfig)
        .where(eq(platformConfig.key, key));

    const value = row?.value ?? null;
    configCache.set(key, { value, expiresAt: now + CACHE_TTL_MS });
    return value;
}

/**
 * Bulk-load all config rows at once into the cache.
 * Called once on cold-start or when the admin updates a setting.
 */
export async function warmPlatformConfigCache(): Promise<Record<string, unknown>> {
    const db = getDb();
    const rows = await db.select({ key: platformConfig.key, value: platformConfig.value }).from(platformConfig);
    const now = Date.now();
    const result: Record<string, unknown> = {};
    for (const row of rows) {
        configCache.set(row.key, { value: row.value, expiresAt: now + CACHE_TTL_MS });
        result[row.key] = row.value;
    }
    return result;
}

/** Invalidate a single cache entry (call after admin writes a new value). */
export function invalidatePlatformConfig(key: string): void {
    configCache.delete(key);
}

/** Check the global AI kill switch. Returns true if AI is disabled. */
export async function isGlobalAiDisabled(): Promise<boolean> {
    const val = await getPlatformConfig(CONFIG_KEYS.GLOBAL_AI_DISABLED);
    return val === true;
}

/** Check if maintenance mode is active. */
export async function isMaintenanceMode(): Promise<boolean> {
    const val = await getPlatformConfig(CONFIG_KEYS.MAINTENANCE_MODE);
    return val === true;
}

/** Check if new registrations are locked. */
export async function isRegistrationLocked(): Promise<boolean> {
    const val = await getPlatformConfig(CONFIG_KEYS.NEW_REGISTRATION_LOCK);
    return val === true;
}

/** Upsert a config value (admin writes) and invalidate its cache so it applies immediately. */
export async function setPlatformConfig(key: string, value: unknown, updatedBy?: number, reason?: string): Promise<void> {
    const db = getDb();
    await db.insert(platformConfig)
        .values({ key, value, updatedBy: updatedBy ?? null, reason: reason ?? null, updatedAt: new Date() })
        .onConflictDoUpdate({ target: platformConfig.key, set: { value, updatedBy: updatedBy ?? null, reason: reason ?? null, updatedAt: new Date() } });
    invalidatePlatformConfig(key);
}

// ── Gamification config accessors (with safe defaults if the row is missing) ──
// Minutes of human time each unit of assistant work is deemed to replace. Consumed ONLY through
// src/utils/roi-activity.ts, which owns the mapping from an activity source to a key here — do not
// multiply by one of these at a call site, or the dashboard and the assistant page drift apart.
//
// ⚠️ Adding a key is safe; RENAMING one is not. getTimeMultipliers() spreads the stored
// platform_config row over these defaults, so an env whose row predates a new key silently picks up
// the default (intended), but an env whose row still carries an OLD key would keep overriding a
// field nothing reads any more (silent, and it looks like the admin override stopped working).
export interface TimeMultipliers {
    leads_generated: number;
    content_drafted: number;
    tasks_completed: number;
    // Added when the ROI cards were repointed off the `leads` table onto assistant_records —
    // until then every assistant except the Social Media Manager contributed exactly zero.
    blog_drafted: number;
    // Added when the Email Marketing Assistant went live. Weighted BELOW a blog post: an issue is
    // shorter and draws on the same business context, but it carries work a blog post does not —
    // picking the segment, checking who it reaches, and reading it once more before it becomes
    // unrecallable. An estimate, and admin-tunable like every other figure here.
    newsletter_drafted: number;
    meeting_summarised: number;
    invoice_processed: number;
    ticket_handled: number;
    record_enriched: number;
    campaign_managed: number;
    // Added 2026-10-22 so the Brand Designer's strip is not a flat zero: one picture the user CHOSE
    // (a visual_brief_options row approved into the library). Weighted as the time to find or make a
    // fitting, on-brand picture at the right size — searching stock, a branded card, resizing — not
    // the whole brief. An estimate, admin-tunable like the rest.
    picture_chosen: number;
}
export interface Milestones { leads_for_token: number; hours_for_beta: number; }

// The six new figures are ESTIMATES, deliberately conservative, and admin-tunable at runtime via
// the gamification.time_multipliers platform_config row — they are relative weights in a headline
// "hours saved" claim shown to a paying customer, not measurements. A blog post outweighs a social
// post because it is long-form research + drafting; a campaign decision is weighted as review time,
// not as the whole campaign.
export const DEFAULT_TIME_MULTIPLIERS: TimeMultipliers = {
    leads_generated: 3,
    content_drafted: 5,
    tasks_completed: 2,
    blog_drafted: 25,
    newsletter_drafted: 20,
    meeting_summarised: 15,
    invoice_processed: 5,
    ticket_handled: 8,
    record_enriched: 3,
    campaign_managed: 10,
    picture_chosen: 10,
};
export const DEFAULT_MILESTONES: Milestones = { leads_for_token: 100, hours_for_beta: 50 };

export async function getTimeMultipliers(): Promise<TimeMultipliers> {
    const val = await getPlatformConfig(CONFIG_KEYS.GAMIFICATION_TIME_MULTIPLIERS) as Partial<TimeMultipliers> | null;
    return { ...DEFAULT_TIME_MULTIPLIERS, ...(val || {}) };
}

export async function getMilestones(): Promise<Milestones> {
    const val = await getPlatformConfig(CONFIG_KEYS.GAMIFICATION_MILESTONES) as Partial<Milestones> | null;
    return { ...DEFAULT_MILESTONES, ...(val || {}) };
}

export async function areRewardsPaused(): Promise<boolean> {
    return (await getPlatformConfig(CONFIG_KEYS.GAMIFICATION_REWARDS_PAUSED)) === true;
}

// ── Session inactivity timeout config (issue #127; with safe defaults) ────────
export interface SessionTimeoutConfig { inactivityTimeoutMinutes: number; countdownMinutes: number; }
export const DEFAULT_SESSION_TIMEOUT_CONFIG: SessionTimeoutConfig = { inactivityTimeoutMinutes: 15, countdownMinutes: 10 };

export async function getSessionTimeoutConfig(): Promise<SessionTimeoutConfig> {
    const [timeout, countdown] = await Promise.all([
        getPlatformConfig(CONFIG_KEYS.SESSION_INACTIVITY_TIMEOUT_MINUTES),
        getPlatformConfig(CONFIG_KEYS.SESSION_COUNTDOWN_MINUTES),
    ]);
    return {
        inactivityTimeoutMinutes: Number(timeout) > 0 ? Number(timeout) : DEFAULT_SESSION_TIMEOUT_CONFIG.inactivityTimeoutMinutes,
        countdownMinutes: Number(countdown) > 0 ? Number(countdown) : DEFAULT_SESSION_TIMEOUT_CONFIG.countdownMinutes,
    };
}
