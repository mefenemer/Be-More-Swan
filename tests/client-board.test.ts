// tests/client-board.test.ts
// The task board's columns (src/config/client-board.ts). Saving and moving are in tests/client-work-db.test.ts.
//
// Run:  npx tsx tests/client-board.test.ts

import assert from 'node:assert';
import { columnOf, DEFAULT_COLUMNS, readColumns } from '../src/config/client-board';

let failed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); console.log(`  ✓ ${name}`); } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${(err as Error).message}`); }
}
let n = 0;
const read = (raw: unknown) => readColumns(raw, DEFAULT_COLUMNS, () => `new${++n}`);
const [todo, doing, , done] = DEFAULT_COLUMNS;

check('columns can be renamed, reordered, added and removed, with Done always last', () => {
    assert.deepStrictEqual(read([done, { ...doing, name: ' Working on it ' }, todo, { name: 'Ideas' }]),
        [{ id: 'doing', name: 'Working on it' }, todo, { id: 'new1', name: 'Ideas' }, done]);
    // An id the board doesn't have, or one sent twice, is a new column.
    assert.deepStrictEqual(read([{ id: 'x', name: 'A' }, todo, { id: 'todo', name: 'B' }, done]).map((c) => c.id), ['new2', 'todo', 'new3', 'done']);
});
check('a board without a name, without Done, with two the same or too many is refused', () => {
    for (const [raw, why] of [[[{ name: ' ' }, done], /needs a name/], [[todo, doing], /not removed/], [[done], /at least one/], [[todo, { name: 'to DO' }, done], /two columns/],
        [Array.from({ length: 11 }, (_, i) => ({ name: `c${i}` })), /up to 10/], ['x', /could not be read/], [[null, done], /needs a name/]] as Array<[unknown, RegExp]>) assert.throws(() => read(raw), why);
});
check('a task is placed by its status, then where it was moved, then whose it is', () => {
    const at = (x: object, cols = DEFAULT_COLUMNS) => columnOf({ status: 'open', owedBy: 'me', boardColumn: null, ...x }, cols);
    assert.deepStrictEqual([at({}), at({ owedBy: 'them' }), at({ owedBy: 'them', boardColumn: 'doing' }), at({ status: 'done', boardColumn: 'doing' }), at({ boardColumn: 'gone' })], ['todo', 'waiting', 'doing', 'done', 'todo']);
    assert.strictEqual(at({ owedBy: 'them' }, [doing, done]), 'doing');
});
if (failed) { console.error(`${failed} failed`); process.exitCode = 1; }
