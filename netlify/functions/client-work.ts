// netlify/functions/client-work.ts
// The Clients page's API (src/utils/client-work.ts does the work). Behind the `client_work` feature flag:
// off for the workspace → 404 { code: 'off' }, so the side-menu item stays hidden.
//
//   GET  ?check=1                       → { on: true, quotes }
//   GET                                 → { clients, projects, tasks, invoices, today, email, feedback, mentor, canEdit }
//   POST { action: 'save_client' | 'save_project' | 'save_task' | 'save_invoice', id?, … } → { id }
//   POST { action: 'task_done', id, done }                 → { ok }
//   POST { action: 'move_task', id, column }               → { ok }   (the task board; into Done finishes it)
//   POST { action: 'save_board', columns: [{ id?, name }] } → { ok }  (its columns, in order; src/config/client-board.ts)
//   POST { action: 'save_goal', amount }                   → { ok }   (the monthly income goal in pounds, from this month on; blank removes it)
//   POST { action: 'invoice_status', id, status }          → { ok }   (sent | paid)
//   POST { action: 'delete', kind, id }                    → { ok }   (client | project | task | invoice | file)
//   GET  ?advice=1                      → { figures, latest, running, failed }   (the Advice tab)
//   GET  ?work=1                        → { items, unread }   (what the assistants did lately, each with its client; src/utils/client-items.ts)
//   POST { action: 'link_work', key, assistantId, clientId | null } → { ok }   (link, move or unlink one of them)
//   GET  ?report=1&month=YYYY-MM        → { month, months, total, before, clients, assistants }   (the Reports tab; rules in src/config/client-report.ts)
//   GET  ?calendar=1                    → { state, today, week }   (the Calendar card; read live, so on its own)
//   GET  ?dates=1&from=&to=             → { items }          (the menu Calendar: tasks, projects and invoices by date)
//   GET  ?calendar=1&from=&to=          → { state, items }   (the menu Calendar: events by date, read live)
//   GET  ?meeting=1                     → { state, provider, video, zoom }   (whose calendar a meeting would go in; src/utils/client-meeting.ts)
//   POST { action: 'create_meeting', … }                   → { starts, joinUrl, guests, warning? }   (their own calendar sends the invitations)
//   POST { action: 'create_zoom_link', … same fields }     → { joinUrl }   (made on their own Zoom; create_meeting then takes it as `link`)
//   POST { action: 'apply_chat', items }                   → { ok }   (the Business Mentor's card; src/utils/client-chat.ts)
//   GET  ?contact=id                    → { contact, client, clients, likelyId, canEdit }   (an Audience contact; src/utils/client-contacts.ts)
//   POST { action: 'make_client', contactId, clientId? | name, contactName, email } → { id }
//   POST { action: 'find_person', name, email }            → as ?contact=, for a website enquiry or a booking
//   POST { action: 'make_client', person: { name, email }, … } → { id }   (someone who may not be in the Audience)
//   POST { action: 'unlink_contact', contactId }           → { ok }
//   POST { action: 'resubscribe_link', contactId }         → { url, name, days }   (shown to the owner, never emailed)
//   POST { action: 'get_advice' }       → { ok }   (1 task when it is delivered; src/utils/client-advice.ts)
//   POST { action: 'share_link', id }                      → { url | null, done }   (a project's private link for its client; src/utils/client-share.ts)
//   POST { action: 'save_share', id, on, tasks: [{ id, view }], files: [{ id, show }] } → { url | null }   (on or off, and which tasks and files it shows)
//   POST { action: 'start_upload', name, size, clientId, projectId } → { id, uploadUrl, mimeType }   (the browser sends the file there; src/utils/client-files.ts)
//   POST { action: 'file_uploaded', id }                   → { id }   (then it is listed)
//   POST { action: 'add_from_content', assetId, clientId, projectId } → { id }   (a copy of the person's own My Content item; src/utils/client-content.ts)
//   POST { action: 'copy_to_content', id }                 → { id }   (a copy of a client's picture or video, in My Content)
//   POST { action: 'save_file', id?, name, url?, clientId, projectId } → { id }   (add a link, or change a file or link)
//   GET  ?file=id                       → a redirect to the stored file, for five minutes
//   GET  ?older=1                       → { invoices }     (paid over 90 days ago, or cancelled)
//   GET  ?invoice_pdf=id                → the PDF          (a draft is marked as one)
//   POST { action: 'invoice_settings', … }                 → { ok }   (owner or admin: what every invoice shows)
//   POST { action: 'invoice_review', id, kind? }           → the words, number and total the Send dialog opens with
//   POST { action: 'invoice_send', id, number, totalPence, to, subject, message, by?, again? } → { number, warning? }
//   POST { action: 'invoice_remind', id, to, subject, message } → { number, warning? }
//   POST { action: 'invoice_cancel', id }                  → { ok }
//   GET  ?quotes=1                      → { settings, canSetUp, ready }   (Business Information ▸ Quotes; src/utils/client-quote.ts)
//   GET  ?quote_pdf=id                  → the PDF          (a draft is marked as one)
//   POST { action: 'quote_settings', enabled, … }          → { ok }   (owner or admin)
//   POST { action: 'quote_save', id?, clientId | toName, toEmail, …, title, lines } → { id }
//   POST { action: 'quote_review', id, kind? } / 'quote_send' / 'quote_remind'   → as the invoice ones
//   POST { action: 'quote_link', id }                      → { url | null }   (its private page, netlify/functions/client-quote.ts)
//   POST { action: 'quote_revise' | 'quote_withdraw', id } → { ok }
//   POST { action: 'quote_invoice', id }                   → { id }   (a draft invoice with an accepted quote's lines)
//   POST { action: 'invoice_card', on }                    → { ok }   (owner or admin: clients may pay by card)
//   POST { action: 'invoice_card_connect' }                → { url }  (owner or admin: Stripe's own set-up)
//   POST { action: 'invoice_card_check' }                  → { ready }  (back from Stripe: turned on if it can take payments)
//
// create_meeting has Google or Outlook invite the guests the user typed. Otherwise a client is emailed only by invoice_send, invoice_remind, quote_send and quote_remind (src/utils/client-invoice.ts, client-quote.ts), from the business's
// own address, when the user presses Send. A card payment is taken by netlify/functions/invoice-pay.ts.

import { withLambda } from '@netlify/aws-lambda-compat';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { users } from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import type { AssistantAccess } from '../../src/utils/assistant-access';
import { loadBoard, moveTask, saveBoard } from '../../src/utils/client-board';
import { saveShare, shareLink } from '../../src/utils/client-share';
import { addFromContent, copyToContent } from '../../src/utils/client-content';
import { fileUploaded, loadFiles, openFile, saveFile, startUpload } from '../../src/utils/client-files';
import { linkWork, loadLinkedItems, loadWork } from '../../src/utils/client-items';
import { saveGoal } from '../../src/utils/client-goal';
import { loadAssistantWork, loadIncome, loadReport } from '../../src/utils/client-report';
import { adviceFigures } from '../../src/config/client-advice';
import { buildToday, ClientWorkError, datedWork, hasClientWork, ukToday } from '../../src/config/client-work';
import { readRange } from '../../src/config/client-calendar';
import { loadCalendarRange, loadClientCalendar } from '../../src/utils/client-calendar';
import { createMeeting, createZoomLink, meetingOptions } from '../../src/utils/client-meeting';
import { loadContactClient, loadLinkedContacts, loadPersonClient, makeClientFromContact, resubscribeLink, unlinkContact } from '../../src/utils/client-contacts';
import { cancelInvoice, loadInvoicePdf, loadInvoiceSettings, loadOlderInvoices, reviewInvoice, saveInvoiceSettings, sendInvoice, sendReminder } from '../../src/utils/client-invoice';
import { invoiceFromQuote, loadQuotePdf, loadQuoteSettings, quoteLink, reviewQuote, reviseQuote, saveQuote, saveQuoteSettings, sendQuote, sendQuoteReminder, withdrawQuote } from '../../src/utils/client-quote';
import { payLinks, setCardPayments } from '../../src/utils/client-invoice-pay';
import { connectAccountFor, connectOnboardingLink, refreshConnectAccount } from '../../src/utils/site-shop';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { applyClientCard } from '../../src/utils/client-chat';
import { findMentor } from '../../src/utils/mentor-provision';
import { NOTHING_TO_ADVISE_ON } from '../../src/utils/client-advice';
import { loadMentorJobs, queueMentorJob, type MentorJobView } from '../../src/utils/mentor-jobs';
import {
    deleteItem, isClientWorkEnabled, loadClientWork, loadEmailToday, loadFeedbackToday, paidSince, saveClient, saveInvoice, saveProject, saveTask, setInvoiceStatus, setTaskDone,
} from '../../src/utils/client-work';

const json = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });

const WRITE_ROLES = ['owner', 'admin', 'member'];

const ACTIONS: Record<string, (db: any, orgId: number, body: Record<string, unknown>, access: AssistantAccess) => Promise<number | void>> = {
    save_client: saveClient, save_project: saveProject, save_task: saveTask, save_invoice: saveInvoice,
    task_done: setTaskDone, move_task: moveTask, save_board: saveBoard, save_goal: saveGoal, invoice_status: setInvoiceStatus, delete: deleteItem, apply_chat: applyClientCard,
    link_work: linkWork, make_client: makeClientFromContact, unlink_contact: unlinkContact,
};

/** Card payments: on or off, and Stripe's own set-up (the same account the workspace's shop and deposits use). */
async function cardSetUp(db: any, orgId: number, userId: number, body: Record<string, unknown>, base: string | null): Promise<Record<string, unknown>> {
    if (body.action === 'invoice_card') { await setCardPayments(db, orgId, body.on === true); return { ok: true }; }
    try {
        if (body.action === 'invoice_card_check') {
            const ready = !!(await refreshConnectAccount(db, orgId))?.chargesEnabled;
            if (ready) await setCardPayments(db, orgId, true);
            return { ready };
        }
        if (body.action === 'invoice_card_connect' && base) {
            if (!(await loadInvoiceSettings(db, orgId))) throw new ClientWorkError('Add your invoice details first.');
            const back = `${base}/workspace.html?view=clients&payments=return`;
            const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
            return { url: await connectOnboardingLink(db, { orgId, userId, email: u?.email ?? null, returnUrl: back, refreshUrl: back }) };
        }
    } catch (err) {
        if (err instanceof ClientWorkError) throw err;
        console.error('[client-work] Stripe set-up failed', err instanceof Error ? err.message : err);
        throw new ClientWorkError('Stripe couldn’t be reached just now. Try again in a minute.', 503);
    }
    throw new ClientWorkError('Unknown action.', 400);
}

/** The newest advice, whether more is being written, and why the last try failed (only if nothing newer worked). */
function adviceState(jobs: MentorJobView[]) {
    const done = jobs.find((j) => j.status === 'done');
    return {
        latest: done ? { ...done.result, date: done.finishedAt } : null,
        running: jobs.some((j) => j.status === 'queued' || j.status === 'running'),
        failed: jobs[0]?.status === 'failed' ? jobs[0].error : null,
    };
}

export default withLambda(async (event) => {
    if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const orgId = ctx.organisationId;
    if (!(await isClientWorkEnabled(orgId))) return json(404, { error: 'The Clients page isn’t switched on for this workspace.', code: 'off' });

    const base = () => resolveBaseUrl((event.headers || {}) as Record<string, string | undefined>);

    try {
        if (event.httpMethod === 'GET') {
            if (event.queryStringParameters?.check) return json(200, { on: true, quotes: await loadQuoteSettings(db, orgId).then((s) => s.enabled).catch(() => false) });
            if (event.queryStringParameters?.advice) {
                const [work, jobs] = await Promise.all([loadClientWork(db, orgId, ctx.assistantAccess), loadMentorJobs(db, orgId, 'client_advice', 5)]);
                return json(200, { figures: adviceFigures(work), ...adviceState(jobs ?? []) });
            }
            const q = event.queryStringParameters ?? {};
            if (q.contact) return json(200, { ...await loadContactClient(db, orgId, q.contact), canEdit: WRITE_ROLES.includes(ctx.role) && !ctx.impersonation });
            if (q.meeting) return json(200, await meetingOptions(db, orgId, { userId: ctx.userId, impersonating: !!ctx.impersonation }));
            if (q.work) return json(200, await loadWork(db, orgId, ctx.assistantAccess));
            if (q.report) {
                const report = await loadReport(db, orgId, ctx.assistantAccess, q.month);
                return json(200, { ...report, assistants: await loadAssistantWork(db, orgId, report.month, ctx.assistantAccess) });
            }
            if (q.older) return json(200, { invoices: await loadOlderInvoices(db, orgId, paidSince()) });
            if (q.file) {
                // The client's own documents: the business's people, never support looking in.
                if (ctx.impersonation) return json(403, { error: 'You can view this page but not its files.' });
                return { statusCode: 302, headers: { Location: await openFile(db, orgId, q.file), 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } as Record<string, string>, body: '' };
            }
            if (q.quotes) {
                const [settings, details] = await Promise.all([loadQuoteSettings(db, orgId), loadInvoiceSettings(db, orgId)]);
                return json(200, { settings, canSetUp: ['owner', 'admin'].includes(ctx.role) && !ctx.impersonation, ready: !!details });
            }
            if (q.invoice_pdf || q.quote_pdf) {
                // An invoice shows the business's bank details.
                if (!WRITE_ROLES.includes(ctx.role) || ctx.impersonation) return json(403, { error: 'You can view this page but not its invoices.' });
                const { filename, pdf } = q.quote_pdf ? await loadQuotePdf(db, orgId, q.quote_pdf, base()) : await loadInvoicePdf(db, orgId, q.invoice_pdf, ukToday(), await payLinks(db, orgId, base()));
                return {
                    statusCode: 200, isBase64Encoded: true, body: pdf.toString('base64'),
                    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `${q.download ? 'attachment' : 'inline'}; filename="${filename}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
                };
            }
            const range = q.from || q.to ? readRange(q.from, q.to) : null;
            if ((q.from || q.to || q.dates) && !range) return json(400, { error: 'Those dates aren’t valid.' });
            if (q.dates) return json(200, { items: datedWork(await loadClientWork(db, orgId, ctx.assistantAccess), range!.first, range!.last, ukToday()) });
            if (q.calendar) {
                const who = { userId: ctx.userId, impersonating: !!ctx.impersonation, access: ctx.assistantAccess };
                return json(200, range ? await loadCalendarRange(db, orgId, who, range.first, range.last) : await loadClientCalendar(db, orgId, who, ukToday()));
            }
            const [work, email, feedback, mentor, contacts, linked, board, settings, stripe, files, income, quoting] = await Promise.all([
                loadClientWork(db, orgId, ctx.assistantAccess),
                // Email is an extra on this page: a mailbox problem must not hide the tasks.
                loadEmailToday(db, orgId, ctx.userId, !!ctx.impersonation).catch((err) => { console.error('[client-work] email unreadable (non-fatal)', err); return { state: 'error' }; }),
                // The weekly review goes to owners and admins only (mentor-review.ts REVIEW_ROLES), so it does here too.
                ['owner', 'admin'].includes(ctx.role)
                    ? loadFeedbackToday(db, orgId).catch((err) => { console.error('[client-work] review unreadable (non-fatal)', err); return null; })
                    : null,
                // Its chat sits beside the page. The page works without it.
                findMentor(db, orgId).catch(() => null),
                loadLinkedContacts(db, orgId).catch((err) => { console.error('[client-work] linked contacts unreadable (non-fatal)', err); return []; }),
                loadLinkedItems(db, orgId, ctx.assistantAccess).catch((err) => { console.error('[client-work] linked work unreadable (non-fatal)', err); return []; }),
                loadBoard(db, orgId),
                loadInvoiceSettings(db, orgId),
                connectAccountFor(db, orgId).catch(() => null),
                // Not even their names for support looking in: a link can open the document itself.
                ctx.impersonation ? [] : loadFiles(db, orgId),
                loadIncome(db, orgId),
                loadQuoteSettings(db, orgId),
            ]);
            const canSetUp = ['owner', 'admin'].includes(ctx.role) && !ctx.impersonation;
            return json(200, { ...work, today: buildToday(work, ukToday()), email, feedback, contacts, linked, board, files, income, quoting: { on: quoting.enabled, validDays: quoting.validDays, canSetUp },
                invoicing: { ready: !!settings, vat: !!settings?.vatNumber, canSetUp, settings: canSetUp ? settings : null,
                    card: { on: !!settings?.cardPayments && !!stripe?.chargesEnabled, connected: !!stripe, canTake: !!stripe?.chargesEnabled } },
                mentor: mentor && !ctx.impersonation && (ctx.assistantAccess === null || ctx.assistantAccess.includes(mentor.id)) ? mentor : null,
                canEdit: WRITE_ROLES.includes(ctx.role) && !ctx.impersonation });
        }

        if (!WRITE_ROLES.includes(ctx.role)) return json(403, { error: 'You can view this page but not change it.' });
        let body: Record<string, unknown>;
        try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }
        if (!body || typeof body !== 'object') return json(400, { error: 'Invalid JSON' });
        if (body.action === 'get_advice') {
            if (ctx.impersonation) return json(403, { error: 'You can view this page but not change it.' });
            if (!hasClientWork(await loadClientWork(db, orgId, []))) return json(422, { error: NOTHING_TO_ADVISE_ON });
            const running = adviceState(await loadMentorJobs(db, orgId, 'client_advice', 5) ?? []).running;
            if (running) return json(200, { ok: true });
            const r = await queueMentorJob(db, { orgId, userId: ctx.userId, kind: 'client_advice' });
            return r.ok || r.code === 'RUNNING' ? json(200, { ok: true }) : json(r.status, { error: r.error, code: r.code });
        }
        if (String(body.action).startsWith('invoice_') && body.action !== 'invoice_status') {
            // The business's bank details and its clients' inboxes: never support looking in.
            if (ctx.impersonation) return json(403, { error: 'You can view this page but not change it.' });
            if (body.action === 'invoice_settings') {
                if (!['owner', 'admin'].includes(ctx.role)) return json(403, { error: 'Only an owner or admin can change the invoice details.' });
                await saveInvoiceSettings(db, orgId, body);
                return json(200, { ok: true });
            }
            if (String(body.action).startsWith('invoice_card')) {
                if (!['owner', 'admin'].includes(ctx.role)) return json(403, { error: 'Only an owner or admin can change card payments.' });
                return json(200, await cardSetUp(db, orgId, ctx.userId, body, base()));
            }
            if (body.action === 'invoice_review') return json(200, await reviewInvoice(db, orgId, body, ukToday(), undefined, await payLinks(db, orgId, base())));
            if (body.action === 'invoice_send') return json(200, await sendInvoice(db, orgId, body, {}, ukToday(), await payLinks(db, orgId, base())));
            if (body.action === 'invoice_remind') return json(200, await sendReminder(db, orgId, body));
            if (body.action === 'invoice_cancel') { await cancelInvoice(db, orgId, body); return json(200, { ok: true }); }
        }
        if (String(body.action).startsWith('quote_')) {
            if (ctx.impersonation) return json(403, { error: 'You can view this page but not change it.' });
            if (body.action === 'quote_settings') {
                if (!['owner', 'admin'].includes(ctx.role)) return json(403, { error: 'Only an owner or admin can change how quotes are sent.' });
                await saveQuoteSettings(db, orgId, body);
                return json(200, { ok: true });
            }
            if (body.action === 'quote_save') return json(200, { id: await saveQuote(db, orgId, body) });
            if (body.action === 'quote_revise') { await reviseQuote(db, orgId, body); return json(200, { ok: true }); }
            if (body.action === 'quote_withdraw') { await withdrawQuote(db, orgId, body); return json(200, { ok: true }); }
            if (body.action === 'quote_invoice') return json(200, { id: await invoiceFromQuote(db, orgId, body) });
            const home = base();
            if (!home) return json(500, { error: 'The quote’s link couldn’t be made. Please try again.' });
            if (body.action === 'quote_link') return json(200, await quoteLink(db, orgId, body, home));
            if (body.action === 'quote_review') return json(200, await reviewQuote(db, orgId, body, home));
            if (body.action === 'quote_send') return json(200, await sendQuote(db, orgId, body, home));
            if (body.action === 'quote_remind') return json(200, await sendQuoteReminder(db, orgId, body, home));
        }
        // A card can turn a client's private page on or off, so it is the business's to press too.
        if (body.action === 'apply_chat' && ctx.impersonation) return json(403, { error: 'You can view this page but not change it.' });
        if (['start_upload', 'file_uploaded', 'save_file', 'add_from_content', 'copy_to_content'].includes(String(body.action)) || (body.action === 'delete' && body.kind === 'file')) {
            if (ctx.impersonation) return json(403, { error: 'You can view this page but not change it.' });
            if (body.action === 'start_upload') return json(200, await startUpload(db, orgId, ctx.userId, body));
            if (body.action === 'file_uploaded') return json(200, { id: await fileUploaded(db, orgId, body) });
            if (body.action === 'add_from_content') return json(200, { id: await addFromContent(db, orgId, ctx.userId, body) });
            if (body.action === 'copy_to_content') return json(200, { id: await copyToContent(db, orgId, ctx.userId, body) });
            if (body.action === 'save_file') return json(200, { id: await saveFile(db, orgId, body, ctx.userId) });
        }
        if (body.action === 'create_zoom_link') return json(200, await createZoomLink(db, orgId, { userId: ctx.userId, impersonating: !!ctx.impersonation }, body));
        if (body.action === 'create_meeting') return json(200, await createMeeting(db, orgId, { userId: ctx.userId, impersonating: !!ctx.impersonation }, body));
        if (body.action === 'find_person') return json(200, await loadPersonClient(db, orgId, body));
        if (body.action === 'share_link' || body.action === 'save_share') {
            // A public link to a client's project: the business's to make, not support's.
            if (ctx.impersonation) return json(403, { error: 'You can view this page but not change it.' });
            const home = base();
            if (!home) return json(500, { error: 'The link couldn’t be made. Please try again.' });
            return json(200, body.action === 'share_link' ? await shareLink(db, orgId, body, ctx.assistantAccess, home) : await saveShare(db, orgId, body, ctx.assistantAccess, home));
        }
        if (body.action === 'resubscribe_link') {
            // Made for the business itself, not for support looking in.
            if (ctx.impersonation) return json(403, { error: 'You can view this page but not change it.' });
            const home = base();
            if (!home) return json(500, { error: 'The link couldn’t be made. Please try again.' });
            return json(200, await resubscribeLink(db, orgId, body.contactId, home));
        }
        const run = Object.hasOwn(ACTIONS, String(body.action)) ? ACTIONS[String(body.action)] : null;
        if (!run) return json(400, { error: 'Unknown action.' });
        const id = await run(db, orgId, body, ctx.assistantAccess);
        return json(200, typeof id === 'number' ? { id } : { ok: true });
    } catch (err: any) {
        if (err instanceof ClientWorkError) return json(err.status, { error: err.message });
        // db/z-client-work.sql, db/z-client-invoicing.sql, db/z-client-invoice-pay.sql, db/z-client-reports.sql, db/z-client-items.sql, db/z-client-files.sql, db/z-client-share-files.sql, db/z-client-goal.sql, db/z-client-quotes.sql or db/z-client-share.sql hasn't been applied here yet.
        if (['42P01', '42703'].includes(err?.code ?? err?.cause?.code)) return json(503, { error: 'The Clients page isn’t set up yet.', code: 'not_ready' });
        console.error('[client-work] failed', err);
        return json(500, { error: 'Something went wrong. Please try again.' });
    }
});
