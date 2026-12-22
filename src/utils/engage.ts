// src/utils/engage.ts
// The Social Media assistant's Engage tab — the one server path behind the tab's buttons, the daily
// scan and "Scan now". netlify/functions/engage.ts (the tenant API), run-engage-scan-background.ts (the
// worker) and dispatch-engage-scans.ts (the daily tick) only call in here. Plan: docs/engage-tab-plan.md.
//
// ── What a scan does ─────────────────────────────────────────────────────────────────────────────
//  1. LinkedIn: one Google search (Serper) per topic and per watched account, posts only, last week.
//     Instagram: the newest posts of each watched business/creator account, through Business Discovery
//     on the workspace's own connection (src/utils/engage-instagram.ts, read-only).
//  2. Keep results that are posts, recent, and not already a row.
//  3. Read the SMART goals: the most urgent one Engage can move steers the drafts, and the daily limit
//     is split across platforms by how far behind each one's goal is (src/config/engage.ts).
//  4. The model scores each post and drafts a comment (src/lib/engage-triage.ts).
//  5. Keep the best, up to the platform's share of the daily limit.
// A scan is ONE task (`engage_scan`), asked before and counted after, like other background work.
//
// ── What it never does ───────────────────────────────────────────────────────────────────────────
// Comment, like, follow, message or sign in anywhere. The card copies the comment and opens the post;
// the person posts it themselves, then presses "Mark commented". See src/config/engage.ts.
//
// Every read and write is scoped by organisation AND assistant. Everything is behind the `engage_tab`
// feature flag: off, the endpoint answers 404 and the daily tick skips the workspace.

import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { aiAssistants, engageSnapshots, engageSuggestions, engageWatches, goals, manualFollowerCounts, postInsights, systemConnections } from '../../db/schema';
import {
    DAILY_SCAN_MIN_GAP_MS, DEFAULT_DAILY_LIMIT, ENGAGE_FLAG, MAX_PASTED_CHARS, accountsFor, captionTitle, facebookPlaceLabel,
    normaliseFacebookPlaces, normalisePastedUrl, ENGAGE_GOAL_METRICS, ENGAGE_PLATFORM_LABELS, ENGAGE_REASON_LABELS,
    ENGAGE_STATUSES, MAX_POST_AGE_DAYS, MAX_TRIAGE_PER_SCAN, MIN_SCORE, RESULTS_PER_SEARCH, SCAN_STALE_MS,
    buildWeeklyReport, clampDailyLimit, displayNameFromSlug, engageGoalFocus, engageQueries, goalSteeringBlock,
    normaliseAccounts, normalisePostUrl, normaliseTopics, plainComment, postAuthorSlug, postedAgeDays,
    SUGGEST_MAX_PER_BOX, SUGGEST_TOPICS_SEARCHED, facebookGroupsFromResults, linkedinAuthorsFromResults, normaliseInstagramAccount, accountSlug,
    type EngageGoal, type EngagePlatform, type EngageReason, type EngageStatus, type FollowerSnapshot, type InsightTotals, type WeeklyReport,
} from '../config/engage';
import { getGoalMetric, type GoalStatus } from '../config/goal-metrics';
import { isSearchConfigured, search } from '../lib/discovery-search';
import { pickWatchSources, proposeWatchIdeas, redraftComment, triagePosts, type EngageCandidate } from '../lib/engage-triage';
import { INSTAGRAM_PROBLEM_TEXT, confirmInstagramAccounts, readWatchedInstagram } from './engage-instagram';
import { loadDiscussionSender } from './discussions';
import { loadRoleModel, roleKeyOfAssistant } from './assistant-model';
import { hasTaskCapacity, recordCompletedWork, TASK_LIMIT_MESSAGE } from './work-metering';
import { isFeatureEnabled } from './feature-flags';
import { resolveBaseUrl } from './base-url';
import { meterInteraction } from './task-credit';
import { chargeHelper } from './basic-work';
import { isGlobalAiDisabled } from './platform-config';

type Db = ReturnType<typeof getDb>;

const WORKING_STATES = ['ready_for_work', 'working'];
/** At most this many watches started per daily tick; the rest go next tick. */
const MAX_DISPATCH_PER_TICK = 100;
const SOCIAL_SERVICES = ['linkedin', 'instagram', 'facebook'];

export async function isEngageEnabled(organisationId: number): Promise<boolean> {
    return isFeatureEnabled(organisationId, ENGAGE_FLAG);
}

function toIso(v: Date | string | null | undefined): string | null {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) ? '' : 'Z'));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ── Watch ────────────────────────────────────────────────────────────────────────────────────────

export interface EngageWatchView {
    topics: string[];
    accounts: string[];
    /** Facebook groups and Pages: { url, label }. */
    places: Array<{ url: string; label: string }>;
    dailyLimit: number;
    enabled: boolean;
    scanning: boolean;
    lastScannedAt: string | null;
    lastScan: { searches?: number; found?: number; kept?: number; goal?: string | null; error?: string; instagram?: string[] } | null;
}

type WatchRow = typeof engageWatches.$inferSelect;

function isStale(row: WatchRow): boolean {
    const started = toIso(row.scanStartedAt);
    return !started || Date.now() - Date.parse(started) > SCAN_STALE_MS;
}

export function watchView(row: WatchRow | null): EngageWatchView {
    if (!row) return { topics: [], accounts: [], places: [], dailyLimit: DEFAULT_DAILY_LIMIT, enabled: true, scanning: false, lastScannedAt: null, lastScan: null };
    return {
        topics: row.topics ?? [],
        accounts: normaliseAccounts(row.accounts),
        places: normaliseFacebookPlaces(row.places ?? []).map((url) => ({ url, label: facebookPlaceLabel(url) })),
        dailyLimit: clampDailyLimit(row.dailyLimit),
        enabled: row.enabled,
        scanning: row.scanStatus === 'running' && !isStale(row),
        lastScannedAt: toIso(row.lastScannedAt),
        lastScan: (row.lastScan && typeof row.lastScan === 'object') ? row.lastScan as EngageWatchView['lastScan'] : null,
    };
}

export async function loadWatch(db: Db, organisationId: number, assistantId: number): Promise<WatchRow | null> {
    const [row] = await db.select().from(engageWatches)
        .where(and(eq(engageWatches.organisationId, organisationId), eq(engageWatches.aiAssistantId, assistantId)))
        .limit(1);
    return row ?? null;
}

/** Save what the tab looks for. Cleaned here — the one place a watch is written. */
export async function saveWatch(
    db: Db, organisationId: number, assistantId: number,
    input: { topics?: unknown; accounts?: unknown; instagramAccounts?: unknown; places?: unknown; dailyLimit?: unknown; enabled?: unknown },
): Promise<EngageWatchView> {
    const existing = await loadWatch(db, organisationId, assistantId);
    const topics = input.topics !== undefined ? normaliseTopics(input.topics) : existing?.topics ?? [];
    // LinkedIn and Instagram accounts are edited in separate boxes and stored in one list.
    const before = normaliseAccounts(existing?.accounts ?? []);
    const linkedin = input.accounts !== undefined ? normaliseAccounts(input.accounts, 'linkedin').filter((a) => a.startsWith('linkedin:')) : accountsFor(before, 'linkedin');
    const instagram = input.instagramAccounts !== undefined ? normaliseAccounts(input.instagramAccounts, 'instagram').filter((a) => a.startsWith('instagram:')) : accountsFor(before, 'instagram');
    const accounts = [...linkedin, ...instagram];
    const places = input.places !== undefined ? normaliseFacebookPlaces(input.places) : normaliseFacebookPlaces(existing?.places ?? []);
    const dailyLimit = input.dailyLimit !== undefined ? clampDailyLimit(input.dailyLimit, existing?.dailyLimit ?? DEFAULT_DAILY_LIMIT) : existing?.dailyLimit ?? DEFAULT_DAILY_LIMIT;
    const enabled = typeof input.enabled === 'boolean' ? input.enabled : existing?.enabled ?? true;
    const [row] = await db.insert(engageWatches)
        .values({ organisationId, aiAssistantId: assistantId, topics, accounts, places, dailyLimit, enabled })
        .onConflictDoUpdate({
            target: engageWatches.aiAssistantId,
            set: { topics, accounts, places, dailyLimit, enabled, updatedAt: sql`now()` },
        })
        .returning();
    return watchView(row);
}

// ── Starting a scan ──────────────────────────────────────────────────────────────────────────────

async function claimScan(db: Db, watchId: number): Promise<boolean> {
    const rows = await db.update(engageWatches)
        .set({ scanStatus: 'running', scanStartedAt: sql`now()`, updatedAt: sql`now()` })
        .where(and(
            eq(engageWatches.id, watchId),
            sql`(${engageWatches.scanStatus} = 'idle' OR ${engageWatches.scanStartedAt} IS NULL OR ${engageWatches.scanStartedAt} < now() - make_interval(secs => ${SCAN_STALE_MS / 1000}))`,
        ))
        .returning({ id: engageWatches.id });
    return rows.length > 0;
}

async function releaseScan(db: Db, watchId: number, lastScan: Record<string, unknown>, scanned: boolean): Promise<void> {
    await db.update(engageWatches)
        .set({
            scanStatus: 'idle', scanStartedAt: null, lastScan, updatedAt: sql`now()`,
            ...(scanned ? { lastScannedAt: sql`now()` } : {}),
        })
        .where(eq(engageWatches.id, watchId));
}

/** Wake the background worker. Mirrors src/utils/discussions.ts triggerScanWorker. */
async function triggerScanWorker(watchId: number): Promise<boolean> {
    const secret = process.env.CRON_TRIGGER_SECRET;
    const baseUrl = resolveBaseUrl();
    if (!secret || !baseUrl) {
        console.error('[engage] scan NOT dispatched — ' + (!secret ? 'CRON_TRIGGER_SECRET unset' : 'base URL unresolved'), { watchId });
        return false;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const res = await fetch(`${baseUrl}/.netlify/functions/run-engage-scan-background`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
            body: JSON.stringify({ watchId }),
            signal: controller.signal,
        });
        return res.status === 202 || res.ok;
    } catch (err) {
        console.error('[engage] scan dispatch failed', { watchId, err: err instanceof Error ? err.message : err });
        return false;
    } finally {
        clearTimeout(timer);
    }
}

export type StartScanResult =
    | { ok: true; watch: EngageWatchView }
    | { ok: false; code: 'nothing_to_watch' | 'already_running' | 'no_capacity' | 'not_configured' | 'not_started' | 'not_working'; error: string };

/** "Scan now". Claims the watch and wakes the worker. The caller has already checked the flag. */
export async function startScan(db: Db, organisationId: number, assistantId: number): Promise<StartScanResult> {
    const watch = await loadWatch(db, organisationId, assistantId);
    if (!watch || (!watch.topics.length && !normaliseAccounts(watch.accounts).length)) {
        return { ok: false, code: 'nothing_to_watch', error: 'Add a topic or an account to watch first.' };
    }
    if (!isSearchConfigured()) return { ok: false, code: 'not_configured', error: 'Searching isn’t set up on this server yet.' };
    // The same rule as the daily scan: a paused or archived assistant doesn't look (or charge).
    const [a] = await db.select({ isActive: aiAssistants.isActive, lifecycleStatus: aiAssistants.lifecycleStatus }).from(aiAssistants)
        .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, organisationId))).limit(1);
    if (!a?.isActive || !WORKING_STATES.includes(String(a.lifecycleStatus))) {
        return { ok: false, code: 'not_working', error: 'This assistant is paused or archived, so it isn’t looking for posts. Turn it back on first.' };
    }
    if (!(await hasTaskCapacity(db, organisationId))) return { ok: false, code: 'no_capacity', error: TASK_LIMIT_MESSAGE };
    if (!(await claimScan(db, watch.id))) return { ok: false, code: 'already_running', error: 'A scan is already running — it usually takes a minute or two.' };
    if (!(await triggerScanWorker(watch.id))) {
        await releaseScan(db, watch.id, { error: 'The scan couldn’t be started. Nothing was charged — please try again.' }, false);
        return { ok: false, code: 'not_started', error: 'The scan couldn’t be started. Nothing was charged — please try again in a moment.' };
    }
    return { ok: true, watch: watchView(await loadWatch(db, organisationId, assistantId)) };
}

export interface DispatchResult { considered: number; queued: number; alreadyRunning: number; failedToStart: number; deferred: number; flagOff: number }

/** The daily scan: every enabled watch with something to look for, on a working assistant, flag on, not scanned today. */
export async function dispatchDueScans(db: Db): Promise<DispatchResult> {
    const rows = await db.select({ id: engageWatches.id, organisationId: engageWatches.organisationId, aiAssistantId: engageWatches.aiAssistantId })
        .from(engageWatches)
        .innerJoin(aiAssistants, eq(aiAssistants.id, engageWatches.aiAssistantId))
        .where(and(
            eq(engageWatches.enabled, true),
            eq(aiAssistants.isActive, true),
            inArray(aiAssistants.lifecycleStatus, WORKING_STATES),
            sql`(cardinality(${engageWatches.topics}) > 0 OR cardinality(${engageWatches.accounts}) > 0)`,
            sql`(${engageWatches.lastScannedAt} IS NULL OR ${engageWatches.lastScannedAt} < now() - make_interval(secs => ${DAILY_SCAN_MIN_GAP_MS / 1000}))`,
        ));
    const out: DispatchResult = { considered: rows.length, queued: 0, alreadyRunning: 0, failedToStart: 0, deferred: 0, flagOff: 0 };
    if (!isSearchConfigured()) { out.failedToStart = rows.length; return out; }
    for (const r of rows) {
        // The flag is per workspace, and switching it off must stop the spending at once.
        if (!(await isEngageEnabled(r.organisationId))) { out.flagOff++; continue; }
        // The weekly report's follower history is a daily snapshot; the tick is the one daily moment.
        await takeSnapshot(db, r.organisationId, r.aiAssistantId).catch(() => { /* best-effort */ });
        if (out.queued >= MAX_DISPATCH_PER_TICK) { out.deferred++; continue; }
        if (!(await hasTaskCapacity(db, r.organisationId))) { out.deferred++; continue; }
        if (!(await claimScan(db, r.id))) { out.alreadyRunning++; continue; }
        if (await triggerScanWorker(r.id)) out.queued++;
        else {
            out.failedToStart++;
            await releaseScan(db, r.id, { error: 'Today’s scan couldn’t be started. It will be tried again tomorrow — nothing was charged.' }, false);
        }
    }
    return out;
}

// ── Goals ────────────────────────────────────────────────────────────────────────────────────────

/** This assistant's active SMART goals, as Engage reads them. Never throws: a failed read is no goals. */
export async function loadEngageGoals(db: Db, organisationId: number, assistantId: number): Promise<EngageGoal[]> {
    try {
        const rows = await db.select().from(goals)
            .where(and(eq(goals.organisationId, organisationId), eq(goals.assistantId, assistantId), eq(goals.isActive, true)))
            .orderBy(desc(goals.isPrimary), desc(goals.createdAt));
        return rows.flatMap((g) => {
            const metric = getGoalMetric(g.metricKey);
            if (!metric) return [];
            return [{
                id: g.id, metricKey: g.metricKey, label: metric.label, title: g.title, status: g.status as GoalStatus,
                isPrimary: g.isPrimary, latestValue: g.latestValue != null ? Number(g.latestValue) : null,
                targetValue: Number(g.targetValue), unit: metric.unit, targetDate: toIso(g.targetDate)?.slice(0, 10) ?? null,
            }];
        });
    } catch (err) {
        console.error('[engage] goals read failed', err instanceof Error ? err.message : err);
        return [];
    }
}

// ── Running a scan (the worker) ──────────────────────────────────────────────────────────────────

interface Candidate { platform: EngagePlatform; url: string; title: string; snippet: string; author: string | null; postedLabel: string | null; matched: string; reason: EngageReason; fullText?: boolean }

/** "2026-12-18T10:00:00+0000" → "2 days ago" (the same shape as Google's labels, so one reader serves both). */
function ageLabel(iso: string | null, now = Date.now()): string | null {
    if (!iso) return null;
    const t = Date.parse(iso.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
    if (Number.isNaN(t)) return null;
    const hours = Math.max(0, (now - t) / 3_600_000);
    if (hours < 24) { const h = Math.max(1, Math.round(hours)); return `${h} hour${h === 1 ? '' : 's'} ago`; }
    const d = Math.round(hours / 24);
    return `${d} day${d === 1 ? '' : 's'} ago`;
}

/**
 * Run one claimed scan to the end. Never throws; always releases the watch. Called only by
 * run-engage-scan-background.ts, after startScan / dispatchDueScans has claimed it.
 */
export async function runScan(db: Db, watchId: number): Promise<void> {
    const [watch] = await db.select().from(engageWatches).where(eq(engageWatches.id, watchId)).limit(1);
    if (!watch) return;
    const orgId = watch.organisationId;
    const assistantId = watch.aiAssistantId;
    const topics = normaliseTopics(watch.topics);
    const accounts = normaliseAccounts(watch.accounts);
    const summary: Record<string, unknown> = { searches: 0, found: 0, kept: 0 };
    let scanned = false;
    try {
        if (!(await isEngageEnabled(orgId))) { summary.error = 'Engage is switched off for this workspace.'; return; }
        if (!topics.length && !accounts.length) { summary.error = 'Nothing to look for — add a topic or an account.'; return; }
        // Asked again here: the claim and the run can be a day apart under the daily tick.
        if (!(await hasTaskCapacity(db, orgId))) { summary.error = TASK_LIMIT_MESSAGE; return; }

        // 1. Search. All at once; one failed search loses only its own results.
        const queries = engageQueries(topics, accounts);
        const igAccounts = accountsFor(accounts, 'instagram');
        const igRead = igAccounts.length ? readWatchedInstagram(db, orgId, igAccounts) : Promise.resolve(null);
        const searches = await Promise.all(queries.map(async (q) => {
            try {
                const r = await search(q.query, { limit: RESULTS_PER_SEARCH, recency: 'week', usage: { workspaceId: orgId, assistantId } });
                return { q, results: r.results };
            } catch (err) {
                console.error('[engage] search failed', { watchId, message: err instanceof Error ? err.message : String(err) });
                return { q, results: [], failed: true };
            }
        }));
        summary.searches = queries.length;
        // Every search failed (an expired key, a used-up quota, an outage): that is not "nothing found".
        // Say so, and charge nothing.
        if (queries.length && searches.every((s) => 'failed' in s)) {
            summary.error = 'The search didn’t work this time. Nothing was charged — the next scan will try again.';
            return;
        }

        // 2. Filter and dedupe — within this scan, then against every post already filed.
        const byUrl = new Map<string, Candidate>();
        for (const s of searches) {
            for (const r of s.results) {
                if (r.exactUrl === false) continue;
                const url = normalisePostUrl(r.url);
                if (!url) continue;
                const authorSlug = postAuthorSlug(url);
                // An account search must have found that account's own post, not one that mentions it.
                if (s.q.reason === 'watched_account' && authorSlug !== s.q.matched.replace(/^linkedin:/, '')) continue;
                const age = postedAgeDays(r.date);
                if (age !== null && age > MAX_POST_AGE_DAYS) continue;
                const prior = byUrl.get(url);
                // Found by both: the watched account is the stronger reason.
                if (prior && !(s.q.reason === 'watched_account' && prior.reason !== 'watched_account')) continue;
                byUrl.set(url, {
                    platform: 'linkedin', url, title: r.title || url, snippet: r.snippet || '', author: displayNameFromSlug(authorSlug),
                    postedLabel: r.date ?? null, matched: s.q.matched, reason: s.q.reason,
                });
            }
        }
        // Instagram: each watched account's newest posts, recent ones only.
        const ig = await igRead;
        // An Instagram-only watch with no usable connection found nothing to judge: say why, charge nothing.
        if (!queries.length && ig?.problems['*'] && !ig.posts.length) { summary.error = INSTAGRAM_PROBLEM_TEXT[ig.problems['*']]; return; }
        if (ig) {
            const problems = Object.entries(ig.problems).map(([a, p]) => a === '*' ? INSTAGRAM_PROBLEM_TEXT[p] : `@${a.replace(/^instagram:/, '')} ${p === 'not_business_account' ? INSTAGRAM_PROBLEM_TEXT[p] : 'couldn’t be read this time.'}`);
            if (problems.length) summary.instagram = problems;
            for (const p of ig.posts) {
                const label = ageLabel(p.timestamp);
                const age = postedAgeDays(label);
                if (age !== null && age > MAX_POST_AGE_DAYS) continue;
                if (!p.caption.trim()) continue;   // nothing to answer
                if (!byUrl.has(p.url)) byUrl.set(p.url, {
                    platform: 'instagram', url: p.url, title: p.title, snippet: p.caption.slice(0, 1500), author: `@${p.username}`,
                    postedLabel: label, matched: `instagram:${p.username}`, reason: 'watched_account', fullText: true,
                });
            }
        }
        summary.found = byUrl.size;
        if (byUrl.size) {
            const known = await db.select({ url: engageSuggestions.url }).from(engageSuggestions)
                .where(and(eq(engageSuggestions.aiAssistantId, assistantId), inArray(engageSuggestions.url, [...byUrl.keys()])));
            for (const k of known) byUrl.delete(k.url);
        }
        // Watched accounts first: the owner asked for them by name.
        const fresh = [...byUrl.values()].sort((a, b) => Number(b.reason === 'watched_account') - Number(a.reason === 'watched_account')).slice(0, MAX_TRIAGE_PER_SCAN);
        summary.new = fresh.length;

        // 3. Goals: which one steers, and each platform's share of the daily limit — split only across
        // the platforms this watch can actually find posts on.
        const engageGoals = await loadEngageGoals(db, orgId, assistantId);
        const searchable: EngagePlatform[] = [
            ...(queries.length ? ['linkedin' as const] : []),
            // Posts read before a connection problem still count.
            ...(ig && ig.posts.length ? ['instagram' as const] : []),
        ];
        const focus = engageGoalFocus(engageGoals, watch.dailyLimit, searchable.length ? searchable : ['linkedin']);
        summary.goal = focus.goal ? focus.goal.label : null;

        if (fresh.length) {
            // 4. Judge.
            const [sender, roleKey] = await Promise.all([loadDiscussionSender(db, orgId, assistantId), roleKeyOfAssistant(db, assistantId)]);
            const modelChoice = await loadRoleModel(db, roleKey ?? 'social_media_manager');
            const candidates: EngageCandidate[] = fresh.map((c) => ({ platform: c.platform, title: c.title, snippet: c.snippet, author: c.author, reason: c.reason, matched: c.matched, fullText: c.fullText }));
            const triage = await triagePosts(candidates, sender, goalSteeringBlock(focus), modelChoice, { workspaceId: orgId, assistantId });
            if (!triage.verdicts.some(Boolean)) { summary.error = 'The posts couldn’t be read this time. Nothing was charged — the next scan will try again.'; return; }

            // 5. Keep the best on each platform, up to its share of the daily limit.
            const judged = fresh
                .map((c, i) => ({ c, v: triage.verdicts[i] }))
                .filter((x): x is { c: Candidate; v: NonNullable<typeof x.v> } => !!x.v && x.v.score >= MIN_SCORE && !!x.v.comment)
                .sort((a, b) => b.v.score - a.v.score);
            const keep = keepByShare(judged, focus.allocation, watch.dailyLimit)
                .map(({ c, v }) => ({
                    organisationId: orgId, aiAssistantId: assistantId, platform: c.platform, url: c.url,
                    title: c.title.slice(0, 300), snippet: c.snippet.slice(0, 600) || null, author: c.author,
                    postedLabel: c.postedLabel, matched: c.matched, reason: c.reason, score: v.score,
                    why: v.why || null, draftComment: v.comment,
                    goalMetric: focus.goal?.platform === c.platform ? focus.goal.metricKey : null,
                }));
            if (keep.length) {
                const inserted = await db.insert(engageSuggestions).values(keep).onConflictDoNothing().returning({ id: engageSuggestions.id });
                summary.kept = inserted.length;
            }
        }
        scanned = true;
        await takeSnapshot(db, orgId, assistantId).catch(() => { /* best-effort */ });
        // Counted only once the scan has done its work — a failed scan costs nothing.
        await recordCompletedWork(db, orgId, 'engage_scan', { assistantId, ref: `engage:${watchId}` });
    } catch (err) {
        console.error('[engage] scan failed', { watchId, message: err instanceof Error ? err.message : String(err) });
        summary.error = 'The scan stopped partway. Nothing was charged — the next scan will try again.';
    } finally {
        try { await releaseScan(db, watchId, summary, scanned); } catch (err) { console.error('[engage] release failed', { watchId, err }); }
    }
}

/**
 * The best posts, each platform first up to its share of the daily limit; then any share a platform
 * couldn't use (too few good posts) goes to the next best posts elsewhere, up to the limit. `judged`
 * is sorted best first. Pure; exported for tests.
 */
export function keepByShare<T extends { c: { platform: string } }>(judged: T[], allocation: Partial<Record<string, number>>, dailyLimit: number): T[] {
    const taken: Record<string, number> = {};
    const first = new Set<T>();
    for (const j of judged) {
        const share = allocation[j.c.platform] ?? 0;
        if ((taken[j.c.platform] ?? 0) >= share) continue;
        taken[j.c.platform] = (taken[j.c.platform] ?? 0) + 1;
        first.add(j);
    }
    let room = dailyLimit - first.size;
    return judged.filter((j) => {
        if (first.has(j)) return true;
        if (room <= 0) return false;
        room--;
        return true;
    });
}

// ── Reading and deciding ─────────────────────────────────────────────────────────────────────────

export interface EngageSuggestionView {
    id: number;
    platform: EngagePlatform;
    platformLabel: string;
    url: string;
    title: string;
    snippet: string | null;
    author: string | null;
    postedLabel: string | null;
    matched: string | null;
    reason: EngageReason;
    reasonLabel: string;
    score: number;
    why: string | null;
    draftComment: string | null;
    goalLabel: string | null;
    status: EngageStatus;
    foundAt: string | null;
    decidedAt: string | null;
}

type SuggestionRow = typeof engageSuggestions.$inferSelect;

export function suggestionView(r: SuggestionRow): EngageSuggestionView {
    const platform = (['linkedin', 'instagram', 'facebook'].includes(r.platform) ? r.platform : 'linkedin') as EngagePlatform;
    const reason = (r.reason === 'watched_account' || r.reason === 'conversation' || r.reason === 'pasted' ? r.reason : 'in_niche') as EngageReason;
    return {
        id: r.id, platform, platformLabel: ENGAGE_PLATFORM_LABELS[platform], url: r.url, title: r.title, snippet: r.snippet,
        author: r.author, postedLabel: r.postedLabel, matched: r.matched ? r.matched.replace(/^linkedin:/, '').replace(/^instagram:/, '@') : null,
        reason, reasonLabel: ENGAGE_REASON_LABELS[reason], score: r.score, why: r.why, draftComment: r.draftComment,
        goalLabel: r.goalMetric ? (getGoalMetric(r.goalMetric)?.label ?? null) : null,
        status: ((ENGAGE_STATUSES as readonly string[]).includes(r.status) ? r.status : 'new') as EngageStatus,
        foundAt: toIso(r.createdAt), decidedAt: toIso(r.decidedAt),
    };
}

export const LIST_PAGE_SIZE = 200;

export async function listEngage(db: Db, organisationId: number, assistantId: number) {
    const scope = and(eq(engageSuggestions.organisationId, organisationId), eq(engageSuggestions.aiAssistantId, assistantId));
    const [rows, counts, watch] = await Promise.all([
        db.select().from(engageSuggestions).where(scope).orderBy(desc(engageSuggestions.createdAt)).limit(LIST_PAGE_SIZE),
        db.select({ status: engageSuggestions.status, n: sql<number>`count(*)::int` }).from(engageSuggestions).where(scope).groupBy(engageSuggestions.status),
        loadWatch(db, organisationId, assistantId),
    ]);
    const c = { new: 0, commented: 0, dismissed: 0 };
    for (const r of counts) if (r.status in c) c[r.status as keyof typeof c] = Number(r.n);
    return { suggestions: rows.map(suggestionView), counts: c, watch: watchView(watch) };
}

async function loadSuggestion(db: Db, organisationId: number, assistantId: number, id: number): Promise<SuggestionRow | null> {
    const [row] = await db.select().from(engageSuggestions)
        .where(and(eq(engageSuggestions.id, id), eq(engageSuggestions.organisationId, organisationId), eq(engageSuggestions.aiAssistantId, assistantId)))
        .limit(1);
    return row ?? null;
}

/** Mark commented / dismiss / put back to new. The one writer of `status`. */
export async function setSuggestionStatus(
    db: Db, organisationId: number, assistantId: number, id: number, status: EngageStatus, userId: number | null,
): Promise<EngageSuggestionView | null> {
    const [row] = await db.update(engageSuggestions)
        .set({
            status, updatedAt: sql`now()`,
            decidedBy: status === 'new' ? null : userId,
            decidedAt: status === 'new' ? null : sql`now()`,
        })
        .where(and(eq(engageSuggestions.id, id), eq(engageSuggestions.organisationId, organisationId), eq(engageSuggestions.aiAssistantId, assistantId)))
        .returning();
    return row ? suggestionView(row) : null;
}

/** The owner's own edit of a draft, saved as typed (made plain text). */
export async function saveDraft(db: Db, organisationId: number, assistantId: number, id: number, text: string): Promise<EngageSuggestionView | null> {
    const draft = plainComment(text.replace(/\r\n/g, '\n'));
    if (!draft) return null;
    const [row] = await db.update(engageSuggestions)
        .set({ draftComment: draft, updatedAt: sql`now()` })
        .where(and(eq(engageSuggestions.id, id), eq(engageSuggestions.organisationId, organisationId), eq(engageSuggestions.aiAssistantId, assistantId)))
        .returning();
    return row ? suggestionView(row) : null;
}

/** "Redraft" — the model rewrites the comment, optionally to an instruction, still steered by the goals. */
export async function redraftSuggestion(
    db: Db, organisationId: number, assistantId: number, id: number, instruction: string | null,
): Promise<{ ok: true; suggestion: EngageSuggestionView } | { ok: false; error: string }> {
    const row = await loadSuggestion(db, organisationId, assistantId, id);
    if (!row) return { ok: false, error: 'That post isn’t in this assistant’s Engage list.' };
    const [sender, roleKey, engageGoals, watch] = await Promise.all([
        loadDiscussionSender(db, organisationId, assistantId),
        roleKeyOfAssistant(db, assistantId),
        loadEngageGoals(db, organisationId, assistantId),
        loadWatch(db, organisationId, assistantId),
    ]);
    const modelChoice = await loadRoleModel(db, roleKey ?? 'social_media_manager');
    const view = suggestionView(row);
    const comment = await redraftComment(
        { platform: view.platform, title: row.title, snippet: row.snippet ?? '', author: row.author, reason: view.reason, matched: row.matched ?? '', fullText: view.platform !== 'linkedin' || view.reason === 'pasted', currentComment: row.draftComment },
        instruction ? instruction.trim().slice(0, 600) : null,
        sender, goalSteeringBlock(engageGoalFocus(engageGoals, watch?.dailyLimit ?? DEFAULT_DAILY_LIMIT)),
        modelChoice, { workspaceId: organisationId, assistantId },
    );
    if (!comment) return { ok: false, error: 'The comment couldn’t be rewritten just now — please try again.' };
    const [updated] = await db.update(engageSuggestions)
        .set({ draftComment: comment, updatedAt: sql`now()` })
        .where(eq(engageSuggestions.id, row.id))
        .returning();
    return { ok: true, suggestion: suggestionView(updated) };
}

// ── Paste a post ─────────────────────────────────────────────────────────────────────────────────

/**
 * "Paste a post": the owner pastes a post they found themselves — a Facebook group post, an Instagram or
 * LinkedIn post the scan missed — with its address, and gets a drafted comment as a new card. Help with
 * one comment, not a piece of work: metered like the other editing helpers (fair use, no task), the same
 * rule as "Ask … to improve" in src/utils/discussions.ts. Nothing is fetched from the address.
 */
export async function draftFromPaste(
    db: Db, organisationId: number, assistantId: number, input: { url?: unknown; text?: unknown; author?: unknown },
): Promise<{ ok: true; suggestion: EngageSuggestionView } | { ok: false; status: number; error: string }> {
    const where = normalisePastedUrl(input.url);
    if (!where) return { ok: false, status: 422, error: 'Paste the post’s address from LinkedIn, Instagram or Facebook, so the card can open it.' };
    const text = typeof input.text === 'string' ? input.text.replace(/\r\n/g, '\n').trim().slice(0, MAX_PASTED_CHARS) : '';
    if (text.length < 20) return { ok: false, status: 422, error: 'Paste the post’s words too — a sentence or two at least — so the comment can answer it.' };
    const author = typeof input.author === 'string' && input.author.trim() ? input.author.trim().slice(0, 120) : null;
    if (await isGlobalAiDisabled()) return { ok: false, status: 503, error: 'AI services are temporarily unavailable. Please try again later.' };
    const credit = await meterInteraction(db, organisationId, 'helpers');
    if (!credit.allowed) {
        if (credit.failed) return { ok: false, status: 503, error: credit.limitMessage ?? 'Please try again.' };
        if (credit.fairUse) return { ok: false, status: 429, error: credit.limitMessage ?? 'Please try again later.' };
        return { ok: false, status: 403, error: credit.limitMessage ?? 'You need a plan for this.' };
    }
    const [sender, roleKey, engageGoals, watch] = await Promise.all([
        loadDiscussionSender(db, organisationId, assistantId),
        roleKeyOfAssistant(db, assistantId),
        loadEngageGoals(db, organisationId, assistantId),
        loadWatch(db, organisationId, assistantId),
    ]);
    const modelChoice = await loadRoleModel(db, roleKey ?? 'social_media_manager');
    const focus = engageGoalFocus(engageGoals, watch?.dailyLimit ?? DEFAULT_DAILY_LIMIT, [where.platform]);
    const title = captionTitle(text);
    const comment = await redraftComment(
        { platform: where.platform, title, snippet: text, author, reason: 'pasted', matched: '', fullText: true, currentComment: null },
        null, sender, goalSteeringBlock(focus), modelChoice, { workspaceId: organisationId, assistantId },
    );
    if (!comment) return { ok: false, status: 502, error: 'I couldn’t draft a comment just now — please try again.' };
    await chargeHelper(db, organisationId, assistantId, `engage-paste-${assistantId}`);
    const values = {
        organisationId, aiAssistantId: assistantId, platform: where.platform, url: where.url, title,
        snippet: text.slice(0, 600), author, postedLabel: null, matched: null, reason: 'pasted', score: 0,
        why: null, draftComment: comment, goalMetric: focus.goal?.platform === where.platform ? focus.goal.metricKey : null,
    };
    // The same post pasted twice is one card: the new draft replaces the old, and it goes back to New.
    const [row] = await db.insert(engageSuggestions).values(values)
        .onConflictDoUpdate({
            target: [engageSuggestions.aiAssistantId, engageSuggestions.url],
            // A card already marked Commented stays Commented (the weekly report counts it); a dismissed one comes back.
            set: {
                draftComment: comment, snippet: values.snippet, title, updatedAt: sql`now()`,
                status: sql`CASE WHEN ${engageSuggestions.status} = 'commented' THEN 'commented' ELSE 'new' END`,
                decidedAt: sql`CASE WHEN ${engageSuggestions.status} = 'commented' THEN ${engageSuggestions.decidedAt} ELSE NULL END`,
                decidedBy: sql`CASE WHEN ${engageSuggestions.status} = 'commented' THEN ${engageSuggestions.decidedBy} ELSE NULL END`,
            },
        })
        .returning();
    return { ok: true, suggestion: suggestionView(row) };
}

// ── Follower snapshots and the weekly report ─────────────────────────────────────────────────────

/**
 * Today's follower figures, as the app already holds them: each social connection's cached count (kept
 * warm every 4 hours by refresh-follower-counts.ts), else the latest figure typed on the Audience card.
 * No platform API is called here. One row per assistant per day; a second call the same day updates it.
 */
export async function takeSnapshot(db: Db, organisationId: number, assistantId: number): Promise<void> {
    const followers: Record<string, number> = {};
    const conns = await db.select({ serviceName: systemConnections.serviceName, metadata: systemConnections.metadata })
        .from(systemConnections)
        .where(and(
            eq(systemConnections.organisationId, organisationId),
            eq(systemConnections.status, 'active'),
            eq(systemConnections.isActive, true),
            inArray(sql`lower(${systemConnections.serviceName})`, SOCIAL_SERVICES),
        ));
    for (const c of conns) {
        const n = Number((c.metadata as Record<string, unknown> | null)?.followerCount);
        const p = c.serviceName.toLowerCase();
        if (Number.isFinite(n) && n >= 0) followers[p] = Math.max(followers[p] ?? 0, n);
    }
    const manual = await db.select({ platform: manualFollowerCounts.platform, count: manualFollowerCounts.count })
        .from(manualFollowerCounts)
        .where(and(eq(manualFollowerCounts.organisationId, organisationId), inArray(manualFollowerCounts.platform, SOCIAL_SERVICES)))
        .orderBy(desc(manualFollowerCounts.recordedAt));
    for (const m of manual) if (followers[m.platform] === undefined) followers[m.platform] = m.count;
    if (!Object.keys(followers).length) return;
    const today = new Date().toISOString().slice(0, 10);
    await db.insert(engageSnapshots)
        .values({ organisationId, aiAssistantId: assistantId, takenOn: today, followers })
        .onConflictDoUpdate({ target: [engageSnapshots.aiAssistantId, engageSnapshots.takenOn], set: { followers } });
}

async function insightTotals(db: Db, organisationId: number, assistantId: number, from: Date, to: Date): Promise<Record<string, InsightTotals>> {
    const rows = await db.select({
        platform: postInsights.platform,
        posts: sql<number>`count(*)::int`,
        reach: sql<number | null>`sum(${postInsights.reach})::int`,
        interactions: sql<number | null>`sum(${postInsights.totalInteractions})::int`,
    })
        .from(postInsights)
        .where(and(
            eq(postInsights.organisationId, organisationId),
            eq(postInsights.assistantId, assistantId),
            inArray(postInsights.platform, SOCIAL_SERVICES),
            gte(postInsights.publishedAt, from),
            lt(postInsights.publishedAt, to),
        ))
        .groupBy(postInsights.platform);
    const out: Record<string, InsightTotals> = {};
    for (const r of rows) out[r.platform] = { posts: Number(r.posts), reach: r.reach == null ? null : Number(r.reach), interactions: r.interactions == null ? null : Number(r.interactions) };
    return out;
}

/** The tab's weekly report: followers, the week's posts, comments made and the Engage-relevant goals. */
export async function weeklyReport(db: Db, organisationId: number, assistantId: number, now: Date = new Date()): Promise<WeeklyReport> {
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
    const twoWeeksAgo = new Date(now.getTime() - 14 * 86_400_000);
    const scope = and(eq(engageSuggestions.organisationId, organisationId), eq(engageSuggestions.aiAssistantId, assistantId), eq(engageSuggestions.status, 'commented'));
    const [snapRows, thisWeek, lastWeek, commentsThis, commentsLast, engageGoals] = await Promise.all([
        db.select({ takenOn: engageSnapshots.takenOn, followers: engageSnapshots.followers }).from(engageSnapshots)
            .where(and(eq(engageSnapshots.organisationId, organisationId), eq(engageSnapshots.aiAssistantId, assistantId), gte(engageSnapshots.takenOn, twoWeeksAgo.toISOString().slice(0, 10))))
            .orderBy(desc(engageSnapshots.takenOn)),
        insightTotals(db, organisationId, assistantId, weekAgo, now),
        insightTotals(db, organisationId, assistantId, twoWeeksAgo, weekAgo),
        db.select({ platform: engageSuggestions.platform }).from(engageSuggestions).where(and(scope, gte(engageSuggestions.decidedAt, weekAgo))),
        db.select({ n: sql<number>`count(*)::int` }).from(engageSuggestions).where(and(scope, gte(engageSuggestions.decidedAt, twoWeeksAgo), lt(engageSuggestions.decidedAt, weekAgo))),
        loadEngageGoals(db, organisationId, assistantId),
    ]);
    const snapshots: FollowerSnapshot[] = snapRows.map((s) => ({ takenOn: String(s.takenOn).slice(0, 10), followers: (s.followers && typeof s.followers === 'object' ? s.followers : {}) as Record<string, number> }));
    const insights: Record<string, { thisWeek: InsightTotals; lastWeek: InsightTotals }> = {};
    const none: InsightTotals = { posts: 0, reach: null, interactions: null };
    for (const p of new Set([...Object.keys(thisWeek), ...Object.keys(lastWeek)])) insights[p] = { thisWeek: thisWeek[p] ?? none, lastWeek: lastWeek[p] ?? none };
    return buildWeeklyReport({
        now, snapshots, insights,
        commentsThisWeek: commentsThis,
        commentsLastWeek: Number(commentsLast[0]?.n ?? 0),
        goals: engageGoals.filter((g) => ENGAGE_GOAL_METRICS[g.metricKey]),
    });
}

// ── "Suggest for me" ─────────────────────────────────────────────────────────────────────────────

export interface WatchSuggestions {
    topics: string[];
    /** LinkedIn vanity names, as the LinkedIn box takes them. */
    linkedin: Array<{ handle: string; name: string }>;
    /** Instagram usernames Instagram itself confirmed. */
    instagram: string[];
    /** Facebook group addresses found by search. */
    facebook: Array<{ url: string; name: string }>;
    /** Plain sentences about what couldn't be filled, for the tab to show. */
    notes: string[];
}

/**
 * "Suggest for me" beside What to look for: fills the four boxes from what the assistant knows about
 * the business (Brand Knowledge, Business Information, who it sells to, its goals). Saves NOTHING —
 * the tab puts the suggestions into the boxes and the owner edits and presses Save.
 *
 * Only the topics are the model's own. LinkedIn people and Facebook groups come from real search
 * results for those topics, filtered by the model; Instagram names are kept only when Instagram's
 * Business Discovery confirms them. So nothing offered is invented.
 *
 * Help with a form, not a piece of work: metered like the other helpers (fair use, no task), the same
 * rule as "Ask … to improve" (src/utils/discussions.ts suggestTopicWording).
 */
export async function suggestWatch(
    db: Db, organisationId: number, assistantId: number,
): Promise<{ ok: true; suggestions: WatchSuggestions } | { ok: false; status: number; error: string; code?: string }> {
    if (await isGlobalAiDisabled()) return { ok: false, status: 503, error: 'AI services are temporarily unavailable. Please try again later.' };
    const credit = await meterInteraction(db, organisationId, 'helpers');
    if (!credit.allowed) {
        if (credit.failed) return { ok: false, status: 503, error: credit.limitMessage ?? 'Please try again.' };
        if (credit.fairUse) return { ok: false, status: 429, error: credit.limitMessage ?? 'Please try again later.', code: 'FAIR_USE_LIMIT' };
        return { ok: false, status: 403, error: credit.limitMessage ?? 'You need a plan for this.', code: 'UPGRADE_REQUIRED' };
    }
    const [sender, roleKey, engageGoals, row] = await Promise.all([
        loadDiscussionSender(db, organisationId, assistantId),
        roleKeyOfAssistant(db, assistantId),
        loadEngageGoals(db, organisationId, assistantId),
        loadWatch(db, organisationId, assistantId),
    ]);
    const watch = watchView(row);
    const modelChoice = await loadRoleModel(db, roleKey ?? 'social_media_manager');
    const usage = { workspaceId: organisationId, assistantId };
    const haveIg = accountsFor(watch.accounts, 'instagram').map(accountSlug);
    const haveLi = accountsFor(watch.accounts, 'linkedin').map(accountSlug);
    const havePlaces = watch.places.map((p) => p.url);

    // 1. Topics, and Instagram names to check.
    const ideas = await proposeWatchIdeas(sender, goalSteeringBlock(engageGoalFocus(engageGoals, watch.dailyLimit)), { topics: watch.topics, instagram: haveIg }, modelChoice, usage);
    if (!ideas) return { ok: false, status: 502, error: 'I couldn’t come up with suggestions just now — please try again.' };
    const topics = normaliseTopics(ideas.topics.filter((t) => !watch.topics.some((w) => w.toLowerCase() === t.toLowerCase())));
    const notes: string[] = [];

    // 2. Real places for those topics: who posts about them on LinkedIn, which Facebook groups discuss them.
    const searchTopics = (topics.length ? topics : watch.topics).slice(0, SUGGEST_TOPICS_SEARCHED);
    const igNames = ideas.instagram.map((n) => normaliseInstagramAccount(n)).filter((a): a is NonNullable<typeof a> => !!a).map(accountSlug).filter((n) => !haveIg.includes(n));
    let liFound: ReturnType<typeof linkedinAuthorsFromResults> = [];
    let fbFound: ReturnType<typeof facebookGroupsFromResults> = [];
    const [searched, igChecked] = await Promise.all([
        isSearchConfigured() && searchTopics.length
            ? Promise.all(searchTopics.flatMap((t) => [
                search(`site:linkedin.com/posts ${t}`, { limit: RESULTS_PER_SEARCH, recency: 'month', usage }).then((r) => ({ kind: 'li' as const, results: r.results })).catch(() => null),
                search(`site:facebook.com/groups ${t}`, { limit: RESULTS_PER_SEARCH, usage }).then((r) => ({ kind: 'fb' as const, results: r.results })).catch(() => null),
            ]))
            : Promise.resolve([] as Array<null>),
        confirmInstagramAccounts(db, organisationId, [...new Set(igNames)].slice(0, 10)),
    ]);
    const ok = (searched as Array<{ kind: 'li' | 'fb'; results: Array<{ url: string; title: string; snippet: string }> } | null>).filter((x): x is { kind: 'li' | 'fb'; results: Array<{ url: string; title: string; snippet: string }> } => !!x);
    if (searchTopics.length && !ok.length) notes.push('LinkedIn people and Facebook groups couldn’t be searched just now, so those boxes weren’t filled. Try again later.');
    liFound = linkedinAuthorsFromResults(ok.filter((x) => x.kind === 'li').flatMap((x) => x.results)).filter((c) => !haveLi.includes(c.key)).slice(0, 20);
    fbFound = facebookGroupsFromResults(ok.filter((x) => x.kind === 'fb').flatMap((x) => x.results)).filter((c) => !havePlaces.includes(c.key)).slice(0, 15);

    // 3. Keep the ones worth watching.
    const picked = await pickWatchSources(sender, { linkedin: liFound, facebook: fbFound }, modelChoice, usage);
    const liKeep = (picked?.linkedin ?? []).slice(0, SUGGEST_MAX_PER_BOX);
    const fbKeep = (picked?.facebook ?? []).slice(0, SUGGEST_MAX_PER_BOX);
    if (!picked && (liFound.length || fbFound.length)) notes.push('The LinkedIn people and Facebook groups found couldn’t be checked just now, so they were left out. Try again later.');

    if (igChecked.connection) notes.push(igChecked.connection === 'rate_limited' || igChecked.connection === 'failed'
        ? 'Instagram accounts couldn’t be checked just now, so I left that box alone. Press Suggest for me again later.'
        : `Instagram accounts couldn’t be checked: ${INSTAGRAM_PROBLEM_TEXT[igChecked.connection].replace(/\s*The next scan will try again\.?/, '')}`);
    else if (igNames.length && !igChecked.confirmed.length) notes.push('None of the Instagram accounts I thought of could be confirmed, so I left that box alone.');
    if (picked && !liKeep.length && ok.some((x) => x.kind === 'li')) notes.push('No LinkedIn people stood out as posting about these topics this month, so I left that box alone. Add people you already follow there.');
    if (fbKeep.length) notes.push('Facebook groups are suggestions to join and open yourself. Check each group’s rules before posting: many ban promotion.');

    if (topics.length || liKeep.length || igChecked.confirmed.length || fbKeep.length) await chargeHelper(db, organisationId, assistantId, `engage-suggest-${assistantId}`);
    return {
        ok: true,
        suggestions: {
            topics,
            linkedin: liKeep.map((k) => { const c = liFound.find((x) => x.key === k)!; return { handle: c.key, name: c.label }; }),
            instagram: igChecked.confirmed.slice(0, SUGGEST_MAX_PER_BOX),
            facebook: fbKeep.map((k) => { const c = fbFound.find((x) => x.key === k)!; return { url: c.key, name: c.label }; }),
            notes,
        },
    };
}

// ── Chat ─────────────────────────────────────────────────────────────────────────────────────────

/** How many new suggestions the chat sees by name. */
export const CHAT_SNAPSHOT_SUGGESTIONS = 8;

/**
 * What the Social Media assistant's chat knows about its Engage tab, per turn. Null when the flag is
 * off for this workspace, before db/z-engage.sql, or on a failed read — the prompt then says nothing
 * rather than something false. The chat has no card for Engage: it points the user at the tab's own
 * buttons ("Suggest for me", "Find posts now", Save).
 */
export async function buildEngageChatBlock(db: Db, organisationId: number, assistantId: number): Promise<string | null> {
    try {
        if (!(await isEngageEnabled(organisationId))) return null;
        const { suggestions, counts, watch } = await listEngage(db, organisationId, assistantId);
        const fresh = suggestions.filter((s) => s.status === 'new').slice(0, CHAT_SNAPSHOT_SUGGESTIONS);
        const li = accountsFor(watch.accounts, 'linkedin').map(accountSlug);
        const ig = accountsFor(watch.accounts, 'instagram').map((a) => `@${accountSlug(a)}`);
        const list = (xs: string[]) => (xs.length ? xs.map((x) => `"${x}"`).join(', ') : 'none');
        const lines = fresh.map((s) => `#${s.id} · ${s.platformLabel} · ${s.author ?? 'unknown author'} · "${s.title.replace(/\s+/g, ' ').slice(0, 110)}"`);
        return `YOUR ENGAGE TAB — other people's LinkedIn, Instagram and Facebook posts worth commenting on, each with a comment you drafted in the brand's voice, plus a weekly report of followers and comments made. The user sees the posts on your Engagement tab, under Join conversations, and the weekly report at the top of that tab; when you point them there, say "Join conversations on the Engagement tab" (there is no Engage tab any more). Commenting thoughtfully on the right posts is how the business gets noticed by new people; it does not replace posting. You only FIND posts and DRAFT words: nothing is ever posted, liked or followed for the user — LinkedIn, Instagram and Facebook ban automated comments. On each card the user presses "Copy comment & open post", comments from their own profile or Page, then presses "Mark commented".
What to look for (the tab's settings): topics ${list(watch.topics)}; LinkedIn accounts ${list(li)}; Instagram accounts ${list(ig)}; Facebook groups and Pages ${list(watch.places.map((p) => p.url))}; up to ${watch.dailyLimit} posts a day; morning scan ${watch.enabled ? 'on' : 'off'}${watch.scanning ? '; a scan is running now' : ''}${watch.lastScannedAt ? `; last looked ${watch.lastScannedAt.slice(0, 10)}` : '; never looked yet'}.
Posts: ${counts.new} new, ${counts.commented} commented, ${counts.dismissed} dismissed.${fresh.length ? `\nNew posts${counts.new > fresh.length ? ` (the ${fresh.length} most recent of ${counts.new})` : ''}:\n${lines.join('\n')}` : ''}

When the user asks what to put in What to look for, or to fill it in: tell them to press "Suggest for me" at the top of What to look for, under Join conversations on the Engagement tab. It fills the four boxes from what you know about the business — topics from Brand Knowledge and their goals, LinkedIn people and Facebook groups found by a real search for those topics, and Instagram accounts that Instagram confirms exist — then they check the boxes and press Save. You may also suggest topics in your own words. Never name specific LinkedIn people, Instagram accounts or Facebook groups yourself as if you knew they exist and are active: you can't check them from here, and "Suggest for me" can. Never say you have filled in, saved or changed the boxes: only the user's Save does that.
"Find posts now" on the tab looks straight away and costs one task; the morning scan does the same each day. Facebook groups can't be read by apps, so for a Facebook post the user opens the group, then pastes the post into "Found a post yourself?" on the tab for a drafted comment. Never write a comment for a listed post in your own message: the card already has one, and its "Redraft" button rewrites it.`;
    } catch (err) {
        console.error('[engage] chat block failed', err instanceof Error ? err.message : err);
        return null;
    }
}
