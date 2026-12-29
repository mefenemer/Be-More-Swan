// tests/repro-issue-138.test.ts
// Fix pipeline #138 (prod 2026-12-29, Brand Designer): "Can't get the printed handout I'm asking for". A handout with
// nine questions under three headings: a flyer held three points of 110 characters, so they went into one text box by a
// design edit, which cut the text at 600 characters. The last heading was saved with none of its questions, the reply
// said they were all there, and the chat was only shown each layer's first 60 characters, so it could not tell.
// Run: npx tsx tests/repro-issue-138.test.ts      (FLYER_SAMPLES_DIR=/some/dir writes the pages, to look at)
import assert from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import * as vocab from '../src/config/flyer-vocab';
import { DEFAULT_BRAND_KIT } from '../src/utils/brand-kit';
import { mergeFlyerWords } from '../src/utils/chat-brief-edit';
import { designEditFromUiElement, designForChat, normaliseDesign, type Design, type DesignPhotoRef } from '../src/utils/design-doc';
import { flyerPageStyle, renderFlyer } from '../src/lib/flyer';
import { flyerDesign, renderDesignPreview } from '../src/lib/design-render';

let passed = 0, total = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    total++;
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.log(`  ✗ ${name}\n    ${(e as Error).message}`); process.exitCode = 1; }
}

const SECTIONS = [
    { heading: 'About your mornings', questions: ['What decides when I get up at the moment: the alarm, the dog, or the people I live with?', 'Which parts of the morning do I want to keep on purpose, and which could I happily let go?', 'What would a good ordinary Tuesday look like, hour by hour?'] },
    { heading: 'About your energy', questions: ['What have I been meaning to look at "when things calm down"?', 'What helps me feel well that I rarely make any time for?', 'Who helps me look after myself, and what do I keep forgetting to ask them? (Take those questions with you next time you see them.)'] },
    { heading: 'About you', questions: ['If nobody needed anything from me for a day, what would I reach for first?', 'Which parts of how I work do I want to carry forward, like my curiosity or my care for others?', 'What gets to be different now?'] },
];
const RAW = {
    headline: 'Questions to start planning your week',
    intro: 'You do not need to book anything to begin. Find a notebook and something warm to drink, and give yourself twenty quiet minutes this week. A slow evening is often easier to find than you expect. Here are the questions to sit with.',
    sections: SECTIONS,
    closing: 'If some of your answers are "I do not know yet", that is fine. It is an honest place to start.',
    contact: { website: 'northwind.example', email: 'hello@northwind.example' }, qr: { url: 'northwind.example', label: null },
};
const ALL = SECTIONS.flatMap((s) => s.questions);
const kit = { ...DEFAULT_BRAND_KIT, primaryColor: '#1f5a3d', wordmark: 'NORTHWIND STUDIO' };
const bytes = Buffer.from(new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="#8bb58f"/><circle cx="800" cy="600" r="300" fill="#6a4c93"/></svg>').render().asPng());
const photo = { bytes, mimeType: 'image/png', width: 1600, height: 1200 };
const ref: DesignPhotoRef = { storageKey: 'k', externalUrl: null, mimeType: 'image/png', width: 1600, height: 1200 };
const words = (raw: unknown) => { const n = vocab.normaliseFlyerContent(raw); if (!n.ok) throw new Error(n.error); return n.content; };
const textOf = (d: Design) => d.layers.filter((l) => l.kind === 'text').map((l) => (l as { text: string }).text);
const samples = process.env.FLYER_SAMPLES_DIR || null;

(async () => {
    await check('a long text on a design keeps its end, and one past the limit is refused, never cut', () => {
        const long = SECTIONS.map((s) => [s.heading, ...s.questions].join('\n')).join('\n\n');
        assert.ok(long.length > 600);
        const edit = (text: string) => designEditFromUiElement({ type: 'design_edit', briefId: 8, optionId: 46, changes: [{ layer: 'points', text }] });
        assert.strictEqual(edit(long)?.changes[0].text, long);
        assert.strictEqual(edit('x'.repeat(5000)), null);
    });

    await check('the chat can see how a long text ends', () => {
        const d: Design = { v: 1, kind: 'flyer', pageW: 148, pageH: 210, paperSize: 'A5', pageColor: '#ffffff', photo: null, layers: [{ id: 'points', kind: 'text', role: 'points', text: ALL.join('\n'), x: 0, y: 0, w: 1, fontFamily: null, fontSizePct: 0.02, bold: false, align: 'left', color: '#000000', boxFill: null, boxOpacity: 1 }] };
        assert.ok(designForChat(d).includes('What gets to be different now?'));
    });

    await check('a flyer keeps every question under its heading, word for word', () => {
        const c = words(RAW);
        assert.deepStrictEqual(c.sections, SECTIONS);
        assert.strictEqual(c.intro, RAW.intro);
        assert.strictEqual(c.closing, RAW.closing);
        assert.strictEqual(vocab.flyerWordsCut(RAW), null);
        // An ordinary flyer is stored as it was.
        assert.ok(!('sections' in words({ headline: 'Open day' })) && !('writingSpace' in words({ headline: 'Open day' })));
    });

    await check('what cannot be kept is said', () => {
        assert.match(vocab.flyerWordsCut({ headline: 'H', points: ['a', 'b', 'c', 'd'] }) ?? '', /the points \(3 at most/);
        assert.match(vocab.flyerWordsCut({ headline: 'H', sections: [{ heading: 'A', questions: Array(14).fill('Why?') }] }) ?? '', /12 questions at most/);
        assert.match(vocab.flyerWordsCut({ headline: 'H', sections: [...SECTIONS, { heading: 'Empty', questions: [] }] }) ?? '', /a heading with no questions/);
    });

    await check('the Edit brief form keeps questions typed without a dash, and refuses to save words it would drop', () => {
        const js = readFileSync(new URL('../src/components/assistant-briefs.js', import.meta.url), 'utf8');
        const src = js.slice(js.indexOf('function sectionsToText('), js.indexOf('function flyerFormHtml('));
        const { sectionsFromText, sectionsToText } = new Function(`${src}; return { sectionsFromText, sectionsToText };`)();
        assert.deepStrictEqual(sectionsFromText(sectionsToText(SECTIONS)), SECTIONS);
        assert.deepStrictEqual(sectionsFromText('About you\nWhat now?\nWhat next?'), [{ heading: 'About you', questions: ['What now?', 'What next?'] }]);
        assert.deepStrictEqual(sectionsFromText('What now?\n\nWhat next?'), [{ heading: '', questions: ['What now?', 'What next?'] }]);
        assert.deepStrictEqual(sectionsFromText('What matters?\n- One thing'), [{ heading: 'What matters?', questions: ['One thing'] }]);
        assert.strictEqual(vocab.flyerWordsRefusal({ headline: 'H', sections: SECTIONS }), null);
        assert.match(vocab.flyerWordsRefusal({ headline: 'H', sections: sectionsFromText('Tell me about your day\nTell me about your week') }) ?? '', /^Not saved yet.*heading with no questions/);
        const api = readFileSync(new URL('../netlify/functions/brand-briefs.ts', import.meta.url), 'utf8');
        assert.strictEqual(api.split('flyerWordsRefusal(body.flyerContent)').length - 1, 2, 'create and edit both check');
    });

    await check('a change to one part keeps the questions, and the questions can be replaced', () => {
        const saved = words(RAW);
        assert.deepStrictEqual(mergeFlyerWords(saved, { headline: 'A quieter title' })?.sections, SECTIONS);
        assert.strictEqual(mergeFlyerWords(saved, { sections: [{ heading: 'One', questions: ['Why?'] }] })?.sections?.length, 1);
        assert.strictEqual(mergeFlyerWords(saved, { writingSpace: false })?.writingSpace, false);
    });

    await check('A4 draws every page of the handout, with a photo and lines to write on', async () => {
        const content = words(RAW);
        for (const layout of ['photo_top', 'photo_framed', 'type_only'] as const) {
            const style = flyerPageStyle(layout, '#1f5a3d', kit);
            const r = await renderFlyer({ content, kit, paperSize: 'A4', layout, photo: layout === 'type_only' ? null : photo, orgName: 'N', style });
            assert.ok(r.writingLines >= 1, `${layout}: ${r.writingLines} lines`);
            const d = await flyerDesign({ content, kit, paperSize: 'A4', layout, photo: layout === 'type_only' ? null : ref, orgName: 'N', style });
            for (const q of ALL) assert.ok(textOf(d).includes(q), q);
            assert.ok(!!d.photo === (layout !== 'type_only'));
            // Nothing runs off the page, each question's lines move with it, and saving it in the editor loses nothing.
            for (const l of d.layers) if (l.id !== 'circle1' && l.id !== 'circle2') assert.ok(l.y <= 1 && (l.kind === 'text' || l.y + l.h <= 1), l.id);
            const lines = d.layers.filter((l) => /-line\d+$/.test(l.id));
            assert.strictEqual(lines.length % ALL.length, 0);
            assert.ok(lines.length >= ALL.length && lines.every((l) => l.group === `${l.id.split('-')[0]}-group`));
            assert.strictEqual(new Set(d.layers.map((l) => l.id)).size, d.layers.length, 'every layer has its own name');
            assert.strictEqual(normaliseDesign(d, d).layers.length, d.layers.length);
            // The last question's lines end above the closing words.
            const closing = d.layers.find((l) => l.id === 'closing')!;
            assert.ok(lines.every((l) => l.y < closing.y));
            if (samples) {
                writeFileSync(join(samples, `a4-${layout}.png`), r.png);
                writeFileSync(join(samples, `a4-${layout}-editor.png`), (await renderDesignPreview(d, layout === 'type_only' ? null : photo)).png);
            }
        }
    });

    await check('an introduction and closing with no questions are printed, and carried by the chat card', async () => {
        const content = words({ headline: 'Welcome', intro: 'Thank you for coming today.', closing: 'See you next week.' });
        const d = await flyerDesign({ content, kit, paperSize: 'A5', layout: 'type_only', photo: null, orgName: 'N', style: flyerPageStyle('type_only', '#1f5a3d', kit) });
        for (const t of [content.intro!, content.closing!]) assert.ok(textOf(d).includes(t), t);
        const card = readFileSync(new URL('../src/components/disruptive-ui-registry.js', import.meta.url), 'utf8');
        assert.ok(card.includes('...(clean(fc.intro, 5000) ? { intro:') && card.includes('...(clean(fc.closing, 5000) ? { closing:'));
    });

    await check('A5 either draws every word or says what is too long', async () => {
        const content = words(RAW);
        const style = flyerPageStyle('type_only', '#1f5a3d', kit);
        const r = await renderFlyer({ content, kit, paperSize: 'A5', layout: 'type_only', photo: null, orgName: 'N', style });
        if (samples) writeFileSync(join(samples, 'a5-type_only.png'), r.png);
        await assert.rejects(renderFlyer({ content, kit, paperSize: 'A6', layout: 'type_only', photo: null, orgName: 'N', style }), /too long to fit on A6/);
    });

    console.log(`\n${passed}/${total} passed`);
})();
