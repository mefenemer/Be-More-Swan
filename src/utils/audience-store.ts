// src/utils/audience-store.ts
// The ONLY writers for the shared audience layer (db/audience.sql).
//
// Four different things can add a contact — the public capture form, a CSV import, a manual add in
// the Audience page, and promotion from a lead record — and they must all produce the same row and
// the same evidence. Where four call sites each write their own INSERT, the third one forgets the
// consent event, and the first time anyone notices is when a recipient asks "when did I agree to
// this?" and the answer is a row with no history. So the writes live here and the endpoints call
// them.
//
// ⚠️ Reads are NOT here. "May we email this person" is src/utils/audience-consent.ts, and it is the
// only thing allowed to answer that question.

import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import {
    audienceConfirmations, audienceConsentEvents, audienceContactSegments, audienceContacts, audienceSegments,
    leadOptOuts, newsletterSends, newsletterSequenceEnrolments,
} from '../../db/schema';
import { cleanName, looksLikeEmail, normaliseEmail } from './audience-contacts';
import { emitWebhook, type WebhookEvent } from './webhooks';

type Db = ReturnType<typeof getDb>;

export type ContactStatus = 'pending' | 'subscribed' | 'unsubscribed' | 'bounced' | 'complained' | 'suppressed';
// 'lead_promotion' = a lead that BECAME A CUSTOMER (marked Won) and whose owner ticked "Add to my
// Audience" — src/utils/won-customer-audience.ts is its only writer. Decided 2026-10-11, narrowing
// the 2026-08-21 rule ("leads and the Audience stay separate"): a prospect still never enters the
// Audience, but a customer may, under soft opt-in (UK PECR reg. 22(3)), with every email carrying the
// unsubscribe link. A REFUSAL still crosses both ways — see src/utils/audience-objection.ts.
export type ContactSource = 'web_form' | 'csv_import' | 'manual' | 'api' | 'lead_promotion';
export type ConsentBasis = 'double_opt_in' | 'single_opt_in' | 'imported_declared' | 'soft_opt_in' | 'manual_entry';
export type ConsentEventName =
    | 'subscribe_requested' | 'confirmed' | 'unsubscribed' | 'bounced' | 'complained'
    | 'imported' | 'promoted' | 'manual_added' | 'erased' | 'resubscribed'
    // Preference-centre decisions. Evidence, not settings: "they asked for a pause on 3 May" is
    // the same kind of fact as "they unsubscribed on 3 May", and belongs in the same table.
    | 'paused' | 'resumed' | 'frequency_changed';

export interface ConsentEventInput {
    organisationId: number;
    contactId?: number | null;
    email: string;
    event: ConsentEventName;
    channel?: string | null;
    sourceUrl?: string | null;
    /** Already pseudonymised — pass pseudonymiseIp(getClientIp(headers)), never the raw address. */
    ipHash?: string | null;
    userAgent?: string | null;
    formId?: number | null;
    issueId?: number | null;
    evidence?: string | null;
}

/**
 * Append one consent event. Deliberately THROWS on failure.
 *
 * Every other audit-ish write in this codebase swallows its errors so the real work still lands.
 * This one must not: the event IS the lawful basis for mailing someone, and a subscription
 * recorded without it is a contact we cannot justify holding. The callers that can afford to
 * continue (a status change we already made) catch it themselves and say so in the log; the caller
 * that cannot (a new subscription) lets it fail the request so the visitor can try again.
 */
export async function recordConsentEvent(db: Db, ev: ConsentEventInput): Promise<void> {
    await db.insert(audienceConsentEvents).values({
        organisationId: ev.organisationId,
        contactId: ev.contactId ?? null,
        email: normaliseEmail(ev.email),
        event: ev.event,
        channel: ev.channel ?? null,
        sourceUrl: ev.sourceUrl ? String(ev.sourceUrl).slice(0, 500) : null,
        ipHash: ev.ipHash ?? null,
        userAgent: ev.userAgent ? String(ev.userAgent).slice(0, 300) : null,
        formId: ev.formId ?? null,
        issueId: ev.issueId ?? null,
        evidence: ev.evidence ? String(ev.evidence).slice(0, 1000) : null,
    });
}

export interface UpsertContactInput {
    organisationId: number;
    email: string;
    firstName?: string | null;
    lastName?: string | null;
    company?: string | null;
    phone?: string | null;
    status: ContactStatus;
    source: ContactSource;
    sourceDetail?: Record<string, unknown>;
    consentBasis?: ConsentBasis | null;
    confirmedAt?: Date | null;
    /** Only for a contact who arrives already opted out. An existing date is kept. */
    unsubscribedAt?: Date | null;
    /** IANA zone from the subscriber's browser at sign-up. NULL is the normal state. */
    timezone?: string | null;
    customFields?: Record<string, unknown>;
}

export interface UpsertContactResult {
    id: number;
    email: string;
    /** The status the row ended up with — NOT necessarily the one you asked for. See below. */
    status: string;
    /** False when the address was already in the audience. */
    created: boolean;
}

/**
 * Create or update one contact, on the (organisation_id, email) grain.
 *
 * ⚠️ THE STATUS RULE. An upsert never RAISES a contact out of a terminal state. Someone who
 * unsubscribed, hard-bounced or hit the spam button must not be resurrected by a CSV import or by
 * a stray form submission — that is precisely how a suppression list stops meaning anything, and
 * the person on the other end experiences it as "I unsubscribed and they emailed me again". The
 * routes back are the person's own fresh opt-in (acceptFreshOptIn) and the owner marking them
 * subscribed by hand (setContactStatus with event 'resubscribed'). Both leave their own evidence.
 *
 * Names and company fill in blanks but never overwrite what is already there: a form that collects
 * only an email must not blank a name typed by the tenant.
 */
export async function upsertContact(db: Db, input: UpsertContactInput): Promise<UpsertContactResult> {
    const email = normaliseEmail(input.email);
    if (!looksLikeEmail(email)) throw new Error(`Refusing to store an unusable address: ${JSON.stringify(input.email)}`);

    const [row] = await db
        .insert(audienceContacts)
        .values({
            organisationId: input.organisationId,
            email,
            firstName: cleanName(input.firstName),
            lastName: cleanName(input.lastName),
            company: cleanName(input.company),
            phone: cleanName(input.phone),
            status: input.status,
            source: input.source,
            sourceDetail: input.sourceDetail ?? {},
            consentBasis: input.consentBasis ?? null,
            confirmedAt: input.confirmedAt ?? null,
            unsubscribedAt: input.unsubscribedAt ?? null,
            timezone: input.timezone ?? null,
            customFields: input.customFields ?? {},
        })
        .onConflictDoUpdate({
            target: [audienceContacts.organisationId, audienceContacts.email],
            set: {
                // COALESCE(existing, new): fill gaps, never clobber.
                firstName: sql`COALESCE(${audienceContacts.firstName}, EXCLUDED.first_name)`,
                lastName: sql`COALESCE(${audienceContacts.lastName}, EXCLUDED.last_name)`,
                company: sql`COALESCE(${audienceContacts.company}, EXCLUDED.company)`,
                phone: sql`COALESCE(${audienceContacts.phone}, EXCLUDED.phone)`,
                // ⚠️ The NEWER zone wins, unlike the gap-filling above. People move, and a stale
                // zone is worse than no zone: it sends confidently at the wrong hour rather than
                // falling back to the sender's time. COALESCE the other way round so a sign-up that
                // reports nothing cannot erase one we already hold.
                timezone: sql`COALESCE(EXCLUDED.timezone, ${audienceContacts.timezone})`,
                // The one-way ratchet. 'pending' may become 'subscribed'; nothing escapes
                // unsubscribed/bounced/complained/suppressed without an explicit human decision.
                status: sql`CASE
                    WHEN ${audienceContacts.status} IN ('unsubscribed','bounced','complained','suppressed')
                        THEN ${audienceContacts.status}
                    ELSE EXCLUDED.status END`,
                consentBasis: sql`COALESCE(${audienceContacts.consentBasis}, EXCLUDED.consent_basis)`,
                // Keep the ORIGINAL confirmation timestamp — it is the moment consent was given.
                confirmedAt: sql`COALESCE(${audienceContacts.confirmedAt}, EXCLUDED.confirmed_at)`,
                unsubscribedAt: sql`COALESCE(${audienceContacts.unsubscribedAt}, EXCLUDED.unsubscribed_at)`,
                // Merged, same as the bulk path: somebody re-submitting a form with one extra
                // detail must not blank everything else we hold about them.
                customFields: sql`${audienceContacts.customFields} || EXCLUDED.custom_fields`,
                updatedAt: new Date(),
            },
        })
        .returning({
            id: audienceContacts.id,
            email: audienceContacts.email,
            status: audienceContacts.status,
            createdAt: audienceContacts.createdAt,
            updatedAt: audienceContacts.updatedAt,
        });

    // A row whose updatedAt still equals its createdAt was inserted by this call. Cheaper and more
    // reliable than a pre-flight SELECT, which races with a concurrent form submission.
    const created = !!row && row.createdAt?.getTime() === row.updatedAt?.getTime();
    return { id: row.id, email: row.email, status: row.status, created };
}

/**
 * Move a contact to a new status and record why, as one unit.
 *
 * A status change without its event is a lie by omission: the Audience page would show
 * "Unsubscribed" with an empty history, and nobody could say whether the person asked, a bounce
 * did it, or an admin clicked the wrong row. Both writes go in one transaction for that reason.
 */
export async function setContactStatus(
    db: Db,
    args: {
        organisationId: number;
        email: string;
        status: ContactStatus;
        event: ConsentEventName;
        channel?: string | null;
        evidence?: string | null;
        issueId?: number | null;
        formId?: number | null;
        sourceUrl?: string | null;
        ipHash?: string | null;
        userAgent?: string | null;
    },
): Promise<{ changed: boolean; contactId: number | null }> {
    const email = normaliseEmail(args.email);
    const now = new Date();
    // The raw COALESCE below binds this, not `now`. A JS Date binds as timestamptz and confirmed_at
    // is a plain TIMESTAMP, so the value written would depend on the server's TimeZone; an ISO
    // string is cast straight to timestamp, matching every other write on this row.
    const nowIso = now.toISOString();

    const result = await db.transaction(async (tx: any) => {
        const [updated] = await tx
            .update(audienceContacts)
            .set({
                status: args.status,
                unsubscribedAt: args.status === 'unsubscribed' ? now : undefined,
                confirmedAt: args.status === 'subscribed' ? sql`COALESCE(${audienceContacts.confirmedAt}, ${nowIso})` : undefined,
                updatedAt: now,
            })
            .where(and(
                eq(audienceContacts.organisationId, args.organisationId),
                eq(audienceContacts.email, email),
            ))
            .returning({ id: audienceContacts.id });

        // No row is NOT an error. An unsubscribe for an address we do not hold still deserves its
        // event — it is evidence that the request was received, and the alternative is a support
        // conversation with nothing to point at.
        await tx.insert(audienceConsentEvents).values({
            organisationId: args.organisationId,
            contactId: updated?.id ?? null,
            email,
            event: args.event,
            channel: args.channel ?? null,
            sourceUrl: args.sourceUrl ?? null,
            ipHash: args.ipHash ?? null,
            userAgent: args.userAgent ? String(args.userAgent).slice(0, 300) : null,
            formId: args.formId ?? null,
            issueId: args.issueId ?? null,
            evidence: args.evidence ? String(args.evidence).slice(0, 1000) : null,
        });

        return { changed: !!updated, contactId: updated?.id ?? null };
    });

    // ⚠️ ONE EMIT POINT, and this is why it lives here rather than at the five call sites. Every
    // status change in the product goes through setContactStatus — the unsubscribe page, the
    // provider webhook's bounces and complaints, the audience page, the API. A webhook emitted per
    // caller would be four places to remember and one to forget, and the one forgotten would be
    // silent. Emitted only when something actually CHANGED, so a repeated unsubscribe is one event.
    //
    // After the transaction, deliberately: a slow or failing receiver must not hold a database
    // transaction open, and emitWebhook never throws.
    if (result.changed) {
        const event = WEBHOOK_EVENT_FOR_STATUS[args.status];
        if (event) {
            await emitWebhook(db, {
                organisationId: args.organisationId,
                event,
                data: { email, status: args.status, contactId: result.contactId, reason: args.event },
            });
        }
    }
    return result;
}

export interface AudienceRefusal { status: ContactStatus; since: Date }

/**
 * The refusal the Audience holds for an address: its contact's own status or, once that contact has been
 * removed, the block THE DELETE RULE kept in lead_opt_outs (reason 'audience_<status>'). Null = none.
 * An opt-out of cold outreach is not an Audience refusal and is not reported here.
 */
export async function audienceRefusal(db: Db, organisationId: number, rawEmail: string): Promise<AudienceRefusal | null> {
    const email = normaliseEmail(rawEmail);
    const [c] = await db
        .select({ status: audienceContacts.status, unsubscribedAt: audienceContacts.unsubscribedAt, updatedAt: audienceContacts.updatedAt })
        .from(audienceContacts)
        .where(and(eq(audienceContacts.organisationId, organisationId), eq(audienceContacts.email, email)))
        .limit(1);
    if (c && ['unsubscribed', 'bounced', 'complained', 'suppressed'].includes(c.status)) {
        // An imported unsubscribe has no date of its own; the last change is the latest it can have been.
        return { status: c.status as ContactStatus, since: (c.status === 'unsubscribed' ? c.unsubscribedAt : null) ?? c.updatedAt };
    }
    return (await keptBlocks(db, organisationId, [email])).get(email) ?? null;
}

/**
 * The blocks THE DELETE RULE kept for removed contacts, by address. Each one stops every send whatever the
 * contact's status says, so anything that puts these people back must not call them 'subscribed'.
 */
export async function keptBlocks(db: Db, organisationId: number, rawEmails: string[]): Promise<Map<string, AudienceRefusal>> {
    const emails = [...new Set(rawEmails.map(normaliseEmail))];
    if (!emails.length) return new Map();
    const rows = await db
        .select({ email: leadOptOuts.email, reason: leadOptOuts.reason, createdAt: leadOptOuts.createdAt })
        .from(leadOptOuts)
        .where(and(
            eq(leadOptOuts.organisationId, organisationId), inArray(leadOptOuts.email, emails),
            inArray(leadOptOuts.reason, ['audience_unsubscribed', 'audience_bounced', 'audience_complained', 'audience_suppressed']),
        ));
    return new Map(rows.map((b) => [b.email, { status: b.reason.slice('audience_'.length) as ContactStatus, since: b.createdAt }]));
}

/**
 * The person has opted in again THEMSELVES, so they are subscribed on their new consent: new basis, new date,
 * the unsubscribe lifted (including one kept after their contact was removed), and the evidence, in one transaction.
 *
 * ⚠️ Only for an act by the person that is good evidence it was them: a confirmation link, a paid order's ticked
 * box, or an API caller that says when they agreed. Never an import, never the owner adding them, and never an
 * address merely typed into a form, because anyone can type anyone's address.
 *
 * ⚠️ Lifts an UNSUBSCRIBE only. A bounce, a spam report, "stop" said to cold outreach, and an erasure request all
 * stay: false means nothing was written.
 */
export async function acceptFreshOptIn(db: Db, args: FreshOptIn): Promise<boolean> {
    const done = await applyFreshOptIn(db, args);
    if (!done) return false;
    await emitWebhook(db, {
        organisationId: args.organisationId, event: 'contact.subscribed',
        data: { email: normaliseEmail(args.email), status: 'subscribed', contactId: done.contactId, reason: done.event },
    });
    return true;
}

export type FreshOptIn = {
    organisationId: number;
    email: string;
    consentBasis: ConsentBasis;
    /** When they agreed, if not just now. */
    givenAt?: Date | null;
} & Pick<ConsentEventInput, 'channel' | 'evidence' | 'formId' | 'sourceUrl' | 'ipHash' | 'userAgent'>;

/** acceptFreshOptIn without the webhook, for a caller already inside a transaction. */
export async function applyFreshOptIn(db: Db, args: FreshOptIn): Promise<{ contactId: number; event: ConsentEventName } | null> {
    const email = normaliseEmail(args.email);
    return db.transaction(async (tx) => {
        const t = tx as unknown as Db;
        const [c] = await t.select({ id: audienceContacts.id }).from(audienceContacts)
            .where(and(eq(audienceContacts.organisationId, args.organisationId), eq(audienceContacts.email, email))).for('update');
        if (!c) return null;
        const refusal = await audienceRefusal(t, args.organisationId, email);
        if (refusal && refusal.status !== 'unsubscribed') return null;
        // Any other block would still stop every send, so they must not be told they are subscribed.
        const [otherBlock] = await t.select({ id: leadOptOuts.id }).from(leadOptOuts).where(and(
            eq(leadOptOuts.organisationId, args.organisationId), eq(leadOptOuts.email, email), ne(leadOptOuts.reason, 'audience_unsubscribed'))).limit(1);
        if (otherBlock) return null;

        const now = new Date();
        await t.update(audienceContacts).set({
            status: 'subscribed', consentBasis: args.consentBasis, confirmedAt: args.givenAt ?? now, unsubscribedAt: null, updatedAt: now,
        }).where(eq(audienceContacts.id, c.id));
        await t.delete(leadOptOuts).where(and(
            eq(leadOptOuts.organisationId, args.organisationId), eq(leadOptOuts.email, email), eq(leadOptOuts.reason, 'audience_unsubscribed')));
        const event: ConsentEventName = refusal ? 'resubscribed' : 'confirmed';
        await recordConsentEvent(t, {
            organisationId: args.organisationId, contactId: c.id, email, event, channel: args.channel, evidence: args.evidence,
            formId: args.formId, sourceUrl: args.sourceUrl, ipHash: args.ipHash, userAgent: args.userAgent,
        });
        return { contactId: c.id, event };
    });
}

/** Marks a consent event as an address correction. The event itself is 'manual_added' — this address was put here by hand. */
export const EMAIL_CHANGE_CHANNEL = 'email_change';

/**
 * Move a contact to a different email address, keeping their history, segments and tags.
 *
 * The address is the key almost everything else looks people up by, so changing it alone would:
 *   - free an address that UNSUBSCRIBED (or bounced, or complained) to be re-added by the next form.
 *     The block is kept on the old address first, exactly as THE DELETE RULE does it;
 *   - let a confirmation link sent to the OLD inbox confirm the NEW one, so open ones are dropped;
 *   - strand emails already queued, and the campaign they are part-way through, on an address that is
 *     no longer in the Audience — both move with them.
 *
 * ⚠️ It never lifts a refusal: unsubscribed, complained and suppressed all carry over. A BOUNCE is a
 * fact about the old address, not about the person, so it does not — they return to whatever they
 * were before it. And proof that the old inbox was confirmed says nothing about the new one, so the
 * consent basis becomes the tenant's own word.
 */
export async function changeContactEmail(
    db: Db,
    args: { organisationId: number; contactId: number; email: string; userId: number },
): Promise<'changed' | 'unchanged' | 'taken' | 'not_found'> {
    const email = normaliseEmail(args.email);
    if (!looksLikeEmail(email)) throw new Error('Refusing to store an unusable address.');
    const mine = and(eq(audienceContacts.id, args.contactId), eq(audienceContacts.organisationId, args.organisationId));

    let backInUse = false;
    try {
        const outcome = await db.transaction(async (tx: any) => {
            const [c] = await tx.select({
                email: audienceContacts.email, status: audienceContacts.status,
                consentBasis: audienceContacts.consentBasis, confirmedAt: audienceContacts.confirmedAt,
            }).from(audienceContacts).where(mine).for('update');
            if (!c) return 'not_found' as const;
            if (c.email === email) return 'unchanged' as const;

            const now = new Date();
            const bounced = c.status === 'bounced';
            const consented = !!c.confirmedAt || (!!c.consentBasis && c.consentBasis !== 'double_opt_in');
            const status = bounced ? (consented ? 'subscribed' : 'pending') : c.status;
            await tx.update(audienceContacts).set({
                email,
                status,
                ...(status === 'subscribed' ? { consentBasis: 'manual_entry' } : {}),
                updatedAt: now,
            }).where(mine);

            if (['unsubscribed', 'complained', 'bounced', 'suppressed'].includes(c.status)) {
                await tx.insert(leadOptOuts).values({
                    organisationId: args.organisationId,
                    email: c.email,
                    reason: `audience_${c.status}`,
                    source: 'manual',
                    matchedRule: 'audience_contact_email_changed',
                    evidence: `Contact moved to a new address while '${c.status}'; the block is kept so the old address cannot be re-added silently.`,
                }).onConflictDoNothing();
            }

            await tx.delete(audienceConfirmations).where(and(
                eq(audienceConfirmations.contactId, args.contactId), isNull(audienceConfirmations.confirmedAt)));
            await tx.update(newsletterSequenceEnrolments).set({ email, updatedAt: now }).where(and(
                eq(newsletterSequenceEnrolments.organisationId, args.organisationId),
                eq(newsletterSequenceEnrolments.contactId, args.contactId),
                eq(newsletterSequenceEnrolments.state, 'active')));
            // An issue holds one row per address. Where the new address already has one (somebody
            // deleted and re-added), the queued copy stays put and the consent check skips it.
            await tx.update(newsletterSends).set({ email, updatedAt: now }).where(and(
                eq(newsletterSends.organisationId, args.organisationId),
                eq(newsletterSends.contactId, args.contactId),
                eq(newsletterSends.status, 'queued'),
                sql`NOT EXISTS (SELECT 1 FROM newsletter_sends other WHERE other.issue_id = ${newsletterSends.issueId} AND other.email = ${email})`));

            await tx.insert(audienceConsentEvents).values({
                organisationId: args.organisationId,
                contactId: args.contactId,
                email,
                event: 'manual_added',
                channel: EMAIL_CHANGE_CHANNEL,
                evidence: `Email address changed from ${c.email} to ${email} by user ${args.userId} from the Audience page.`,
            });
            backInUse = bounced && status === 'subscribed';
            return 'changed' as const;
        });
        if (backInUse) {
            await emitWebhook(db, {
                organisationId: args.organisationId,
                event: 'contact.subscribed',
                data: { email, status: 'subscribed', contactId: args.contactId, reason: EMAIL_CHANGE_CHANNEL },
            });
        }
        return outcome;
    } catch (err) {
        const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
        if (code === '23505') return 'taken';
        throw err;
    }
}

/** Only these four statuses are worth telling somebody else about. */
const WEBHOOK_EVENT_FOR_STATUS: Record<string, WebhookEvent | undefined> = {
    subscribed: 'contact.subscribed',
    unsubscribed: 'contact.unsubscribed',
    bounced: 'contact.bounced',
    complained: 'contact.complained',
};

/** Put a contact in a segment. Idempotent — adding twice is not an error anyone should see. */
export async function addToSegment(db: Db, contactId: number, segmentId: number, addedBy?: number | null): Promise<void> {
    await db
        .insert(audienceContactSegments)
        .values({ contactId, segmentId, addedBy: addedBy ?? null })
        .onConflictDoNothing();
}

/**
 * Apply tags (by NAME) to a contact, creating any tag that does not exist yet.
 *
 * A tag is an audience_segments row of kind 'tag' (db/audience-tags.sql). The name is unique per org
 * case-insensitively ACROSS kinds, so a tag called "VIP" can collide with a manual segment called
 * "vip" — that one is skipped rather than joined: a form must not quietly add strangers to a segment
 * somebody curates by hand.
 */
export async function applyTagsByName(db: Db, organisationId: number, contactId: number, names: string[]): Promise<void> {
    for (const raw of names) {
        const name = String(raw || '').trim().slice(0, 40);
        if (!name) continue;
        await db.insert(audienceSegments).values({ organisationId, name, kind: 'tag' }).onConflictDoNothing();
        const [seg] = await db.select({ id: audienceSegments.id, kind: audienceSegments.kind }).from(audienceSegments)
            .where(and(eq(audienceSegments.organisationId, organisationId), sql`lower(${audienceSegments.name}) = lower(${name})`))
            .limit(1);
        if (seg && seg.kind === 'tag') await addToSegment(db, contactId, seg.id, null);
    }
}

export interface NamedSegmentChange { added: string[]; removed: string[]; notFound: string[] }

/**
 * Move a contact between segments or tags by NAME — for the tenant's own API, whose caller knows
 * "Members" and not a row id. Hand-picked segments are allowed here, unlike applyTagsByName: the
 * caller holds the workspace's API key, so this is the tenant curating their own list.
 *
 * ⚠️ Nothing is created, and a rule-based segment is never written to (its rule decides who is in
 * it). Both come back in `notFound`, so a typo is reported instead of starting a second "Memebrs".
 * All or nothing: a contact is never left in neither segment, or in both, by a half-finished move.
 */
export async function changeSegmentsByName(
    db: Db, organisationId: number, contactId: number, change: { add: string[]; remove: string[] },
): Promise<NamedSegmentChange> {
    const out: NamedSegmentChange = { added: [], removed: [], notFound: [] };
    if (!change.add.length && !change.remove.length) return out;
    const rows = await db.select({ id: audienceSegments.id, name: audienceSegments.name, kind: audienceSegments.kind })
        .from(audienceSegments).where(eq(audienceSegments.organisationId, organisationId));
    const byName = new Map(rows.filter((r) => r.kind !== 'dynamic').map((r) => [r.name.trim().toLowerCase(), r]));
    const find = (name: string) => {
        const seg = byName.get(name.trim().toLowerCase());
        if (!seg) out.notFound.push(name);
        return seg;
    };
    await db.transaction(async (tx) => {
        const t = tx as unknown as Db;
        for (const name of change.remove) {
            const seg = find(name);
            if (seg) { await removeFromSegment(t, contactId, seg.id); out.removed.push(seg.name); }
        }
        for (const name of change.add) {
            const seg = find(name);
            if (seg) { await addToSegment(t, contactId, seg.id, null); out.added.push(seg.name); }
        }
    });
    return out;
}

export async function removeFromSegment(db: Db, contactId: number, segmentId: number): Promise<void> {
    await db
        .delete(audienceContactSegments)
        .where(and(
            eq(audienceContactSegments.contactId, contactId),
            eq(audienceContactSegments.segmentId, segmentId),
        ));
}

export interface BulkUpsertRow {
    email: string;
    firstName?: string | null;
    lastName?: string | null;
    company?: string | null;
    phone?: string | null;
    customFields?: Record<string, unknown>;
    /**
     * Per-row state, overriding the batch default.
     *
     * ⚠️ THE WHOLE REASON THIS IS PER ROW. A Mailchimp or Kit export carries the people who
     * unsubscribed alongside the people who did not. Writing one status for the batch turned every
     * one of them back into a subscriber — see src/config/audience-import-status.ts.
     */
    status?: ContactStatus;
    /** Per-row basis. Null for a row that did not consent — an unsubscribe has no lawful basis to claim. */
    consentBasis?: ConsentBasis | null;
}

export interface BulkUpsertResult {
    /** Rows the database accepted, keyed by normalised email. */
    contacts: { id: number; email: string; status: string }[];
    /** Addresses rejected before the query — never sent, never stored. */
    invalid: string[];
}

/**
 * Import many contacts in ONE round trip.
 *
 * The per-row upsertContact() would issue two queries per contact; a 5,000-row CSV would then be
 * 10,000 round trips against a serverless connection with `max: 1`, which is not a slow import, it
 * is a timeout. Same conflict rules as upsertContact — including the status ratchet, so an import
 * can never resurrect someone who unsubscribed.
 *
 * Callers are responsible for chunking (500 is the size the endpoints use) and for writing the
 * consent events; recordConsentEvents below does the matching batch write.
 */
export async function bulkUpsertContacts(
    db: Db,
    args: {
        organisationId: number;
        rows: BulkUpsertRow[];
        status: ContactStatus;
        source: ContactSource;
        consentBasis: ConsentBasis;
        sourceDetail?: Record<string, unknown>;
    },
): Promise<BulkUpsertResult> {
    const invalid: string[] = [];
    const seen = new Set<string>();
    const values = [];

    for (const r of args.rows) {
        const email = normaliseEmail(r.email);
        if (!looksLikeEmail(email)) { invalid.push(String(r.email ?? '').slice(0, 120)); continue; }
        // A CSV that lists the same person twice would otherwise make Postgres raise
        // "ON CONFLICT DO UPDATE command cannot affect row a second time" and lose the whole chunk.
        if (seen.has(email)) continue;
        seen.add(email);
        values.push({
            organisationId: args.organisationId,
            email,
            firstName: cleanName(r.firstName),
            lastName: cleanName(r.lastName),
            company: cleanName(r.company),
            phone: cleanName(r.phone),
            status: r.status ?? args.status,
            source: args.source,
            sourceDetail: args.sourceDetail ?? {},
            // A row that arrives already unsubscribed claims no consent, so it carries no basis.
            // `?? args.consentBasis` would quietly stamp "they told us we could" on somebody who
            // had explicitly said the opposite.
            consentBasis: r.consentBasis === null ? null : (r.consentBasis ?? args.consentBasis),
            unsubscribedAt: null as Date | null,
            customFields: r.customFields ?? {},
        });
    }

    if (!values.length) return { contacts: [], invalid };

    // Somebody removed after opting out arrives as what they are: their block still stops every send.
    const blocks = await keptBlocks(db, args.organisationId, [...seen]);
    for (const v of values) {
        const block = blocks.get(v.email);
        if (block) Object.assign(v, { status: block.status, consentBasis: null, unsubscribedAt: block.status === 'unsubscribed' ? block.since : null });
    }

    const contacts = await db
        .insert(audienceContacts)
        .values(values)
        .onConflictDoUpdate({
            target: [audienceContacts.organisationId, audienceContacts.email],
            set: {
                firstName: sql`COALESCE(${audienceContacts.firstName}, EXCLUDED.first_name)`,
                lastName: sql`COALESCE(${audienceContacts.lastName}, EXCLUDED.last_name)`,
                company: sql`COALESCE(${audienceContacts.company}, EXCLUDED.company)`,
                phone: sql`COALESCE(${audienceContacts.phone}, EXCLUDED.phone)`,
                // The ratchet, and it works in BOTH directions now that rows carry their own state:
                // an existing terminal state is never raised, and an incoming 'unsubscribed' still
                // lands on a contact we currently hold as subscribed — because EXCLUDED.status is
                // that row's own value. Importing somebody's opt-out must be able to STOP mail we
                // would otherwise have sent.
                status: sql`CASE
                    WHEN ${audienceContacts.status} IN ('unsubscribed','bounced','complained','suppressed')
                        THEN ${audienceContacts.status}
                    ELSE EXCLUDED.status END`,
                consentBasis: sql`COALESCE(${audienceContacts.consentBasis}, EXCLUDED.consent_basis)`,
                unsubscribedAt: sql`COALESCE(${audienceContacts.unsubscribedAt}, EXCLUDED.unsubscribed_at)`,
                // ⚠️ MERGED, not replaced and not ignored. `||` is jsonb concatenation: keys in the
                // incoming row win, keys only on the existing contact survive. Replacing would make
                // a re-import of a file with one column erase every other field we hold; ignoring
                // (which is what this did until custom fields existed) would mean a second import
                // could never fill anything in.
                customFields: sql`${audienceContacts.customFields} || EXCLUDED.custom_fields`,
                updatedAt: new Date(),
            },
        })
        .returning({ id: audienceContacts.id, email: audienceContacts.email, status: audienceContacts.status });

    return { contacts, invalid };
}

/** Batch form of recordConsentEvent. Same contract: it throws rather than losing the evidence. */
export async function recordConsentEvents(db: Db, events: ConsentEventInput[]): Promise<void> {
    if (!events.length) return;
    await db.insert(audienceConsentEvents).values(events.map((ev) => ({
        organisationId: ev.organisationId,
        contactId: ev.contactId ?? null,
        email: normaliseEmail(ev.email),
        event: ev.event,
        channel: ev.channel ?? null,
        sourceUrl: ev.sourceUrl ? String(ev.sourceUrl).slice(0, 500) : null,
        ipHash: ev.ipHash ?? null,
        userAgent: ev.userAgent ? String(ev.userAgent).slice(0, 300) : null,
        formId: ev.formId ?? null,
        issueId: ev.issueId ?? null,
        evidence: ev.evidence ? String(ev.evidence).slice(0, 1000) : null,
    })));
}
