// tests/client-items.test.ts
// Which client a piece of work is for (src/config/client-items.ts). Saving a link is in tests/client-work-db.test.ts.
//
// Run:  npx tsx tests/client-items.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { clientNamed, itemKey, recordOf } from '../src/config/client-items';
import { placeOnDays, timed, type CalendarEntry } from '../src/config/client-calendar';

let failed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); console.log(`  ✓ ${name}`); } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${(err as Error).message}`); }
}
check('one piece of work has one key, whatever has happened to it', () => {
    for (const id of ['rec-12', 'rec-ok-12', 'rec-no-12']) assert.strictEqual(itemKey(id), 'rec-12');
    assert.strictEqual(itemKey('nl-sent-3'), 'nl-3');
    // Different things with the same number stay apart, whatever ids the activity feed uses.
    const ids = [...readFileSync('src/utils/role-activity.ts', 'utf8').matchAll(/id: `([a-z-]+-)\$\{[^}]+\}`, type/g)].map((m) => m[1]);
    assert.ok(ids.length > 30);
    const stems = new Map<string, Set<string>>();
    for (const p of ids) { const k = itemKey(`${p}1`); stems.set(k, (stems.get(k) ?? new Set()).add(p.split('-')[0])); }
    for (const [k, s] of stems) assert.strictEqual(s.size, 1, k);
    assert.notStrictEqual(itemKey('mentor-review-1'), itemKey('mentor-job-1'));
    assert.deepStrictEqual([recordOf('rec-12'), recordOf('run-12'), recordOf('rec-12x')], [12, null, null]);
});
check('a client is matched by their full name only, and never guessed between two', () => {
    const c = [{ id: 1, name: 'Oak & Ivy' }, { id: 2, name: 'Ivy' }, { id: 3, name: 'Al' }, { id: 4, name: 'Harbour Bakery' }];
    assert.strictEqual(clientNamed('Catch-up with Harbour Bakery, May', c), 4);
    assert.strictEqual(clientNamed('Harbour visit', c), null);
    assert.strictEqual(clientNamed('Oak & Ivy review', c), null);
    assert.strictEqual(clientNamed('Al', c), null);
});
check('a booking keeps its client on the day it is placed', () => {
    const e = timed({ title: 'Call: Jo', start: new Date('2027-01-05T10:00:00Z'), end: new Date('2027-01-05T11:00:00Z'), source: 'booking', clientId: 9 }) as CalendarEntry;
    assert.strictEqual(placeOnDays([e], '2027-01-04').week[0].clientId, 9);
});
if (failed) { console.error(`${failed} failed`); process.exitCode = 1; }
