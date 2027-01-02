// src/utils/site-forms.ts — what happens when someone sends a form on a hosted Website Assistant
// site (step 3b). docs/website-assistant-plan.md §7. tests/site-forms.test.ts.
//
// Forms on a site are plain HTML (site-render.ts): they POST to the site's own /_form, sites-host
// forwards that to site-serve.ts with the shared key and the visitor's IP, and site-serve calls
// handleSiteForm. Two kinds:
//
//   contact — an ENQUIRY. Kept in site_enquiries, the owner is notified and emailed. Never an
//             Audience sign-up: asking a question is not asking for marketing email.
//   signup  — one of the workspace's Form Builder forms. Posted through the EXISTING subscribe path
//             (audience-public.ts, injected as `subscribe`) so consent evidence, double opt-in,
//             segments, tags and the welcome sequence behave exactly as they do everywhere else.
//
// Every answer is checked against the PUBLISHED site: the section must exist on it and be of that
// kind, and a sign-up section's form must be this workspace's and active. Bots (the hidden field
// filled in, or a post faster than a person could fill the form in) get the same "thank you" as a
// person, and nothing is stored.
//
// The visitor always lands on a page in the site's own look: /_sent after a success (redirect, so
// a refresh does not send it twice), or the reason it failed with a way back.

import { productRoute, productSections } from './site-product-page';
import { and, eq, inArray } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { aiAssistants, audienceForms, organisations, siteEnquiries, users } from '../../db/schema';
import { createNotification } from './notify';
import { sendEmail } from './email';
import { checkRateLimit } from './rate-limit';
import { normaliseEmail, looksLikeEmail } from './audience-contacts';
import { DEFAULT_SUCCESS_MESSAGE, SINGLE_OPT_IN_SUCCESS_MESSAGE } from './audience-forms';
import { addEnquirerToAudience, splitName } from './enquiry-audience';
import { requestConfirmation } from './audience-email';
import { resolveBaseUrl } from './base-url';
import { pseudonymiseIp } from './ip-pseudonymise';
import { CALC_RESULT_ID, hasSecondStep, legacyToDefinition, normaliseFormDefinition, publicDefinition, type FormDefinition } from './form-definition';
import { formatCalc, roundCalc } from './form-calculator';
import { createHmac, timingSafeEqual } from 'crypto';
import { moneyVariants, type FieldMoney } from './form-currency';
import { cleanText, type Section, type SiteDefinition } from './site-definition';
import { esc, FORM_SENT_PATH, type SiteSignupForm } from './site-render';
import type { SiteRow } from './site-store';

type Db = ReturnType<typeof getDb>;

/** A person takes longer than this to read a form and fill it in. Same as the audience forms. */
export const SITE_FORM_MIN_FILL_MS = 2500;
/** A rendered page older than this is still fine to post from (someone left the tab open). */
const MAX_FORM_AGE_MS = 7 * 24 * 3600 * 1000;
export const ENQUIRY_LIMITS = { perIp: { maxAttempts: 5, windowSecs: 3600 }, perSite: { maxAttempts: 60, windowSecs: 3600 } };
export const ENQUIRY_MAX = { name: 120, email: 254, phone: 30, message: 4000 };

export type FormOutcome =
    | { kind: 'sent'; location: string }
    /** Step one of a two-step form is saved: draw its questions, with this token for the address. */
    | { kind: 'more'; sectionId: string; form: SiteSignupForm; token: string; error: string | null; backPath: string;
        /** The choice button they pressed (`_pick`), and, after an answer that couldn't be taken, what they had answered. */
        pick: string | null; posted: URLSearchParams | null }
    | { kind: 'error'; status: 400 | 404 | 429; title: string; message: string; backPath: string };

/** The form's definition, resolved the way audience-public.ts does it. */
function resolveFormDefinition(row: Parameters<typeof legacyToDefinition>[0] & { definition?: unknown }): FormDefinition {
    return row.definition ? normaliseFormDefinition(row.definition).definition : legacyToDefinition(row);
}

/**
 * The sign-up forms a site's sections point at, keyed by id — only this workspace's ACTIVE forms.
 * What the renderer is given, so a deleted or switched-off form simply disappears from the site.
 */
export async function loadSiteForms(db: Db, orgId: number, def: SiteDefinition): Promise<Record<number, SiteSignupForm & { publicKey: string; def: FormDefinition }>> {
    const ids = [...new Set(def.pages.flatMap((p) => p.sections).flatMap((s) => (s.type === 'signup' && s.props.formId ? [s.props.formId] : [])))];
    if (!ids.length) return {};
    const rows = await db.select().from(audienceForms)
        .where(and(inArray(audienceForms.id, ids), eq(audienceForms.organisationId, orgId), eq(audienceForms.status, 'active')));
    const out: Record<number, SiteSignupForm & { publicKey: string; def: FormDefinition }> = {};
    for (const r of rows) {
        const fd = resolveFormDefinition(r as Parameters<typeof legacyToDefinition>[0] & { definition?: unknown });
        const pub = publicDefinition(fd, { logoUrl: null, senderName: '' });
        out[r.id] = { content: pub.content, fields: pub.fields, consent: pub.consent, ...(pub.secondStep ? { secondStep: pub.secondStep, confirmByEmail: fd.audience.doubleOptIn } : {}), ...(pub.foldLabel ? { foldLabel: pub.foldLabel } : {}), publicKey: r.publicKey, def: fd };
    }
    return out;
}

/** The workspace's sign-up forms, for the editor's picker. */
export async function listSignupForms(db: Db, orgId: number): Promise<Array<{ id: number; name: string; active: boolean; download: string | null }>> {
    const rows = await db.select({ id: audienceForms.id, name: audienceForms.name, status: audienceForms.status, definition: audienceForms.definition })
        .from(audienceForms).where(eq(audienceForms.organisationId, orgId));
    // `download`: the form's free download (form-reward.ts), so the editor and chat can say "sends your price list".
    return rows.map((r) => ({
        id: r.id, name: r.name || `Form ${r.id}`, active: r.status === 'active',
        download: r.definition ? normaliseFormDefinition(r.definition).definition.reward?.label ?? null : null,
    })).sort((a, b) => a.name.localeCompare(b.name));
}

export function findSection(def: SiteDefinition, sectionId: string): Section | null {
    for (const p of def.pages) for (const s of p.sections) if (s.id === sectionId) return s;
    return null;
}

/** A path on this site to send the visitor back to: one of its pages, else home. */
export function safeBackPath(def: SiteDefinition, raw: unknown): string {
    const p = typeof raw === 'string' ? raw : '/';
    const known = new Set(def.pages.map((x) => (x.slug ? `/${x.slug}` : '/')));
    if (known.has(p)) return p;
    // A product's own page (site-product-page.ts), while a products section offers that product.
    const pr = productRoute(p);
    return pr && productSections(def).has(pr.id) ? p : '/';
}

/** The page a visitor goes back to, at the switch choice its form belongs to (look.audiences). */
export function backAt(def: SiteDefinition, back: string, sectionId: string): string {
    const page = def.pages.find((p) => (p.slug ? `/${p.slug}` : '/') === back);
    const who = page?.sections.find((s) => s.id === sectionId)?.look?.audiences?.[0];
    return who ? `${back}?for=${who}` : back;
}

/**
 * A calculator's number on /_sent (FR#43 Phase 2) is SIGNED: unlike a quiz result it can't be looked
 * up by id, and a page on the business's own site must not show a number anyone typed into the
 * address. The signature covers the form and the number; a link that doesn't verify shows the
 * ordinary thank-you.
 */
function calcKey(): string | null { return process.env.JWT_SECRET || null; }
export function signCalcValue(formId: number, value: string, key = calcKey()): string | null {
    return key ? createHmac('sha256', key).update(`form-calc:${formId}:${value}`).digest('hex').slice(0, 24) : null;
}
export function verifyCalcValue(formId: number, value: string, sig: string, key = calcKey()): boolean {
    const expected = signCalcValue(formId, value, key);
    if (!expected) return false;
    const given = Buffer.from(String(sig || ''));
    return given.length === expected.length && timingSafeEqual(Buffer.from(expected), given);
}

/**
 * `resultId`: a quiz result's id (FR#43) — only an id; /_sent reads its words from the stored form.
 * `calc`: a calculator's number and its signature — /_sent formats it with the stored form's settings.
 */
export function sentLocation(kind: 'contact' | 'signup', sectionId: string, back: string, resultId?: string | null, calc?: { v: string; sig: string } | null): string {
    return `${FORM_SENT_PATH}?k=${kind}&s=${encodeURIComponent(sectionId)}&b=${encodeURIComponent(back)}${resultId ? `&r=${encodeURIComponent(resultId)}` : ''}${calc ? `&v=${encodeURIComponent(calc.v)}&vs=${encodeURIComponent(calc.sig)}` : ''}`;
}

/** `a_<fieldId>` inputs → the answers object audience-public validates (checkboxes may repeat). */
export function answersFromForm(form: URLSearchParams, fields: Array<{ id: string; type: string; label?: string; placeholder?: string; help?: string; options?: { value: string; label: string }[]; money?: FieldMoney }>): Record<string, string | string[]> {
    const out: Record<string, string | string[]> = {};
    for (const f of fields) {
        let all = form.getAll(`a_${f.id}`);
        if (f.money) {
            // Drawn once per currency (moneyVariants): the one their country showed counts. The others are
            // read only when it is empty — an old browser shows them all, and either may have been filled in.
            const sets = moneyVariants({ label: '', placeholder: '', help: '', options: [], ...f });
            const country = form.get(`a_${f.money.from}`) ?? '';
            const shown = sets.find((v) => v.values.includes(country));
            const names = [shown?.name ?? `a_${f.id}`, `a_${f.id}`, ...sets.map((v) => v.name)];
            all = names.map((n) => form.getAll(n)).find((v) => v.some((x) => x.trim())) ?? [];
        }
        if (!all.length) continue;
        out[f.id] = f.type === 'checkbox' ? all : all[0];
    }
    return out;
}

export interface SiteFormRequest {
    site: SiteRow;
    definition: SiteDefinition;
    origin: string;
    body: URLSearchParams;
    ip: string;
    userAgent: string | null;
    now?: number;
    /** audience-public's subscribe, called in-process (site-serve.ts). */
    subscribe: (payload: Record<string, unknown>, meta: { origin: string; ip: string; userAgent: string | null }) => Promise<{ status: number; body: { error?: string; code?: string; continue?: unknown; result?: { id?: unknown; amount?: unknown } } }>;
}

export async function handleSiteForm(db: Db, req: SiteFormRequest): Promise<FormOutcome> {
    const { body, definition: def } = req;
    const now = req.now ?? Date.now();
    const back = safeBackPath(def, body.get('_p'));
    const sectionId = String(body.get('_s') || '');
    const kind = body.get('_k') === 'signup' ? 'signup' : 'contact';
    const section = findSection(def, sectionId);
    if (!section || section.type !== kind) {
        return { kind: 'error', status: 404, title: 'That form isn\'t here any more', message: 'The page may have changed since you opened it. Go back and try again.', backPath: back };
    }
    const backPath = backAt(def, back, sectionId);

    // A bot: same thank-you as a person, nothing stored.
    const startedAt = Number(body.get('_t'));
    const elapsed = now - startedAt;
    if (String(body.get('website') || '').trim() || !Number.isFinite(startedAt) || elapsed < SITE_FORM_MIN_FILL_MS || elapsed > MAX_FORM_AGE_MS) {
        return { kind: 'sent', location: sentLocation(kind, sectionId, back) };
    }

    if (kind === 'contact') return handleEnquiry(db, req, section as Extract<Section, { type: 'contact' }>, back, sectionId);

    // ── Sign-up: through the one subscribe path ──
    const formId = (section as Extract<Section, { type: 'signup' }>).props.formId;
    const forms = formId ? await loadSiteForms(db, req.site.organisationId, def) : {};
    const form = formId ? forms[formId] : undefined;
    if (!form) return { kind: 'error', status: 404, title: 'Sign-ups are closed', message: 'This sign-up form isn\'t taking sign-ups right now.', backPath };
    // The renderer marks the box required; the browser is not trusted to have enforced it.
    // Step two of a two-step form: consent was given, and the address saved, at step one.
    const token = hasSecondStep(form.def) ? String(body.get('_c') || '') : '';
    if (!token && form.def.consent.requireCheckbox && body.get('_consent') !== 'yes') {
        return { kind: 'error', status: 400, title: 'Please tick the box', message: 'Tick the box to agree before signing up.', backPath };
    }
    const pick = body.get('_pick')?.slice(0, 80) || null;
    const result = await req.subscribe({
        key: form.publicKey,
        answers: answersFromForm(body, form.fields),
        ...(token ? { continue: token } : hasSecondStep(form.def) ? { partial: true } : {}),
        hp: '', ms: elapsed, surface: 'embed',
        url: `${req.origin}${back}`,
    }, { origin: req.origin, ip: req.ip, userAgent: req.userAgent });
    if (result.status === 200) {
        if (!token && typeof result.body?.continue === 'string') return { kind: 'more', sectionId, form, token: result.body.continue, error: null, backPath, pick, posted: null };
        const rid = typeof result.body?.result?.id === 'string' ? result.body.result.id : null;
        const amount = result.body?.result?.amount;
        if (rid === CALC_RESULT_ID && typeof amount === 'number' && Number.isFinite(amount)) {
            const v = String(amount);
            const sig = signCalcValue(formId!, v);
            return { kind: 'sent', location: sentLocation('signup', sectionId, back, sig ? rid : null, sig ? { v, sig } : null) };
        }
        return { kind: 'sent', location: sentLocation('signup', sectionId, back, rid) };
    }
    const message = typeof result.body?.error === 'string' && result.body.error ? result.body.error : 'Something went wrong. Please try again in a minute.';
    // An answer it couldn't take: the questions again, with the reason, still tied to the saved address.
    if (token && result.status === 400 && result.body?.code !== 'continue_expired') return { kind: 'more', sectionId, form, token, error: message, backPath, pick, posted: body };
    const status = result.status === 429 ? 429 : result.status === 404 ? 404 : 400;
    return { kind: 'error', status, title: token ? 'Those answers weren\'t saved' : 'You\'re not signed up yet', message, backPath };
}

async function handleEnquiry(db: Db, req: SiteFormRequest, section: Extract<Section, { type: 'contact' }>, back: string, sectionId: string): Promise<FormOutcome> {
    const b = req.body;
    const name = cleanText(b.get('name'), ENQUIRY_MAX.name);
    const email = normaliseEmail(String(b.get('email') || '').slice(0, ENQUIRY_MAX.email));
    const phone = section.props.askPhone ? cleanText(b.get('phone'), ENQUIRY_MAX.phone) || null : null;
    const message = cleanText(b.get('message'), ENQUIRY_MAX.message, true);
    const fail = (m: string): FormOutcome => ({ kind: 'error', status: 400, title: 'Your message wasn\'t sent', message: m, backPath: backAt(req.definition, back, sectionId) });
    if (!name) return fail('Please add your name.');
    if (!looksLikeEmail(email)) return fail('Please check your email address — it doesn\'t look right.');
    if (phone && !/^[+()\d\s.-]{5,30}$/.test(phone)) return fail('Please check your phone number, or leave it empty.');
    if (!message) return fail('Please write a message.');

    try {
        const [byIp, bySite] = await Promise.all([
            checkRateLimit(db, 'site_enquiry_ip', req.ip, ENQUIRY_LIMITS.perIp),
            checkRateLimit(db, 'site_enquiry_site', String(req.site.id), ENQUIRY_LIMITS.perSite),
        ]);
        if (!byIp.allowed || !bySite.allowed) {
            return { kind: 'error', status: 429, title: 'Please try again later', message: 'Lots of messages have been sent from here just now. Please try again in an hour, or email the business directly.', backPath: back };
        }
    } catch (err) {
        console.error('[site-forms] rate limiter unavailable — allowing the enquiry', err);
    }

    const [row] = await db.insert(siteEnquiries).values({
        siteId: req.site.id, organisationId: req.site.organisationId, name, email, phone, message, pagePath: back,
    }).returning({ id: siteEnquiries.id });

    // Ticked "Send me news and offers": into the Audience, with that tick as the consent
    // (enquiry-audience.ts). The enquiry itself never depends on it.
    let joined = false;
    if (section.props.offerUpdates && req.body.get('_updates') === 'yes') {
        try {
            const r = await addEnquirerToAudience(db, {
                organisationId: req.site.organisationId, email, name, enquiryId: row.id, by: 'form',
                sourceUrl: `${req.origin}${back}`, ipHash: pseudonymiseIp(req.ip), userAgent: req.userAgent,
            });
            if (r.result === 'confirm') {
                const [org] = await db.select({ name: organisations.name }).from(organisations).where(eq(organisations.id, req.site.organisationId)).limit(1);
                await requestConfirmation(db, {
                    organisationId: req.site.organisationId, contactId: r.contactId, formId: null, to: email, firstName: splitName(name).firstName,
                    senderName: org?.name || 'the business', sourceUrl: `${req.origin}${back}`, baseUrl: resolveBaseUrl() || 'https://bemoreswan.com',
                });
            }
            joined = r.result === 'added' || (r.result === 'already' && r.status === 'subscribed');
        } catch (err) {
            console.error('[site-forms] could not add the enquirer to the Audience — enquiry kept', { enquiryId: row.id }, err);
        }
    }

    // Tell the owner: a card, and the message itself by email to the ACCOUNT's own address (never
    // the address typed on the site — that would let anyone use the form to email a stranger).
    const [owner] = await db.select({ userId: aiAssistants.userId, name: aiAssistants.name, email: users.email })
        .from(aiAssistants).leftJoin(users, eq(users.id, aiAssistants.userId))
        .where(eq(aiAssistants.id, req.site.aiAssistantId)).limit(1);
    if (owner?.userId) {
        await createNotification(db, 'site_enquiry_received', {
            userId: owner.userId, assistantId: req.site.aiAssistantId, category: 'suggested_action',
            context: { assistant: { name: owner.name }, enquiry: { name } },
            metadata: { assistantId: req.site.aiAssistantId, siteId: req.site.id, enquiryId: row.id },
        }).catch((err) => console.error('[site-forms] notification failed', err));
    }
    if (owner?.email) {
        await sendEmail({
            to: owner.email,
            replyTo: email,
            subject: `New enquiry from your website: ${name}`,
            html: `<p><strong>${esc(name)}</strong> sent a message from ${esc(req.origin.replace('https://', ''))}${esc(back === '/' ? '' : back)}.</p>
<p><strong>Email:</strong> ${esc(email)}${phone ? `<br><strong>Phone:</strong> ${esc(phone)}` : ''}</p>
<p style="white-space:pre-wrap">${esc(message)}</p>
${joined ? '<p>They asked to receive your news and offers, so they are now in your Audience.</p>' : ''}
<p>Reply to this email to answer them. It is also on your Website Assistant's Enquiries tab.</p>`,
        }).catch((err: unknown) => console.error('[site-forms] owner email failed', err instanceof Error ? err.message : err));
    }
    return { kind: 'sent', location: sentLocation('contact', sectionId, back) };
}

/** What /_sent says, read from the published site (never from the query string). */
export async function sentMessage(db: Db, site: SiteRow, def: SiteDefinition, q: URLSearchParams): Promise<{ title: string; message: string; back: string; link?: { label: string; url: string } | null; share?: { question: string; text: string } | null }> {
    const back = backAt(def, safeBackPath(def, q.get('b')), String(q.get('s') || ''));
    if (q.get('k') === 'booking') {
        if (q.get('st') === 'cancelled') return { title: 'Your booking is cancelled', message: 'We\'ve emailed you to confirm. Thanks for letting us know.', back };
        if (q.get('st') === 'balance') return { title: 'Thank you — your balance is paid', message: 'You\'re all paid up. You\'ll get a receipt by email. We look forward to seeing you.', back };
        if (q.get('st') === 'paid') return { title: 'Thank you — your deposit is paid', message: 'Your booking is being confirmed now — you\'ll have an email in a minute with the details. If it doesn\'t arrive, check your spam folder or get in touch with us.', back };
        if (q.get('st') === 'waitlist') return { title: 'You\'re on the waitlist', message: 'If a place opens up, we\'ll email you a link to book it. It isn\'t held for you, so book quickly when you hear from us.', back };
        if (q.get('st') === 'moved') return { title: 'Your booking has moved', message: 'Your new time is confirmed — we\'ve emailed you the details, with an invite for your calendar.', back };
        return q.get('st') === 'confirmed'
            ? { title: 'You\'re booked in', message: 'Your booking is confirmed. We\'ve emailed you the details, with an invite for your calendar.', back }
            : { title: 'Thank you — we\'ve got your request', message: 'We\'ll confirm your booking by email. Nothing more to do for now.', back };
    }
    if (q.get('k') === 'order') {
        // Stripe's success_url. The order itself is recorded by the webhook, not by this page.
        return { title: 'Thank you for your order', message: 'Your payment went through. You\'ll get a receipt by email, and the business will be in touch about your order.', back };
    }
    if (q.get('k') === 'signup') {
        const s = findSection(def, String(q.get('s') || ''));
        const formId = s?.type === 'signup' ? s.props.formId : null;
        const form = formId ? (await loadSiteForms(db, site.organisationId, def))[formId] : undefined;
        const share = s?.type === 'signup' && s.props.share ? { question: s.props.share, text: def.pages.find((p) => p.slug === '')?.seo.title || def.settings.siteName } : null;
        const message = form?.def.content.successMessage || (form?.def.audience.doubleOptIn === false ? SINGLE_OPT_IN_SUCCESS_MESSAGE : DEFAULT_SUCCESS_MESSAGE);
        // A quiz result (FR#43): the id from the address picks one of THIS form's stored results; an
        // id that isn't one of them is ignored. Anyone can type ?r= — all it can show is a result the
        // business wrote for everyone, which is what a quiz result is.
        const rid = q.get('r');
        // A calculator's number (FR#43 Phase 2): shown only when the signature over this form and this
        // number verifies, formatted with the stored form's own settings.
        const calc = form?.def.calculator;
        const v = q.get('v') || '';
        if (rid === CALC_RESULT_ID && calc && formId && /^-?\d+(\.\d+)?$/.test(v) && verifyCalcValue(formId, v, q.get('vs') || '')) {
            return {
                title: `${calc.label}: ${formatCalc(roundCalc(Number(v), calc.decimals), calc)}`,
                message: [calc.body, message].filter(Boolean).join('\n\n'),
                back,
                link: calc.ctaUrl ? { label: calc.ctaLabel || 'Find out more', url: calc.ctaUrl } : null,
                share,
            };
        }
        const res = rid ? form?.def.quiz?.results.find((x) => x.id === rid) : undefined;
        if (res) {
            return {
                title: res.title,
                message: [res.body, message].filter(Boolean).join('\n\n'),
                back,
                link: res.ctaUrl ? { label: res.ctaLabel || 'Find out more', url: res.ctaUrl } : null,
                share,
            };
        }
        return { title: 'Thank you for signing up', message, back, share };
    }
    return { title: 'Thank you — your message has been sent', message: 'We\'ll get back to you as soon as we can.', back };
}
