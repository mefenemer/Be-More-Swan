// src/utils/client-contacts.ts
// An Audience contact who becomes a client (db/z-client-contacts.sql): "Make a client" on the Audience page, on
// a website enquiry or a booking (that person may not be in the Audience, and is never added to it here),
// a deal marked Won, and a client added by hand or by chat whose email is already in the Audience.
//
// Being a client never changes whether someone may be emailed. An unsubscribed client comes back only by
// pressing the button behind resubscribeLink themselves (audience-public.ts /confirm). Nothing here emails
// them that link: the ICO says someone who objected can't be contacted later to ask if they changed their mind.

import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { audienceConfirmations, audienceContacts, audienceContactSegments, audienceSegments, leadOptOuts, workClientContacts, workClients, workProjects } from '../../db/schema';
import { cleanId, cleanText, ClientWorkError, MAX_NOTES } from '../config/client-work';
import { confirmUrl, hashConfirmToken, mintConfirmToken } from './audience-email';
import { normaliseEmail } from './audience-contacts';
import { applyTagsByName } from './audience-store';
import { saveClient, saveProject } from './client-work';

type Db = any;
type Body = Record<string, unknown>;

/** The tag a linked contact carries, so clients can be emailed on their own or left out. */
export const CLIENT_TAG = 'Client';
export const RESUBSCRIBE_LINK_DAYS = 30;

export interface LinkedContact { id: number; clientId: number; name: string; status: string }

const NO_CONTACT = 'That contact could not be found.';
const fullName = (c: { firstName: string | null; lastName: string | null }) => [c.firstName, c.lastName].filter(Boolean).join(' ');

/** Link a contact to a client and tag them. False when they already belong to a client. */
async function link(db: Db, orgId: number, contactId: number, clientId: number): Promise<boolean> {
    const [row] = await db.insert(workClientContacts).values({ contactId, clientId, organisationId: orgId }).onConflictDoNothing().returning({ id: workClientContacts.contactId });
    if (row) await applyTagsByName(db, orgId, contactId, [CLIENT_TAG]);
    return !!row;
}

/** A saved client whose email is in the Audience is linked to that contact. Nobody is added to the Audience. */
export async function linkClientByEmail(db: Db, orgId: number, clientId: number, email: unknown): Promise<void> {
    const address = normaliseEmail(typeof email === 'string' ? email : '');
    if (!address) return;
    const [c] = await db.select({ id: audienceContacts.id }).from(audienceContacts)
        .where(and(eq(audienceContacts.organisationId, orgId), eq(audienceContacts.email, address))).limit(1);
    if (c) await link(db, orgId, c.id, clientId);
}

/** Take the Client tag off contacts that no longer belong to one. */
export async function untagContacts(db: Db, orgId: number, contactIds: number[]): Promise<void> {
    if (!contactIds.length) return;
    const tag = db.select({ id: audienceSegments.id }).from(audienceSegments)
        .where(and(eq(audienceSegments.organisationId, orgId), eq(audienceSegments.kind, 'tag'), sql`lower(${audienceSegments.name}) = ${CLIENT_TAG.toLowerCase()}`));
    await db.delete(audienceContactSegments).where(and(inArray(audienceContactSegments.contactId, contactIds), inArray(audienceContactSegments.segmentId, tag)));
}

export async function contactIdsOf(db: Db, orgId: number, clientId: number): Promise<number[]> {
    const rows = await db.select({ id: workClientContacts.contactId }).from(workClientContacts)
        .where(and(eq(workClientContacts.organisationId, orgId), eq(workClientContacts.clientId, clientId)));
    return rows.map((r: { id: number }) => r.id);
}

/** Every linked contact, for the Clients tab. */
export async function loadLinkedContacts(db: Db, orgId: number): Promise<LinkedContact[]> {
    const rows = await db.select({
        id: audienceContacts.id, clientId: workClientContacts.clientId, status: audienceContacts.status,
        firstName: audienceContacts.firstName, lastName: audienceContacts.lastName, email: audienceContacts.email,
    }).from(workClientContacts).innerJoin(audienceContacts, eq(audienceContacts.id, workClientContacts.contactId))
        .where(and(eq(workClientContacts.organisationId, orgId), eq(audienceContacts.organisationId, orgId))).orderBy(audienceContacts.id).limit(2000);
    return rows.map((r: any) => ({ id: r.id, clientId: r.clientId, status: r.status, name: fullName(r) || r.email }));
}

/** Each address that belongs to one client, its own or a linked contact's. One used by two clients is left out. */
export async function clientsByEmail(db: Db, orgId: number): Promise<Map<string, number>> {
    const [own, linked] = await Promise.all([
        db.select({ email: workClients.email, clientId: workClients.id }).from(workClients).where(eq(workClients.organisationId, orgId)),
        db.select({ email: audienceContacts.email, clientId: workClientContacts.clientId }).from(workClientContacts).innerJoin(audienceContacts, eq(audienceContacts.id, workClientContacts.contactId))
            .where(and(eq(workClientContacts.organisationId, orgId), eq(audienceContacts.organisationId, orgId))),
    ]);
    const out = new Map<string, number>(); const shared = new Set<string>();
    for (const r of [...own, ...linked]) {
        const email = normaliseEmail(r.email);
        if (!email) continue;
        if (out.has(email) && out.get(email) !== r.clientId) shared.add(email);
        out.set(email, r.clientId);
    }
    shared.forEach((e) => out.delete(e));
    return out;
}

async function readContact(db: Db, orgId: number, contactId: unknown, lock = false) {
    const id = cleanId(contactId);
    if (!id) throw new ClientWorkError(NO_CONTACT, 404);
    const q = db.select({
        id: audienceContacts.id, email: audienceContacts.email, status: audienceContacts.status, company: audienceContacts.company,
        firstName: audienceContacts.firstName, lastName: audienceContacts.lastName,
    }).from(audienceContacts).where(and(eq(audienceContacts.id, id), eq(audienceContacts.organisationId, orgId))).limit(1);
    const [c] = await (lock ? q.for('update') : q);
    if (!c) throw new ClientWorkError(NO_CONTACT, 404);
    return c as { id: number; email: string; status: string; company: string | null; firstName: string | null; lastName: string | null };
}

async function clientOf(db: Db, orgId: number, contactId: number): Promise<{ id: number; name: string } | null> {
    const [c] = await db.select({ id: workClients.id, name: workClients.name }).from(workClientContacts)
        .innerJoin(workClients, eq(workClients.id, workClientContacts.clientId))
        .where(and(eq(workClientContacts.contactId, contactId), eq(workClientContacts.organisationId, orgId))).limit(1);
    return c ?? null;
}

/**
 * The client this person most likely already is: the same email first, then the same company name. `sure`: nobody
 * is asked, so a same-named client with a different email counts as somebody else.
 */
async function likelyClient(db: Db, orgId: number, email: string, company: string | null, sure = false): Promise<number | null> {
    const name = cleanText(company, 160)?.toLowerCase();
    if (!email && !name) return null;
    const rows = await db.select({ id: workClients.id, email: workClients.email }).from(workClients)
        .where(and(eq(workClients.organisationId, orgId), or(email ? sql`lower(${workClients.email}) = ${email}` : undefined, name ? sql`lower(${workClients.name}) = ${name}` : undefined)))
        .orderBy(workClients.id).limit(50);
    return (rows.find((r: any) => email && r.email?.toLowerCase() === email) ?? rows.find((r: any) => !sure || !email || !r.email))?.id ?? null;
}

/** What the Audience contact panel needs: the client they are, or what "Make a client" starts with. */
export async function loadContactClient(db: Db, orgId: number, contactId: unknown) {
    const c = await readContact(db, orgId, contactId);
    const client = await clientOf(db, orgId, c.id);
    const contact = { id: c.id, name: fullName(c), email: c.email, company: c.company, status: c.status };
    if (client) return { contact, client, clients: [], likelyId: null };
    const [clients, likelyId] = await Promise.all([clientNames(db, orgId), likelyClient(db, orgId, c.email, c.company)]);
    return { contact, client: null, clients, likelyId };
}

const clientNames = (db: Db, orgId: number) => db.select({ id: workClients.id, name: workClients.name }).from(workClients)
    .where(eq(workClients.organisationId, orgId)).orderBy(sql`lower(${workClients.name})`).limit(1000);

function readPerson(v: unknown): { name: string; email: string } {
    const b = (v && typeof v === 'object' ? v : {}) as Body;
    const email = normaliseEmail(typeof b.email === 'string' ? b.email : '');
    if (!email) throw new ClientWorkError('That email address can’t be used.');
    return { email, name: cleanText(b.name, 160) ?? '' };
}

async function contactByEmail(db: Db, orgId: number, email: string): Promise<number | null> {
    const [c] = await db.select({ id: audienceContacts.id }).from(audienceContacts)
        .where(and(eq(audienceContacts.organisationId, orgId), eq(audienceContacts.email, email))).limit(1);
    return c?.id ?? null;
}

/** How someone outside the Audience is kept in a client's notes: one line, which clientByEmail finds again. */
const personLine = (p: { name: string; email: string }) => `Also: ${[p.name, p.email].filter(Boolean).join(', ')}`;

/** The client with this email, as its own or on a personLine in its notes. */
async function clientByEmail(db: Db, orgId: number, email: string): Promise<{ id: number; name: string } | null> {
    const [c] = await db.select({ id: workClients.id, name: workClients.name }).from(workClients)
        .where(and(eq(workClients.organisationId, orgId), or(
            sql`lower(${workClients.email}) = ${email}`,
            sql`strpos(chr(10) || lower(${workClients.notes}) || chr(10), ${` ${email}`} || chr(10)) > 0`,
        ))).orderBy(sql`(lower(${workClients.email}) = ${email}) DESC NULLS LAST`, workClients.id).limit(1);
    return c ?? null;
}

/** The same for someone who wrote in or booked: their Audience contact when they have one, otherwise just them. */
export async function loadPersonClient(db: Db, orgId: number, b: unknown) {
    const p = readPerson(b);
    const contactId = await contactByEmail(db, orgId, p.email);
    if (contactId) {
        const r = await loadContactClient(db, orgId, contactId);
        return { ...r, contact: { ...r.contact, name: r.contact.name || p.name } };
    }
    const contact = { id: null, name: p.name, email: p.email, company: null, status: null };
    const client = await clientByEmail(db, orgId, p.email);
    return { contact, client, clients: client ? [] : await clientNames(db, orgId), likelyId: null };
}

/** "Make a client" for someone not in the Audience. At an existing client, they are kept as its contact or in its notes. */
async function makeClientFromPerson(db: Db, orgId: number, b: Body): Promise<number> {
    const p = readPerson(b.person);
    const contactId = await contactByEmail(db, orgId, p.email);
    if (contactId) return makeClientFromContact(db, orgId, { ...b, contactId });
    return db.transaction(async (tx: Db) => {
        // One at a time, so a double press finds the client the first one made.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`client-person:${orgId}:${p.email}`}))`);
        const already = await clientByEmail(tx, orgId, p.email);
        if (already) return already.id;
        const chosen = cleanId(b.clientId);
        const line = personLine(p);
        // Saved with a different email: the one they wrote from is kept, so they're known next time.
        if (!chosen) return saveClient(tx, orgId, { name: b.name, contactName: b.contactName, email: b.email, notes: normaliseEmail(String(b.email ?? '')) === p.email ? null : line });
        const [own] = await tx.select({ id: workClients.id, email: workClients.email, contactName: workClients.contactName, notes: workClients.notes }).from(workClients)
            .where(and(eq(workClients.id, chosen), eq(workClients.organisationId, orgId))).limit(1).for('update');
        if (!own) throw new ClientWorkError('That client could not be found.', 404);
        const notes = own.notes ? `${own.notes}\n${line}` : line;
        const asContact = !own.email && !own.contactName;
        if (!asContact && [...notes].length > MAX_NOTES) throw new ClientWorkError('That client’s notes are full. Add this person to them by hand.');
        await tx.update(workClients).set({ ...(asContact ? { email: p.email, contactName: p.name || null } : { notes }), updatedAt: new Date() }).where(and(eq(workClients.id, chosen), eq(workClients.organisationId, orgId)));
        return chosen;
    });
}

/** "Make a client": a new client from this contact, or (clientId) one more person at an existing client. */
export async function makeClientFromContact(db: Db, orgId: number, b: Body): Promise<number> {
    if (!b.contactId && b.person) return makeClientFromPerson(db, orgId, b);
    return db.transaction(async (tx: Db) => {
        // Locked, so a double press finds the client the first one made.
        const c = await readContact(tx, orgId, b.contactId, true);
        const already = await clientOf(tx, orgId, c.id);
        if (already) return already.id;
        const chosen = cleanId(b.clientId);
        if (chosen) {
            const [own] = await tx.select({ id: workClients.id }).from(workClients).where(and(eq(workClients.id, chosen), eq(workClients.organisationId, orgId))).limit(1);
            if (!own) throw new ClientWorkError('That client could not be found.', 404);
        }
        const id = chosen ?? await saveClient(tx, orgId, { name: b.name, contactName: b.contactName, email: b.email });
        await link(tx, orgId, c.id, id); // by id, in case the email was changed in the form
        return id;
    });
}

/** Undo a link. The client and the contact both stay. */
export async function unlinkContact(db: Db, orgId: number, b: Body): Promise<void> {
    const id = cleanId(b.contactId);
    if (!id) throw new ClientWorkError(NO_CONTACT, 404);
    await db.transaction(async (tx: Db) => {
        const [row] = await tx.delete(workClientContacts).where(and(eq(workClientContacts.contactId, id), eq(workClientContacts.organisationId, orgId))).returning({ id: workClientContacts.contactId });
        if (row) await untagContacts(tx, orgId, [id]);
    });
}

/** An accepted quote: the client this person already is, by email, or a new one. Nobody is added to the Audience. */
export async function clientForQuote(tx: Db, orgId: number, who: { name: string; contactName: string | null; address: string | null }, rawEmail: string | null): Promise<{ id: number; made: boolean }> {
    const email = normaliseEmail(rawEmail ?? '');
    if (email) {
        // One at a time, so two quotes accepted together don't make two clients.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`client-person:${orgId}:${email}`}))`);
        const contactId = await contactByEmail(tx, orgId, email);
        const already = (contactId ? await clientOf(tx, orgId, contactId) : null) ?? await clientByEmail(tx, orgId, email);
        if (already) {
            if (contactId) await link(tx, orgId, contactId, already.id);
            // An invoice needs an address: theirs is kept when the client has none.
            if (who.address) await tx.update(workClients).set({ billingAddress: who.address }).where(and(eq(workClients.id, already.id), sql`${workClients.billingAddress} IS NULL`));
            return { id: already.id, made: false };
        }
    }
    return { id: await saveClient(tx, orgId, { name: who.name, contactName: who.contactName, email, billingAddress: who.address }), made: true };
}

export interface WonClientResult { result: 'created' | 'existing'; name: string; project: boolean }

/** A deal marked Won, with "Make them a client" ticked: the client, unless they already are one, and a first project. */
export async function clientFromWonDeal(db: Db, orgId: number, x: { name: unknown; contactName: unknown; email: string; projectName: unknown; valueGbp: number | null }): Promise<WonClientResult> {
    return db.transaction(async (tx: Db) => {
        const [contact] = x.email ? await tx.select({ id: audienceContacts.id }).from(audienceContacts)
            .where(and(eq(audienceContacts.organisationId, orgId), eq(audienceContacts.email, x.email))).limit(1) : [];
        const linked = contact ? await clientOf(tx, orgId, contact.id) : null;
        const existing = linked?.id ?? await likelyClient(tx, orgId, x.email, cleanText(x.name, 160), true);
        const id = existing ?? await saveClient(tx, orgId, { name: x.name, contactName: x.contactName, email: x.email });
        if (existing && contact) await link(tx, orgId, contact.id, existing);
        const projectName = cleanText(x.projectName, 160);
        let project = false;
        if (projectName) {
            // A corrected outcome is recorded again: the same project isn't added twice.
            const [same] = await tx.select({ id: workProjects.id }).from(workProjects)
                .where(and(eq(workProjects.organisationId, orgId), eq(workProjects.clientId, id), sql`lower(${workProjects.name}) = ${projectName.toLowerCase()}`)).limit(1);
            if (!same) { await saveProject(tx, orgId, { clientId: id, name: projectName, fee: x.valueGbp === null ? '' : x.valueGbp.toFixed(2) }); project = true; }
        }
        const [c] = await tx.select({ name: workClients.name }).from(workClients).where(eq(workClients.id, id)).limit(1);
        return { result: existing ? 'existing' : 'created', name: c.name, project };
    });
}

/**
 * A private link an unsubscribed client can use to subscribe again. Returned to the owner to pass on, never
 * emailed. Only for someone who pressed unsubscribe: a spam report or a bounce can't be undone this way, and
 * someone who also told the Lead Generator to stop would still be refused by every send (audience-consent.ts).
 */
export async function resubscribeLink(db: Db, orgId: number, contactId: unknown, baseUrl: string): Promise<{ url: string; name: string; days: number }> {
    const c = await readContact(db, orgId, contactId);
    if (!(await clientOf(db, orgId, c.id))) throw new ClientWorkError('Only a client can be asked from here.');
    if (c.status === 'subscribed') throw new ClientWorkError('They’re already subscribed.');
    if (c.status !== 'unsubscribed') throw new ClientWorkError('This contact can’t be re-subscribed with a link.');
    const [stop] = await db.select({ id: leadOptOuts.id }).from(leadOptOuts).where(and(eq(leadOptOuts.organisationId, orgId), eq(leadOptOuts.email, c.email))).limit(1);
    if (stop) throw new ClientWorkError('They also asked you to stop contacting them, so they can’t be re-subscribed with a link.');
    const token = mintConfirmToken();
    // sent_count 0 marks a link we never emailed. One at a time, and dated so it never holds up a sign-up form's own email.
    await db.transaction(async (tx: Db) => {
        await tx.delete(audienceConfirmations).where(and(eq(audienceConfirmations.contactId, c.id), eq(audienceConfirmations.sentCount, 0), sql`${audienceConfirmations.confirmedAt} IS NULL`));
        await tx.insert(audienceConfirmations).values({
            organisationId: orgId, contactId: c.id, tokenHash: hashConfirmToken(token), sentCount: 0, lastSentAt: new Date(0),
            expiresAt: new Date(Date.now() + RESUBSCRIBE_LINK_DAYS * 86_400_000),
        });
    });
    return { url: confirmUrl(baseUrl, token), name: c.firstName || fullName(c) || c.email, days: RESUBSCRIBE_LINK_DAYS };
}
