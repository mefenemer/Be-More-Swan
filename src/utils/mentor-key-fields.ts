// src/utils/mentor-key-fields.ts — FR#68: the Mentor checks the key data fields every assistant writes from.
//
// Owner, 2026-11-30: "The Business Mentor should periodically review the key data fields to ensure that
// they are 1) populated and 2) still relevant for the business … the user should receive a chat message
// from the Business Mentor and it must include a button to take me there or it should suggest a value."
//
// It runs inside the weekly review (mentor-review.ts), so it follows the review's day, Quiet mode and
// off switch, and lands in the owners' and admins' chat with the Mentor. Two halves:
//   1. POPULATED — decided in CODE (free, even in a "not enough data yet" week): a key field left blank.
//   2. STILL RELEVANT — judged by the MODEL on the paid review: it is shown every key field's value and
//      each active assistant's Rules, compares them with the business, and either suggests a new value
//      (the existing setup_field_proposal card — nothing changes without a click) or names the field so
//      a Take Me There button can be drawn.
// Each field raised gets a Take Me There button (src/config/take-me-there.ts, the closed list), at most
// MAX_KEY_DETAIL_CARDS a review. A field that already has a suggested value gets no second button.
// Pure, apart from loadKeyFieldRules. Never throws.

import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { contentRules } from '../../db/schema';
import { SMM_ROLE_KEYS } from '../constants/roles';
import { buildTakeMeThereCard, type TakeMeThereCard, type TakeMeThereKey } from '../config/take-me-there';
import { setupFieldDef } from './setup-field';
import type { MentorSnapshotData } from './mentor-snapshot';

type Db = any;

/** Take Me There buttons one review may add (they change nothing, so they don't use the 3-a-week suggestions). */
export const MAX_KEY_DETAIL_CARDS = 3;
/** Rules shown to the model per assistant, and how long each may be. */
export const MAX_RULES_PER_ASSISTANT = 15;
export const RULE_CHARS = 200;

/** Where a key set-up answer is edited on the assistant's page. */
type KeyPlace = 'assistant_what_i_post_about' | 'assistant_how_i_work';

/**
 * The set-up answers that shape what each role WRITES, by role. Each must be a question the
 * setup_field_proposal card can change (tests/mentor-key-fields.test.ts), so the Mentor can suggest a value.
 * Social keeps its in the "What I post about" card; schema roles keep theirs in "When and how I work".
 */
export const KEY_SETUP_FIELDS: Readonly<Record<string, { place: KeyPlace; keys: readonly string[] }>> = {
    ...Object.fromEntries(SMM_ROLE_KEYS.map((k) => [k, { place: 'assistant_what_i_post_about' as const, keys: ['content_pillars', 'core_message', 'target_audience', 'tone_of_voice'] }])),
    blog_writer: { place: 'assistant_how_i_work', keys: ['blogTopics'] },
    newsletter_editor: { place: 'assistant_how_i_work', keys: ['newsletterTopics', 'newsletterAudience'] },
    campaign_orchestrator: { place: 'assistant_how_i_work', keys: ['campaignAudience', 'campaignAngle'] },
    lead_qualifier: { place: 'assistant_how_i_work', keys: ['targetIndustries'] },
    mystery_shopper: { place: 'assistant_how_i_work', keys: ['idealCustomer'] },
    video_producer: { place: 'assistant_how_i_work', keys: ['defaultAudience'] },
};

/** Roles whose Rules (Do's & don'ts) steer what they draft — shown to the model to check for relevance. */
export const RULE_ROLES: readonly string[] = [...SMM_ROLE_KEYS, 'blog_writer', 'newsletter_editor'];

/** The places a key detail may send the user — the model may name only these. */
export const KEY_DETAIL_PLACES: readonly TakeMeThereKey[] = ['business_profile', 'products', 'assistant_what_i_post_about', 'assistant_how_i_work', 'assistant_rules'];

export interface KeyFieldGap {
    /** null = Business Information. */
    assistantId: number | null;
    assistant: string | null;
    /** The set-up key, or a Business Information field ('description', 'products', 'targetAudience'). */
    key: string;
    label: string;
    place: TakeMeThereKey;
    /** One sentence for the review and the button's card. */
    text: string;
}

const blank = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.some((x) => String(x ?? '').trim()));

/** Pure: the key fields left blank, most important first. Only ACTIVE assistants are checked. */
export function keyFieldGaps(d: Pick<MentorSnapshotData, 'business' | 'productCount' | 'team'>): KeyFieldGap[] {
    const out: KeyFieldGap[] = [];
    if (!d.business.description?.trim()) {
        out.push({ assistantId: null, assistant: null, key: 'description', label: 'Business description', place: 'business_profile',
            text: 'Your business description is empty, and every assistant writes from it.' });
    }
    if (d.productCount === 0) {
        out.push({ assistantId: null, assistant: null, key: 'products', label: 'Products & Services', place: 'products',
            text: 'Products & Services is empty, so no assistant can mention what you sell.' });
    }
    for (const t of d.team) {
        if (t.state !== 'active' || !t.roleKey) continue;
        const spec = KEY_SETUP_FIELDS[t.roleKey];
        if (!spec) continue;
        for (const key of spec.keys) {
            const def = setupFieldDef(t.roleKey, key);
            if (!def || !blank(t.setup?.[key])) continue;
            out.push({ assistantId: t.id, assistant: t.name, key, label: def.label, place: spec.place,
                text: `${t.name}'s "${def.label}" is blank, so it guesses when it writes.` });
        }
    }
    // undefined = not read (older fixtures): only a read, empty answer is a gap.
    if (d.business.targetAudience !== undefined && !d.business.targetAudience?.trim()) {
        out.push({ assistantId: null, assistant: null, key: 'targetAudience', label: 'Target audience', place: 'business_profile',
            text: 'No target audience is saved in Business Information, so your assistants have to guess who they are writing for.' });
    }
    return out;
}

/** Pure: the gaps as one review section's text, or null when there are none. */
export function keyFieldGapsText(gaps: KeyFieldGap[]): string | null {
    if (!gaps.length) return null;
    // No promise of a button per field: buttons are capped (MAX_KEY_DETAIL_CARDS) and the review message says how many follow.
    return gaps.map((g) => g.text).join(' ');
}

export interface KeyFieldRules {
    /** Active rules by assistant id; `workspace` = rules for every assistant. */
    byAssistant: Map<number, string[]>;
    workspace: string[];
}

/** Active Rules of the active writing assistants, and the workspace-wide ones. Null on any failure. */
export async function loadKeyFieldRules(db: Db, orgId: number, team: MentorSnapshotData['team']): Promise<KeyFieldRules | null> {
    try {
        const ids = team.filter((t) => t.state === 'active' && RULE_ROLES.includes(t.roleKey ?? '')).map((t) => t.id);
        if (!ids.length) return { byAssistant: new Map(), workspace: [] };
        const rows: Array<{ assistantId: number | null; ruleText: string }> = await db.select({ assistantId: contentRules.assistantId, ruleText: contentRules.ruleText })
            .from(contentRules)
            .where(and(eq(contentRules.workspaceId, orgId), eq(contentRules.isActive, true), or(isNull(contentRules.assistantId), inArray(contentRules.assistantId, ids))))
            // Newest first, so the cap keeps the latest rules rather than an arbitrary pick.
            .orderBy(desc(sql`coalesce(${contentRules.updatedAt}, ${contentRules.createdAt})`), desc(contentRules.id));
        const out: KeyFieldRules = { byAssistant: new Map(), workspace: [] };
        for (const r of rows) {
            const text = String(r.ruleText ?? '').replace(/\s+/g, ' ').trim().slice(0, RULE_CHARS);
            if (!text) continue;
            if (r.assistantId == null) out.workspace.push(text);
            else out.byAssistant.set(r.assistantId, [...(out.byAssistant.get(r.assistantId) ?? []), text]);
        }
        return out;
    } catch (err) {
        console.error('[mentor-key-fields] rules unreadable (non-fatal)', err instanceof Error ? err.message : err);
        return null;
    }
}

/** Pure: the paid review's KEY DETAILS block. */
export function renderKeyFieldsForMentor(d: Pick<MentorSnapshotData, 'business' | 'productCount' | 'team'>, rules: KeyFieldRules | null): string[] {
    const gaps = keyFieldGaps(d);
    const active = d.team.filter((t) => t.state === 'active' && t.roleKey && KEY_SETUP_FIELDS[t.roleKey]);
    const lines = [
        'KEY DETAILS CHECK (FR#68 — the details every assistant writes from must be filled in AND still fit the business):',
        'Blank (found in code — mention each under "Key details"):',
        ...(gaps.length ? gaps.map((g) => `- ${g.text}`) : ['- None blank.']),
    ];
    if (active.length) {
        lines.push('Key set-up answers to check for relevance (their values are under SET-UP ANSWERS above):');
        for (const t of active) lines.push(`- ${t.name} (assistantId ${t.id}): ${KEY_SETUP_FIELDS[t.roleKey!].keys.join(', ')}`);
    }
    if (rules) {
        const ruled = d.team.filter((t) => t.state === 'active' && RULE_ROLES.includes(t.roleKey ?? ''));
        if (ruled.length || rules.workspace.length) lines.push('RULES (Do\'s & don\'ts each assistant must follow when it drafts):');
        if (rules.workspace.length) lines.push(`- Every assistant: ${rules.workspace.slice(0, MAX_RULES_PER_ASSISTANT).map((r) => JSON.stringify(r)).join('; ')}`);
        for (const t of ruled) {
            const own = rules.byAssistant.get(t.id) ?? [];
            lines.push(`- ${t.name} (assistantId ${t.id}): ${own.length ? own.slice(0, MAX_RULES_PER_ASSISTANT).map((r) => JSON.stringify(r)).join('; ') : 'none of its own'}`);
        }
    }
    lines.push(
        'Compare each key detail and rule with the business description, Products & Services, the approved plan and this week\'s results. A detail is NOT relevant only when it clearly no longer fits: pillars or topics that leave out a product or service they now sell, or are about something they no longer do; an audience or core message that contradicts the business description or plan; a rule naming an old offer, price, product or audience. Different wording is not a reason. If unsure, say nothing.',
        'For each one that is blank or no longer fits: say so under "Key details" in one sentence each, with what it should cover. If the facts in the workspace let you write a better value for a set-up answer, propose card C (setup_field_proposal) with the WHOLE new value. Otherwise — and always for a rule or Business Information — add it to "keyDetails" so the user gets a Take Me There button.',
        `"keyDetails": [{"place": one of ${KEY_DETAIL_PLACES.map((p) => `"${p}"`).join(', ')}, "assistantId": <its id, for an assistant's page>, "key": "<the set-up key, or \\"rules\\">", "summary": "<one sentence: what to check there and why>"}] — at most ${MAX_KEY_DETAIL_CARDS}; [] when every key detail is filled in and still fits.`,
    );
    return lines;
}

/** One Take Me There button the review adds, and the page it opens (to skip doubles). */
export interface KeyDetailCard { card: TakeMeThereCard; assistantId: number | null; place: string }

const listLabels = (n: string[]) => (n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);

/**
 * Pure: the review's Take Me There buttons — one per page (an assistant's card, or a Business
 * Information tab), at most MAX_KEY_DETAIL_CARDS. The model's relevance items first (checked against
 * the closed list and the team), then the blank fields it didn't cover, grouped by page. A field that
 * already has a setup_field_proposal card (`suggested`, "<assistantId>:<key>") needs no button.
 */
export function keyDetailCards(
    modelItems: unknown,
    gaps: KeyFieldGap[],
    team: MentorSnapshotData['team'],
    suggested: string[] = [],
): KeyDetailCard[] {
    const active = team.filter((t) => t.state === 'active').map((t) => ({ id: t.id, name: t.name }));
    const done = new Set(suggested);
    const out: KeyDetailCard[] = [];
    const add = (raw: { place?: unknown; assistantId?: unknown; summary?: unknown }) => {
        if (out.length >= MAX_KEY_DETAIL_CARDS) return;
        const place = String(raw.place ?? '');
        if (!(KEY_DETAIL_PLACES as readonly string[]).includes(place)) return;
        const card = buildTakeMeThereCard(raw, active);
        if ('error' in card || !card.summary) return;
        if (out.some((c) => c.place === place && c.assistantId === card.assistantId)) return;
        out.push({ card, assistantId: card.assistantId, place });
    };
    for (const it of Array.isArray(modelItems) ? modelItems : []) {
        if (!it || typeof it !== 'object') continue;
        const o = it as Record<string, unknown>;
        if (typeof o.summary !== 'string' || !o.summary.trim()) continue;
        if (typeof o.key === 'string' && done.has(`${Number(o.assistantId)}:${o.key.trim()}`)) continue;
        add(o);
    }
    const groups = new Map<string, KeyFieldGap[]>();
    for (const g of gaps) {
        if (g.assistantId != null && done.has(`${g.assistantId}:${g.key}`)) continue;
        const k = `${g.assistantId ?? 'biz'}|${g.place}`;
        groups.set(k, [...(groups.get(k) ?? []), g]);
    }
    for (const list of groups.values()) {
        const g = list[0];
        const summary = list.length === 1 ? g.text
            : g.assistantId != null
                ? `${g.assistant}'s ${listLabels(list.map((x) => `"${x.label}"`))} are blank, so it guesses when it writes.`
                : `${listLabels(list.map((x) => x.label))} are empty in Business Information, and your assistants write from them.`;
        add({ place: g.place, assistantId: g.assistantId ?? undefined, summary });
    }
    return out;
}
