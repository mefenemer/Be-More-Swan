// tests/repro-issue-216.test.ts
// Fix pipeline #216 (also #218, #223, #232, #236): "Business Mentor weekly review failed — no owner or admin
// to send it to". A workspace whose Mentor is on but which has no ACTIVE owner or admin (everyone left, or
// was suspended) threw inside the scheduled review, so every week it raised a platform incident (a Fix
// pipeline ticket) for something that is not a fault: there is simply nobody to send it to.
//
// After the fix:
//   - the worker ends a SCHEDULED review with no reader as a quiet skip (status 'failed', "Skipped: …"),
//     with no platform incident;
//   - the daily dispatch does not queue a review for a workspace with nobody to read it.
//
// Drives the real runMentorReview with a fake database that answers each query in turn.
//
// Run:  npx tsx tests/repro-issue-216.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runMentorReview } from '../src/utils/mentor-review';

type Call = { op: string; args: unknown[] };

/** A fake drizzle db: every chain resolves to the next queued answer; execute() (raw SQL) is recorded. */
function fakeDb(answers: unknown[][]) {
    const calls: Call[] = [];
    const executed: string[] = [];
    const chain = (op: string): any => {
        const answer = answers.shift() ?? [];
        const p: any = new Proxy(function () {}, {
            get(_t, prop) {
                if (prop === 'then') return (res: (v: unknown) => void, rej: (e: unknown) => void) => Promise.resolve(answer).then(res, rej);
                if (prop === 'catch') return (fn: (e: unknown) => void) => Promise.resolve(answer).catch(fn);
                return (...args: unknown[]) => { calls.push({ op: `${op}.${String(prop)}`, args }); return p; };
            },
        });
        return p;
    };
    const db: any = {
        select: (...a: unknown[]) => { calls.push({ op: 'select', args: a }); return chain('select'); },
        update: (...a: unknown[]) => { calls.push({ op: 'update', args: a }); return chain('update'); },
        insert: (...a: unknown[]) => { calls.push({ op: 'insert', args: a }); return chain('insert'); },
        delete: (...a: unknown[]) => { calls.push({ op: 'delete', args: a }); return chain('delete'); },
        execute: async (q: any) => {
            const text = JSON.stringify(q?.queryChunks ?? q);
            executed.push(text);
            return [{ n: 0, role: 'business_mentor' }];
        },
    };
    return { db, calls, executed };
}

const sets = (calls: Call[]) => calls.filter((c) => c.op === 'update.set').map((c) => c.args[0] as Record<string, unknown>);

(async () => {
    // A scheduled review, Mentor on, nobody active to read it.
    const review = { id: 7, organisationId: 90, aiAssistantId: 12, requestedBy: null, trigger: 'schedule', weekStart: '2026-11-23' };
    const { db, calls, executed } = fakeDb([
        [review],                                                    // claim: update … returning
        [{ id: 12, name: 'Mentor', ctx: {} }],                       // the Mentor
        [],                                                          // recipients(): nobody
        [],                                                          // any final update
        [],
    ]);
    await runMentorReview(db, 7, new Date('2026-11-23T09:00:00Z'));

    const incident = executed.some((t) => t.includes('issue_reports'));
    assert.strictEqual(incident, false, 'a workspace with no owner or admin must not raise a platform incident (#216)');

    const last = sets(calls).at(-1) ?? {};
    assert.strictEqual(last.status, 'failed', 'the review row is ended');
    assert.match(String(last.error), /^Skipped:/, 'ended as a skip, not a failure: ' + String(last.error));
    assert.match(String(last.error), /owner or admin/i);

    // An on-demand review always has a reader (requestedBy), so it is unaffected; and the dispatch skips
    // workspaces with nobody to read the review before it queues one.
    const src = readFileSync(path.join(__dirname, '..', 'src/utils/mentor-review.ts'), 'utf8');
    const dispatch = src.slice(src.indexOf('export async function dispatchDueReviews'), src.indexOf('// ── The worker'));
    assert.ok(dispatch.length > 100, 'dispatchDueReviews found');
    assert.ok(/recipients\(db, m\.orgId\)/.test(dispatch), 'dispatch checks there is someone to read the review before queuing it');

    console.log('repro-issue-216: ok');
})().catch((err) => { console.error(err); process.exit(1); });
