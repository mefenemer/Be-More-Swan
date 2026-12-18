// tests/beta-testers.test.ts
//
// Run:  npx tsx tests/beta-testers.test.ts
//
// Beta testers (decided 2026-10-05, src/utils/beta-testers.ts): anyone who applied through /beta may
// create an account while registration is locked, and gets the free 'beta' plan — no Stripe, no
// card. These checks pin the four places that have to agree, each of which fails SILENTLY if it
// drifts: a tester who cannot sign up, a tester sent to checkout, or a nightly false alarm.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { landmark } from './landmark';
import { featureTierKey, BETA_FEATURES_AS } from '../src/config/beta-plan';
import { tierCanGenerateVideo } from '../src/utils/ai-credits';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const REGISTER = read('netlify/functions/register.ts');
const GUARD = read('netlify/edge-functions/auth-guard.ts');
const RECONCILE = read('netlify/functions/reconcile-billing.ts');
const PAGE = read('register.html');
const SQL = read('db/beta-tester-plan.sql');

check('register: the lock is checked AFTER the beta check, and skipped for beta applicants', () => {
    const beta = landmark(REGISTER, 'isBetaApplicant(db, email)');
    const lock = landmark(REGISTER, 'await isRegistrationLocked()');
    assert.ok(beta < lock, 'the lock runs before we know whether this email is a beta applicant — every tester is turned away');
    // An approved partner's private link is the one other exemption (partner-applications.ts, 2026-10-18).
    // …and an email an admin invited from Admin → Workspaces (free-workspace-invites.ts, 2026-12-18).
    assert.match(REGISTER, /if \(!isBeta && !partnerInvite && !freeInvite && await isRegistrationLocked\(\)\)/, 'the lock must exempt beta applicants');
});

check('register: a beta applicant never carries a paid plan to checkout, and gets the beta plan', () => {
    assert.match(REGISTER, /if \(isBeta\) planTier = null;/);
    const tx = REGISTER.slice(landmark(REGISTER, 'const resultUser = await db.transaction'));
    assert.match(tx, /planType: BETA_PLAN_TYPE,[\s\S]{0,40}status: 'active'/, 'the new workspace must get an active beta plan inside the same transaction');
});

check('edge: ?beta=1 is let through the lock (and only it and an approved partner\'s ?partner= link are)', () => {
    assert.match(GUARD, /registrationLocked\s*&&\s*path\s*===\s*['"]\/register['"]\s*&&\s*url\.searchParams\.get\('beta'\)\s*!==\s*'1'/);
});

check('register.html: beta mode drops any pending plan and explains a non-applicant instead of redirecting', () => {
    assert.match(PAGE, /const planTier = \(IS_BETA \|\| PARTNER_TOKEN\) \? null :/);
    const branch = PAGE.slice(landmark(PAGE, 'data.waitlist && IS_BETA'));
    assert.ok(branch.indexOf('beta.html') !== -1 && branch.indexOf('beta.html') < branch.indexOf("window.location.href = '/waitlist.html'"),
        'a beta sign-up with the wrong email must be told so, not bounced to the waitlist');
});

check('reconcile-billing: beta plans are not flagged as missing a Stripe subscription', () => {
    // FREE_PLAN_TYPES = beta and the free 14-day trial: neither has a Stripe subscription.
    assert.match(RECONCILE, /notInArray\(plans\.planType, \[\.\.\.FREE_PLAN_TYPES\]\)/);
});

check('the beta master plan is hidden from the picker and costs nothing', () => {
    assert.match(SQL, /'beta', 'Beta'/);
    assert.match(SQL, /FROM master_plans\s+WHERE tier_key = 'employee'/, 'copies the top self-serve tier');
    assert.match(SQL, /features, false\s*\nFROM/, 'is_active must be false — get-plans lists active plans only');
    assert.match(SQL, /ON CONFLICT \(tier_key\) DO NOTHING/, 'must be safe to re-run');
});

check('for features, beta is its source tier (every key-based gate agrees)', () => {
    assert.strictEqual(featureTierKey('beta'), BETA_FEATURES_AS);
    assert.strictEqual(featureTierKey('saver'), 'saver', 'other tiers pass through unchanged');
    assert.strictEqual(featureTierKey(null), null);
    assert.ok(SQL.includes(`WHERE tier_key = '${BETA_FEATURES_AS}'`), 'BETA_FEATURES_AS must be the tier the SQL copied');
    assert.strictEqual(tierCanGenerateVideo('beta'), tierCanGenerateVideo(BETA_FEATURES_AS), 'video access must match the source tier');
});

check('check-capacity hands the client the FEATURE tier and offers beta no "upgrade"', () => {
    const CAP = read('netlify/functions/check-capacity.ts');
    assert.match(CAP, /tierKey: featureTierKey\(plan\?\.tierKey \?\? null\)/,
        'the setup wizards rank plans by this key — raw "beta" ranked below the entry plan and locked features');
    // The next plan up is one query shared with the Business Mentor (src/utils/next-plan.ts).
    assert.match(CAP, /loadNextPlan\(db, \{ monthlyPriceGbp: plan\.monthlyPriceGbp, tierKey: plan\.tierKey \}/);
    assert.match(read('src/utils/next-plan.ts'), /current\.tierKey === BETA_TIER_KEY\) return null;/, 'a £0 plan would otherwise be offered the entry plan as an upgrade');
});

check('no public page tells a crawler the PRODUCT is in beta (AI assistants repeated it as fact, 2026-10-29)', () => {
    // Hidden text is still text to a crawler: index.html shipped the notice with display:none, and
    // Claude told prospects Be More Swan was in beta after the lock came off. The wording lives in
    // waitlist-mode.js and is written in only while sign-ups are locked.
    const claim = /(be more swan|we)('re| is| are) (still )?in beta/i;
    for (const page of ['index.html', 'beta.html', 'pricing.html', 'faq.html', 'how-it-works.html', 'about.html']) {
        let html: string;
        try { html = read(page); } catch { continue; }
        assert.doesNotMatch(html, claim, `${page} says the product is in beta`);
    }
    const notice = read('index.html').match(/<div data-waitlist-show data-waitlist-notice="beta"[^>]*>([\s\S]*?)<\/div>/);
    assert.ok(notice, 'the notice host is missing from index.html');
    assert.strictEqual(notice![1].trim(), '', 'the notice host must ship empty');
    const js = read('waitlist-mode.js');
    assert.match(js, /data-waitlist-notice="beta"/);
    assert.ok(js.indexOf("if (!s.locked) return;") !== -1, 'the notice must only be written while registration is locked');
});

check('the beta sign-up page is out of the index by meta tag AND header', () => {
    assert.match(read('beta.html'), /<meta name="robots" content="noindex/);
    assert.match(read('netlify.toml'), /for = "\/beta\*"\s*\[headers\.values\]\s*X-Robots-Tag = "noindex/);
});

if (process.exitCode) console.error('\nbeta testers: FAILED');
else console.log(`\nbeta testers: ${passed} passed`);
