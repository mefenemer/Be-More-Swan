// src/utils/outreach-signature.ts
// The Lead Generator's email signature — typed by the user in the assistant's Operational set-up
// (onboarding_context.outreachSignature) and added to EVERY outreach email that assistant sends:
// the first email, every follow-up, and replies from the Conversations tab.
//
// ⚠️ PLAIN TEXT, deliberately (decided 2026-10-01). Outreach is sent text/plain so it reads as a
// person wrote it and stays out of junk folders (see the outreach-sends-from-tenant-mailbox note). A
// plain-text email has no fonts, so the signature is exactly the lines typed — the recipient's email
// app chooses the typeface. A styled or handwritten signature would need HTML and an image.
//
// ⚠️ APPENDED IN CODE, at the send sites, between the message and the compliance footer — the same
// rule as the footer: a model asked to write a signature paraphrases it, and a reviewer editing the
// draft would have to retype it on every lead. And when one is set, the drafting prompts are told NOT
// to sign off (src/config/sender-identity.ts), or every email would sign twice.

const MAX_LINES = 10;
const MAX_LINE = 120;
const MAX_TOTAL = 800;

/** Clean a typed signature: plain lines only, bounded. Returns '' for none. */
export function normaliseSignature(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    const lines = raw
        // eslint-disable-next-line no-control-regex
        .replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
        .split('\n')
        .map((l) => l.replace(/\s+$/g, '').slice(0, MAX_LINE));
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    // No more than one blank line in a row.
    const out: string[] = [];
    for (const l of lines) { if (!l.trim() && out.length && !out[out.length - 1].trim()) continue; out.push(l); }
    return out.slice(0, MAX_LINES).join('\n').slice(0, MAX_TOTAL);
}

/** The signature from an assistant's onboarding answers, or '' when none is set. */
export function signatureFromContext(ctx: unknown): string {
    const c = (ctx && typeof ctx === 'object' ? ctx : {}) as Record<string, unknown>;
    return normaliseSignature(c.outreachSignature);
}

// ── The fallback: contact details from Business Information (#121, 2026-12-01) ─────────────────
// With no typed signature, the drafting prompts used to say "sign off as <business>" and leave the
// rest to the model. On prod (workspace 41) every model draft then ended "Kind regards,\n<business>"
// — no website, no way to get in touch — and the owner added contact lines by hand to SOME drafts
// in the Review Queue, so the queue held a mix of emails with and without them. The contact details
// are now added in code like a typed signature: built from the business's own name and website, the
// prompts told not to sign off, and appended at every send site. A typed signature still wins.

/** Where an outreach signature came from. */
export type SignatureSource = 'typed' | 'business_info';

export interface OutreachSignature {
    text: string;
    source: SignatureSource;
    /** The business website, so a draft that already carries it is not given a second copy. */
    websiteUrl?: string | null;
    /** The business name, so a model sign-off of "<name>" is replaced rather than repeated. */
    businessName?: string | null;
}

/** The sender's business, as far as a signature needs it (organisations.name / website_url). */
export interface SignatureBusiness {
    name?: string | null;
    websiteUrl?: string | null;
}

function cleanWebsite(raw: unknown): string {
    const w = typeof raw === 'string' ? raw.trim().replace(/\/+$/g, '') : '';
    return /^[^\s]+\.[^\s]+$/.test(w) ? w.slice(0, MAX_LINE) : '';
}

/** The sign-off built from Business Information: a closing line, the business name, its website. */
export function businessInfoSignature(biz: SignatureBusiness | null | undefined): string {
    const name = typeof biz?.name === 'string' ? biz.name.trim().slice(0, MAX_LINE) : '';
    const website = cleanWebsite(biz?.websiteUrl);
    if (!name && !website) return '';
    return normaliseSignature(['Kind regards,', name, website].filter(Boolean).join('\n'));
}

/**
 * The signature every outreach email from this assistant carries: the one typed in its Operational
 * set-up, else one built from Business Information. Null only when neither exists.
 */
export function outreachSignatureFor(ctx: unknown, biz: SignatureBusiness | null | undefined): OutreachSignature | null {
    const typed = signatureFromContext(ctx);
    if (typed) return { text: typed, source: 'typed' };
    const text = businessInfoSignature(biz);
    if (!text) return null;
    const businessName = typeof biz?.name === 'string' ? biz.name.trim() || null : null;
    return { text, source: 'business_info', websiteUrl: cleanWebsite(biz?.websiteUrl) || null, businessName };
}

/**
 * The signature carried on a loaded SenderIdentity (src/utils/sender-identity.ts), typed or the
 * Business Information fallback — for the send sites that already hold the sender.
 */
export function senderSignature(sender: {
    signature?: string | null; signatureSource?: SignatureSource | null; businessName?: string | null; websiteUrl?: string | null;
}): OutreachSignature | null {
    const text = normaliseSignature(sender.signature);
    if (text) {
        return sender.signatureSource === 'business_info'
            ? { text, source: 'business_info', websiteUrl: cleanWebsite(sender.websiteUrl) || null, businessName: sender.businessName || null }
            : { text, source: 'typed' };
    }
    return outreachSignatureFor(null, { name: sender.businessName, websiteUrl: sender.websiteUrl });
}

// A closing line a model (or an older draft) ends with: "Kind regards," / "Best," / "Thanks!" …
const CLOSING_LINE = /^(kind|best|warm|warmest|many)?\s*(regards|wishes|thanks|thank you)?[,.!]?$|^(best|thanks|cheers|sincerely|yours sincerely|yours|all the best|speak soon)[,.!]?$/i;

/**
 * The message, then the signature. Idempotent: a draft whose author already pasted the signature in
 * is not given a second copy.
 *
 * For the Business Information fallback, two more rules, because drafts written before it existed
 * (or edited by hand) already sign off:
 *   • a draft whose closing lines already carry the website is left alone (the owner typed contact
 *     details in themselves);
 *   • a trailing model sign-off ("Kind regards,\n<business>") is replaced, not printed twice.
 */
export function appendSignature(body: string, signature: string | OutreachSignature | null | undefined): string {
    const sigObj = signature && typeof signature === 'object' ? signature : null;
    const sig = normaliseSignature(sigObj ? sigObj.text : signature);
    let text = String(body ?? '').replace(/\s+$/g, '');
    if (!sig) return text;
    if (text.endsWith(sig)) return text;
    if (sigObj?.source === 'business_info') {
        const lines = text.split('\n');
        // Already signed with contact details = a closing line carries the website as a contact line
        // ("Website: https://…", or the address alone). A body sentence that links to the site
        // ("See talkalot.co.uk/work for examples.") is not a sign-off.
        const host = (sigObj.websiteUrl || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
        const isContactLine = (l: string) => {
            const low = l.toLowerCase();
            if (!host || !low.includes(host)) return false;
            const rest = low.replace(/\S*\.\S+/g, ' ').replace(/[^a-z\s]/g, ' ').trim();
            return (rest ? rest.split(/\s+/).length : 0) <= 2;
        };
        if (lines.slice(-8).some(isContactLine)) return text;
        const name = (sigObj.businessName || '').trim().toLowerCase();
        // Drop a trailing "<business name>" line, then a trailing closing line, then blank lines.
        const trimmed = lines.slice();
        const lastIs = (re: (l: string) => boolean) => trimmed.length > 0 && re(trimmed[trimmed.length - 1].trim());
        const hadName = !!name && lastIs((l) => l.toLowerCase() === name);
        if (hadName) trimmed.pop();
        while (lastIs((l) => !l)) trimmed.pop();
        if (lastIs((l) => !!l && CLOSING_LINE.test(l))) {
            trimmed.pop();
            text = trimmed.join('\n').replace(/\s+$/g, '');
        } else if (hadName) {
            text = trimmed.join('\n').replace(/\s+$/g, '');
        }
    }
    return `${text}\n\n${sig}`;
}
