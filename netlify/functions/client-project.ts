// netlify/functions/client-project.ts
// The PUBLIC page where a client follows one project: /client/<project>-<signature> (netlify.toml rewrite).
// Whoever holds the link sees the project's name, status and due date and the tasks and files the business chose to show, and can
// answer the ones asking for approval. Nothing else: src/config/client-share.ts says what, src/utils/client-share.ts does the work.
//
//   GET  → the page. ⚠️ It never changes anything: mail scanners fetch every link in an email.
//   GET ?file=id → on to a five-minute address for a file on the page. Links go straight to their own site.
//   POST → an answer (task, title, answer, by, note), then back to the page.

import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import type { ClientPage, PageFile, PageTask } from '../../src/config/client-share';
import { ClientWorkError } from '../../src/config/client-work';
import { answerTask, loadClientPage, openSharedFile, readSharePath, sharePath } from '../../src/utils/client-share';
import { day, esc, html, message, missing } from '../../src/utils/client-public-page';
import { checkRateLimit, getClientIp } from '../../src/utils/rate-limit';

const LIMIT = { maxAttempts: 30, windowSecs: 600 };
const MAX_BODY = 20_000;

const said = (t: PageTask): string => (t.answer
    ? `<p class="soft">${t.answer.answer === 'approved' ? 'Approved' : 'Change asked for'} by ${esc(t.answer.by)}, ${day(t.answer.at)}</p>${t.answer.note ? `<p class="soft note">“${esc(t.answer.note)}”</p>` : ''}` : '');
const item = (t: PageTask, extra = '', due = true): string => `<div class="item"><h3>${esc(t.title)}</h3>${due && t.dueDate ? `<p class="soft">Due ${day(t.dueDate)}</p>` : ''}${said(t)}${extra}</div>`;

const size = (n: number): string => (n < 1_048_576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1_048_576).toFixed(1)} MB`);
const fileItem = (f: PageFile, here: string): string => `<div class="item"><a href="${esc(f.url ?? `${here}?file=${f.id}`)}" target="_blank" rel="noopener noreferrer">${esc(f.name)}</a><p class="soft">${f.url ? `Link to ${esc(new URL(f.url).hostname.replace(/^www\./, ''))}` : size(f.sizeBytes ?? 0)}</p></div>`;

/** Two forms, so each asks only for what it needs, and both work without scripts. */
function answerForms(t: PageTask, action: string): string {
    const form = (answer: string, fields: string, label: string) => `<form method="post" action="${action}"><input type="hidden" name="task" value="${t.id}"><input type="hidden" name="title" value="${esc(t.title)}"><input type="hidden" name="answer" value="${answer}">
<label>Your name<input name="by" required maxlength="80" autocomplete="name"></label>${fields}<button type="submit">${label}</button></form>`;
    return `<details><summary>Approve</summary>${form('approved', '<label>Anything to add? (optional)<textarea name="note" rows="2" maxlength="1000"></textarea></label>', 'Approve this')}</details>
<details><summary>Ask for a change</summary>${form('changes', '<label>What would you like changed?<textarea name="note" rows="4" required maxlength="1000"></textarea></label>', 'Send')}</details>`;
}

function show(p: ClientPage, action: string, error = '', statusCode = 200) {
    const block = (heading: string, rows: PageTask[], draw: (t: PageTask) => string) => (rows.length ? `<section><h2>${heading}</h2>${rows.map(draw).join('')}</section>` : '');
    const status = p.status === 'done' ? 'Finished' : p.status === 'on_hold' ? 'On hold' : 'In progress';
    const any = p.approve.length + p.needed.length + p.doing.length + p.done.length + p.files.length;
    return html(statusCode, `${p.project}, from ${p.business}`, `<p class="soft">${esc(p.business)} for ${esc(p.client)}</p><h1>${esc(p.project)}</h1>
<p class="soft">${status}${p.dueDate && p.status !== 'done' ? `, due ${day(p.dueDate)}` : ''}</p>${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${block('Waiting for your approval', p.approve, (t) => item(t, answerForms(t, action)))}${block('Needed from you', p.needed, (t) => item(t))}${block('In progress', p.doing, (t) => item(t))}${p.files.length ? `<section><h2>Files</h2>${p.files.map((f) => fileItem(f, action)).join('')}</section>` : ''}${block('Done', p.done, (t) => item(t, '', false))}
${any ? '' : `<section><p>Nothing to show yet. ${esc(p.business)} will add updates here.</p></section>`}<p class="soft" style="margin-top:1rem">This page is private to whoever has the link, so only share it with people who should see it.</p>`);
}

export default withLambda(async (event) => {
    if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    try {
        const db = getDb();
        const p = await readSharePath(db, event.rawUrl ? new URL(event.rawUrl).pathname : event.path || '');
        if (!p) return missing();
        const here = sharePath(p.id, p.key);
        if (event.httpMethod === 'GET') {
            const file = event.queryStringParameters?.file;
            if (!file) return show(await loadClientPage(db, p), here);
            try {
                return { statusCode: 302, headers: { Location: await openSharedFile(db, p, file), 'Cache-Control': 'no-store' }, body: '' };
            } catch (err) {
                if (!(err instanceof ClientWorkError)) throw err;
                return show(await loadClientPage(db, p), here, err.message, err.status);
            }
        }
        const { allowed } = await checkRateLimit(db, 'client-project', getClientIp(event.headers as Record<string, string | undefined>), LIMIT);
        if (!allowed) return message(429, 'Please wait a moment', 'There have been too many tries from your connection. Please try again in ten minutes.');
        const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '';
        if (raw.length > MAX_BODY) return show(await loadClientPage(db, p), here, 'That was too long to send. Please shorten it.', 413);
        try {
            await answerTask(db, p, Object.fromEntries(new URLSearchParams(raw)));
        } catch (err) {
            if (!(err instanceof ClientWorkError)) throw err;
            return show(await loadClientPage(db, p), here, err.message, err.status);
        }
        return { statusCode: 303, headers: { Location: here, 'Cache-Control': 'no-store' }, body: '' };
    } catch (err) {
        console.error('[client-project] failed', err);
        return message(500, 'This page couldn’t open', 'Please try again in a few minutes.');
    }
});
