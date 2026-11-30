// tests/mentor-key-fields.test.ts — FR#68 (owner 2026-11-30): the Business Mentor periodically checks the key
// data fields every assistant writes from — 1) filled in, 2) still relevant — and tells the user in chat with
// a Take Me There button, or a suggested value (the setup_field_proposal card).

import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

(async () => {
    console.log('mentor-key-fields');
    const path = join(root, 'src/utils/mentor-key-fields.ts');
    await check('the module exists', () => assert.ok(existsSync(path)));
    if (!existsSync(path)) { console.log(`\n${passed} passed`); process.exitCode = 1; return; }
    const m: any = await import('../src/utils/mentor-key-fields');
    const { setupFieldDef } = await import('../src/utils/setup-field');
    const { TAKE_ME_THERE_PLACES } = await import('../src/config/take-me-there');
    const review: any = await import('../src/utils/mentor-review');

    await check('every key field is one the Mentor can suggest a value for (setup_field_proposal)', () => {
        for (const [role, spec] of Object.entries(m.KEY_SETUP_FIELDS) as Array<[string, { place: string; keys: string[] }]>) {
            assert.ok(TAKE_ME_THERE_PLACES[spec.place], `${role}: ${spec.place} is not a Take Me There place`);
            for (const k of spec.keys) assert.ok(setupFieldDef(role, k), `${role}.${k} is not changeable by the card`);
        }
        for (const p of m.KEY_DETAIL_PLACES) assert.ok(TAKE_ME_THERE_PLACES[p], `${p} is not a Take Me There place`);
    });

    const full = {
        business: { description: 'Dog grooming in Leeds', industry: 'Pets', website: 'https://example.test', targetAudience: 'Dog owners in Leeds' },
        productCount: 2,
        team: [
            { id: 2, name: 'Sam', role: 'Social Media Assistant', state: 'active', roleKey: 'social_media_manager',
                setup: { content_pillars: ['Grooming tips'], core_message: 'Happy dogs', target_audience: 'Dog owners', tone_of_voice: 'Warm' } },
            { id: 3, name: 'Bea', role: 'Blog Writer', state: 'active', roleKey: 'blog_writer', setup: { blogTopics: 'Coat care, Puppies' } },
        ],
    };

    await check('nothing is raised when every key field is filled in', () => {
        assert.deepStrictEqual(m.keyFieldGaps(full), []);
    });

    await check('blank key fields are found — Business Information and active assistants\' set-up answers', () => {
        const d = structuredClone(full);
        d.business.description = '';
        d.business.targetAudience = '  ';
        d.productCount = 0;
        d.team[0].setup.content_pillars = [];
        d.team[0].setup.core_message = '';
        delete (d.team[1].setup as any).blogTopics;
        const gaps = m.keyFieldGaps(d);
        const sig = gaps.map((g: any) => `${g.assistantId ?? 'biz'}:${g.key}`);
        assert.deepStrictEqual(sig, ['biz:description', 'biz:products', '2:content_pillars', '2:core_message', '3:blogTopics', 'biz:targetAudience']);
        assert.match(gaps[2].text, /Sam's "Content pillars" is blank/);
        assert.strictEqual(gaps[2].place, 'assistant_what_i_post_about');
        assert.strictEqual(gaps[4].place, 'assistant_how_i_work');
    });

    await check('paused, archived and unread fields are not raised', () => {
        const d = structuredClone(full);
        d.team[0].state = 'paused_by_user';
        d.team[0].setup = {} as any;
        delete (d.business as any).targetAudience;   // not read (older fixtures) ≠ empty
        assert.deepStrictEqual(m.keyFieldGaps(d), []);
    });

    await check('one Take Me There button per page: blank fields on the same card are named together', () => {
        const d = structuredClone(full);
        d.team[0].setup.content_pillars = [];
        d.team[0].setup.core_message = '';
        const cards = m.keyDetailCards([], m.keyFieldGaps(d), d.team);
        assert.strictEqual(cards.length, 1);
        assert.strictEqual(cards[0].card.type, 'mentor_take_me_there');
        assert.strictEqual(cards[0].card.assistantId, 2);
        assert.strictEqual(cards[0].card.assistantTab, 'strategy');
        assert.match(cards[0].card.summary, /"Content pillars" and "Core message" are blank/);
        assert.match(cards[0].card.label, /^Sam's/);
    });

    await check('at most three buttons a review', () => {
        const d = structuredClone(full);
        d.business.description = ''; d.productCount = 0; d.team[0].setup = {} as any; d.team[1].setup = {} as any;
        assert.strictEqual(m.keyDetailCards([], m.keyFieldGaps(d), d.team).length, m.MAX_KEY_DETAIL_CARDS);
    });

    await check('the model\'s relevance items come first, checked against the closed list and the team', () => {
        const items = [
            { place: 'assistant_rules', assistantId: 3, key: 'rules', summary: 'A rule still names last year\'s summer offer.' },
            { place: 'billing', summary: 'not a key-detail place' },
            { place: 'assistant_rules', assistantId: 99, summary: 'not on this team' },
            { place: 'assistant_what_i_post_about', assistantId: 2, key: 'content_pillars', summary: '' },
        ];
        const d = structuredClone(full); d.productCount = 0;
        const cards = m.keyDetailCards(items, m.keyFieldGaps(d), d.team);
        assert.deepStrictEqual(cards.map((c: any) => `${c.assistantId}:${c.place}`), ['3:assistant_rules', 'null:products']);
        assert.strictEqual(cards[0].card.assistantTab, 'rules');
    });

    await check('a field that already has a suggested value gets no second button', () => {
        const d = structuredClone(full); d.team[0].setup.content_pillars = [];
        assert.deepStrictEqual(m.keyDetailCards([], m.keyFieldGaps(d), d.team, ['2:content_pillars']), []);
        const items = [{ place: 'assistant_what_i_post_about', assistantId: 2, key: 'content_pillars', summary: 'Pillars leave out the new puppy classes.' }];
        assert.deepStrictEqual(m.keyDetailCards(items, [], d.team, ['2:content_pillars']), []);
    });

    await check('the paid review is shown the key fields, the Rules and how to answer', () => {
        const rules = { byAssistant: new Map([[2, ['Never mention the summer sale']]]), workspace: ['Always British spelling'] };
        const text = m.renderKeyFieldsForMentor(full, rules).join('\n');
        assert.match(text, /KEY DETAILS CHECK/);
        assert.match(text, /Sam \(assistantId 2\): content_pillars, core_message, target_audience, tone_of_voice/);
        assert.match(text, /"Never mention the summer sale"/);
        assert.match(text, /Every assistant: "Always British spelling"/);
        assert.match(text, /Bea \(assistantId 3\): none of its own/);
        assert.match(text, /setup_field_proposal/);
        assert.match(text, /"keyDetails"/);
        assert.match(text, /Different wording is not a reason/);
    });

    await check('a thin week still names blank key fields (code, free)', () => {
        const d: any = { ...structuredClone(full), goals: [], products: [], offerKinds: ['services'], introOfferAnswered: true, plan: { status: 'active', freeSlots: 1 } };
        d.team[0].setup.content_pillars = [];
        const r = review.notEnoughDataReview({ data: d, figures: [], commitments: [], customers: null, content: null, blogPillars: null });
        const sec = r.sections.find((s: any) => s.title === 'Key details');
        assert.ok(sec, 'no Key details section');
        assert.match(sec.text, /Content pillars/);
    });

    await check('the review message points at the buttons', () => {
        assert.match(review.reviewMessage('Hi.', [], 0, 2), /2 buttons take you to key details/);
        assert.doesNotMatch(review.reviewMessage('Hi.', [], 0), /key detail/);
    });

    await check('the weekly review wires it in: prompt, model answer, buttons in each recipient\'s chat', () => {
        const src = read('src/utils/mentor-review.ts');
        assert.match(src, /renderKeyFieldsForMentor\(inputs\.data, inputs\.keyRules/);
        assert.match(src, /modelKeyDetails = parsed\.keyDetails/);
        // Built from the suggestions actually SAVED, after the save loop (review of #968).
        assert.match(src, /recorded\.filter\(\(r\) => r\.card\.type === 'setup_field_proposal'\)[\s\S]{0,200}keyDetailCards\(modelKeyDetails, keyGapList/);
        assert.match(src, /for \(const \[i, k\] of keyCards\.entries\(\)\)[\s\S]{0,300}uiElementJson: k\.card/);
        assert.match(src, /loadKeyFieldRules\(db, orgId, data\.team\)/);
        assert.match(read('src/utils/mentor-key-fields.ts'), /\.orderBy\(desc\(sql`coalesce/, 'rules newest first');
    });

    console.log(`\n${passed} passed`);
})();
