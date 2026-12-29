// src/utils/site-audit-snapshot.ts — what the Mystery Shopper's CHAT knows about its own checks,
// read per turn (chat-orchestrator.ts route `usesSiteAuditSnapshot`).
//
// Without this the chat can only guess: "what's my score?" gets an invented number, and "I've made
// the headline change" has no fix id to point a card at. Everything here comes from the same rows
// the Website tab shows, so the two cannot disagree. Ids are printed so a card can name them; the
// prompt forbids any id that is not listed.

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { aiAssistants, siteAuditBriefs, siteAuditCheckWork, siteAuditFixes, siteAuditItemChecks, siteAuditRuns, siteAudits } from '../../db/schema';
import { itemVerdict, loadItemChecks } from './site-audit-check-work';
import { auditPageList, samePage } from './site-audit';
import { hasPlaceholder, loadLiveWording } from './site-audit-live-text';
import { websiteHelperFor } from './site-audit-recheck';
import { WEEKDAYS } from './site-audit-setup';
import { asUtcDate, nextCheckDate } from './site-audit-schedule';
import { HANDOFF_TARGETS, type Handoff } from './site-audit-prompts';
import { LENS_LABEL, type CheckOutcome, type Lens, type LensScore } from './site-score';

type Db = ReturnType<typeof getDb>;

const clip = (s: string | null | undefined, n: number) => {
    const t = (s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const day = (d: Date | string | null) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');

const STATUS_WORDS: Record<string, string> = {
    queued: 'is waiting to start', running: 'is running now', done: 'finished', unchanged: 'found nothing had changed',
    unreadable: 'could not read the page (it shows almost no text without JavaScript)', failed: 'did not complete',
};

export async function buildSiteAuditSnapshot(db: Db, orgId: number, assistantId: number): Promise<string> {
    const [audit] = await db.select().from(siteAudits)
        .where(and(eq(siteAudits.aiAssistantId, assistantId), eq(siteAudits.organisationId, orgId))).limit(1);
    if (!audit) {
        return 'YOUR WEBSITE CHECKS RIGHT NOW: no website has been saved yet. Ask for their website address (and, if they like, who it is for and up to five competitors) and propose a site_audit_settings card. Nothing can be checked until it is saved.';
    }

    const competitors = Array.isArray(audit.competitorUrls) ? (audit.competitorUrls as string[]) : [];
    const lines: string[] = [
        'YOUR WEBSITE CHECKS RIGHT NOW (read from the Website tab this turn — use only these facts and numbers):',
        `Site: ${audit.url}`,
        `Ideal customer: ${audit.icp || '(not given)'}`,
        `What visitors should do: ${audit.conversionGoal || '(not given)'}`,
        `Competitors: ${competitors.length ? competitors.join(', ') : '(none)'}`,
        // FR#76: the other pages it scores — each checked after the main page, each with its own score.
        `Other pages it scores: ${auditPageList(audit).slice(1).join(', ') || '(none — only the page above)'}`,
        `Weekly check day: ${WEEKDAYS[audit.checkWeekday] ?? 'Monday'}`,
    ];
    if (audit.status === 'goal_met') lines.push(`The page has reached its target (${audit.targetScore}). It is still checked weekly; the Website tab offers the next page to work on.`);

    const runs = await db.select({
        id: siteAuditRuns.id, kind: siteAuditRuns.kind, status: siteAuditRuns.status, overallScore: siteAuditRuns.overallScore,
        error: siteAuditRuns.error, createdAt: siteAuditRuns.createdAt, scores: siteAuditRuns.scores, report: siteAuditRuns.report,
        pageUrl: siteAuditRuns.pageUrl,
    }).from(siteAuditRuns).where(eq(siteAuditRuns.auditId, audit.id)).orderBy(desc(siteAuditRuns.id)).limit(10);

    const lastCheck = runs.find((r) => r.status !== 'failed');
    if (audit.status !== 'paused') {
        const next = nextCheckDate({ checkWeekday: audit.checkWeekday, lastCheckAt: asUtcDate(lastCheck?.createdAt ?? null) }, new Date());
        lines.push(`Next weekly check: ${new Date(`${next}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' })}.`);
    }

    // What has been briefed to the other assistants (the Website tab's History). Read apart: before
    // db/z-mystery-shopper-briefs.sql is applied there is simply no record.
    let briefed: Array<{ source: string; runId: number | null; handoffIndex: number | null; targetName: string | null; targetRole: string; title: string | null; brief: string; createdAt: Date }> = [];
    try {
        briefed = await db.select({
            source: siteAuditBriefs.source, runId: siteAuditBriefs.runId, handoffIndex: siteAuditBriefs.handoffIndex,
            targetName: siteAuditBriefs.targetName, targetRole: siteAuditBriefs.targetRole, title: siteAuditBriefs.title,
            brief: siteAuditBriefs.brief, createdAt: siteAuditBriefs.createdAt,
        }).from(siteAuditBriefs).where(and(eq(siteAuditBriefs.auditId, audit.id), eq(siteAuditBriefs.organisationId, orgId)))
            .orderBy(desc(siteAuditBriefs.id)).limit(10);
    } catch { /* table not there yet */ }

    // The main page's latest scored check — an extra page's check (FR#76) follows it and has its own score, listed below.
    // Looked up on its own when it isn't among the 10 newest runs: with extra pages a week is up to five runs, so
    // two unchanged weeks pushed it out and the chat said "No check has produced a score yet" (review of #1036).
    const latestDone = runs.find((r) => r.status === 'done' && (!r.pageUrl || r.pageUrl === audit.url))
        ?? (await db.select({
            id: siteAuditRuns.id, kind: siteAuditRuns.kind, status: siteAuditRuns.status, overallScore: siteAuditRuns.overallScore,
            error: siteAuditRuns.error, createdAt: siteAuditRuns.createdAt, scores: siteAuditRuns.scores, report: siteAuditRuns.report,
            pageUrl: siteAuditRuns.pageUrl,
        }).from(siteAuditRuns).where(and(
            eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.status, 'done'),
            sql`(${siteAuditRuns.pageUrl} IS NULL OR ${siteAuditRuns.pageUrl} = ${audit.url})`,
        )).orderBy(desc(siteAuditRuns.id)).limit(1))[0];
    const extras = auditPageList(audit).slice(1);
    // Each extra page's newest scored check: its ideas wait on To review just like the main page's (FR#76).
    // Its three parts, failed checks and summary too (pages first, Slice 4): the chat answers about any page.
    const extraLatest: Array<{ page: string; id: number; handoffs: Handoff[]; scores: unknown; summary: string | null; at: Date }> = [];
    if (extras.length) {
        const perPage: string[] = [];
        for (const page of extras) {
            const [d] = await db.select({
                id: siteAuditRuns.id, handoffs: sql<Handoff[] | null>`${siteAuditRuns.report} -> 'handoffs'`,
                scores: siteAuditRuns.scores, summary: sql<string | null>`${siteAuditRuns.report} ->> 'summary'`, at: siteAuditRuns.createdAt,
            }).from(siteAuditRuns).where(and(
                eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.pageUrl, page), eq(siteAuditRuns.status, 'done'),
            )).orderBy(desc(siteAuditRuns.id)).limit(1);
            if (d) extraLatest.push({ page, id: d.id, handoffs: Array.isArray(d.handoffs) ? d.handoffs : [], scores: d.scores, summary: d.summary, at: d.at });
            const [r] = await db.select({ score: siteAuditRuns.overallScore, at: siteAuditRuns.createdAt }).from(siteAuditRuns).where(and(
                eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.pageUrl, page),
                inArray(siteAuditRuns.status, ['done', 'unchanged']), sql`${siteAuditRuns.overallScore} IS NOT NULL`,
            )).orderBy(desc(siteAuditRuns.id)).limit(1);
            perPage.push(`${page}: ${r ? `${r.score}/100 (${day(r.at)})` : 'not scored yet'}`);
        }
        lines.push(`Overall score (the average of every page's latest score; the target is for this): ${audit.overallScore ?? 'not scored yet'}${audit.overallScore !== null ? '/100' : ''}.`);
        lines.push(`Main page ${audit.url}: ${audit.currentScore ?? 'not scored yet'}${audit.currentScore !== null ? '/100' : ''}. Other pages — ${perPage.join('; ')}.`);
    }
    // Every page's newest check, main page first (FR#76). Briefed or rejected — either way no longer waiting:
    // read for these checks alone, not from the 10 newest briefs above, so an older brief still counts.
    const mainHandoffs = (latestDone?.report as { handoffs?: Handoff[] } | null)?.handoffs ?? [];
    // Outside `if (latestDone)`: a main page that never scored (say it shows nothing without JavaScript) must not
    // hide an extra page's ideas, which the Website tab shows (review of #1036).
    const ideaRuns = [...(latestDone ? [{ page: audit.url, id: latestDone.id, handoffs: mainHandoffs }] : []), ...extraLatest].filter((r) => r.handoffs.length);
    let ideasActioned: Array<{ runId: number | null; handoffIndex: number | null }> = [];
    if (ideaRuns.length) {
        try {
            ideasActioned = await db.select({ runId: siteAuditBriefs.runId, handoffIndex: siteAuditBriefs.handoffIndex }).from(siteAuditBriefs).where(and(
                eq(siteAuditBriefs.auditId, audit.id), eq(siteAuditBriefs.organisationId, orgId),
                inArray(siteAuditBriefs.source, ['idea', 'rejected_idea']), inArray(siteAuditBriefs.runId, ideaRuns.map((r) => r.id)),
            ));
        } catch { /* table not there yet */ }
    }
    const waitingIdeas = ideaRuns.flatMap((r) => r.handoffs
        .filter((_, i) => !ideasActioned.some((b) => b.runId === r.id && b.handoffIndex === i))
        .map((h) => ({ h, page: r.page })));
    if (waitingIdeas.length) {
        lines.push('Ideas the latest checks had for other assistants, not yet briefed (the "Ideas for your other assistants" section of the Website tab):');
        for (const { h, page } of waitingIdeas) lines.push(`- for the ${h.target}${extras.length ? ` (from ${page})` : ''}: ${clip(h.title, 80)} — ${clip(h.brief, 240)}`);
    }
    if (latestDone) {
        const lenses = ((latestDone.scores as { lenses?: Record<Lens, LensScore> } | null)?.lenses) ?? null;
        const lensText = lenses
            ? (Object.keys(LENS_LABEL) as Lens[]).map((l) => `${LENS_LABEL[l]} ${lenses[l]?.score ?? 'not scored'}`).join(' · ')
            : '';
        lines.push(`Latest score: ${latestDone.overallScore ?? 'not scored'}/100 on ${day(latestDone.createdAt)}`
            + `${audit.baselineScore !== null ? ` (first check: ${audit.baselineScore})` : ''}; target ${audit.targetScore}.`
            + (lensText ? ` ${lensText}.` : ''));
        const report = latestDone.report as { summary?: string; competitorChanges?: Array<{ url: string; changes: string[] }>; handoffs?: Handoff[] } | null;
        if (report?.summary) lines.push(`What that check said: ${clip(report.summary, 400)}`);
        const changes = (report?.competitorChanges ?? []).filter((c) => c.changes?.length);
        if (changes.length) {
            lines.push('Competitor changes it noticed:');
            for (const c of changes) lines.push(`- ${c.url}: ${c.changes.slice(0, 3).map((x) => clip(x, 160)).join('; ')}`);
        }
    } else {
        lines.push('No check has produced a score yet.');
    }
    // Each other page's latest check: its three parts and what it said (the page's view on the Website tab).
    for (const x of extraLatest) {
        const lenses = ((x.scores as { lenses?: Record<Lens, LensScore> } | null)?.lenses) ?? null;
        const lensText = lenses ? (Object.keys(LENS_LABEL) as Lens[]).map((l) => `${LENS_LABEL[l]} ${lenses[l]?.score ?? 'not scored'}`).join(' · ') : '';
        lines.push(`Latest check of ${x.page} (${day(x.at)})${lensText ? `: ${lensText}` : ''}.${x.summary ? ` What it said: ${clip(x.summary, 300)}` : ''}`);
    }

    // "Why your score isn't higher" and what they've said about each line, with the ids a
    // site_audit_check_update card names. Read apart: before db/z-mystery-shopper-check-work.sql the
    // tab has no such button, so the chat isn't told about one.
    try {
        const work = await db.select({
            checkId: siteAuditCheckWork.checkId, label: siteAuditCheckWork.label, status: siteAuditCheckWork.status,
            verifiedRunId: siteAuditCheckWork.verifiedRunId, updatedAt: siteAuditCheckWork.updatedAt, pageUrl: siteAuditCheckWork.pageUrl,
        }).from(siteAuditCheckWork).where(and(
            eq(siteAuditCheckWork.auditId, audit.id), eq(siteAuditCheckWork.organisationId, orgId),
        )).limit(200);
        // Every page's own failed checks, from its own latest check (pages first, Slice 4). A checkId is per page:
        // the same check can fail on two pages, so with several pages each list names its page for the card.
        const outcomesOf = (scores: unknown) => (((scores as { outcomes?: CheckOutcome[] } | null)?.outcomes) ?? [])
            .filter((o) => o.result === 'fail').sort((a, b) => b.weight - a.weight).slice(0, 10);
        const checked = [
            ...(latestDone ? [{ page: audit.url, failed: outcomesOf(latestDone.scores) }] : []),
            ...extraLatest.map((x) => ({ page: x.page, failed: outcomesOf(x.scores) })),
        ];
        const onPage = (w: { pageUrl: string | null }, page: string) => samePage(w.pageUrl || audit.url, page);
        for (const { page, failed } of checked) {
            if (!failed.length) continue;
            lines.push(extras.length
                ? `"Why this page's score isn't higher" for ${page}, from its latest check (checkId — what is missing — what they said). A site_audit_check_update decision for one of these says "pageUrl": "${page}":`
                : '"Why your score isn\'t higher", from the latest check (checkId — what is missing — what they said):');
            for (const o of failed) {
                const w = work.find((x) => x.checkId === o.id && x.verifiedRunId === null && onPage(x, page));
                lines.push(`- ${o.id} — ${clip(o.label, 160)} — ${w ? (w.status === 'accepted' ? `they said they will work on it (${day(w.updatedAt)})` : w.status === 'dismissed' ? `they rejected it (${day(w.updatedAt)}) — it is in Archived` : `they marked it done (${day(w.updatedAt)}), but this check still found it`) : 'not taken on'}`);
            }
        }
        const stillFailing = (w: { checkId: string; pageUrl: string | null }) => checked.some((c) => onPage(w, c.page) && c.failed.some((o) => o.id === w.checkId));
        const passed = work.filter((w) => w.verifiedRunId !== null && !stillFailing(w));
        if (passed.length) lines.push(`Score checks they worked on that the page now passes (Done): ${passed.slice(0, 8).map((w) => `${clip(w.label, 80)}${extras.length ? ` (${w.pageUrl || audit.url})` : ''}`).join('; ')}.`);
    } catch { /* table not there yet */ }

    const newest = runs[0];
    if (newest && newest !== latestDone) {
        lines.push(`Most recent check (${extras.length ? `of ${newest.pageUrl || audit.url}, ` : ''}${day(newest.createdAt)}) ${STATUS_WORDS[newest.status] ?? newest.status}${newest.error ? `: ${clip(newest.error, 200)}` : '.'}`);
    }

    const fixes = await db.select({
        id: siteAuditFixes.id, location: siteAuditFixes.location, before: siteAuditFixes.beforeText, after: siteAuditFixes.afterText,
        status: siteAuditFixes.status, verifiedRunId: siteAuditFixes.verifiedRunId, updatedAt: siteAuditFixes.updatedAt,
        pageUrl: siteAuditFixes.pageUrl, checkId: siteAuditFixes.checkId,
    }).from(siteAuditFixes)
        .innerJoin(siteAuditRuns, eq(siteAuditRuns.id, siteAuditFixes.runId))
        .where(and(eq(siteAuditFixes.auditId, audit.id), eq(siteAuditRuns.status, 'done')))
        .orderBy(desc(siteAuditFixes.id)).limit(60);
    const waiting = fixes.filter((f) => f.status === 'open' || f.status === 'accepted');
    // With several pages each item names its page, as its card on the Website tab does.
    const onWhich = (f: { pageUrl: string | null }) => (extras.length ? ` (on ${f.pageUrl || audit.url})` : '');
    const done = fixes.filter((f) => f.status === 'done');
    const dismissed = fixes.filter((f) => f.status === 'dismissed');
    if (waiting.length) {
        lines.push('Suggested fixes waiting (fixId — where — now → suggested — status):');
        for (const f of waiting) {
            const stalled = f.status === 'accepted' && Date.now() - new Date(f.updatedAt).getTime() > 7 * 86_400_000;
            lines.push(`- ${f.id} — ${f.location || 'Page'}${onWhich(f)}${f.checkId ? ` (puts right score check ${f.checkId})` : ''} — "${clip(f.before, 120)}" → "${clip(f.after, 160)}" — ${f.status === 'accepted' ? `they said they will make it${stalled ? ' (over a week ago, and it is not on the site yet)' : ''}` : 'not decided'}`);
        }
    } else {
        lines.push('No suggested fixes are waiting.');
    }
    // What has changed — the Website tab's "History". Lets the chat answer "what have we changed?".
    if (done.length) {
        lines.push('Fixes that are done (Done tab):');
        const shown = done.slice(0, 8);
        const live = await loadLiveWording(db, audit.id, shown.map((f) => ({ ...f, afterText: f.after })));
        // A suggestion with a [placeholder] left in it is never quoted as what the site says.
        const nowSays = (f: { id: number; after: string }) => (live.has(f.id) ? `now "${clip(live.get(f.id), 140)}"`
            : hasPlaceholder(f.after) ? `suggested "${clip(f.after, 140)}" (the real wording on the site isn't known here)` : `now "${clip(f.after, 140)}"`);
        for (const f of shown) lines.push(`- ${f.id} — ${f.location || 'Page'}${onWhich(f)} — was "${clip(f.before, 100)}", ${nowSays(f)} (${f.verifiedRunId !== null ? 'a check confirmed it' : 'they marked it done; no check has confirmed it yet'} ${day(f.updatedAt)})`);
    }
    if (dismissed.length) lines.push(`Fixes they rejected ("Reject", in the Archived tab — "Bring back" or a site_audit_fix_update "open" restores one). Never suggest these again: ${dismissed.slice(0, 8).map((f) => `${f.id} (${f.location || 'Page'})`).join(', ')}.`);
    const sent = briefed.filter((b) => b.source !== 'rejected_idea');
    const turnedDown = briefed.filter((b) => b.source === 'rejected_idea');
    if (sent.length) {
        lines.push('Briefs already sent to their other assistants (In progress, then Done) — do not suggest these again:');
        for (const b of sent) lines.push(`- ${day(b.createdAt)} to ${b.targetName || b.targetRole}: ${clip(b.title || b.brief, 120)}`);
    }
    if (turnedDown.length) {
        lines.push('Ideas for other assistants they rejected (Archived) — never suggest these, or anything like them, again:');
        for (const b of turnedDown) lines.push(`- ${day(b.createdAt)}, for the ${b.targetRole}: ${clip(b.title || b.brief, 120)}`);
    }

    // In progress, for "is it done?": each with the ids a card names, and what its check found.
    try {
        // Every page's (pages first, Slice 4): what they took on for an extra page is in progress too.
        const workAll = await db.select({ id: siteAuditCheckWork.id, label: siteAuditCheckWork.label, pageUrl: siteAuditCheckWork.pageUrl }).from(siteAuditCheckWork).where(and(
            eq(siteAuditCheckWork.auditId, audit.id), eq(siteAuditCheckWork.organisationId, orgId), eq(siteAuditCheckWork.status, 'accepted'),
        )).limit(30);
        // Each answered by a check of the item's own page (FR#76).
        const asks = (await loadItemChecks(db, audit.id, audit.url)).map((a) => ({ ...a, askedAt: a.websiteAskedAt }));
        const FOUND = { checking: 'being checked now', not_checked: 'the check could not read the page, so not confirmed', incomplete: 'NOT done at the last check', nothing_changed: 'NOT done at the last check (nothing on the page had changed)' } as const;
        const found = (kind: string, id: number) => {
            const a = asks.find((x) => x.kind === kind && x.itemId === id);
            const v = itemVerdict(a?.runStatus);
            return `${v ? FOUND[v] : 'not asked to be checked yet'}${a?.askedAt ? '; they asked their Website Assistant to make it, not yet published' : ''}`;
        };
        // Only pages it still scores: a check of a removed page can never confirm an item, and check_item would read
        // the main page instead and could use a task (review of #1045). Those stay listed above, with their page.
        const scoredNow = (u: string | null) => auditPageList(audit).some((p) => samePage(p, u || audit.url));
        const accepted = waiting.filter((f) => f.status === 'accepted' && scoredNow(f.pageUrl));
        const work = workAll.filter((w) => scoredNow(w.pageUrl));
        const goneCount = waiting.filter((f) => f.status === 'accepted' && !scoredNow(f.pageUrl)).length + workAll.length - work.length;
        if (goneCount) lines.push(`${goneCount} thing${goneCount === 1 ? '' : 's'} they took on belong${goneCount === 1 ? 's' : ''} to a page it no longer scores, so no check can confirm ${goneCount === 1 ? 'it' : 'them'}. Never offer to check ${goneCount === 1 ? 'it' : 'them'}. If they want ${goneCount === 1 ? 'it' : 'them'} checked, the page has to be added back in Settings.`);
        if (accepted.length || work.length) {
            lines.push('In progress (kind, id — what it is — what the check they asked for found):');
            for (const f of accepted) lines.push(`- fix, ${f.id}${onWhich(f)} — "${clip(f.before, 80)}" → "${clip(f.after, 100)}" — ${found('fix', f.id)}`);
            for (const w of work) lines.push(`- check, ${w.id}${onWhich(w)} — ${clip(w.label, 120)} — ${found('check', w.id)}`);
            const helper = await websiteHelperFor(db, orgId, audit.url);
            lines.push(helper
                ? `Their site is hosted here, so ${helper.name} (their Website Assistant) can make these changes.`
                : 'Their site is not hosted by a working Website Assistant here, so they must make these changes wherever it is built.');
        }
    } catch { /* tables not there yet */ }

    // Who a hand-off can go to. A target role nobody has hired cannot take one.
    const team = await db.select({ name: aiAssistants.name, roleKey: sql<string>`${aiAssistants.configuration} ->> 'type'` })
        .from(aiAssistants).where(and(
            eq(aiAssistants.organisationId, orgId), eq(aiAssistants.isActive, true),
            sql`(${aiAssistants.configuration} ->> 'type') IN (${sql.join(HANDOFF_TARGETS.map((t) => sql`${t}`), sql`, `)})`,
            sql`${aiAssistants.lifecycleStatus} <> 'archived'`,
        ));
    lines.push(team.length
        ? `Their other assistants who can take a hand-off: ${team.map((t) => `${t.name} (${t.roleKey})`).join(', ')}.`
        : 'They have no Social Media, Blog Writing or Campaign Assistant, so no hand-off is possible.');
    return lines.join('\n');
}
