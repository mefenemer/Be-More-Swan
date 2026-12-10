/**
 * The owner's OWN script for a video (prod #129, 2026-12-10): words they typed and want spoken exactly.
 *
 * Before this, a script could only travel as "notes" (`feedback`), which video-projects.ts cut to 600
 * characters and the planner treated as advice. The owner's 740-character script lost its last sentences
 * (and "make it 60 seconds"), the 30-second word budget then made the planner cut the rest, and the
 * owner's words were rewritten four times. Now the script is its own field: the length grows to fit it,
 * and whatever the planner returns, the scenes end up carrying exactly these words. Pure.
 */
import type { Scene, Storyboard, VideoBrief } from './storyboard';
import { VIDEO_LENGTHS, isLongLength, maxLineChars, wordsPerSecondFor } from './storyboard';
import { VIDEO_NOTES_MAX_CHARS } from './storyboard';
export { VIDEO_NOTES_MAX_CHARS, ownScriptBlock } from './storyboard';
import { VOICEOVER_MAX_CHARS, LONG_VOICEOVER_MAX_CHARS } from './tts';

/** The most characters an owner's script may have for this brief: what one voiceover can say. */
export function ownScriptMaxChars(brief: Pick<VideoBrief, 'lengthS'>): number {
    return isLongLength(brief.lengthS) ? LONG_VOICEOVER_MAX_CHARS : VOICEOVER_MAX_CHARS;
}

/** The owner's script tidied for speech: spaces and line breaks become single spaces. Words untouched. */
export function cleanOwnScript(raw: unknown): string {
    return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
}

export const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/** Same words in the same order? Spacing aside. */
export function sameWords(a: string, b: string): boolean {
    return cleanOwnScript(a) === cleanOwnScript(b);
}

/**
 * The length a short video needs to speak this script: the asked or current length, or the next one up
 * when the words would run more than a fifth over it (scriptOverBudget's allowance). A long video keeps
 * its length. `null` = even 60 seconds is too short — the caller says so; nothing is cut.
 */
export function lengthForOwnScript(brief: Pick<VideoBrief, 'lengthS' | 'voiceover' | 'voice'>, script: string): VideoBrief['lengthS'] | null {
    if (isLongLength(brief.lengthS)) return brief.lengthS;
    const words = wordCount(script);
    const pace = wordsPerSecondFor(brief);
    const fits = (s: number) => words <= Math.round(s * pace) * 1.2;
    for (const s of VIDEO_LENGTHS) if (s >= brief.lengthS && fits(s)) return s;
    return null;
}

/** Where the script may break between scenes: after a sentence (best), a clause, or any word. */
function breakPoints(script: string): Array<{ at: number; weight: number }> {
    const out: Array<{ at: number; weight: number }> = [];
    for (const m of script.matchAll(/\s+/g)) {
        const at = m.index ?? 0;
        const before = script.slice(Math.max(0, at - 2), at);
        const weight = /[.!?…]["')\]’”]?$/.test(before) ? 3 : /[,;:—–-]$/.test(before) ? 2 : 1;
        out.push({ at, weight });
    }
    return out;
}

/**
 * The script split into `n` lines, in order, no word changed, added or dropped. Each break goes at the
 * best place near an even share — a sentence end if one is close, else a clause, else a word — and no
 * line is longer than `max` characters when that is possible. Fewer words than lines → fewer lines.
 */
export function splitOwnScript(script: string, n: number, max: number): string[] {
    const text = cleanOwnScript(script);
    if (!text) return [];
    const points = breakPoints(text);
    const lines = Math.max(1, Math.min(n, points.length + 1));
    const cuts: number[] = [];
    let start = 0;
    let first = 0;                                         // index of the first break after `start`
    for (let k = 1; k < lines; k++) {
        const target = start + (text.length - start) / (lines - k + 1);
        const reach = (text.length - start) / (lines - k + 1) * 0.45;
        // Leave a break for every line still to come after this one.
        const last = points.length - (lines - k);
        const open = points.slice(first, last + 1);
        const fitting = open.filter((p) => p.at - start <= max);
        const pool = fitting.length ? fitting : open;
        if (!pool.length) break;
        const off = (p: { at: number }) => Math.abs(p.at - target);
        const best = pool.reduce((a, b) => {
            const sa = (off(a) <= reach ? a.weight * 1000 : 0) - off(a);
            const sb = (off(b) <= reach ? b.weight * 1000 : 0) - off(b);
            return sb > sa ? b : a;
        });
        cuts.push(best.at);
        start = best.at;
        first = points.indexOf(best) + 1;
    }
    const out: string[] = [];
    let from = 0;
    for (const c of cuts) { out.push(text.slice(from, c).trim()); from = c; }
    out.push(text.slice(from).trim());
    return out.filter(Boolean);
}

/**
 * The storyboard with the owner's script as its voiceover, word for word. If the planner already
 * spoke exactly these words it is returned as it is; otherwise the script is laid over its scenes in
 * order (pictures, on-screen words and timing kept) — never the planner's own rewording.
 */
export function withOwnScript(sb: Storyboard, script: string, brief: Pick<VideoBrief, 'lengthS'>): { storyboard: Storyboard; replaced: boolean } {
    const spoken = sb.scenes.map((s) => s.voiceover).filter(Boolean).join(' ');
    if (sameWords(spoken, script)) return { storyboard: sb, replaced: false };
    const lines = splitOwnScript(script, sb.scenes.length, maxLineChars(brief));
    const scenes: Scene[] = sb.scenes.slice(0, Math.max(lines.length, 1)).map((s, i) => ({ ...s, voiceover: lines[i] ?? '' }));
    return { storyboard: { ...sb, scenes }, replaced: true };
}

export type WordsChange =
    | { ok: true; feedback: string; script: string | null; lengthS: VideoBrief['lengthS'] }
    | { ok: false; error: string };

/**
 * What a "Plan it again" or "Rewrite the words" asks for, read from the request: notes, the owner's own
 * script and a length. Too long is REFUSED with a reason, never cut (the cut is what lost #129's words).
 * A script makes the length grow to the shortest one that speaks it.
 */
export function readWordsChange(body: { feedback?: unknown; script?: unknown; lengthS?: unknown }, brief: VideoBrief): WordsChange {
    const feedback = typeof body.feedback === 'string' ? body.feedback.trim() : '';
    if (feedback.length > VIDEO_NOTES_MAX_CHARS) {
        return { ok: false, error: `Those notes are ${feedback.length.toLocaleString('en-GB')} characters — the most is ${VIDEO_NOTES_MAX_CHARS.toLocaleString('en-GB')}. Shorten them, or give the exact words as the script.` };
    }
    const asked = Number(body.lengthS);
    let lengthS: VideoBrief['lengthS'] = (VIDEO_LENGTHS as readonly number[]).includes(asked) && !isLongLength(brief.lengthS)
        ? asked as VideoBrief['lengthS'] : brief.lengthS;
    const script = cleanOwnScript(body.script) || null;
    if (!script) return { ok: true, feedback, script: null, lengthS };
    if (!brief.voiceover) return { ok: false, error: 'This video has no voiceover, so there is no script to speak. Put the words on screen with a scene change instead.' };
    const max = ownScriptMaxChars({ lengthS });
    if (script.length > max) {
        return { ok: false, error: `Your script is ${script.length.toLocaleString('en-GB')} characters — one voiceover can say at most ${max.toLocaleString('en-GB')}. Shorten it and send it again.` };
    }
    const fits = lengthForOwnScript({ ...brief, lengthS }, script);
    if (!fits) {
        const most = Math.round(60 * wordsPerSecondFor(brief) * 1.2);
        return { ok: false, error: `Your script is ${wordCount(script)} words — longer than a 60-second video can speak (about ${most} words). Shorten it and send it again.` };
    }
    lengthS = fits;
    return { ok: true, feedback, script, lengthS };
}
