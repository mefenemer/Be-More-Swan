// tests/repro-issue-101.test.ts
// Issue #101 (prod, org 40, 2026-11-30): "A scheduled draft was created for only one platform even though
// all connected platforms were switched on for the assistant." Post #5939 came from the weekly conversion
// (sales) post job, which schedule-conversion-posts.ts queued with no `platforms` list. process-content-jobs
// drafts a job without a list for ONE platform, so it went to Instagram only, while every planned post
// (schedule-gap-fill.ts) went to Instagram, Facebook and LinkedIn.
//
// Run:  npx tsx tests/repro-issue-101.test.ts
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const assistant = { id: 4, organisationId: 40, userId: 41 };

(async () => {
    console.log('\nIssue #101 — the weekly sales post drafts for every platform the assistant posts to\n');
    const mod = await import('../netlify/functions/schedule-conversion-posts') as Record<string, any>;
    const values = mod.conversionJobValues as undefined | ((o: any) => any);

    await check('the conversion job is built in one place', () => {
        assert.strictEqual(typeof values, 'function', 'no conversionJobValues — the job was inserted inline with no platforms');
    });

    await check('Instagram, Facebook and LinkedIn switched on → one cross-post for all three', () => {
        assert.ok(values);
        const job = values!({ jobId: 'j1', blueprintId: 7, assistant, targetPlatforms: ['instagram', 'facebook', 'linkedin'] });
        assert.deepStrictEqual(job.platforms, ['instagram', 'facebook', 'linkedin'], 'the job must name every platform, or it drafts one');
        assert.ok(job.crosspostGroupId, 'three platforms share one cross-post group (one Review card)');
        assert.strictEqual(job.triggerType, 'conversion');
        assert.strictEqual(job.platform, null);
    });

    await check('one platform → a plain single post, no group', () => {
        assert.ok(values);
        const job = values!({ jobId: 'j2', blueprintId: 7, assistant, targetPlatforms: ['linkedin'] });
        assert.deepStrictEqual(job.platforms, ['linkedin']);
        assert.strictEqual(job.crosspostGroupId, null);
    });

    await check('nothing resolved → the old single-platform fallback', () => {
        assert.ok(values);
        const job = values!({ jobId: 'j3', blueprintId: 7, assistant, targetPlatforms: [] });
        assert.strictEqual(job.platforms, null);
        assert.strictEqual(job.crosspostGroupId, null);
    });

    await check('the scheduler resolves the list for THIS assistant, like a planned draft', () => {
        const src = readFileSync(new URL('../netlify/functions/schedule-conversion-posts.ts', import.meta.url), 'utf8');
        assert.ok(/resolveConnectedDraftPlatforms\(db, assistant\.organisationId, \{\s*onboardingContext: assistant\.onboardingContext,\s*configuration: assistant\.configuration/.test(src),
            'the conversion scheduler must ask resolveConnectedDraftPlatforms with the assistant\'s own switches');
        assert.ok(/insert\(contentGenerationJobs\)\.values\(conversionJobValues\(/.test(src), 'the insert must use conversionJobValues');
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}.`);
})();
