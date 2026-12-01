// tests/repro-issue-112.test.ts
// Fix pipeline #112 (prod, org 37, 2026-12-01): "Autopilot card showing on Results tab". The Social Media
// Assistant's Results tab showed the Autopilot card (its on/off pill, schedule and "Adjust schedule"), because
// _applyDashboardRegistry (assistants.js) moves #autopilot-status-card — which held the Autopilot header — into
// #maintab-goals. Owner: it should appear only in the Assistant Settings side panel.
//
// Source scan of the shipped page: the Autopilot part must sit inside Assistant Settings ▸ When and how I post
// (#tab-operation), and the card that moves to Results must not carry it.
//
// Run:  npx tsx tests/repro-issue-112.test.ts
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const html = readFileSync(join(__dirname, '..', 'assistant-detail.html'), 'utf8');
const js = readFileSync(join(__dirname, '..', 'assistants.js'), 'utf8');
const at = (marker: string) => { const i = html.indexOf(marker); assert.ok(i !== -1, `missing ${marker}`); return i; };

// The card the Results tab receives: from its opening tag to the end of the status row.
const resultsCard = html.slice(at('<div id="autopilot-status-card"'), at('<!-- ── end status row ── -->'));
// Assistant Settings ▸ When and how I post: from #tab-operation to the next settings tab.
const operation = html.slice(at('<div id="tab-operation"'), at('<div id="tab-strategy"'));

for (const id of ['autopilot-pill', 'autopilot-headline', 'autopilot-adjust-btn', 'autopilot-horizon-stat']) {
    assert.ok(!resultsCard.includes(`id="${id}"`), `#${id} (the Autopilot card) is still in the card moved to the Results tab`);
    assert.ok(operation.includes(`id="${id}"`), `#${id} is not in Assistant Settings ▸ When and how I post`);
}
assert.ok(!/>Autopilot</.test(resultsCard), 'the Results card is still headed "Autopilot"');
assert.ok(/id="autopilot-engine-card"[^>]*>[\s\S]*?>Autopilot</.test(operation), 'no Autopilot card in Assistant Settings');

// Each id exists once, so the renderers fill the one in Settings.
for (const id of ['autopilot-pill', 'autopilot-adjust-btn']) {
    assert.strictEqual(html.split(`id="${id}"`).length - 1, 1, `#${id} must be unique`);
}

// It shows and hides with the posting schedule, like the card it came from — and is never moved to Results.
assert.ok(js.includes("toggle('autopilot-engine-card', mods.hasPostingSchedule !== false);"), 'the Settings Autopilot card is never shown');
assert.ok(!/\[[^\]]*'autopilot-engine-card'[^\]]*\]\.forEach/.test(js), 'the Settings Autopilot card is moved somewhere');

// The Blogs tab chip used to open Results to change autopilot; it opens the Settings now.
const chip = html.slice(at('id="detail-rq-autopilot-chip"'));
assert.ok(chip.slice(0, 300).includes('_openAutopilotSettings'), 'the Blogs autopilot chip still points at Results');

console.log('repro-issue-112: the Autopilot card is only in Assistant Settings ✓');
