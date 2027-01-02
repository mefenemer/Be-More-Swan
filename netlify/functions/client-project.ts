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
import { checkRateLimit, getClientIp } from '../../src/utils/rate-limit';

const LIMIT = { maxAttempts: 30, windowSecs: 600 };
const MAX_BODY = 20_000;

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const day = (iso: string): string => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'Europe/London' });

function html(statusCode: number, title: string, body: string) {
    return {
        statusCode,
        headers: {
            'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        },
        body: `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>*{box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;background:#f7f5f0;color:#1f1e1b;padding:1.5rem 1rem;line-height:1.5}
main{max-width:640px;margin:0 auto;overflow-wrap:anywhere}h1{font-size:1.625rem;line-height:1.25;margin:.25rem 0}h2{font-size:1.0625rem;margin:0 0 .25rem}h3{font-size:1rem;margin:0}p{margin:.25rem 0}
section{background:#fff;border-radius:1rem;padding:1.25rem;margin-top:1rem;box-shadow:0 2px 12px rgba(0,0,0,.05)}.soft{color:#5c574b;font-size:.925rem}.item{border-top:1px solid #ece8df;padding:.75rem 0}.item:last-child{padding-bottom:0}
a{color:inherit;font-weight:700;display:inline-block;padding:.35rem 0}.note{white-space:pre-line}.error{background:#fdecec;color:#8f1616;border-radius:.6rem;padding:.75rem 1rem;margin-top:1rem}
details{margin-top:.6rem}summary{cursor:pointer;font-weight:700;padding:.6rem 0;min-height:44px}label{display:block;font-weight:700;font-size:.925rem;margin-top:.6rem}
input,textarea{display:block;width:100%;margin-top:.25rem;padding:.7rem;border:1px solid #8a8577;border-radius:.6rem;font:inherit;font-weight:400;background:#fff;color:inherit}
button{margin-top:.9rem;padding:.8rem 1.25rem;min-height:44px;border:0;border-radius:.6rem;background:#1f1e1b;color:#fff;font:inherit;font-weight:700;cursor:pointer}
button:focus-visible,summary:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid #6b8afd;outline-offset:2px}</style></head><body><main>${body}</main></body></html>`,
    };
}

const message = (statusCode: number, heading: string, text: string) => html(statusCode, heading, `<section><h1>${esc(heading)}</h1><p>${esc(text)}</p></section>`);
const missing = () => message(404, 'This link doesn’t work', 'Check that you have the whole link, or ask the business that sent it for a new one.');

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
