// src/utils/audience-segment-membership.ts
// Which RULE-BASED segments each contact on a page belongs to — for the Audience list's Segments column.
//
// ⚠️ A dynamic segment has no membership rows (src/utils/audience-segment-rules.ts), so the join table
// can never answer this: a column fed from it alone would show "—" for somebody the segment emails.
// Asked through the same compiler the send uses, bounded to the contacts on the page.
//
// One query per segment (a tenant has a handful), as a WHERE rather than a selected boolean: drizzle
// strips table names from columns in a single-table SELECT list, which would rebind the rule's EXISTS.

import { and, eq, inArray } from 'drizzle-orm';
import { audienceContacts, audienceSegments } from '../../db/schema';
import { buildSegmentCondition } from './audience-segment-rules';

/** contactId → ids of the dynamic segments it matches. A segment whose rules no longer compile matches nobody. */
export async function dynamicSegmentIdsByContact(
    db: any, organisationId: number, contactIds: number[],
): Promise<Map<number, number[]>> {
    const out = new Map<number, number[]>();
    if (!contactIds.length) return out;
    const segments: { id: number; rules: unknown }[] = await db
        .select({ id: audienceSegments.id, rules: audienceSegments.rules })
        .from(audienceSegments)
        .where(and(eq(audienceSegments.organisationId, organisationId), eq(audienceSegments.kind, 'dynamic')))
        .orderBy(audienceSegments.name);
    const matches = await Promise.all(segments.map(async (s): Promise<{ id: number }[]> => {
        const rule = buildSegmentCondition(organisationId, s.rules);
        if (!rule) return [];
        return db.select({ id: audienceContacts.id }).from(audienceContacts)
            .where(and(eq(audienceContacts.organisationId, organisationId), inArray(audienceContacts.id, contactIds), rule));
    }));
    segments.forEach((s, i) => matches[i].forEach(({ id }) => out.set(id, [...(out.get(id) || []), s.id])));
    return out;
}
