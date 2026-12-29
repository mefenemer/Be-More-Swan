// src/config/flyer-vocab.ts
// A printed flyer's words and paper — docs/brand-designer-flyers-plan.md §3.1. One normaliser, shared
// by the Briefs tab, the chat card and the word-drafting job, so a flyer means the same thing
// whichever door it came in by (the same rule as normaliseBrief in visual-brief-vocab.ts).
//
// Pure: no DB, no renderer. src/lib/flyer.ts draws what this returns.

export const PAPER_SIZES = ['A5', 'A4', 'A6', 'DL'] as const;
export type PaperSize = typeof PAPER_SIZES[number];

/** Trim size in millimetres (portrait) and what the form calls it. */
export const PAPER_SPECS: Record<PaperSize, { widthMm: number; heightMm: number; label: string }> = {
    A5: { widthMm: 148, heightMm: 210, label: 'A5 (148 × 210 mm) — the usual handout' },
    A4: { widthMm: 210, heightMm: 297, label: 'A4 (210 × 297 mm) — a poster or notice' },
    A6: { widthMm: 105, heightMm: 148, label: 'A6 (105 × 148 mm) — a postcard' },
    DL: { widthMm: 99, heightMm: 210, label: 'DL (99 × 210 mm) — a slim leaflet' },
};

export const DEFAULT_PAPER_SIZE: PaperSize = 'A5';

/** What a print shop asks for: 3 mm of picture past every trimmed edge. */
export const PRINT_BLEED_MM = 3;

// ⚠️ photo_full is no longer drawn by a new round (the words' panel covered most of the photo — Love
// Cat Studio, 2026-11-05). It stays because a page already drawn in it can still be approved, and its
// PDF has to match the preview the user chose.
export const FLYER_LAYOUTS = ['photo_top', 'photo_framed', 'type_only', 'photo_full'] as const;
export type FlyerLayout = typeof FLYER_LAYOUTS[number];

export const FLYER_LAYOUT_LABELS: Record<FlyerLayout, string> = {
    photo_top: 'Photo at the top',
    photo_framed: 'Framed photo',
    type_only: 'Words only',
    photo_full: 'Full-page photo',
};

/** Layouts that need a photo. A round with no photo still draws the rest. */
export const PHOTO_LAYOUTS: readonly FlyerLayout[] = ['photo_top', 'photo_framed', 'photo_full'];

/** Field limits — what the form enforces and the normaliser clips to. */
export const FLYER_LIMITS = {
    headline: 80,
    subheading: 160,
    point: 110,
    points: 3,
    offer: 100,
    callToAction: 80,
    dateLine: 80,
    phone: 40,
    email: 120,
    website: 120,
    address: 160,
    qrUrl: 500,
    qrLabel: 60,
    // A handout (Fix pipeline #138): headed groups of questions. Generous, because these are the user's own words
    // and anything past a limit is said, never dropped in silence (flyerWordsCut).
    intro: 600,
    sections: 4,
    sectionHeading: 80,
    questions: 6,
    totalQuestions: 12,
    question: 260,
    closing: 400,
} as const;

export interface FlyerContact { phone: string | null; email: string | null; website: string | null; address: string | null }

/** One headed group on a handout: "About your days", then its questions. */
export interface FlyerSection { heading: string | null; questions: string[] }

export interface FlyerContent {
    headline: string;
    subheading: string | null;
    /** At most FLYER_LIMITS.points — a flyer with six bullet points is a leaflet nobody reads. */
    points: string[];
    offer: string | null;
    callToAction: string | null;
    /** An event date or opening times, as the user wrote it. Never parsed. */
    dateLine: string | null;
    contact: FlyerContact;
    /** Where the QR code points, or null for no QR. Only http(s). */
    qr: { url: string; label: string | null } | null;
    /** A handout to work through (Fix pipeline #138). Absent on an ordinary flyer. */
    intro?: string | null;
    sections?: FlyerSection[];
    closing?: string | null;
    /** Rules to write on under each question, where the paper has room. On unless turned off. */
    writingSpace?: boolean;
}

/**
 * A page to read or work through is laid out as a handout: a quiet title, a shallow photo, room to write. An introduction
 * or closing words alone count too: only this layout draws them, and a saved word must never be missing from the page.
 */
export function isHandout(c: Pick<FlyerContent, 'sections' | 'intro' | 'closing'>): boolean {
    return !!(c.sections?.length || c.intro || c.closing);
}

/** The fields the drafting model may write. Contact details and the QR never come from a model. */
export const MODEL_WRITTEN_FIELDS = ['headline', 'subheading', 'points', 'callToAction', 'intro', 'sections', 'closing', 'writingSpace'] as const;

function text(v: unknown, max: number): string | null {
    if (typeof v !== 'string') return null;
    const t = v.replace(/\s+/g, ' ').trim();
    return t ? t.slice(0, max) : null;
}

function sectionsOf(v: unknown): FlyerSection[] {
    let left: number = FLYER_LIMITS.totalQuestions;
    const out: FlyerSection[] = [];
    for (const raw of Array.isArray(v) ? v : []) {
        if (!raw || typeof raw !== 'object' || out.length >= FLYER_LIMITS.sections || left <= 0) continue;
        const s = raw as Record<string, unknown>;
        const questions = (Array.isArray(s.questions) ? s.questions : [])
            .map((q) => text(q, FLYER_LIMITS.question)).filter((q): q is string => !!q)
            .slice(0, Math.min(FLYER_LIMITS.questions, left));
        if (!questions.length) continue;   // a heading with nothing under it is the fault #138 reported
        left -= questions.length;
        out.push({ heading: text(s.heading, FLYER_LIMITS.sectionHeading), questions });
    }
    return out;
}

/** An http(s) URL, or null. A bare host ("lovecat.co.uk") is given https://. Nothing else is guessed. */
export function cleanQrUrl(v: unknown): string | null {
    const raw = text(v, FLYER_LIMITS.qrUrl);
    if (!raw) return null;
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
    try {
        const u = new URL(withScheme);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
        if (!u.hostname.includes('.')) return null;
        return u.toString();
    } catch { return null; }
}

/**
 * Turn untrusted flyer words (a form, a chat card, the drafting model) into ones the renderer can
 * draw. Returns an error instead when there is nothing to draw — a flyer needs a headline.
 */
export function normaliseFlyerContent(raw: unknown): { ok: true; content: FlyerContent } | { ok: false; error: string } {
    const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const headline = text(r.headline, FLYER_LIMITS.headline);
    if (!headline) return { ok: false, error: 'A flyer needs a headline.' };
    const points = (Array.isArray(r.points) ? r.points : [])
        .map((p) => text(p, FLYER_LIMITS.point))
        .filter((p): p is string => !!p)
        .slice(0, FLYER_LIMITS.points);
    const c = r.contact && typeof r.contact === 'object' ? r.contact as Record<string, unknown> : {};
    const q = r.qr && typeof r.qr === 'object' ? r.qr as Record<string, unknown> : null;
    const qrUrl = q ? cleanQrUrl(q.url) : null;
    const sections = sectionsOf(r.sections);
    const intro = text(r.intro, FLYER_LIMITS.intro);
    const closing = text(r.closing, FLYER_LIMITS.closing);
    return {
        ok: true,
        content: {
            headline,
            subheading: text(r.subheading, FLYER_LIMITS.subheading),
            points,
            offer: text(r.offer, FLYER_LIMITS.offer),
            callToAction: text(r.callToAction, FLYER_LIMITS.callToAction),
            dateLine: text(r.dateLine, FLYER_LIMITS.dateLine),
            contact: {
                phone: text(c.phone, FLYER_LIMITS.phone),
                email: text(c.email, FLYER_LIMITS.email),
                website: text(c.website, FLYER_LIMITS.website),
                address: text(c.address, FLYER_LIMITS.address),
            },
            qr: qrUrl ? { url: qrUrl, label: text(q?.label, FLYER_LIMITS.qrLabel) } : null,
            // Only on a handout, so an ordinary flyer is stored exactly as before.
            ...(intro ? { intro } : {}),
            ...(sections.length ? { sections, writingSpace: r.writingSpace !== false } : {}),
            ...(closing ? { closing } : {}),
        },
    };
}

/** Every word on the page that someone wrote, for the wording check. Not the contact details. */
export function flyerWordList(c: FlyerContent): string[] {
    return [c.headline, c.subheading, c.intro, ...c.points, ...(c.sections ?? []).flatMap((s) => [s.heading, ...s.questions]), c.closing, c.offer, c.callToAction, c.dateLine]
        .filter((t): t is string => !!t);
}

/** The parts of the words given that a flyer cannot keep, in the user's words. Empty when it keeps them all. */
function wordsPastLimits(raw: unknown): string[] {
    const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const len = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().length : 0);
    const cut: string[] = [];
    const check = (key: 'headline' | 'subheading' | 'intro' | 'closing' | 'callToAction' | 'dateLine', label: string) => {
        if (len(r[key]) > FLYER_LIMITS[key]) cut.push(`${label} (${FLYER_LIMITS[key]} characters at most)`);
    };
    check('headline', 'the headline'); check('subheading', 'the subheading'); check('intro', 'the introduction');
    const points = (Array.isArray(r.points) ? r.points : []).filter((p) => len(p));
    if (points.length > FLYER_LIMITS.points || points.some((p) => len(p) > FLYER_LIMITS.point)) cut.push(`the points (${FLYER_LIMITS.points} at most, ${FLYER_LIMITS.point} characters each)`);
    const given = (Array.isArray(r.sections) ? r.sections : []).filter((s): s is Record<string, unknown> => !!s && typeof s === 'object');
    const asked = given.flatMap((s) => (Array.isArray(s.questions) ? s.questions : []).filter((q) => len(q)));
    const kept = sectionsOf(r.sections);
    if (given.some((s) => len(s.heading) && !(Array.isArray(s.questions) && s.questions.some((q) => len(q))))) cut.push('a heading with no questions under it');
    if (kept.reduce((n, s) => n + s.questions.length, 0) < asked.length
        || asked.some((q) => len(q) > FLYER_LIMITS.question) || given.some((s) => len(s.heading) > FLYER_LIMITS.sectionHeading)) {
        cut.push(`the questions (${FLYER_LIMITS.sections} headings and ${FLYER_LIMITS.totalQuestions} questions at most, ${FLYER_LIMITS.questions} under each heading, ${FLYER_LIMITS.question} characters each)`);
    }
    check('closing', 'the closing words'); check('callToAction', 'the call to action'); check('dateLine', 'the date line');
    return cut;
}

/**
 * What a flyer could not keep of the words it was given, or null when it kept them all.
 * Fix pipeline #138: a handout's last three questions were cut off and nobody was told.
 */
export function flyerWordsCut(raw: unknown): string | null {
    const cut = wordsPastLimits(raw);
    return cut.length ? `Some of your words did not fit and were left out: ${cut.join('; ')}. Please check them on the brief.` : null;
}

/** The same check for the form, which refuses to save rather than drop words: what the user typed is still in front of them. */
export function flyerWordsRefusal(raw: unknown): string | null {
    const cut = wordsPastLimits(raw);
    return cut.length ? `Not saved yet, because some words would be left out: ${cut.join('; ')}. Start each question with a dash, shorten what is too long, then save again.` : null;
}

export function paperSizeOf(v: unknown): PaperSize | null {
    return (PAPER_SIZES as readonly string[]).includes(String(v)) ? v as PaperSize : null;
}

/** Everything the browser needs for the flyer form — sent with `list`, never hand-copied. */
export function flyerVocabForClient() {
    return {
        paperSizes: PAPER_SIZES.map((k) => ({ key: k, ...PAPER_SPECS[k] })),
        defaultPaperSize: DEFAULT_PAPER_SIZE,
        layouts: FLYER_LAYOUTS.map((k) => ({ key: k, label: FLYER_LAYOUT_LABELS[k] })),
        limits: FLYER_LIMITS,
    };
}
