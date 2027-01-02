// src/lib/invoice-pdf.ts
// A client's invoice or quote as an A4 PDF (client-invoice.ts IssuedInvoice, client-quote.ts IssuedQuote). Real text, drawn with pdf-lib's
// built-in Helvetica, which holds Western European letters only: other accented letters lose the accent, and
// anything it can't show at all is refused rather than printed as a gap in someone's name.

import { ClientWorkError } from '../config/client-work';
import { lineNet, longDate, money2, type IssuedInvoice } from '../config/client-invoice';
import type { IssuedQuote } from '../config/client-quote';
import { pdfLib } from './render-libs';

const A4 = { w: 595.28, h: 841.89 };
const M = 50;
const PLAIN: Record<string, string> = { ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ı: 'i', ħ: 'h', Ħ: 'H', '\u2011': '-', '\u2212': '-', '\u00a0': ' ', '\u202f': ' ' };

/** `fits` says whether the font has a letter. */
export function printable(text: string, fits: (ch: string) => boolean, what = 'invoice'): string {
    return [...text.normalize('NFC').replace(/\t/g, ' ').replace(/[\r\u200b-\u200f\ufe0f\ufeff]/g, '')].map((ch) => {
        if (ch === '\n' || fits(ch)) return ch;
        const plain = PLAIN[ch] ?? ch.normalize('NFD').replace(/\p{M}/gu, '');
        if (plain && [...plain].every(fits)) return plain;
        throw new ClientWorkError(`The ${what} can’t print “${ch}”. Please take it out or write it in Latin letters.`);
    }).join('');
}

export const invoicePdf = (inv: IssuedInvoice, opts: { draft?: boolean } = {}): Promise<Buffer> => draw({
    ...inv, what: 'invoice', dates: [['Invoice date', inv.issuedOn], ['Supply date', inv.suppliedOn], ['Payment due', inv.dueDate]], pay: inv.from.paymentDetails,
}, opts);

/** `url` is its private page, to answer it on. Left off a draft, which has none yet. */
export const quotePdf = (q: IssuedQuote, opts: { draft?: boolean; url?: string } = {}): Promise<Buffer> => draw({
    ...q, what: 'quote', dates: [['Quote date', q.issuedOn], ['Lasts until', q.validUntil]], answerUrl: opts.url,
}, opts);

interface Sheet extends Pick<IssuedInvoice, 'number' | 'lines' | 'totals' | 'note' | 'payUrl'> {
    what: 'invoice' | 'quote'; from: IssuedQuote['from']; to: IssuedQuote['to']; dates: Array<[string, string]>;
    title?: string; terms?: string | null; pay?: string; answerUrl?: string;
}

async function draw(inv: Sheet, opts: { draft?: boolean }): Promise<Buffer> {
    const Word = inv.what === 'quote' ? 'Quote' : 'Invoice';
    const { PDFDocument, PDFString, StandardFonts, rgb } = await pdfLib();
    const doc = await PDFDocument.create();
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const known = new Set(regular.getCharacterSet());
    const clean = (s: string) => printable(s, (ch) => known.has(ch.codePointAt(0)!), inv.what);
    const ink = rgb(0.12, 0.12, 0.11); const soft = rgb(0.36, 0.34, 0.29); const rule = rgb(0.85, 0.83, 0.78);
    doc.setTitle(clean(`${Word} ${inv.number}`)); doc.setAuthor(clean(inv.from.businessName));

    let page = doc.addPage([A4.w, A4.h]);
    let y = A4.h - M;
    const room = (need: number) => { if (y - need < M + 20) { page = doc.addPage([A4.w, A4.h]); y = A4.h - M; return true; } return false; };
    type Opt = { size?: number; strong?: boolean; color?: typeof ink; right?: number };
    const at = (text: string, x: number, yy: number, o: Opt = {}) => {
        const font = o.strong ? bold : regular; const size = o.size ?? 10;
        page.drawText(text, { x: o.right === undefined ? x : o.right - font.widthOfTextAtSize(text, size), y: yy, size, font, color: o.color ?? ink });
    };
    const wrap = (text: string, width: number, size = 10, strong = false): string[] => {
        const font = strong ? bold : regular;
        return clean(text).split('\n').flatMap((para) => {
            const out: string[] = []; let line = '';
            for (const word of para.split(/ +/)) {
                let w = word;
                if (line && font.widthOfTextAtSize(`${line} ${w}`, size) <= width) { line += ` ${w}`; continue; }
                if (line) { out.push(line); line = ''; }
                // A word wider than the column (a long web address) is broken.
                while (font.widthOfTextAtSize(w, size) > width) {
                    let n = w.length - 1;
                    while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), size) > width) n -= 1;
                    out.push(w.slice(0, n)); w = w.slice(n);
                }
                line = w;
            }
            out.push(line);
            return out;
        });
    };
    const para = (text: string, x: number, width: number, o: Opt = {}) => {
        for (const l of wrap(text, width, o.size, o.strong)) { room(14); at(l, x, y, o); y -= (o.size ?? 10) * 1.4; }
    };
    const right = A4.w - M; const half = (right - M) / 2 - 15; const mid = M + half + 30;

    // Who it is from, and the word Invoice or Quote.
    y -= 12;
    at(Word.toUpperCase(), 0, y, { size: 22, strong: true, right });
    if (opts.draft) at('DRAFT, NOT SENT', 0, y - 18, { size: 10, strong: true, color: rgb(0.72, 0.11, 0.11), right });
    para(inv.from.businessName, M, half + 20, { size: 15, strong: true });
    y -= 2;
    const f = inv.from;
    para([f.legalName && f.legalName !== f.businessName ? f.legalName : '', f.address, f.email, f.phone, f.companyNumber ? `Company number ${f.companyNumber}` : '', f.vatNumber ? `VAT number ${f.vatNumber}` : ''].filter(Boolean).join('\n'), M, half, { color: soft });
    y -= 16;

    // Who it is to, beside the number and dates.
    const top = y;
    at(inv.what === 'quote' ? 'Quote for' : 'Bill to', M, y, { size: 9, strong: true, color: soft }); y -= 14;
    para(inv.to.name, M, half, { strong: true });
    para([inv.to.contactName && inv.to.contactName !== inv.to.name ? inv.to.contactName : '', inv.to.address].filter(Boolean).join('\n'), M, half);
    const left = y; y = top;
    for (const [k, v] of [[`${Word} number`, inv.number], ...inv.dates.map(([name, d]) => [name, longDate(d)])]) {
        at(k, mid, y, { color: soft });
        for (const l of wrap(v, half - 90, 10, true)) { at(l, 0, y, { strong: true, right }); y -= 14; }
        y -= 2;
    }
    y = Math.min(left, y) - 18;

    if (inv.title) { para(inv.title, M, right - M, { size: 13, strong: true }); y -= 10; }

    // The lines.
    const vat = !!f.vatNumber;
    const col = vat ? { qty: 335, unit: 410, vat: 460, amount: right } : { qty: 385, unit: 465, vat: 0, amount: right };
    const heads = () => {
        const o = { size: 9, strong: true, color: soft };
        at('Description', M, y, o); at('Quantity', 0, y, { ...o, right: col.qty }); at(vat ? 'Price ex VAT' : 'Price', 0, y, { ...o, right: col.unit });
        if (vat) at('VAT', 0, y, { ...o, right: col.vat });
        at('Amount', 0, y, { ...o, right: col.amount });
        y -= 8; page.drawLine({ start: { x: M, y }, end: { x: right, y }, thickness: 1, color: rule }); y -= 15;
    };
    heads();
    for (const l of inv.lines) {
        const words = wrap(l.description, col.qty - 55 - M);
        if (room(Math.min(words.length, 4) * 14 + 8)) heads();
        at(String(l.quantity), 0, y, { right: col.qty }); at(money2(l.unitPence), 0, y, { right: col.unit });
        if (vat) at(l.vat === null ? 'Exempt' : `${l.vat}%`, 0, y, { right: col.vat });
        at(money2(lineNet(l)), 0, y, { right: col.amount });
        for (const w of words) { if (room(14)) heads(); at(w, M, y); y -= 14; }
        y += 6; page.drawLine({ start: { x: M, y }, end: { x: right, y }, thickness: 0.5, color: rule }); y -= 15;
    }

    // Totals, kept together.
    const t = inv.totals;
    room(40 + t.byRate.length * 16);
    const sum = (k: string, v: string, strong = false) => { at(k, mid, y, { strong, size: strong ? 12 : 10 }); at(v, 0, y, { strong, size: strong ? 12 : 10, right }); y -= 16; };
    if (vat) {
        sum('Total excluding VAT', money2(t.netPence));
        for (const r of t.byRate) sum(r.rate === null ? `Exempt from VAT, on ${money2(r.netPence)}` : `VAT at ${r.rate}% on ${money2(r.netPence)}`, money2(r.vatPence));
        if (t.byRate.length > 1) sum('Total VAT', money2(t.vatPence));
    }
    y -= 4; sum(inv.what === 'quote' ? 'Total' : 'Total to pay', money2(t.totalPence), true); y -= 14;

    const link = (url: string) => {
        for (const l of wrap(url, right - M)) {
            room(14); at(l, M, y, { color: rgb(0.1, 0.3, 0.7) });
            page.node.addAnnot(doc.context.register(doc.context.obj({
                Type: 'Annot', Subtype: 'Link', Rect: [M, y - 3, M + regular.widthOfTextAtSize(l, 10), y + 10], Border: [0, 0, 0],
                A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
            })));
            y -= 14;
        }
    };
    if (inv.pay) {
        room(Math.min(wrap(inv.pay, right - M).length, 10) * 14 + 20);
        at('How to pay', M, y, { strong: true }); y -= 15;
        para(inv.pay, M, right - M);
        para(`Please use ${inv.number} as the payment reference.`, M, right - M);
    }
    if (inv.payUrl) { y -= 6; room(40); para('Or pay by card at:', M, right - M); link(inv.payUrl); }
    if (inv.answerUrl) { room(40); para('Accept this quote or ask for a change at:', M, right - M); link(inv.answerUrl); }
    if (inv.note) { y -= 12; para(inv.note, M, right - M, { color: soft }); }
    if (inv.terms) { y -= 12; room(40); at('Terms', M, y, { strong: true }); y -= 15; para(inv.terms, M, right - M, { color: soft }); }

    const pages = doc.getPages();
    if (pages.length > 1) pages.forEach((p, i) => p.drawText(`Page ${i + 1} of ${pages.length}`, { x: M, y: 28, size: 8, font: regular, color: soft }));
    return Buffer.from(await doc.save());
}
