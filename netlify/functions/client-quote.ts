// netlify/functions/client-quote.ts
// The PUBLIC page for one quote: /quote/<quote>-<signature> (netlify.toml rewrite). Whoever holds the link can read the
// quote and accept it, ask for a change or say no. src/utils/client-quote.ts does the work.
//
//   GET        → the page. ⚠️ It never changes anything: mail scanners fetch every link in an email.
//   GET ?pdf=1 → the quote as a PDF.
//   POST       → an answer (answer, version, by, note), then back to the page.

import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import { lineNet, longDate, money2 } from '../../src/config/client-invoice';
import { isExpired } from '../../src/config/client-quote';
import { ClientWorkError, ukToday } from '../../src/config/client-work';
import { quotePdf } from '../../src/lib/invoice-pdf';
import { day, esc, html, message, missing } from '../../src/utils/client-public-page';
import { answerQuote, quotePath, readQuotePath, versionOf } from '../../src/utils/client-quote';
import { checkRateLimit, getClientIp } from '../../src/utils/rate-limit';

const LIMIT = { maxAttempts: 30, windowSecs: 600 };
const MAX_BODY = 20_000;
type Reply = { statusCode: number; headers?: Record<string, string>; body: string; isBase64Encoded?: boolean };
type Quote = NonNullable<Awaited<ReturnType<typeof readQuotePath>>>;

function forms(q: Quote, here: string, expired: boolean): string {
    const form = (summary: string, answer: string, note: string, button: string, isOpen = false) => `<details${isOpen ? ' open' : ''}><summary>${summary}</summary><form method="post" action="${here}"><input type="hidden" name="answer" value="${answer}"><input type="hidden" name="version" value="${versionOf(q)}">
<label>Your name<input name="by" required maxlength="80" autocomplete="name"></label>${note}<button type="submit">${button}</button></form></details>`;
    const optional = (label: string) => `<label>${label} (optional)<textarea name="note" rows="2" maxlength="1000"></textarea></label>`;
    return `<section><h2>${expired ? 'This quote has run out' : 'Your answer'}</h2>${expired ? '<p>It can’t be accepted any more, but you can ask for an up-to-date one.</p>' : form('Accept this quote', 'accepted', `<p class="soft">By accepting, you agree to the work and the price on this page${q.issued!.terms ? ', and to the terms' : ''}.</p>${optional('Anything to add?')}`, 'Accept', true)}
${form(expired ? 'Ask for a new quote' : 'Ask for a change', 'changes', `<label>${expired ? 'What do you need?' : 'What would you like changed?'}<textarea name="note" rows="4" required maxlength="1000"></textarea></label>`, 'Send')}
${form('No, thank you', 'declined', optional('Would you like to say why?'), 'Decline')}</section>`;
}

function show(q: Quote, error = '', statusCode = 200) {
    const i = q.issued;
    if (!i) return message(200, 'This quote is being updated', 'You’ll be sent the new one when it’s ready. This link will show it too.');
    const here = quotePath(q.id, q.key);
    const expired = isExpired(q, ukToday());
    const a = q.answer;
    const vat = !!i.from.vatNumber;
    const said = a ? `${a.answer === 'accepted' ? 'Accepted' : a.answer === 'declined' ? 'Declined' : 'Change asked for'} by ${a.by}, ${day(a.at)}` : '';
    const next = q.status === 'accepted' ? `Thank you. ${i.from.businessName} has been told.` : q.status === 'declined' ? `${i.from.businessName} has been told. If you change your mind, get in touch with them.`
        : q.status === 'changes' ? `${i.from.businessName} has been told, and can send you an updated quote.` : '';
    const state = q.status === 'withdrawn' ? '<section><h2>This quote has been withdrawn</h2><p>Get in touch with them if you still need it.</p></section>'
        : said ? `<section role="status"><h2>${esc(said)}</h2>${a!.note ? `<p class="soft note">“${esc(a!.note)}”</p>` : ''}<p>${esc(next)}</p></section>` : '';
    const row = (k: string, v: string, big = false) => `<p class="total${big ? ' big' : ''}"><span>${esc(k)}</span><span>${v}</span></p>`;
    const contact = [i.from.address, i.from.email, i.from.phone, i.from.companyNumber ? `Company number ${i.from.companyNumber}` : '', vat ? `VAT number ${i.from.vatNumber}` : ''].filter(Boolean).join('\n');
    return html(statusCode, `Quote ${i.number} from ${i.from.businessName}`, `<p class="soft">Quote ${esc(i.number)} from ${esc(i.from.businessName)}, for ${esc(i.to.name)}</p><h1>${esc(i.title)}</h1>
<p class="soft">Dated ${longDate(i.issuedOn)}. ${expired ? 'Ran out on' : 'Lasts until'} ${longDate(i.validUntil)}.</p>${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}${state}
<section><div class="scroll"><table><thead><tr><th scope="col">What’s included</th><th scope="col" class="n">Quantity</th><th scope="col" class="n">Price${vat ? ' ex VAT' : ''}</th><th scope="col" class="n">Amount</th></tr></thead><tbody>${i.lines.map((l) => `<tr><td class="note">${esc(l.description)}</td><td class="n">${l.quantity}</td><td class="n">${money2(l.unitPence)}</td><td class="n">${money2(lineNet(l))}</td></tr>`).join('')}</tbody></table></div>
${vat ? row('Total excluding VAT', money2(i.totals.netPence)) + i.totals.byRate.map((r) => row(r.rate === null ? 'Exempt from VAT' : `VAT at ${r.rate}%`, money2(r.vatPence))).join('') : ''}${row('Total', money2(i.totals.totalPence), true)}
<a href="${here}?pdf=1" target="_blank" rel="noopener noreferrer">Open as a PDF</a></section>
${i.note ? `<section><h2>Notes</h2><p class="note">${esc(i.note)}</p></section>` : ''}${i.terms ? `<section><h2>Terms</h2><p class="note">${esc(i.terms)}</p></section>` : ''}
${q.status === 'sent' || q.status === 'changes' ? forms(q, here, expired) : ''}
<section><h2>${esc(i.from.businessName)}</h2><p class="soft note">${esc(contact)}</p></section><p class="soft" style="margin-top:1rem">This page is private to whoever has the link, and they can answer for you, so only share it with people who should.</p>`);
}

export default withLambda(async (event): Promise<Reply> => {
    if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    try {
        const db = getDb();
        const path = event.rawUrl ? new URL(event.rawUrl).pathname : event.path || '';
        const q = await readQuotePath(db, path);
        if (!q) return missing();
        const here = quotePath(q.id, q.key);
        if (event.httpMethod === 'GET') {
            if (!event.queryStringParameters?.pdf || !q.issued) return show(q);
            return {
                statusCode: 200, isBase64Encoded: true, body: (await quotePdf(q.issued)).toString('base64'),
                headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="Quote-${q.issued.number.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' },
            };
        }
        const { allowed } = await checkRateLimit(db, 'client-quote', getClientIp(event.headers as Record<string, string | undefined>), LIMIT);
        if (!allowed) return message(429, 'Please wait a moment', 'There have been too many tries from your connection. Please try again in ten minutes.');
        const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '';
        if (raw.length > MAX_BODY) return show(q, 'That was too long to send. Please shorten it.', 413);
        try {
            await answerQuote(db, q, Object.fromEntries(new URLSearchParams(raw)));
        } catch (err) {
            if (!(err instanceof ClientWorkError)) throw err;
            // Read again: it may have been changed, answered or withdrawn a moment ago.
            const now = await readQuotePath(db, path);
            return now ? show(now, err.message, err.status) : missing();
        }
        return { statusCode: 303, headers: { Location: here, 'Cache-Control': 'no-store' }, body: '' };
    } catch (err) {
        console.error('[client-quote] failed', err);
        return message(500, 'This page couldn’t open', 'Please try again in a few minutes.');
    }
});
