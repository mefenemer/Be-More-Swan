// src/config/lead-detail-edit.ts
// Editing a lead's details from CHAT: company, contact name, email, phone, website, notes, rating.
//
// ── Why ──────────────────────────────────────────────────────────────────────────────────────────
// Every capability is meant to be reachable from the GUI and from chat. Edit lead (the All leads and
// Outreach tabs) could change all of these; the chat could only read them, and its prompt told it to
// send the user to the tab.
//
// ── The rules are Edit lead's, exactly ───────────────────────────────────────────────────────────
// Edit lead applies them in the browser (src/components/assistant-data-hub.js: the submit handler,
// stampContactProvenance, stampPhoneWebsite, typedWebsite). The chat card's click runs them here, on
// the server, through lead-generation.ts `update_lead_details`. tests/lead-detail-edit.test.ts runs
// BOTH on the same edits and fails if they ever disagree, so the two copies cannot drift apart.
//
// What those rules protect, in short:
//   • A changed email is the user's ('manual'), classified role/personal by the scraper's own
//     classifier, and the stored draft's `to` follows it — otherwise the lead would show one address
//     and the email would go to another (lead-recipient.ts reads outreachDraft.to first).
//   • An UNCHANGED email keeps its provenance, or a scraped personal inbox would silently lose its
//     confirm-before-send gate.
//   • A changed phone is the user's; an emptied Phone or Website is marked so no search refills it —
//     except an unreadable stored website ("acme"), whose removal must not hide the good domain.
//
// Pure: no database, no clock except the one timestamp Edit lead also writes.

import { classifyEmailKind } from './lead-email-kind';

/** The fields a chat card may change. `rating` is the envelope's status (hot / warm / cold). */
export const LEAD_DETAIL_FIELDS = ['title', 'contactName', 'contactEmail', 'phone', 'website', 'notes', 'rating'] as const;
export type LeadDetailField = typeof LEAD_DETAIL_FIELDS[number];

/** The words the card and the replies use for each field — the Edit lead form's labels. */
export const LEAD_DETAIL_LABELS: Record<LeadDetailField, string> = {
    title: 'Company', contactName: 'Contact name', contactEmail: 'Email', phone: 'Phone',
    website: 'Website', notes: 'Notes', rating: 'Rating',
};

const MAX: Record<LeadDetailField, number> = {
    title: 200, contactName: 200, contactEmail: 200, phone: 40, website: 300, notes: 2000, rating: 10,
};
const RATINGS = ['hot', 'warm', 'cold'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Shape check on the fields a model proposed. `""` means "remove it" — the ONLY way to: a `null` is
 * skipped, because a model filling in every key and setting the ones it wasn't told about to null
 * would otherwise offer removals nobody asked for. Unknown keys are dropped.
 */
export function leadDetailChangesFrom(raw: unknown): Partial<Record<LeadDetailField, string>> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: Partial<Record<LeadDetailField, string>> = {};
    for (const k of LEAD_DETAIL_FIELDS) {
        const v = (raw as Record<string, unknown>)[k];
        // A number is accepted as its digits — a model may send a phone number unquoted.
        if (typeof v === 'string') out[k] = v.trim().slice(0, MAX[k]);
        else if (typeof v === 'number' && Number.isFinite(v)) out[k] = String(v).slice(0, MAX[k]);
    }
    return Object.keys(out).length ? out : null;
}

/** The browser's typedWebsite / lead-enrichment.ts websiteAsTyped: kept whole, https:// added. */
export function typedWebsite(raw: unknown): string | null {
    const typed = String(raw ?? '').trim();
    if (!typed) return null;
    const withScheme = /^https?:\/\//i.test(typed) ? typed : `https://${typed.replace(/^\/+/, '')}`;
    try {
        const u = new URL(withScheme);
        if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return null;
        return u.pathname === '/' && !u.search && !u.hash ? `${u.protocol}//${u.host}` : withScheme;
    } catch {
        return null;
    }
}

/** The browser's websiteOf: the Website, an older lead.website, then the found domain. */
export function shownWebsite(d: Record<string, unknown>): string | null {
    if (d.websiteCleared && !(typeof d.website === 'string' && d.website.trim())) return null;
    const lead = d.lead && typeof d.lead === 'object' ? (d.lead as Record<string, unknown>).website : null;
    for (const c of [d.website, lead, d.domain]) {
        const raw = typeof c === 'string' ? c.trim() : '';
        if (!raw) continue;
        try {
            const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
            if (/^https?:$/.test(u.protocol) && u.hostname.includes('.')) return u.href.replace(/\/$/, '');
        } catch { /* try the next one */ }
    }
    return null;
}

/** The browser's stampContactProvenance. */
function stampContactProvenance(prev: Record<string, unknown>, next: Record<string, unknown>, now: string): void {
    const before = String(prev.contactEmail || '').trim().toLowerCase();
    const after = String(next.contactEmail || '').trim().toLowerCase();
    if (before === after) return;
    if (next.outreachDraft && typeof next.outreachDraft === 'object') {
        const { to: _oldTo, ...restDraft } = next.outreachDraft as Record<string, unknown>;
        next.outreachDraft = after ? { ...restDraft, to: String(next.contactEmail).trim() } : restDraft;
    }
    if (!after) {
        delete next.emailKind;
        delete next.emailSource;
        delete next.emailFoundOn;
        return;
    }
    next.emailSource = 'manual';
    next.emailKind = classifyEmailKind(after) ?? 'personal';
    delete next.emailFoundOn;
    next.emailEnteredAt = now;
}

/**
 * The browser's stampPhoneWebsite.
 *
 * ⚠️ The website half runs ONLY when the website is being changed (`websiteChanged`). The browser's
 * Edit lead always submits its Website box, prefilled with what the panel shows, so "no website in
 * the data" there really means the user emptied it. Here an untouched website is simply absent from
 * the changes — and on a lead whose site lives only in `domain` or `lead.website`, running the rule
 * anyway would mark a website the user never touched as removed.
 */
function stampPhoneWebsite(prev: Record<string, unknown>, next: Record<string, unknown>, websiteChanged: boolean): void {
    if (websiteChanged) {
        if (next.website) next.website = typedWebsite(next.website) || next.website;
        const prevStored = typeof prev.website === 'string' ? prev.website.trim() : '';
        if (next.website) delete next.websiteCleared;
        else if (prevStored && !typedWebsite(prevStored)) delete next.websiteCleared;
        else if (shownWebsite(prev)) next.websiteCleared = true;
    }
    const before = String(prev.phone || '').trim();
    const after = String(next.phone || '').trim();
    if (before === after) return;
    delete next.phoneFoundOn;
    if (after) { next.phoneSource = 'manual'; delete next.phoneCleared; } else { delete next.phoneSource; next.phoneCleared = true; }
}

export interface LeadDetailChange { field: LeadDetailField; label: string; from: string; to: string }

export type LeadDetailEditResult =
    | { ok: true; title: string; status: string | null; data: Record<string, unknown>; changes: LeadDetailChange[] }
    | { ok: false; error: string };

/** What a field shows now, in the words the card puts beside the new value. */
function shown(field: LeadDetailField, title: string | null, status: string | null, d: Record<string, unknown>): string {
    if (field === 'title') return title ?? '';
    if (field === 'rating') return status ?? '';
    if (field === 'website') return shownWebsite(d) ?? (typeof d.website === 'string' ? d.website : '');
    const v = d[field];
    return typeof v === 'string' ? v.trim() : '';
}

/**
 * What the named fields show NOW, as one string — the values an edit card was built from. A card whose
 * basis no longer matches the lead was made against an older version of it and is closed, not re-offered
 * (the send card's draftHash, for details).
 */
export function leadDetailBasis(
    record: { title: string | null; status: string | null; data: unknown },
    changes: Partial<Record<LeadDetailField, string>>,
): string {
    const d = (record.data && typeof record.data === 'object' && !Array.isArray(record.data)) ? record.data as Record<string, unknown> : {};
    // `detailsEditedAt` is stamped by every chat save (lead-generation.ts update_lead_details), so a card
    // made before any such save no longer matches — even if a value was later set back to what it was.
    return JSON.stringify([
        typeof d.detailsEditedAt === 'string' ? d.detailsEditedAt : null,
        ...LEAD_DETAIL_FIELDS.filter((f) => changes[f] !== undefined).map((f) => [f, shown(f, record.title, record.status, d)]),
    ]);
}

/**
 * Apply the changes the user asked for to one lead, by Edit lead's rules. Only the fields named in
 * `changes` are touched; `""` removes one. Returns the new title, status and data, and the list of
 * fields that actually change (from → to) — empty when the lead already says all of it.
 */
export function applyLeadDetailEdit(
    record: { title: string | null; status: string | null; data: unknown },
    changes: Partial<Record<LeadDetailField, string>>,
    now: string = new Date().toISOString(),
): LeadDetailEditResult {
    const prev = (record.data && typeof record.data === 'object' && !Array.isArray(record.data)) ? record.data as Record<string, unknown> : {};
    const next: Record<string, unknown> = { ...prev };
    let title = record.title ?? '';
    let status = record.status;

    if (changes.title !== undefined) {
        if (!changes.title) return { ok: false, error: 'A lead needs a company name, so it can’t be removed.' };
        title = changes.title;
    }
    if (changes.rating !== undefined) {
        const r = changes.rating.toLowerCase();
        if (r && !RATINGS.includes(r)) return { ok: false, error: 'A rating is hot, warm or cold.' };
        status = r || null;
    }
    for (const k of ['contactName', 'contactEmail', 'phone', 'website', 'notes'] as const) {
        if (changes[k] === undefined) continue;
        const v = changes[k] as string;
        if (v) next[k] = v; else delete next[k];
    }
    if (changes.contactEmail && !EMAIL_RE.test(changes.contactEmail)) {
        return { ok: false, error: `“${changes.contactEmail}” doesn’t look like an email address.` };
    }
    if (changes.website && !typedWebsite(changes.website)) {
        return { ok: false, error: `“${changes.website}” doesn’t look like a web address — something like acme.com.` };
    }
    stampContactProvenance(prev, next, now);
    stampPhoneWebsite(prev, next, changes.website !== undefined);

    const list: LeadDetailChange[] = [];
    for (const field of LEAD_DETAIL_FIELDS) {
        if (changes[field] === undefined) continue;
        const from = shown(field, record.title, record.status, prev);
        const to = shown(field, title, status, next);
        if (from !== to) list.push({ field, label: LEAD_DETAIL_LABELS[field], from, to });
    }
    return { ok: true, title, status, data: next, changes: list };
}
