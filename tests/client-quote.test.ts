// tests/client-quote.test.ts
// Quotes from the Clients page (src/config/client-quote.ts): what one must say, what may be answered, when to chase, and
// the PDF. Saving, sending and accepting one are in tests/client-work-db.test.ts.
// Run:  npx tsx tests/client-quote.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { readInvoiceSettings } from '../src/config/client-invoice';
import { buildIssuedQuote, isExpired, quoteFigures, quotesToChase, QUOTE_DEFAULTS, quoteWords, readQuote, readQuoteAnswer, readQuoteSettings, type QuoteRow } from '../src/config/client-quote';
import { quotePdf } from '../src/lib/invoice-pdf';
import { quotePath } from '../src/utils/client-quote';

async function check(name: string, fn: () => void | Promise<void>) {
    try { await fn(); console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const settings = (over = {}) => readInvoiceSettings({ businessName: 'Sample Studio', address: '1 Test Street', paymentDetails: 'Secret bank 12-34-56', ...over });
const body = { toName: 'Fern & Co', title: 'New website', lines: [{ description: 'Design', quantity: '2', price: '500', vat: '20' }] };
const row = (o: Partial<QuoteRow>): QuoteRow => ({ id: 1, clientId: 1, projectId: null, toName: null, toContact: null, toEmail: null, toAddress: null, title: 'x', reference: 'QU-1', amountPence: 10_000, lines: [], note: null, validUntil: '2027-01-31', status: 'sent', issued: true, issuedOn: '2027-01-01', emailedAt: null, emailedTo: null, remindedAt: null, reminders: 0, answer: null, invoiceId: null, chaseOn: '2027-01-08', ...o });

async function main() {
    console.log('Clients page — quotes');
    await check('a quote needs someone, a title and priced lines; a client’s own details win over typed ones', () => {
        assert.strictEqual(readQuote(body, true).amountPence, 120_000);
        assert.strictEqual(readQuote(body, false).amountPence, 100_000);
        assert.deepStrictEqual([readQuote({ ...body, clientId: 4 }, false).toName, readQuote({ ...body, projectId: 9 }, false).projectId], [null, null]);
        for (const [b, why] of [[{ toName: '' }, /Choose a client/], [{ title: ' ' }, /what the quote is for/], [{ lines: undefined }, /Add what/], [{ toEmail: 'x@' }, /email address/]] as const) assert.throws(() => readQuote({ ...body, ...b }, false), why);
    });
    await check('as sent: the usual days, the terms, and never the bank details', async () => {
        const v = readQuote(body, true);
        const d = { ...v, to: { name: 'Fern & Co', contactName: 'Ana Reed', address: null } };
        const q = buildIssuedQuote(d, settings({ vatNumber: 'GB123456789' }), { ...QUOTE_DEFAULTS, validDays: 14, terms: 'Half up front.' }, 'QU-004', '2027-01-01');
        assert.deepStrictEqual([q.validUntil, q.totals.netPence, q.totals.totalPence, q.terms], ['2027-01-15', 100_000, 120_000, 'Half up front.']);
        assert.ok(!JSON.stringify(q).includes('12-34-56'));
        assert.match(quoteWords(q, 'https://x.test/q').message, /^Hi Ana,[\s\S]*£1,200\.00 including VAT[\s\S]*https:\/\/x\.test\/q/);
        assert.ok((await quotePdf(q, { url: 'https://x.test/q' })).length > 500);
        assert.throws(() => buildIssuedQuote(d, null, QUOTE_DEFAULTS, 'QU-1', '2027-01-01'), /business details/);
        assert.throws(() => buildIssuedQuote({ ...d, validUntil: '2026-12-31' }, settings(), QUOTE_DEFAULTS, 'QU-1', '2027-01-01'), /has passed/);
    });
    await check('answers need a name, and a change needs words', () => {
        assert.deepStrictEqual(readQuoteAnswer({ answer: 'accepted', by: ' Ana  Reed ' }), { answer: 'accepted', by: 'Ana Reed', note: null });
        for (const b of [{ answer: 'paid', by: 'A' }, { answer: 'accepted' }, { answer: 'changes', by: 'A', note: ' ' }]) assert.throws(() => readQuoteAnswer(b));
    });
    await check('chased once the days are up, never when answered or run out', () => {
        const rows = [row({}), row({ id: 2, status: 'accepted' }), row({ id: 3, validUntil: '2027-01-05' }), row({ id: 4, chaseOn: '2027-01-11' })];
        assert.deepStrictEqual(quotesToChase(rows, '2027-01-10').map((q) => q.id), [1]);
        assert.ok(isExpired(rows[0], '2027-02-01') && !isExpired(rows[0], '2027-01-31') && !isExpired(rows[1], '2027-02-01'));
        assert.match(quoteFigures(rows, '2027-01-10'), /^2 worth £200\.00 waiting for an answer, 1 worth £100\.00 accepted, .*1 worth £100\.00 ran out/);
    });
    await check('settings: off until turned on, and sensible numbers only', () => {
        assert.deepStrictEqual(readQuoteSettings({}), QUOTE_DEFAULTS);
        for (const b of [{ validDays: 0 }, { chaseDays: '2.5' }, { nextNumber: 'x' }]) assert.throws(() => readQuoteSettings(b));
    });
    await check('the private page: signed links, its own address, and opening it changes nothing', () => {
        process.env.JWT_SECRET ||= 'test-secret';
        assert.match(quotePath(5, 'a'), /^\/quote\/5-[0-9a-f]{32}$/);
        assert.notStrictEqual(quotePath(5, 'a'), quotePath(5, 'b'));
        const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
        assert.match(read('netlify.toml'), /from = "\/quote\/\*"\s+to = "\/\.netlify\/functions\/client-quote"/);
        const js = read('netlify/functions/client-quote.ts');
        assert.ok(js.indexOf('answerQuote(db') > js.indexOf("event.httpMethod === 'GET'"));
    });
}
main();
