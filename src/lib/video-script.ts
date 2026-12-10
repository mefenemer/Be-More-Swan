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
import { VIDEO_LENGTHS, isLongLength, maxLineChars, maxScenesFor, minScenesFor, wordsPerSecondFor } from './storyboard';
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
    // Best breaks over the whole script (a greedy pick could leave the last line over `max` — review of
    // #1094). Positions: 0, every break, the end. A line over `max` costs more than any other choice, so
    // it only happens when nothing else fits; then even lines, then sentence ends, then clauses.
    const at = [0, ...points.map((p) => p.at), text.length];
    const weight = [0, ...points.map((p) => p.weight), 3];
    const share = text.length / lines;
    const cost = (a: number, b: number) => {
        const len = at[b] - at[a];
        const over = len > max ? 1e9 + (len - max) * 1e3 : 0;
        const breakPenalty = b === at.length - 1 ? 0 : weight[b] === 3 ? 0 : weight[b] === 2 ? 0.5 : 1.5;
        return over + ((len - share) / share) ** 2 + breakPenalty;
    };
    const last = at.length - 1;
    // best[k][j]: cheapest way to end line k at position j; from[k][j]: where that line began.
    const best: number[][] = Array.from({ length: lines + 1 }, () => new Array(at.length).fill(Infinity));
    const from: number[][] = Array.from({ length: lines + 1 }, () => new Array(at.length).fill(-1));
    best[0][0] = 0;
    for (let k = 1; k <= lines; k++) {
        for (let j = k; j <= last - (lines - k); j++) {
            for (let i = j - 1; i >= k - 1; i--) {
                if (best[k - 1][i] === Infinity) continue;
                // Far longer than a line can be and something shorter already fits: stop looking back.
                if (at[j] - at[i] > max * 2 && best[k][j] < 1e9) break;
                const c = best[k - 1][i] + cost(i, j);
                if (c < best[k][j]) { best[k][j] = c; from[k][j] = i; }
            }
        }
    }
    const cuts: number[] = [];
    for (let k = lines, j = last; k > 0; k--) { cuts.unshift(j); j = from[k][j]; }
    const out: string[] = [];
    let prev = 0;
    for (const c of cuts) { out.push(text.slice(at[prev], at[c]).trim()); prev = c; }
    return out.filter(Boolean);
}

/**
 * The storyboard with the owner's script as its voiceover, word for word. If the planner already
 * spoke exactly these words it is returned as it is; otherwise the script is laid over its scenes in
 * order (pictures, on-screen words and timing kept) — never the planner's own rewording.
 */
export function withOwnScript(sb: Storyboard, script: string, brief: Pick<VideoBrief, 'lengthS' | 'countdown'>, opts: { canAddScenes?: boolean } = {}): { storyboard: Storyboard; replaced: boolean; fits: boolean } {
    const spoken = sb.scenes.map((s) => s.voiceover).filter(Boolean).join(' ');
    const max = maxLineChars(brief);
    if (sameWords(spoken, script) && sb.scenes.every((s) => (s.voiceover ?? '').length <= max)) return { storyboard: sb, replaced: false, fits: true };
    // A countdown's scenes ARE its items (hook, #N … #1, close): showing one twice would show "#3" twice,
    // and dropping one would change the count (review of #1094). Its scenes stay as planned.
    const canChangeScenes = !!opts.canAddScenes && !brief.countdown;
    let scenes: Scene[] = sb.scenes.map((s) => ({ ...s }));
    let lines = splitOwnScript(script, scenes.length, max);
    // A FRESH plan with too few scenes for the words: the longest line's scene is shown twice (same
    // picture), until every line fits or the video has its most scenes. Ids are renumbered as
    // enforceStoryboard does — nothing is made for a fresh plan yet, so no asset is keyed to the old ids.
    // A words-only rewrite keeps its scenes; readWordsChange refuses a script that can't fit them.
    while (canChangeScenes && lines.some((l) => l.length > max) && scenes.length < maxScenesFor(brief)) {
        const at = lines.reduce((b, l, i) => (l.length > lines[b].length ? i : b), 0);
        scenes.splice(at + 1, 0, { ...scenes[at] });
        scenes = scenes.map((s, i) => ({ ...s, id: `s${i + 1}` }));
        lines = splitOwnScript(script, scenes.length, max);
    }
    // Every scene keeps a line: readWordsChange asks for a word a scene (at least minScenesFor on a fresh
    // plan), so a fresh plan with more scenes than words loses only the spare ones, never below the minimum.
    if (canChangeScenes && lines.length < scenes.length) scenes = scenes.slice(0, lines.length);
    const fits = lines.length === scenes.length && lines.every((l) => l.length <= max);
    scenes = scenes.map((s, i) => ({ ...s, voiceover: lines[i] ?? '' }));
    return { storyboard: { ...sb, scenes }, replaced: true, fits };
}

/** Does this script fit `scenes` lines of at most the brief's line length? */
export function scriptFitsScenes(script: string, scenes: number, brief: Pick<VideoBrief, 'lengthS'>): boolean {
    const lines = splitOwnScript(script, scenes, maxLineChars(brief));
    return lines.length === scenes && lines.every((l) => l.length <= maxLineChars(brief));
}

export type WordsChange =
    | { ok: true; feedback: string; script: string | null; lengthS: VideoBrief['lengthS'] }
    | { ok: false; error: string };

/**
 * What a "Plan it again" or "Rewrite the words" asks for, read from the request: notes, the owner's own
 * script and a length. Too long is REFUSED with a reason, never cut (the cut is what lost #129's words).
 * A script makes the length grow to the shortest one that speaks it.
 */
export function readWordsChange(body: { feedback?: unknown; script?: unknown; lengthS?: unknown }, brief: VideoBrief, opts: { keepScenes?: number } = {}): WordsChange {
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
    // A word for every scene (a fresh plan has at least minScenesFor; a rewrite keeps its scenes), and a
    // rewrite's lines must each fit a scene — never cut later (review of #1094).
    const scenes = opts.keepScenes ?? minScenesFor(brief);
    if (wordCount(script) < scenes) {
        return { ok: false, error: `Your script is ${wordCount(script)} word${wordCount(script) === 1 ? '' : 's'} — this video needs at least ${scenes}, one for each scene. Add to it and send it again.` };
    }
    if (opts.keepScenes && !scriptFitsScenes(script, opts.keepScenes, { lengthS })) {
        return { ok: false, error: `Your script is too long for this video's ${opts.keepScenes} scenes (at most ${maxLineChars({ lengthS })} characters a scene). Send it with “Plan it again” instead, which can add scenes, or shorten it.` };
    }
    return { ok: true, feedback, script, lengthS };
}
