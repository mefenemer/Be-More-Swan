// src/utils/chat-post-action.ts
// The Social Media chat's hands on posts that ALREADY exist: approve, reject, try a failed one
// again, move one to another time, remove one nobody wants, bring back one removed or rejected, and
// make one shorter or longer, or turn a Top list post into a carousel.
//
// ── Why ──────────────────────────────────────────────────────────────────────────────────────────
// Every capability is meant to be reachable from the GUI and from chat, through the same server
// action. The chat could draft new posts and read its whole queue (content-snapshot.ts), but told
// the user it could not approve, reject, retry or reschedule any of them — the Posts tab was the
// only way, so "approve Thursday's post" got a refusal and directions.
//
// ── How ──────────────────────────────────────────────────────────────────────────────────────────
// The model never acts. It proposes a `post_action_proposal` naming a post by the "#id" its post
// list shows. This module checks that proposal against the database — the post must be this
// assistant's, in this organisation, and in a state the action applies to — and replaces whatever
// the model said about the post with what is actually true (its platforms, status, time, wording).
// The card in disruptive-ui-registry.js shows those facts; only the user's click acts, and the click
// calls the SAME endpoints the Posts tab does (approve-post, reject-post, retry-failed-post,
// reschedule-post-chat, scheduled-posts DELETE for remove, restore-post for restore, make-carousel for carousel, rewrite-post-text + scheduled-posts PATCH
// for shorter / longer — the post editor's own two buttons; video-projects `from_post` for video_version, the Review
// Queue's "Make a video version"), so every gate those apply — a disconnected account, an open compliance
// warning, a time in the past — applies here too. Nothing here writes.
//
// A cross-post is one post on several platforms, one row each. The Posts tab acts on the whole
// group, so the card does too: `postIds` are the rows of the group that the action applies to.
// Except `remove` with `only` (prod #132): "stop it going to Facebook" names platforms, and the card
// then takes out only those rows — the others keep their booking. Without `only`, remove still takes
// the whole post, and the card says so by listing every platform it removes.
//
// ⚠️ Never throws.

import { and, eq, or } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { scheduledPosts } from '../../db/schema';
import { cleanScript, isVoiceId, DEFAULT_VOICE, VOICES } from '../lib/tts';
import { normalizeCaptionStyle, type CaptionStyle } from '../lib/captions';
import { carouselFormatFor, carouselSlideTexts } from './top-lists';

type Db = ReturnType<typeof getDb>;

export const POST_ACTION_PROPOSAL_TYPE = 'post_action_proposal';
export const POST_ACTIONS = ['approve', 'reject', 'retry', 'reschedule', 'remove', 'shorter', 'longer', 'video_version', 'voiceover', 'captions', 'time_text', 'restore', 'carousel'] as const;
export type PostAction = typeof POST_ACTIONS[number];

/** Which rows each action applies to — the statuses its endpoint accepts. */
export const ACTIONABLE: Record<PostAction, readonly string[]> = {
    // approve-post: draft / in_review / pending_approval only.
    approve: ['draft', 'pending_approval', 'in_review'],
    // reject-post refuses rejected / published / cancelled and takes the group itself; listed
    // positively here so a publishing or failed row is never offered for rejection from chat.
    reject: ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled', 'paused', 'paused_credits'],
    // retry-failed-post: 'failed' only.
    retry: ['failed'],
    // reschedule-post-chat: RESCHEDULABLE.
    reschedule: ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled'],
    // scheduled-posts DELETE (the Review tab's Remove): anything not yet out. 'publishing' is left
    // off — it is mid-send, and the bulk path refuses it too.
    remove: ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled', 'paused', 'paused_credits', 'failed'],
    // rewrite-post-text + scheduled-posts PATCH, which refuses only a published post. 'publishing'
    // is left off: it is mid-send, and changing the words now would race the publisher.
    shorter: ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled', 'paused', 'paused_credits', 'failed'],
    longer: ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled', 'paused', 'paused_credits', 'failed'],
    // video-projects `from_post` (video-handoff.ts): any post that still stands — a published one
    // too, since a video version of a post that did well is the point. Not one that was turned down.
    video_version: ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled', 'publishing', 'published', 'paused', 'paused_credits', 'failed'],
    // The post editor's "Add a voiceover", its captions settings and "Time the text to the voice" —
    // generate-voiceover.ts (post-voiceover.ts), which refuses only a post that is out or withdrawn.
    voiceover: ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled', 'paused', 'paused_credits', 'failed'],
    captions: ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled', 'paused', 'paused_credits', 'failed'],
    time_text: ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled', 'paused', 'paused_credits', 'failed'],
    // restore-post.ts (the post editor's "Bring back"): the two statuses of the Archived column.
    restore: ['rejected', 'cancelled'],
    // make-carousel.ts ("Make it a carousel", Top lists Phase 2): any row whose media can still change
    // (isMediaEditable). Only rows with a live carousel format are kept (Instagram, Threads, LinkedIn,
    // Facebook — carouselFormatFor) — see the platform filter below.
    carousel: ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled', 'paused', 'paused_credits', 'failed'],
};

/** Said on the card when the post is not in a state the action applies to. */
const NOT_NOW: Record<PostAction, string> = {
    approve: 'This post is not waiting for approval, so there is nothing to approve.',
    reject: 'This post can no longer be rejected — it has already gone out, or was already turned down.',
    retry: 'Only a post that failed to publish can be tried again.',
    reschedule: 'This post can’t be moved: it has gone out, failed, or is publishing right now. A failed post is tried again instead — ask to try it again at the time you want.',
    remove: 'This post can’t be removed: it has already gone out, is publishing right now, or was already removed or rejected.',
    shorter: 'This post’s words can’t be changed now: it has already gone out, is publishing, or was removed or rejected.',
    longer: 'This post’s words can’t be changed now: it has already gone out, is publishing, or was removed or rejected.',
    video_version: 'This post was removed or rejected, so there is nothing to make a video from.',
    voiceover: 'This post can’t change now: it has already gone out, is publishing, or was removed or rejected.',
    captions: 'This post can’t change now: it has already gone out, is publishing, or was removed or rejected.',
    time_text: 'This post can’t change now: it has already gone out, is publishing, or was removed or rejected.',
    restore: 'Only a post that was removed or rejected can be brought back, and this one wasn’t.',
    carousel: 'This post can’t become a carousel now: it has already gone out, is publishing, or was removed or rejected — or it isn’t on Instagram, Threads, LinkedIn or Facebook.',
};

const TEXT_MAX = 200;
const REASON_MAX = 500;
const WHEN_MAX = 300; // reschedule-post-chat's own instruction limit

export interface PostActionRequest {
    action: PostAction;
    postId: number;
    /** Reject: what is wrong, in the user's terms. Becomes the redraft's steer (and a rule, if kept). */
    reason: string | null;
    /** Reschedule (required) or retry (optional): the time in the user's own words. reschedule-post-chat
     *  or retry-failed-post reads it; a retry without one goes out on the next run. */
    when: string | null;
    /** Voiceover: what it says (required), in which voice (voice-catalogue.json id). */
    script?: string | null;
    voice?: string | null;
    /** Voiceover / captions: captions on or off, and their look (captions.ts CaptionStyle). */
    captions?: boolean | null;
    captionStyle?: CaptionStyle | null;
    /** Voiceover / captions: also time the post's text boxes to the voice afterwards. */
    timeText?: boolean;
    /** Carousel: false = end on the last numbered point, no closing call-to-action slide (FR#89). */
    closingSlide?: boolean;
    /** Carousel: true = with the user's own My Content photos, picked in the open post editor (FR#90). */
    photos?: boolean;
    /** Remove: only these platforms of the post (prod #132). Absent = every platform of it. */
    only?: string[];
}

/** 'twitter' and 'x' are one platform; everything lower-case. */
const platformKey = (p: unknown) => { const k = String(p ?? '').trim().toLowerCase(); return k === 'twitter' ? 'x' : k; };

/** Shape check on the model's output. Pure. Null when it is not a usable proposal. */
export function postActionFromUiElement(uiElement: unknown): PostActionRequest | null {
    if (!uiElement || typeof uiElement !== 'object') return null;
    const ui = uiElement as Record<string, unknown>;
    if (ui.type !== POST_ACTION_PROPOSAL_TYPE) return null;
    const action = POST_ACTIONS.find((a) => a === ui.action);
    const postId = Number(String(ui.postId ?? '').replace(/^#/, ''));
    if (!action || !Number.isInteger(postId) || postId <= 0) return null;
    const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
    const reason = str(ui.reason, REASON_MAX);
    const when = str(ui.when, WHEN_MAX);
    // An action that cannot be carried out without its input is not a proposal.
    if (action === 'reschedule' && !when) return null;
    const base = { action, postId, reason: action === 'reject' ? reason : null, when: action === 'reschedule' || action === 'retry' ? when : null };
    if (action === 'remove') {
        const only = [...new Set((Array.isArray(ui.only) ? ui.only : []).map(platformKey).filter(Boolean))].slice(0, 10);
        return only.length ? { ...base, only } : base;
    }
    if (action === 'voiceover' || action === 'captions') {
        const script = action === 'voiceover' ? cleanScript(typeof ui.script === 'string' ? ui.script : '') : null;
        if (action === 'voiceover' && (!script || script.length < 5)) return null;
        return {
            ...base, script,
            voice: action === 'voiceover' ? (isVoiceId(ui.voice) ? String(ui.voice) : DEFAULT_VOICE) : null,
            captions: typeof ui.captions === 'boolean' ? ui.captions : action === 'voiceover' ? true : null,
            captionStyle: ui.captionStyle && typeof ui.captionStyle === 'object' ? normalizeCaptionStyle(ui.captionStyle) : null,
            timeText: ui.timeText === true,
        };
    }
    // "End on the last point" (FR#89): only ever false — absent is the usual carousel with its closing slide.
    if (action === 'carousel') {
        return {
            ...base,
            ...(ui.closingSlide === false ? { closingSlide: false } : {}),
            ...(ui.photos === true ? { photos: true } : {}),
        };
    }
    return base;
}

export interface PostActionCard {
    type: typeof POST_ACTION_PROPOSAL_TYPE;
    action: PostAction;
    /** The row the card opens in the Posts tab, and the one reject-post is called with. */
    postId: number;
    /** Rows of the group the action applies to. Empty when `blocked`. */
    postIds: number[];
    platforms: string[];
    status: string;
    /** ISO. */
    publishDate: string | null;
    timezone: string | null;
    text: string;
    reason: string | null;
    when: string | null;
    /** Set when the action does not apply to this post; the card says it and offers no button. */
    blocked: string | null;
    /** Voiceover / captions / time_text — see PostActionRequest. `voiceName` is the catalogue's words for it. */
    script?: string | null;
    voice?: string | null;
    voiceName?: string | null;
    captions?: boolean | null;
    captionStyle?: CaptionStyle | null;
    timeText?: boolean;
    /** Remove of some platforms only (prod #132): the platforms asked for, and those the post keeps. */
    only?: string[];
    keeps?: string[];
    keepsBooked?: boolean;
}

/**
 * Check a proposal against the database and return the card the user confirms — built only from
 * rows, never from the model's description. Null when the post is not this assistant's (or does
 * not exist): the card would otherwise offer to act on something the user cannot see.
 */
export async function resolvePostActionProposal(
    db: Db, organisationId: number, aiAssistantId: number, req: PostActionRequest, timezone?: string | null,
): Promise<PostActionCard | null> {
    try {
        const [post] = await db.select({
            id: scheduledPosts.id, status: scheduledPosts.status, platform: scheduledPosts.platform,
            publishDate: scheduledPosts.publishDate, caption: scheduledPosts.caption, crosspostGroupId: scheduledPosts.crosspostGroupId,
            audioOverlays: scheduledPosts.audioOverlays, imageOverlays: scheduledPosts.imageOverlays,
        })
            .from(scheduledPosts)
            .where(and(eq(scheduledPosts.id, req.postId), eq(scheduledPosts.organisationId, organisationId), eq(scheduledPosts.assistantId, aiAssistantId)))
            .limit(1);
        if (!post) return null;

        const group = post.crosspostGroupId
            ? await db.select({ id: scheduledPosts.id, status: scheduledPosts.status, platform: scheduledPosts.platform })
                .from(scheduledPosts)
                .where(and(
                    eq(scheduledPosts.organisationId, organisationId),
                    eq(scheduledPosts.assistantId, aiAssistantId),
                    or(eq(scheduledPosts.crosspostGroupId, post.crosspostGroupId), eq(scheduledPosts.id, post.id)),
                ))
            : [{ id: post.id, status: post.status, platform: post.platform }];

        const allowed = ACTIONABLE[req.action];
        // A carousel only goes on the rows whose platform has a live carousel format (make-carousel.ts).
        // Remove with `only` (prod #132): just the platforms named, never the rest of the post.
        const only = req.action === 'remove' && req.only?.length ? new Set(req.only.map(platformKey)) : null;
        const rows = group.filter((r) => allowed.includes(r.status)
            && (req.action !== 'carousel' || !!carouselFormatFor(r.platform))
            && (!only || only.has(platformKey(r.platform))));
        // What a scoped remove leaves going out — the card says it, so the user never has to trust the prose.
        const kept = only
            ? group.filter((r) => !only.has(platformKey(r.platform)) && !['published', 'rejected', 'cancelled', 'missed'].includes(r.status))
            : [];
        const keeps = [...new Set(kept.map((r) => r.platform))];
        // "Keep going out as booked" only when every kept row IS booked; in Review, failed or paused they "stay as they are".
        const keepsBooked = kept.length > 0 && kept.every((r) => r.status === 'approved' || r.status === 'scheduled');
        // A scoped remove is about the rows it takes out: their platform and status, not the named row's.
        const asked = only ? group.filter((r) => only.has(platformKey(r.platform))) : [];
        // Named row first: it is the one reschedule-post-chat reads the user's words for, and the
        // others are aligned to the time it resolves (as the review modal does).
        rows.sort((a, b) => (a.id === post.id ? -1 : b.id === post.id ? 1 : a.id - b.id));
        const gist = String(post.caption ?? '').replace(/\s+/g, ' ').trim();
        // A video version needs someone to make it: an active Video Producer (owner, 2026-10-24 — never
        // hand work to an unhired or paused assistant). Loaded lazily: it pulls in the video pipeline.
        let videoBlocked: string | null = null;
        if (req.action === 'video_version' && rows.length) {
            const { activeVideoProducer } = await import('./video-handoff');
            if (!await activeVideoProducer(db, organisationId)) videoBlocked = 'There is no active Video Producer on your team to make it — hire one, or resume yours.';
            else if (gist.length < 10) videoBlocked = 'This post has too few words to make a video from.';
        }
        // Voiceover actions: the same checks the post editor's controls make visible.
        const isVoiceAction = req.action === 'voiceover' || req.action === 'captions' || req.action === 'time_text';
        if (isVoiceAction && rows.length) {
            // A voiceover clip is the one sound clip that carries a `captions` flag (post-voiceover.ts).
            const hasVoice = (Array.isArray(post.audioOverlays) ? post.audioOverlays as Array<{ captions?: unknown }> : []).some((a) => a && typeof a.captions === 'boolean');
            const hasText = (Array.isArray(post.imageOverlays) ? post.imageOverlays as Array<{ text?: unknown }> : []).some((o) => o && String(o.text ?? '').trim());
            if (req.action === 'voiceover') {
                const { orgHasAssistantFeature } = await import('./assistant-capabilities');
                if (!await orgHasAssistantFeature(db, organisationId, 'ai_music_generation')) videoBlocked = 'None of your assistants can add sound to posts, so a voiceover can’t be made.';
                else if (req.timeText && !hasText) req = { ...req, timeText: false };
            } else if (!hasVoice) {
                videoBlocked = 'This post has no voiceover yet. Ask me to add one first, or add it in the post editor.';
            } else if (req.action === 'time_text' && !hasText) {
                videoBlocked = 'This post has no text boxes on it to time.';
            }
        }
        // A carousel is made from the numbered list in the caption: without one there is nothing to slide.
        if (req.action === 'carousel' && rows.length && !carouselSlideTexts(String(post.caption ?? ''))) {
            videoBlocked = 'This post has no numbered list to turn into slides. A carousel needs at least 2 numbered items in the caption.';
        }
        const voice = req.action === 'voiceover' && req.voice ? VOICES.find((v) => v.id === req.voice) : null;

        return {
            type: POST_ACTION_PROPOSAL_TYPE,
            action: req.action,
            postId: rows[0]?.id ?? post.id,
            postIds: rows.map((r) => r.id),
            platforms: only
                ? (rows.length ? [...new Set(rows.map((r) => r.platform))] : asked.length ? [...new Set(asked.map((r) => r.platform))] : [...only])
                : [...new Set((rows.length ? rows : [post]).map((r) => r.platform))],
            status: only ? (rows[0]?.status ?? asked[0]?.status ?? post.status) : post.status,
            publishDate: post.publishDate ? new Date(post.publishDate).toISOString() : null,
            timezone: timezone ?? null,
            text: gist.length > TEXT_MAX ? `${gist.slice(0, TEXT_MAX)}…` : gist,
            reason: req.reason,
            when: req.when,
            blocked: rows.length ? videoBlocked
                : only && !group.some((r) => only.has(platformKey(r.platform)))
                    ? 'This post doesn’t go to that platform, so there is nothing to remove there.'
                    : NOT_NOW[req.action],
            ...(isVoiceAction ? {
                script: req.script ?? null,
                voice: req.voice ?? null,
                voiceName: voice ? (voice.legacy ? voice.label : `${voice.name} · ${voice.label}`) : null,
                captions: req.captions ?? null,
                captionStyle: req.captionStyle ?? null,
                timeText: req.action === 'time_text' ? true : !!req.timeText,
            } : {}),
            ...(req.action === 'carousel' && req.closingSlide === false ? { closingSlide: false } : {}),
            ...(req.action === 'carousel' && req.photos === true ? { photos: true } : {}),
            ...(only ? { only: [...only], keeps, keepsBooked } : {}),
        };
    } catch (err) {
        console.error('[chat-post-action] could not resolve the proposal (non-fatal)', err);
        return null;
    }
}

// ── Reopening a conversation ─────────────────────────────────────────────────────────────────────
// A card is stored with the message and comes back on every reload. Once its post has been dealt
// with — approved, rejected, moved, published — pressing the old button was refused by the endpoint
// and read like an error. So a stored card is checked again when the conversation is loaded, and one
// that no longer applies says what happened to the post instead of offering a button.

const NOW_WORDS: Record<string, string> = {
    draft: 'waiting for approval', pending_approval: 'waiting for approval', in_review: 'waiting for approval',
    approved: 'booked to publish', scheduled: 'booked to publish', publishing: 'publishing right now',
    paused: 'paused', paused_credits: 'paused', published: 'published', failed: 'failed to publish',
    rejected: 'rejected', cancelled: 'withdrawn',
};

/** Re-check every stored post_action_proposal in a transcript. Mutates nothing it is given. */
export async function refreshPostActionCards<M extends { uiElement: unknown }>(
    db: Db, organisationId: number, aiAssistantId: number, messages: M[],
): Promise<M[]> {
    return Promise.all(messages.map(async (m) => {
        const ui = m.uiElement as Record<string, unknown> | null;
        if (!ui || ui.type !== POST_ACTION_PROPOSAL_TYPE) return m;
        const req = postActionFromUiElement(ui);
        if (!req) return m;
        const tz = typeof ui.timezone === 'string' ? ui.timezone : null;
        const now = await resolvePostActionProposal(db, organisationId, aiAssistantId, req, tz);
        // `settled` tells the card this is history, not a refusal: its header says so.
        if (!now) return { ...m, uiElement: { ...ui, postIds: [], settled: true, blocked: 'This post no longer exists.' } };
        if (now.blocked) {
            return { ...m, uiElement: { ...now, settled: true, blocked: `Already dealt with — this post is now ${NOW_WORDS[now.status] ?? now.status}.` } };
        }
        return { ...m, uiElement: now };
    }));
}
