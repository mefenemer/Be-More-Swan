// src/utils/support-acknowledgement.ts
// The email a customer gets when we take in their bug report or idea (owner 2026-12-03).
//
// Four moments, one email each:
//   • bug_received  — they reported a problem (Help & Support → Contact us → "something isn't working")
//   • idea_received — they submitted an idea (Help & Support → Feature Requests → Submit an Idea)
//   • bug_moved     — an admin moved their support request to the Fix pipeline (inbox-reroute)
//   • idea_moved    — an admin moved their support request to Feature requests (inbox-reroute)
//
// Before this, none of them emailed the customer. A moved request got only a reply inside the closed
// ticket and a generic "Support has responded" bell notification; new reports and ideas got nothing.
//
// Copy lives in email-templates-catalog.ts (admin-editable in Manage Emails). Gated on the customer's
// "Issues & Feature Requests" email setting (type issue_update), the same switch later status emails
// on the same report use. Best-effort: never throws, so the submission or move that triggered it can't fail.

import { eq } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { users } from '../../db/schema';
import { sendTemplatedEmail } from './email';
import { resolveBaseUrl } from './base-url';
import { isEmailAllowedForUser } from './notification-email-gate';

type Db = ReturnType<typeof getDb>;

export type SupportAckKind = 'bug_received' | 'idea_received' | 'bug_moved' | 'idea_moved';

export const SUPPORT_ACK_TRIGGER: Record<SupportAckKind, string> = {
    bug_received: 'issue_report_received',
    idea_received: 'feature_request_received',
    bug_moved: 'support_moved_to_fix',
    idea_moved: 'support_moved_to_feature',
};

export interface SupportAckInput {
    userId: number | null;
    kind: SupportAckKind;
    /** The issue report id (bug_*) or feature request id (idea_*). */
    refId: number;
    /** The feature's title — idea_received only. */
    title?: string;
    /** The support ticket it came from — *_moved only. */
    ticketId?: number;
    headers?: Record<string, string | undefined>;
}

/** Where the email's button goes: the report's own card, or the customer's feature requests. */
export function supportAckLink(base: string, kind: SupportAckKind, refId: number): string {
    return kind.startsWith('bug')
        ? `${base}/workspace.html?issue=${refId}`
        : `${base}/workspace.html?help=features`;
}

/** The merge variables for one email. Exported for tests. */
export function supportAckVars(input: SupportAckInput, firstName: string | null, base: string) {
    return {
        user: { first_name: firstName || '' },
        support: {
            ref: String(input.refId),
            title: (input.title || '').trim().slice(0, 120) || 'your idea',
            ticket_ref: input.ticketId != null ? String(input.ticketId) : '',
        },
        link: { action_url: supportAckLink(base, input.kind, input.refId) },
    };
}

/** Send the acknowledgement. Returns true only when an email was handed to the mailer. */
export async function sendSupportAcknowledgement(db: Db, input: SupportAckInput): Promise<boolean> {
    try {
        if (input.userId == null) return false;
        if (!(await isEmailAllowedForUser(input.userId, 'issue_update'))) return false;
        const [u] = await db.select({ email: users.email, firstName: users.firstName })
            .from(users).where(eq(users.id, input.userId)).limit(1);
        if (!u?.email) return false;
        const base = resolveBaseUrl(input.headers || {}) || process.env.BASE_URL || 'https://bemoreswan.com';
        const sent = await sendTemplatedEmail({
            triggerKey: SUPPORT_ACK_TRIGGER[input.kind],
            to: u.email,
            vars: supportAckVars(input, u.firstName, base),
        });
        return sent != null;
    } catch (e: any) {
        console.error(`[support-ack] ${input.kind} email failed:`, e?.message || e);
        return false;
    }
}
