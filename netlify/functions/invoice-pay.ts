// netlify/functions/invoice-pay.ts
// The PUBLIC page where a client pays an invoice by card: /pay/<invoice>-<signature> (netlify.toml rewrite).
// The link is in the invoice email and on the PDF; whoever holds it can see that invoice's number, total and due
// date, and pay it. Nothing else. src/utils/client-invoice-pay.ts does the work.
//
//   GET  → the page. ⚠️ It never opens a payment: mail scanners fetch every link in an email.
//          ?back=1 = they have just come from Stripe, so it asks Stripe how that went.
//   POST → off to Stripe Checkout, on the business's own Stripe account.

import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import { longDate, money2 } from '../../src/config/client-invoice';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { payPath, payView, readPayPath, startPayment, type PayView } from '../../src/utils/client-invoice-pay';
import { checkRateLimit, getClientIp } from '../../src/utils/rate-limit';

const LIMIT = { maxAttempts: 30, windowSecs: 600 };

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function page(statusCode: number, heading: string, body: string) {
    return {
        statusCode,
        headers: {
            'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        },
        body: `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(heading)}</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f7f5f0;color:#1f1e1b;padding:1rem;box-sizing:border-box}
main{background:#fff;border-radius:1rem;padding:2rem;width:100%;max-width:420px;box-sizing:border-box;box-shadow:0 4px 24px rgba(0,0,0,.08);overflow-wrap:anywhere}
h1{font-size:1.25rem;margin:0 0 1rem}p{line-height:1.5;margin:.5rem 0}.total{font-size:2rem;font-weight:700;margin:.25rem 0}.soft{color:#5c574b;font-size:.925rem}
button{width:100%;margin-top:1rem;padding:.9rem;border:0;border-radius:.6rem;background:#1f1e1b;color:#fff;font:inherit;font-weight:700;cursor:pointer}button:focus-visible{outline:3px solid #6b8afd;outline-offset:2px}</style></head>
<body><main><h1>${esc(heading)}</h1>${body}</main></body></html>`,
    };
}

const missing = () => page(404, 'This payment link doesn’t work', '<p>Check that you have the whole link from the email or invoice, or ask the business that sent it.</p>');

function show(id: number, { state, invoice: i }: PayView) {
    const from = esc(i.from.businessName);
    const which = `<p class="soft">Invoice ${esc(i.number)} from ${from}</p><p class="total">${money2(i.totals.totalPence)}</p>`;
    if (state === 'paid') return page(200, 'This invoice is paid', `${which}<p>Thank you. There’s nothing more to do.</p>`);
    if (state === 'cancelled') return page(200, 'This invoice was cancelled', `${which}<p>There’s nothing to pay. If you weren’t expecting that, please ask ${from}.</p>`);
    if (state === 'checking') return page(200, 'We’re checking your payment', `${which}<p>Please don’t pay again. Refresh this page in a minute to see it confirmed.</p>`);
    if (state === 'off') return page(200, 'Card payment isn’t available', `${which}<p>Please pay another way: how to pay is on the invoice. Any questions, ask ${from}.</p>`);
    return page(200, `Pay ${i.from.businessName}`, `${which}<p class="soft">Due by ${longDate(i.dueDate)}</p>
<form method="post" action="${payPath(id)}"><button type="submit">Pay by card</button></form>
<p class="soft">You’ll pay securely on Stripe. To pay another way, see the invoice.</p>`);
}

export default withLambda(async (event) => {
    if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    try {
        const id = readPayPath(event.rawUrl ? new URL(event.rawUrl).pathname : event.path || '');
        if (!id) return missing();
        const db = getDb();
        const back = event.httpMethod === 'GET' && !!event.queryStringParameters?.back;
        // Both of these ask Stripe something.
        if (back || event.httpMethod === 'POST') {
            const { allowed } = await checkRateLimit(db, 'invoice-pay', getClientIp(event.headers as Record<string, string | undefined>), LIMIT);
            if (!allowed) return page(429, 'Please wait a moment', '<p>There have been too many tries from your connection. Please try again in ten minutes.</p>');
        }
        if (event.httpMethod === 'GET') {
            const view = await payView(db, id, back);
            return view ? show(id, view) : missing();
        }
        const base = resolveBaseUrl(event.headers as Record<string, string | undefined>);
        if (!base) throw new Error('no base address');
        const r = await startPayment(db, id, base);
        if (!r) return missing();
        return 'url' in r ? { statusCode: 303, headers: { Location: r.url, 'Cache-Control': 'no-store' }, body: '' } : show(id, r);
    } catch (err) {
        console.error('[invoice-pay] failed', err);
        return page(500, 'The payment page couldn’t open', '<p>Nothing has been taken from your card. Please try again in a few minutes, or pay another way: how to pay is on the invoice.</p>');
    }
});
