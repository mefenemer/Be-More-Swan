// tests/homepage-faq-2026-11-03.test.ts
// The home page "Questions owners ask us" section (Mystery Shopper suggestion, 2026-11-03) and the
// FAQPage JSON-LD the build makes from it (homeFaqJsonLd in scripts/seo/ai-readability.mjs).
// What could drift without anything failing:
//
//   · a connector named as working that connections.html marks Coming soon (the suggestion's own
//     draft said HubSpot, Salesforce and Xero worked today)
//   · a typed price or task allowance — both live in master data
//   · structured data that says more than the page shows: a price sentence the bake left hidden
//     must not reach the JSON-LD
//
// Run:  npx tsx tests/homepage-faq-2026-11-03.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bakePlanPriceSlots, homeFaqJsonLd } from '../scripts/seo/ai-readability.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string) => readFileSync(join(root, f), 'utf8');
const code = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '');

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}`); throw err; }
}

const PLANS = [
    { tierKey: 'saver', monthlyPriceGbp: '29.00' },
    { tierKey: 'buster', monthlyPriceGbp: '69.00' },
];
const html = read('index.html');
const start = code(html).indexOf('id="home-faq"');
const faq = code(html).slice(start, code(html).indexOf('</section>', start));
const ld = (h: string) => JSON.parse(homeFaqJsonLd(h).replace(/^[\s\S]*?<script[^>]*>|<\/script>\s*$/g, ''));

console.log('homepage-faq-2026-11-03');

check('every question is a visible H3 followed by its answer', () => {
    assert.ok(start > -1, '#home-faq present');
    // 9 since 2026-12-18: "Why not just use ChatGPT or Claude, or build my own agents?" (links to /be-more-swan-vs-chatgpt).
    assert.strictEqual((faq.match(/<h3\b/g) || []).length, 9);
    assert.ok(!faq.includes('<details'), 'answers are not collapsed');
});

check('no typed price or task allowance', () => {
    assert.ok(!/£\d/.test(faq), 'prices come from data-plan-price tokens');
    assert.ok(!/\d[\d,]* tasks/.test(faq), 'task allowances are left to pricing.html');
    assert.match(faq, /<span data-plan-prices-ready hidden>The Workflow Saver is <span data-plan-price="saver"><\/span>\/month/);
});

check('connectors named as working are Live on connections.html, and the Coming-soon ones say so', () => {
    const conn = read('connections.html');
    const live = (name: string) => new RegExp(`<h4>${name}</h4><span class="cx-pill cx-live">`).test(conn);
    for (const name of ['Facebook', 'Instagram', 'LinkedIn', 'X', 'Gmail', 'Outlook', 'Google Search Console', 'Canva']) {
        assert.ok(live(name), `${name} is Live on connections.html`);
    }
    // YouTube: Google approved the project's verification on 2026-11-05, so the YouTube card is Live again.
    // One card since 2026-11-10: the Video Producer's copy was removed — it posts nothing, the Social
    // Media Assistant does (connection-map.ts gives video_producer Canva only).
    assert.strictEqual((conn.match(/<h4>YouTube<\/h4><span class="cx-pill cx-live">/g) || []).length, 1, 'the YouTube card is Live');
    assert.ok(!/<h4>YouTube<\/h4><span class="cx-pill cx-soon">/.test(conn), 'no YouTube card is Coming soon');
    // Slack, Notion, Jira and Asana run for the Note Taker, live since 2026-11-18 (finish plan step 9, after
    // the real-account run).
    for (const name of ['Slack', 'Notion', 'Jira', 'Asana']) {
        assert.ok(live(name), `${name} is Live on connections.html`);
        assert.ok(faq.includes(name), `${name} is named as working in the homepage FAQ`);
    }
    const meetings = conn.slice(conn.indexOf('<section id="meetings"'), conn.indexOf('</section>', conn.indexOf('<section id="meetings"')));
    assert.ok(meetings.includes('<span class="cx-count">5 live · 3 coming soon</span>'));
    // Owner 2026-11-18: its Coming-soon cards are the meeting apps it will pick meetings up from automatically.
    for (const name of ['Google Meet', 'Microsoft Teams', 'Zoom']) assert.ok(meetings.includes(`<h4>${name}</h4><span class="cx-pill cx-soon">`), `the Note Taker's ${name} card is Coming soon`);
    for (const name of ['Zapier / Make', 'HubSpot']) assert.ok(!meetings.includes(`<h4>${name}</h4>`), `no ${name} card on the Note Taker`);
    assert.ok(!/recording/i.test(meetings), 'no card promises recordings');
    // D7 (owner 2026-11-18, docs/meeting-apps-pickup-plan.md): the promise is exact — only a meeting with a transcript.
    for (const app of ['Google Meet call', 'Teams meeting', 'Zoom meeting']) assert.ok(meetings.includes(`A ${app} with a transcript ends`), `${app}: says it needs a transcript`);
    assert.strictEqual((meetings.match(/Picks up the transcript and writes the minutes for you to approve/g) || []).length, 3);
    assert.ok(meetings.includes('from your own Gmail or Outlook') && !/Be More Swan(’|')s address/.test(meetings), 'the follow-up goes from the customer\'s own mailbox only');
    assert.ok(faq.includes('HubSpot, Salesforce and Xero are coming soon'));
    // Nor anywhere else on the homepage: Cat's customer story used to say she used "a connected Notion pad".
    if (!live('Notion')) assert.ok(!/\bNotion\b/.test(read('index.html')), 'the homepage names Notion only once it is Live');
});

check('the ChatGPT / own-agents answer links to its comparison page', () => {
    const i = faq.indexOf('Why not just use ChatGPT or Claude, or build my own agents?');
    assert.ok(i > -1, 'question present');
    const answer = faq.slice(i, faq.indexOf('</p>', i));
    assert.ok(answer.includes('href="be-more-swan-vs-chatgpt.html"'), 'links to the comparison page');
    assert.ok(/own inbox/.test(answer), 'email is from the customer\'s own mailbox, never ours');
});

check('the JSON-LD matches the questions, with prices once baked', () => {
    const data = ld(bakePlanPriceSlots(html, PLANS).html);
    assert.strictEqual(data['@type'], 'FAQPage');
    assert.strictEqual(data.mainEntity.length, 9);
    const cost = data.mainEntity.find((e: { name: string }) => e.name === 'What does it cost?');
    assert.match(cost.acceptedAnswer.text, /^The Workflow Saver is £29\/month and The Busywork Buster is £69\/month\. /);
});

check('an unbaked (hidden) price sentence stays out of the JSON-LD', () => {
    const cost = ld(html).mainEntity.find((e: { name: string }) => e.name === 'What does it cost?');
    assert.ok(!cost.acceptedAnswer.text.includes('/month'), cost.acceptedAnswer.text);
    assert.match(cost.acceptedAnswer.text, /^The Workflow Saver gives you one assistant/);
});

check('the build runs the job after the price bake', () => {
    const build = read('scripts/build-seo-html.mjs');
    const bake = build.indexOf('\nawait bakePlanPrices();');
    assert.ok(bake > -1);
    assert.ok(build.indexOf('\nbuildHomeFaqJsonLd();') > bake);
});

console.log(`\n${passed} passed`);
