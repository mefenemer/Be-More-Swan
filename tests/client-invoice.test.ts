// tests/client-invoice.test.ts
// Invoices from the Clients page (src/config/client-invoice.ts, src/lib/invoice-pdf.ts): the sums, what an
// invoice must show before it can go out, its number, the emails' words, and the PDF.
// Run:  npx tsx tests/client-invoice.test.ts

import assert from 'node:assert';
import { buildIssued, emailHtml, invoiceWords, isEmail, nextReference, readInvoiceSettings, readLines, reminderWords, totalsOf, type Draft } from '../src/config/client-invoice';
import { invoicePdf, printable } from '../src/lib/invoice-pdf';

async function check(name: string, fn: () => void | Promise<void>) {
    try { await fn(); console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const settings = (over = {}) => readInvoiceSettings({ businessName: 'Sample Studio', address: '1 Test Street\nLeeds\nLS1 1AA', paymentDetails: 'Bank transfer\nSort code 00-00-00\nAccount 00000000', ...over });
const draft = (over: Partial<Draft> = {}): Draft => ({ lines: readLines([{ description: 'Menu design', quantity: '7.5', price: '49.99' }], false), dueDate: null, suppliedOn: null, note: null, client: { name: 'Harbour Bakery', contactName: 'Ana Reed', address: '2 Quay Road, Hull' }, ...over });
const pages = async (pdf: Buffer) => (await (await import('pdf-lib')).PDFDocument.load(pdf)).getPageCount();

async function main() {
    console.log('Clients page — invoices');
    await check('quantities and prices multiply to the penny, with VAT worked out per rate', () => {
        assert.strictEqual(totalsOf(draft().lines!).totalPence, 37_493); // 7.5 × £49.99 = £374.925
        const t = totalsOf(readLines([{ description: 'a', price: '0.33', vat: '20' }, { description: 'b', price: '0.33', vat: '20' }, { description: 'c', price: '10', vat: '5' }, { description: 'd', price: '1', vat: 'exempt' }], true)!);
        assert.deepStrictEqual([t.netPence, t.vatPence, t.totalPence], [1166, 63, 1229]); // 20% of 66p = 13p, not 7p twice
        assert.deepStrictEqual(t.byRate.map((r) => r.rate), [20, 5, null]);
    });
    await check('lines: blank ones are dropped, wrong ones refused, and VAT is kept only when registered', () => {
        assert.strictEqual(readLines([{ description: 'a', price: '1' }, { description: ' ', price: '' }], false)!.length, 1);
        assert.ok(!('vat' in readLines([{ description: 'a', price: '1', vat: '20' }], false)![0]));
        for (const bad of [[], [{ description: '', price: '5' }], [{ description: 'a', price: '' }], [{ description: 'a', price: '1', quantity: '-1' }], [{ description: 'a', price: '0' }], 'x']) assert.throws(() => readLines(bad, false));
        assert.throws(() => readLines([{ description: 'a', price: '1', vat: '17' }], true), /VAT rate/);
        assert.strictEqual(readLines(undefined, false), null);
    });
    await check('numbers carry on from the next one and skip any already used', () => {
        assert.deepStrictEqual(nextReference('INV-', 7, new Set(['inv-007', 'inv-008'])), { reference: 'INV-009', next: 10 });
        assert.strictEqual(nextReference('', 1204, new Set()).reference, '1204');
    });
    await check('it can’t go out without what an invoice must show', () => {
        const s = settings();
        assert.throws(() => buildIssued(draft(), null, 'INV-001', '2027-01-01'), /invoice details/);
        assert.throws(() => buildIssued(draft({ lines: null }), s, 'INV-001', '2027-01-01'), /what it’s for/);
        assert.throws(() => buildIssued(draft({ client: { name: 'Harbour Bakery', contactName: null, address: null } }), s, 'INV-001', '2027-01-01'), /Harbour Bakery’s address/);
        assert.throws(() => buildIssued(draft({ dueDate: '2026-12-31' }), s, 'INV-001', '2027-01-01'), /has passed/);
        // Registered since the draft was written: the VAT must be looked at, never assumed.
        assert.throws(() => buildIssued(draft(), settings({ vatNumber: 'gb123' }), 'INV-001', '2027-01-01'), /VAT on each line/);
        for (const gone of ['businessName', 'address', 'paymentDetails']) assert.throws(() => settings({ [gone]: ' ' }));
    });
    await check('dates default to today and the usual terms, and VAT goes when no longer registered', () => {
        const i = buildIssued(draft(), settings({ termsDays: '14' }), 'INV-001', '2027-01-01');
        assert.deepStrictEqual([i.issuedOn, i.suppliedOn, i.dueDate], ['2027-01-01', '2027-01-01', '2027-01-15']);
        const was = buildIssued(draft({ lines: readLines([{ description: 'a', price: '100', vat: '20' }], true) }), settings(), 'INV-001', '2027-01-01');
        assert.strictEqual(was.totals.totalPence, 10_000);
        assert.ok(!JSON.stringify(i.from).includes('numberPrefix'));
    });
    await check('the emails say the number, amount and date, and the owner’s words can’t become HTML', () => {
        const i = buildIssued(draft(), settings(), 'INV-001', '2027-01-01');
        assert.match(invoiceWords(i).message, /^Hi Ana,[\s\S]*INV-001 for £374\.93, due by 31 January 2027/);
        const r = (dueDate: string | null, number: string | null = null) => reminderWords({ number, amountPence: 90_000, dueDate, contactName: null, business: 'Sample Studio', attached: false }, '2027-01-01').message;
        assert.match(r('2026-12-20'), /^Hi,[\s\S]*our invoice for £900\.00 was due on 20 December 2026 and is still unpaid\./);
        assert.match(r('2027-01-09', 'A1'), /invoice A1 for £900\.00 is due on 9 January 2027\./);
        assert.ok(!/attached/.test(r(null)));
        assert.match(emailHtml('<b>x</b>\ny\n\nz'), /<p>&lt;b&gt;x&lt;\/b&gt;<br>y<\/p><p>z<\/p>/);
        assert.ok(isEmail('a@b.co') && !isEmail('a@b.co,c@d.co') && !isEmail('A <a@b.co>'));
    });
    await check('the PDF is real, runs to more pages when it must, and refuses letters it can’t print', async () => {
        const i = buildIssued(draft(), settings(), 'INV-001', '2027-01-01');
        const one = await invoicePdf(i, { draft: true });
        assert.ok(one.subarray(0, 5).toString() === '%PDF-' && await pages(one) === 1);
        const many = buildIssued(draft({ lines: readLines(Array.from({ length: 50 }, (_, n) => ({ description: `Line ${n} ${'long words '.repeat(12)}`, price: '10', vat: '20' })), true), note: 'x'.repeat(1000) }), settings({ vatNumber: 'GB123' }), 'INV-002', '2027-01-01');
        assert.ok(await pages(await invoicePdf(many)) > 2);
        await assert.rejects(invoicePdf({ ...i, to: { ...i.to, name: '山田' } }), /can’t print “山”/);
        const latin = (ch: string) => ch.codePointAt(0)! < 256;
        assert.strictEqual(printable('Łukasz Świątek, Zoë', latin), 'Lukasz Swiatek, Zoë');
    });
}
main();
