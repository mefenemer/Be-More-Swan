// src/utils/mail-reader/types.ts — the provider-neutral shapes the mail reader returns (plan §4.1).
// Gmail (Phase 3) returns the same shapes, so the sorting and the Lead Generator's reply reading
// (outreach plan Part B) never care which provider a mailbox is on.

export interface MailMessageMeta {
    id: string;
    /** The message left the inbox (moved, deleted) since the last read. */
    removed: boolean;
    threadId: string | null;
    fromName: string | null;
    fromAddress: string | null;
    subject: string | null;
    receivedAt: Date | null;
    isRead: boolean;
    webLink: string | null;
    /** Gmail only: nothing but the read flag changed. Updates an email we already list, and never adds one. */
    readFlagOnly?: boolean;
    /** The provider's own split: Outlook Focused/Other, Gmail Primary/Promotions. A hint, not a rule. */
    providerFolderHint: 'focused' | 'other' | null;
}

export interface MailChanges {
    messages: MailMessageMeta[];
    /** Where the next read starts. */
    cursor: string;
    /** False when the run stopped early (time budget) and `cursor` is a page to resume from. */
    complete: boolean;
}

export interface MailPerson { name: string | null; address: string }

/** One email the owner sent, for the Sent view. Read from the mailbox when they look, never stored. */
export interface SentMail {
    id: string;
    to: MailPerson[];
    cc: MailPerson[];
    subject: string | null;
    sentAt: Date | null;
    webLink: string | null;
}
export interface SentPage {
    messages: SentMail[];
    /** Pass back to read the next, older page. Null at the end. */
    next: string | null;
}
/** Sent emails per page. */
export const SENT_PAGE = 25;

/** An email opened by its owner. Returned to their browser, never stored. */
export interface MailBody {
    text: string;
    to: string[];
    /** Names of attached files (Gmail). The files themselves are never fetched. */
    attachments: string[];
    /** Something is attached (Outlook says only this much without a second call). */
    hasAttachments: boolean;
}
