// tests/platform-reviews.test.ts
// Reviews OF Be More Swan (src/utils/platform-reviews.ts, platform-review.ts, admin-platform-reviews.ts,
// platform-review.js): the reviewer's words kept, free access disclosed, consent before quoting, the
// same Trustpilot / G2 links for every star rating, and asking only when it is fair to.
//
// Run:  npx tsx tests/platform-reviews.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    ASK_RULES, BETA_INCENTIVE_NOTE, COMPED_INCENTIVE_NOTE, COMPED_OVERRIDE_ACTIONS, incentiveNoteFor, cleanDestinations, cleanPlatformReview, destinationList, reviewStats, shouldAsk, type AskInput,
} from '../src/utils/platform-reviews';
import { TEMPLATE_DEFAULTS } from '../src/utils/email-templates-catalog';
import { EMAIL_VARIABLES } from '../src/utils/email-template';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { freeAccessDetail, isFreeByDiscount, type StripeCheck } from '../src/utils/platform-reviews';
import { missingDestinations, REVIEW_REQUEST_TRIGGERS, reviewRequestVars, triggerFor } from '../src/utils/platform-review-request';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const DAY = 86_400_000;
const NOW = new Date('2026-10-29T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const base = (over: Partial<AskInput> = {}): AskInput => ({
    now: NOW, accountCreatedAt: daysAgo(20), publishedPosts: 6, hasReview: false, impersonating: false, paymentFailing: false, ask: null, ...over,
});
const ask = (over: Partial<NonNullable<AskInput['ask']>> = {}) => ({ askCount: 0, lastAskedAt: null, snoozedUntil: null, optedOutAt: null, requestedAt: null, ...over });

console.log('\nSaving a review');

check('keeps the words and line breaks, tidying only the ends', () => {
    const r = cleanPlatformReview({ rating: 4, body: '  Saved me hours!!\r\n\r\n\r\nwould recomend  ', consentToPublish: true, displayName: '  Sarah   K. ' });
    assert.ok(r.ok);
    if (r.ok) {
        assert.strictEqual(r.value.body, 'Saved me hours!!\n\nwould recomend');
        assert.strictEqual(r.value.displayName, 'Sarah K.');
    }
});

check('needs 1–5 whole stars and some words', () => {
    assert.ok(!cleanPlatformReview({ rating: 0, body: 'x' }).ok);
    assert.ok(!cleanPlatformReview({ rating: 3.5, body: 'x' }).ok);
    assert.ok(!cleanPlatformReview({ rating: 3, body: '   ' }).ok);
    assert.ok(cleanPlatformReview({ rating: 1, body: 'Not for me' }).ok);
});

check('agreeing to be quoted needs a name to quote', () => {
    assert.ok(!cleanPlatformReview({ rating: 5, body: 'Great', consentToPublish: true }).ok);
    const r = cleanPlatformReview({ rating: 5, body: 'Great', consentToPublish: 'yes' });
    assert.ok(r.ok && r.value.consentToPublish === false, 'only a real true counts as consent');
});

console.log('\nWhere reviewers are sent');

check('only https links on the site\'s own domain are kept', () => {
    assert.ok(cleanDestinations({ trustpilot: 'https://uk.trustpilot.com/evaluate/bemoreswan.com', g2: 'https://www.g2.com/products/x/take_survey' }).ok);
    assert.ok(!cleanDestinations({ trustpilot: 'http://uk.trustpilot.com/evaluate/bemoreswan.com' }).ok);
    assert.ok(!cleanDestinations({ g2: 'https://g2.com.evil.example/x' }).ok);
    assert.ok(!cleanDestinations({ trustpilot: 'https://www.g2.com/x' }).ok);
    const empty = cleanDestinations(null);
    assert.ok(empty.ok && Object.keys(empty.value).length === 0);
});

check('the list offered does not depend on the rating (no review gating)', () => {
    const list = destinationList({ trustpilot: 'https://uk.trustpilot.com/evaluate/bemoreswan.com', g2: 'https://www.g2.com/p' });
    assert.deepStrictEqual(list.map((d) => d.key), ['trustpilot', 'g2']);
    const fn = read('netlify/functions/platform-review.ts');
    assert.ok(!/rating\s*>=?\s*[345]/.test(fn), 'platform-review.ts must not branch on the rating');
    const ui = read('src/components/platform-review.js');
    const thanks = ui.slice(ui.indexOf('function renderThanks'), ui.indexOf('async function open'));
    assert.ok(thanks.length > 100, 'renderThanks found');
    assert.ok(!/rating/.test(thanks), 'the thank-you screen must not look at the rating');
});

console.log('\nWhen the app asks');

check('asks a 14-day-old account with 5 posts published', () => {
    assert.strictEqual(shouldAsk(base()).ask, true);
    assert.strictEqual(shouldAsk(base({ publishedPosts: ASK_RULES.minPublishedPosts - 1 })).ask, false);
    assert.strictEqual(shouldAsk(base({ accountCreatedAt: daysAgo(10) })).ask, false);
});

check('asks any 30-day-old account', () => {
    assert.strictEqual(shouldAsk(base({ accountCreatedAt: daysAgo(31), publishedPosts: 0 })).ask, true);
});

check('never asks after a review, under impersonation, with a failed payment, or after "don\'t ask again"', () => {
    assert.strictEqual(shouldAsk(base({ hasReview: true })).ask, false);
    assert.strictEqual(shouldAsk(base({ impersonating: true })).ask, false);
    assert.strictEqual(shouldAsk(base({ paymentFailing: true })).ask, false);
    assert.strictEqual(shouldAsk(base({ ask: ask({ optedOutAt: daysAgo(1), requestedAt: NOW }) })).ask, false);
});

check('at most three times, a week apart; "maybe later" waits', () => {
    assert.strictEqual(shouldAsk(base({ ask: ask({ askCount: 1, lastAskedAt: daysAgo(3) }) })).ask, false);
    assert.strictEqual(shouldAsk(base({ ask: ask({ askCount: 1, lastAskedAt: daysAgo(8) }) })).ask, true);
    assert.strictEqual(shouldAsk(base({ ask: ask({ askCount: 3, lastAskedAt: daysAgo(30) }) })).ask, false);
    assert.strictEqual(shouldAsk(base({ ask: ask({ snoozedUntil: new Date(NOW.getTime() + DAY) }) })).ask, false);
});

check('an admin\'s request is answered once, whatever the account\'s age', () => {
    const young = { accountCreatedAt: daysAgo(2), publishedPosts: 0 };
    assert.strictEqual(shouldAsk(base({ ...young, ask: ask({ requestedAt: daysAgo(1) }) })).ask, true);
    assert.strictEqual(shouldAsk(base({ ...young, ask: ask({ requestedAt: daysAgo(1), lastAskedAt: NOW, askCount: 1 }) })).ask, false);
});

console.log('\nThe numbers');

check('hiding a review never improves the average', () => {
    const s = reviewStats([
        { rating: 5, status: 'published', sharedTo: ['g2'] },
        { rating: 1, status: 'hidden', sharedTo: [] },
        { rating: 3, status: 'pending', sharedTo: ['g2', 'trustpilot'] },
    ]);
    assert.strictEqual(s.average, 3);
    assert.strictEqual(s.pending, 1);
    assert.deepStrictEqual(s.shared, { g2: 2, trustpilot: 1 });
});

console.log('\nThe law and the wiring');

check('beta testers\' reviews say they had free access', () => {
    assert.match(BETA_INCENTIVE_NOTE, /free access/i);
    const fn = read('netlify/functions/platform-review.ts');
    assert.ok(fn.includes('const incentiveNote = incentiveNoteFor(free.access);'), 'submit stamps the note server-side');
    assert.ok(fn.includes('if (free.stripeUnchecked && !free.noStripeKey) return json(503,'), 'submit refuses when Stripe is down: never save an unlabelled review');
    const t = TEMPLATE_DEFAULTS.find((x) => x.triggerKey === 'platform_review_request');
    assert.ok(t, 'platform_review_request is in the catalog');
    assert.match(t!.bodyHtml, /free access/i);
    assert.ok(!/(voucher|gift card|discount|prize|reward)/i.test(t!.bodyHtml), 'no reward offered for a review');
});

check('publishing needs the author\'s consent, server-side', () => {
    const fn = read('netlify/functions/admin-platform-reviews.ts');
    assert.ok(/status === 'published' && !r\.consentToPublish/.test(fn));
});

check('resending a review puts it back to pending', () => {
    const fn = read('netlify/functions/platform-review.ts');
    assert.ok(/status: 'pending', decidedBy: null/.test(fn));
});

check('workspace loads the form and the account menu opens it', () => {
    const ws = read('workspace.html');
    assert.ok(ws.includes('/src/components/platform-review.js'));
    assert.ok(ws.includes('id="header-leave-review"'));
    assert.ok(ws.includes('window.PlatformReview?.init()'));
});

check('admin: Reviews view, nav entry, loader and beta-tester button', () => {
    const a = read('admin.html');
    assert.ok(a.includes('id="view-platform-reviews"'));
    assert.ok(a.includes("view: 'platform-reviews'"));
    assert.ok(a.includes("if (view === 'platform-reviews') loadPlatformReviews();"));
    assert.ok(a.includes('betaAskReview('));
    assert.ok(read('netlify/functions/admin-beta.ts').includes("action === 'review_request'"));
});

console.log('\nAsking any workspace by email (platform-review-request.ts)');

const DEST = { trustpilot: 'https://uk.trustpilot.com/evaluate/bemoreswan.com', g2: 'https://www.g2.com/products/be-more-swan/take_survey' };
const tpl = (k: string) => TEMPLATE_DEFAULTS.find((x) => x.triggerKey === k)!;

check('both emails send everyone straight to Trustpilot AND G2, plus the in-app form', () => {
    for (const k of Object.values(REVIEW_REQUEST_TRIGGERS)) {
        const t = tpl(k);
        assert.ok(t, `${k} is in the catalog`);
        assert.ok(t.bodyHtml.includes('href="{{review.trustpilot_url}}"'), `${k}: Trustpilot button`);
        assert.ok(t.bodyHtml.includes('href="{{review.g2_url}}"'), `${k}: G2 button`);
        assert.ok(t.bodyHtml.includes('href="{{link.action_url}}"'), `${k}: in-app link`);
        assert.ok(!/(voucher|gift card|discount|prize|reward)/i.test(t.bodyHtml), `${k}: no reward offered`);
    }
});

check('the customer email never mentions a beta or free access; the beta and free ones always do', () => {
    assert.ok(!/(beta|free access|testing)/i.test(tpl(REVIEW_REQUEST_TRIGGERS.customer).bodyHtml));
    assert.match(tpl(REVIEW_REQUEST_TRIGGERS.beta).bodyHtml, /free access during the beta/i);
    assert.match(tpl(REVIEW_REQUEST_TRIGGERS.free).bodyHtml, /gave you free access, please say so/i);
    assert.ok(!/beta/i.test(tpl(REVIEW_REQUEST_TRIGGERS.free).bodyHtml), 'the free email does not call them beta testers');
});

check('free access picks the email and the note on the review (beta, comped, or none)', () => {
    assert.strictEqual(triggerFor('beta'), REVIEW_REQUEST_TRIGGERS.beta);
    assert.strictEqual(triggerFor('comped'), REVIEW_REQUEST_TRIGGERS.free);
    assert.strictEqual(triggerFor(null), REVIEW_REQUEST_TRIGGERS.customer);
    assert.strictEqual(incentiveNoteFor('beta'), BETA_INCENTIVE_NOTE);
    assert.strictEqual(incentiveNoteFor('comped'), COMPED_INCENTIVE_NOTE);
    assert.strictEqual(incentiveNoteFor(null), null);
    assert.match(COMPED_INCENTIVE_NOTE, /free access/i);
});

check('comped = an admin comp month or trial extension, or an owner who joined through a free-workspace invite; trials do not count', () => {
    const src = read('src/utils/platform-reviews.ts');
    const fn = src.slice(src.indexOf('export async function freeAccessDetail'), src.indexOf('/** Best effort: Stripe unreadable'));
    assert.ok(fn.length > 200, 'freeAccessDetail found');
    assert.ok(fn.includes('inArray(billingOverrides.action, [...COMPED_OVERRIDE_ACTIONS])'));
    assert.deepStrictEqual([...COMPED_OVERRIDE_ACTIONS], ['comp_month', 'extend_trial'], 'a comp month and an admin trial extension both count');
    assert.ok(fn.includes("sql`${billingOverrides.metadata}->>'targetUserId' IN ${ownerIds}`"), 'a comp for the owner counts, whichever workspace it was filed under');
    assert.ok(fn.includes("and(sql`${billingOverrides.metadata}->>'targetUserId' IS NULL`, eq(billingOverrides.workspaceId, organisationId))"), 'the filed workspace counts only for an old row with no target user');
    assert.ok(!/or\(\s*eq\(billingOverrides\.workspaceId/.test(fn), 'a comp for a mere member never labels the paying owner');
    assert.ok(fn.includes("isNotNull(plans.stripeSubscriptionId), notInArray(plans.planType, [...FREE_PLAN_TYPES])"), 'an invite counts only once they checked out');
    assert.ok(fn.includes('gte(plans.createdAt, freeWorkspaceInvites.registeredAt)'), 'not a workspace whose subscription predates the invite');
    assert.ok(!/'trial'/.test(fn), 'a free trial is open to all, so it is not an incentive');
    assert.ok(fn.includes('if (isMissingTable(err)) return []'), 'a missing table never breaks the form');
});

check('the in-app form names the right kind of free access', () => {
    const ui = read('src/components/platform-review.js');
    assert.strictEqual((ui.match(/state\.freeAccess === 'beta' \? 'during the beta' : 'from Be More Swan'/g) || []).length, 2);
});

check('every merge tag in both emails is a declared variable', () => {
    const declared = new Set(EMAIL_VARIABLES.map((v) => v.key));
    for (const k of Object.values(REVIEW_REQUEST_TRIGGERS)) {
        const tags = [...(tpl(k).bodyHtml + tpl(k).subject).matchAll(/\{\{\s*([\w.]+)/g)].map((m) => m[1]);
        for (const tag of tags) assert.ok(declared.has(tag), `${k}: {{${tag}}} is declared`);
    }
});

check('refuses to send unless both links are set (a button must never be empty)', () => {
    assert.strictEqual(missingDestinations(DEST), null);
    assert.match(missingDestinations({ trustpilot: DEST.trustpilot })!, /G2 review link/);
    assert.match(missingDestinations({})!, /Trustpilot and G2 review links/);
});

check('the merge values carry both links and nothing about the person\'s rating', () => {
    const v = reviewRequestVars({ firstName: 'Sam', workspaceName: 'Acme', baseUrl: 'https://bemoreswan.com', destinations: DEST });
    assert.deepStrictEqual(v.review, { trustpilot_url: DEST.trustpilot, g2_url: DEST.g2 });
    assert.strictEqual(v.link.action_url, 'https://bemoreswan.com/workspace.html?review=1');
    const src = read('src/utils/platform-review-request.ts');
    assert.ok(!/rating/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'the sender never looks at a rating');
});

check('the email is chosen by freeAccessDetail; both admin paths share one sender', () => {
    const src = read('src/utils/platform-review-request.ts');
    assert.ok(src.includes('const free = await freeAccessDetail(db, o.organisationId);'));
    assert.ok(src.includes("if (free.stripeUnchecked) return { ok: false, status: 503,"), 'Stripe unreadable stops the send: never under-disclose');
    assert.ok(src.includes("if (free.noStripeKey) return { ok: false, status: 500,"), 'no Stripe key says so, not "try again"');
    assert.ok(src.includes('const triggerKey = triggerFor(free.access);'));
    assert.ok(read('netlify/functions/admin-beta.ts').includes('await sendReviewRequest(db,'));
    const fn = read('netlify/functions/admin-platform-reviews.ts');
    assert.ok(fn.includes("action === 'request_review'"));
    assert.ok(fn.includes('await sendReviewRequest(db,'));
});

check('admin: Workspaces detail has the Ask for a review button, for platform_config admins', () => {
    const a = read('admin.html');
    assert.ok(a.includes("includes('platform_config') ? `<button type=\"button\" onclick=\"wsAskReview("));
    assert.ok(a.includes('async function wsAskReview(orgId)'));
    assert.ok(a.includes("action: 'request_review', organisationId: Number(orgId)"));
});

check('only the opening form works out free access (it may ask Stripe); the ask check does not', () => {
    const fn = read('netlify/functions/platform-review.ts');
    assert.ok(fn.includes("const forForm = event.queryStringParameters?.form === '1';"));
    assert.ok(fn.includes('forForm ? freeAccessFor(db, organisationId) : Promise.resolve(null),'));
    const ui = read('src/components/platform-review.js');
    assert.ok(ui.includes('await load(true);'), 'open() asks for the form');
    const check = ui.slice(ui.indexOf('function check()'), ui.indexOf('/** The link in an admin'));
    assert.ok(check.includes('await load();') && !check.includes('load(true)'), 'the session ask check does not');
});

check('the thank-you screen uses the save\'s own free-access answer', () => {
    assert.ok(read('netlify/functions/platform-review.ts').includes('destinations: await destinations(), freeAccess: free.access, incentiveNote });'));
    const ui = read('src/components/platform-review.js');
    const at = ui.indexOf("if ('incentiveNote' in d) { state.incentiveNote = d.incentiveNote; state.freeAccess = d.freeAccess; }");
    assert.ok(at > 0 && at < ui.indexOf('renderThanks();', at), 'set before renderThanks');
});

check('the Stripe library loads only when a check runs', () => {
    const src = read('src/utils/platform-reviews.ts');
    assert.ok(!/^import Stripe from 'stripe'/m.test(src));
    assert.ok(src.includes("const { default: Stripe } = await import('stripe');"));
});

console.log('\nA 100%-off Stripe coupon (isFreeByDiscount)');

const terms = (monthly: number, discount: string | null) => ({ billed: { monthly, currency: 'GBP', discount, interval: 'month' as const } });
check('£0 because of a discount is free access; a part discount or a £0 price with no discount is not', () => {
    assert.strictEqual(isFreeByDiscount(terms(0, 'DDREOG55 100% off')), true);
    assert.strictEqual(isFreeByDiscount(terms(55.3, 'FOUNDER30 30% off')), false);
    assert.strictEqual(isFreeByDiscount(terms(0, null)), false);
    assert.strictEqual(isFreeByDiscount(terms(79, null)), false);
});

// freeAccessDetail runs for real against a stand-in database that answers by table, and a stand-in Stripe.
type Answers = { beta?: boolean; comp?: boolean; invite?: boolean | 'missing'; sub?: string; stripe?: 'free' | 'part' | 'down' | 'nokey' };
async function runFreeAccess(answers: Answers) {
    const seen: string[] = [];
    const stripeCalls: string[] = [];
    const db = drizzle(async (q: string) => {
        seen.push(q);
        const hit = (yes: boolean | undefined) => ({ rows: yes ? [[1]] : [] });
        if (q.includes('from "free_workspace_invites"')) {
            if (answers.invite === 'missing') throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
            return hit(answers.invite === true);
        }
        if (q.includes('from "billing_overrides"')) {
            assert.ok(q.includes('"billing_overrides"."action" in ('), 'filters on the comped actions');
            return hit(answers.comp);
        }
        if (q.includes('select "stripe_subscription_id" from "plans"')) {
            assert.ok(q.includes('"plans"."status" in (') && q.includes('"plans"."plan_type" not in ('), 'the current paid subscription only');
            return { rows: answers.sub ? [[answers.sub]] : [] };
        }
        if (q.includes('from "plans"')) return hit(answers.beta);
        throw new Error('unexpected query: ' + q);
    });
    const stripeCheck: StripeCheck = async (id) => {
        stripeCalls.push(id);
        if (answers.stripe === 'down') return null;
        return terms(answers.stripe === 'free' ? 0 : 41.3, answers.stripe === 'free' ? 'DDREOG55 100% off' : 'FOUNDER30 30% off') as any;
    };
    return { detail: await freeAccessDetail(db as any, 42, answers.stripe === 'nokey' ? null : stripeCheck), seen, stripeCalls };
}

(async () => {
    console.log('\nfreeAccessDetail, run');
    const cases: Array<[string, Answers, string | null, boolean, number]> = [
        // name, answers, access, stripeUnchecked, Stripe calls
        ['ever on the beta → beta (and nothing else is read)', { beta: true, comp: true, sub: 'sub_1', stripe: 'free' }, 'beta', false, 0],
        ['an admin comp month → comped, without asking Stripe', { comp: true, sub: 'sub_1', stripe: 'free' }, 'comped', false, 0],
        ['an invite they checked out with → comped', { invite: true }, 'comped', false, 0],
        ['a 100%-off coupon added in Stripe (Kudzu) → comped', { sub: 'sub_kudzu', stripe: 'free' }, 'comped', false, 1],
        ['a 30%-off coupon → not free access', { sub: 'sub_1', stripe: 'part' }, null, false, 1],
        ['Stripe unreadable → unknown, flagged as unchecked', { sub: 'sub_1', stripe: 'down' }, null, true, 1],
        ['no subscription → null, Stripe not asked', {}, null, false, 0],
        ['no Stripe key → unchecked, and says no key', { sub: 'sub_1', stripe: 'nokey' }, null, true, 0],
        ['the invites table missing on this database → still answers', { comp: true, invite: 'missing' }, 'comped', false, 0],
    ];
    for (const [name, answers, want, unchecked, calls] of cases) {
        total++;
        try {
            const { detail, seen, stripeCalls } = await runFreeAccess(answers);
            assert.strictEqual(detail.access, want);
            assert.strictEqual(detail.stripeUnchecked, unchecked);
            assert.strictEqual(stripeCalls.length, calls, 'Stripe calls');
            assert.strictEqual(!!detail.noStripeKey, answers.stripe === 'nokey', 'noStripeKey only when there is no key');
            if (want === 'beta') assert.strictEqual(seen.length, 1, 'beta answers on the first read');
            else assert.ok(seen.some((q) => q.includes(`"metadata"->>'targetUserId' IN`)) && seen.some((q) => q.includes('"plans"."created_at" >= "free_workspace_invites"."registered_at"')));
            passed++; console.log(`  ✓ ${name}`);
        } catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
    }
    console.log(`\n${passed}/${total} passed`);
})();
