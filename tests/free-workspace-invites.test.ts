// tests/free-workspace-invites.test.ts
// Admin → Workspaces → "Create a free workspace": a single-use 100%-off code + an emailed sign-up
// link. The invited email can register while sign-ups are locked, and lands on a £0 checkout.
//
// No database, no Stripe: the pure rules in src/utils/free-workspace-invites.ts, plus source checks
// on the function, sign-up, login, the edge lock and the admin page.
// Run:  npx tsx tests/free-workspace-invites.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCouponInput, promoCodeIsForSomeoneElse } from '../src/utils/coupon-rules';
import {
    validateFreeWorkspaceInput, freeWorkspaceCode, freeWorkspaceCoupon, freeForLine, freeSignUpUrl,
    freeWorkspaceEmailVars, freeCheckoutPath, stripeLivemode, findUnfinishedFreeInvite,
} from '../src/utils/free-workspace-invites';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const acme = { email: ' Sam@Acme.co.uk ', companyName: 'Acme Bakery Ltd.', contactFirstName: 'Sam', tierKey: 'saver', freeFor: 'forever' };

console.log('\nThe form');

check('a normal request is accepted; the email is trimmed and lower-cased', () => {
    const v = validateFreeWorkspaceInput(acme);
    assert.ok(v.ok, !v.ok ? v.error : '');
    assert.strictEqual(v.value.email, 'sam@acme.co.uk');
    assert.strictEqual(v.value.freeMonths, null);
});

check('bad email, no company, unknown plan and bad months are refused in plain words', () => {
    for (const bad of [{ email: 'nope' }, { companyName: ' ' }, { tierKey: 'employee' }, { freeFor: 'months', freeMonths: '0' }, { freeFor: 'months', freeMonths: '37' }, { freeFor: 'months', freeMonths: '2.5' }]) {
        const v = validateFreeWorkspaceInput({ ...acme, ...bad });
        assert.ok(!v.ok, `accepted ${JSON.stringify(bad)}`);
    }
    const m = validateFreeWorkspaceInput({ ...acme, freeFor: 'months', freeMonths: '6' });
    assert.ok(m.ok && m.value.freeMonths === 6);
});

console.log('\nThe code and coupon');

check('the code is readable, unique-ish, and passes the Coupons rules', () => {
    let i = 0;
    const seq = [0, 0.5, 0.99, 0.1];
    const code = freeWorkspaceCode('Acme Bakery Ltd.', () => seq[i++ % seq.length]);
    assert.match(code, /^FREE-ACMEBAKERYLT-[A-Z2-9]{4}$/);
    assert.ok(code.length <= 30);
    assert.match(freeWorkspaceCode('???'), /^FREE-WORKSPACE-/);
});

check('the coupon is 100% off, single use, forever or for N months — and valid as a Coupons input', () => {
    const v = validateFreeWorkspaceInput(acme);
    assert.ok(v.ok);
    const c = freeWorkspaceCoupon(v.value, 'FREE-ACME-AB12', 'admin@bms');
    assert.strictEqual(c.percentOff, 100);
    assert.strictEqual(c.maxRedemptions, 1);
    assert.strictEqual(c.duration, 'forever');
    assert.ok(c.name.length <= 40);
    const again = validateCouponInput({ name: c.name, code: c.code, discountType: 'percent', discountValue: 100, duration: c.duration, maxRedemptions: 1 });
    assert.ok(again.ok, !again.ok ? again.error : '');

    const six = validateFreeWorkspaceInput({ ...acme, freeFor: 'months', freeMonths: 6 });
    assert.ok(six.ok);
    const c6 = freeWorkspaceCoupon(six.value, 'FREE-ACME-AB12');
    assert.strictEqual(c6.duration, 'repeating');
    assert.strictEqual(c6.durationInMonths, 6);
});

console.log('\nThe email');

check('"free for" reads naturally, and says what happens after', () => {
    assert.strictEqual(freeForLine(null, 29), 'free for as long as you’re with us');
    assert.match(freeForLine(6, 29), /^free for 6 months \(then £29 a month/);
    assert.match(freeForLine(1, 29.5), /^free for 1 month \(then £29\.50 a month/);
});

check('the link is the sign-up page with ?free=1, and the email needs no code', () => {
    assert.strictEqual(freeSignUpUrl('https://bemoreswan.com/'), 'https://bemoreswan.com/register.html?free=1');
    const vars = freeWorkspaceEmailVars({ contactFirstName: null, companyName: 'Acme', email: 'a@b.co', planName: 'The Workflow Saver', freeMonths: null, monthlyPriceGbp: 29, baseUrl: 'https://x.test' });
    assert.strictEqual(vars.link.action_url, 'https://x.test/register.html?free=1');
    assert.strictEqual(vars.user.first_name, '');
    const catalog = read('src/utils/email-templates-catalog.ts');
    const entry = catalog.slice(catalog.indexOf("triggerKey: 'free_workspace_invite'"), catalog.indexOf("triggerKey: 'beta_ending_notice'"));
    assert.ok(entry.length > 0, 'free_workspace_invite is not in the email catalog');
    for (const v of ['workspace.name', 'free.plan_name', 'free.free_for', 'free.email']) assert.ok(entry.includes(`{{${v}}}`), `${v} not in the email`);
    assert.ok(entry.includes("button('Set up my workspace', 'link.action_url')"));
    assert.ok(/transactional: true/.test(entry));
    const varsList = read('src/utils/email-template.ts');
    for (const v of ['free.plan_name', 'free.free_for', 'free.email']) assert.ok(varsList.includes(`key: '${v}'`), `${v} not offered in Comms`);
});

check('the checkout link carries the plan and the code', () => {
    assert.strictEqual(freeCheckoutPath({ tierKey: 'buster', code: 'FREE-ACME-AB12' }), '/checkout.html?tier=buster&promo=FREE-ACME-AB12');
    assert.strictEqual(stripeLivemode('sk_test_x'), false);
    assert.strictEqual(stripeLivemode('sk_live_x'), true);
    assert.strictEqual(stripeLivemode(''), false);
});

console.log('\nSign-up, login and the lock');

check('register.ts: an invited email gets past the lock and is sent to its plan', () => {
    const reg = read('netlify/functions/register.ts');
    assert.ok(/const freeInvite = partnerInvite \? null : await findOpenFreeInvite\(db, email\);/.test(reg));
    assert.ok(/if \(freeInvite\) \{ isBeta = false; planTier = freeInvite\.tierKey; \}/.test(reg));
    assert.ok(/!isBeta && !partnerInvite && !freeInvite && await isRegistrationLocked\(\)/.test(reg), 'the lock must not stop an invited email');
    assert.ok(reg.indexOf('findOpenFreeInvite(db, email)') < reg.indexOf('await isRegistrationLocked()'), 'the invite must be checked before the lock');
    assert.ok(/markFreeInviteRegistered\(db, freeInvite\.id, resultUser\.id\)/.test(reg));
});

check('verify.ts: the checkout link gets the code, and the plan picker is skipped for an invite', () => {
    const v = read('netlify/functions/verify.ts');
    assert.ok(/freeInvite && freeInvite\.tierKey === pendingTier\s*\? freeCheckoutPath\(freeInvite\)/.test(v));
    const unfinished = v.indexOf('findUnfinishedFreeInvite(db, user, activeOrg?.organisationId)');
    assert.ok(unfinished > 0 && v.indexOf('if (hasActivePlan) {') > 0);
    assert.ok(unfinished < v.indexOf('if (hasActivePlan) {'), 'the automatic trial is an active plan: checked after it, a returning invitee lands on the dashboard');
});

check('the invite page says "workspace", not "trial", on its button, before and after an error', () => {
    const page = read('register.html');
    assert.ok(page.includes("const SUBMIT_LABEL = IS_FREE_INVITE ? 'Verify Email & Set Up My Workspace' : 'Verify Email & Start My Free Trial';"));
    assert.ok(page.includes('submitBtn.innerText = SUBMIT_LABEL;'));
});

check('an uninvited email on the invite link is told so, before any account is made', () => {
    const reg = read('netlify/functions/register.ts');
    const at = reg.indexOf('if (body.freeInvite === true && !partnerInvite && !freeInvite)');
    assert.ok(at > 0 && at < reg.indexOf('await isRegistrationLocked()') && at < reg.indexOf("phase = 'duplicate-check'"));
    const page = read('register.html');
    assert.strictEqual(page.split('freeInvite: IS_FREE_INVITE || undefined').length - 1, 2, 'both the form and "create a separate workspace" must say where they came from');
    assert.ok(page.includes('} else if (data.notInvited) {'));
});

check('the edge lock lets ?free=1 through to the page (register.ts holds the real check)', () => {
    const edge = read('netlify/edge-functions/auth-guard.ts');
    assert.ok(/url\.searchParams\.get\('free'\) !== '1'\) \{\s*return Response\.redirect\(new URL\('\/waitlist\.html'/.test(edge));
    const page = read('register.html');
    assert.ok(/const IS_FREE_INVITE = new URLSearchParams\(window\.location\.search\)\.get\('free'\) === '1';/.test(page));
});

check('invite lookups never break sign-up or login when the table is missing', () => {
    const u = read('src/utils/free-workspace-invites.ts');
    const find = u.slice(u.indexOf('export async function findOpenFreeInvite'), u.indexOf('export async function markFreeInviteRegistered'));
    assert.ok(/catch \(err\)[\s\S]*return null;/.test(find));
    assert.ok(/isNull\(freeWorkspaceInvites\.cancelledAt\)/.test(find) && /eq\(billingCoupons\.isActive, true\)/.test(find), 'a cancelled invite or switched-off code must not count');
});

console.log('\nThe admin function and page');

const fn = read('netlify/functions/admin-free-workspaces.ts');
const admin = read('admin.html');

check('gated on manage_coupons, live Stripe key only, impersonation and sandbox refused', () => {
    assert.ok(fn.includes("requirePermission(admin?.role, 'manage_coupons')"));
    assert.ok(fn.includes("process.env.STRIPE_SECRET_KEY"));
    assert.ok(fn.includes("tok.scope === 'impersonate'"));
    assert.ok(fn.includes("=== 'sandbox'"));
});

check('create: refuses an existing account or open invite before touching Stripe, rolls back an orphan coupon', () => {
    const create = fn.slice(fn.indexOf('// ── Preview or create'));
    const stripeAt = create.indexOf('stripe.coupons.create');
    assert.ok(create.indexOf('That email already has a Be More Swan account') < stripeAt);
    assert.ok(create.indexOf('already has a free workspace invite') < stripeAt);
    assert.ok(/promotionCodes\.create[\s\S]*catch[\s\S]*stripe\.coupons\.del\(coupon\.id\)/.test(create));
    assert.ok(create.indexOf("if (body.action === 'preview')") < stripeAt, 'preview must not make a coupon');
});

check('cancel switches the code off in Stripe before marking the invite', () => {
    const cancel = fn.slice(fn.indexOf('// Cancel: switch the code off'));
    assert.ok(cancel.indexOf('promotionCodes.update') < cancel.indexOf('cancelledAt: now'));
});

check('every action is in the admin audit log', () => {
    for (const a of ['free_workspace_invite', 'free_workspace_resend', 'free_workspace_cancel']) {
        assert.ok(fn.includes(`action: '${a}'`), `${a} is not logged`);
        assert.ok(read('src/utils/admin-audit.ts').includes(`'${a}'`), `${a} is not an AdminAction`);
    }
});

check('the button sits on Workspaces, shown only with manage_coupons; the modal is outside <main>', () => {
    assert.ok(admin.includes('id="fw-open"') && admin.includes('onclick="fwOpen()"'));
    assert.ok(/function _fwInit\(\) \{\s*const can = _can\('manage_coupons'\);/.test(admin));
    assert.ok(/function loadWorkspaces\(\) \{\s*_fwInit\(\);/.test(admin));
    assert.ok(admin.indexOf('id="fw-modal"') > admin.indexOf('</main>'), 'fw-modal must live outside <main>');
    assert.ok(/fwCreate[\s\S]*?window\.confirmModal\(/.test(admin), 'creating emails a customer — it must ask first');
    assert.ok(admin.includes("fw-preview-frame').src = 'data:text/html"), 'a sandboxed srcdoc frame renders blank in Edge');
});

check('the migration matches the schema', () => {
    const sqlText = read('db/z-free-workspace-invites.sql');
    const schema = read('db/schema.ts');
    for (const col of ['email', 'company_name', 'contact_first_name', 'tier_key', 'coupon_id', 'livemode', 'last_sent_at', 'registered_user_id', 'registered_at', 'cancelled_at']) {
        assert.ok(sqlText.includes(col) && schema.includes(`"${col}"`), `${col} missing from the SQL or schema.ts`);
    }
    assert.ok(/CREATE TABLE IF NOT EXISTS free_workspace_invites/.test(sqlText));
});

console.log('\nThe code works only for the invited email');

check('a code tied to a customer is for that email only; an open code is for anyone', () => {
    assert.strictEqual(promoCodeIsForSomeoneElse(null, 'sam@acme.co.uk'), false);
    assert.strictEqual(promoCodeIsForSomeoneElse({ email: 'sam@acme.co.uk' }, 'sam@acme.co.uk'), false);
    assert.strictEqual(promoCodeIsForSomeoneElse({ email: ' Sam@Acme.co.uk ' }, 'sam@acme.co.uk'), false, 'case and spaces do not matter');
    assert.strictEqual(promoCodeIsForSomeoneElse({ email: 'sam@acme.co.uk' }, 'mallory@evil.test'), true);
    assert.strictEqual(promoCodeIsForSomeoneElse({ email: 'sam@acme.co.uk' }, null), true);
    assert.strictEqual(promoCodeIsForSomeoneElse({ email: null }, 'sam@acme.co.uk'), true, 'a customer with no email cannot vouch for anyone');
    assert.strictEqual(promoCodeIsForSomeoneElse({ email: 'sam@acme.co.uk', deleted: true }, 'sam@acme.co.uk'), true);
    assert.strictEqual(promoCodeIsForSomeoneElse('cus_123', 'sam@acme.co.uk'), true, 'an unexpanded id is never treated as open');
});

check('the admin function restricts the Stripe promotion code to a customer with the invited email', () => {
    const fn = read('netlify/functions/admin-free-workspaces.ts');
    assert.ok(fn.includes('stripe.customers.list({ email: input.email, limit: 1 })'), 'reuse a customer that already has this email');
    assert.ok(/stripe\.customers\.create\(\{\s*email: input\.email/.test(fn), 'otherwise make one for the invited email');
    assert.ok(fn.includes('promotionCodes.create({ ...stripePromotionCodeParams(c, coupon.id), customer: customerId })'), 'the code must carry customer:');
    assert.ok(/if \(madeCustomer\) await stripe\.customers\.del\(customerId\)/.test(fn), 'a failed code must not leave a stray customer');
});

check('our checkout refuses a tied code for anyone else, before Stripe does', () => {
    const vp = read('netlify/functions/validate-promo.ts');
    assert.ok(vp.includes("expand: ['data.promotion.coupon', 'data.customer']"), 'validate-promo must expand the customer');
    assert.ok(/if \(promoCode\.customer\) \{[\s\S]{0,300}promoCodeIsForSomeoneElse\(/.test(vp));
    const cs = read('netlify/functions/create-subscription.ts');
    assert.ok(cs.includes("expand: ['promotion.coupon', 'customer']"), 'create-subscription must expand the customer');
    assert.ok(/promoCodeIsForSomeoneElse\(promoCode\.customer as any, user\.email\)/.test(cs));
    assert.ok(cs.indexOf('if (promoForSomeoneElse)') < cs.indexOf('stripe.subscriptions.create('), 'refuse before any subscription is made');
    assert.ok(cs.includes('const reuse = promoCustomer ?? existingCustomers?.data[0] ?? null;'), 'a tied code must be used on its own customer, not the newest with this email');
});

console.log('\nComing back to an unfinished invite');

// Answers each select() in turn: the invite lookup, then the real-plan lookup.
function fakeDb(...answers: unknown[]) {
    let i = 0;
    const chain: any = { from: () => chain, innerJoin: () => chain, where: () => chain, limit: async () => {
        const a = answers[i++];
        if (a instanceof Error) throw a;
        return a;
    } };
    return { db: { select: () => chain } as any, asked: () => i };
}
const openInvite = { id: 1, tierKey: 'saver', code: 'FREE-ACME-AB12', companyName: 'Acme', registeredUserId: 7 };
const sam = { id: 7, email: 'sam@acme.co.uk', organisationId: 3 };
const finish = async (...answers: unknown[]) => { const f = fakeDb(...answers); return { got: await findUnfinishedFreeInvite(f.db, sam, 3), asked: f.asked() }; };
(async () => {
const none = await finish([]);
const trialOnly = await finish([openInvite], []);
const hasPlan = await finish([openInvite], [{ id: 9 }]);
const broken = await finish([openInvite], new Error('boom'));

check('only a trial (or nothing) so far: back to their £0 checkout; a real plan, no invite or a failed read: not', () => {
    assert.strictEqual(trialOnly.got?.code, 'FREE-ACME-AB12');
    assert.strictEqual(hasPlan.got, null, 'the single-use code is spent');
    assert.strictEqual(none.got, null);
    assert.strictEqual(none.asked, 1, 'an ordinary login must not pay for the second lookup');
    assert.strictEqual(broken.got, null, 'a failed lookup must not break login');
});

check('"real plan" leaves out the free plan types', () => {
    const u = read('src/utils/free-workspace-invites.ts');
    const f = u.slice(u.indexOf('export async function findUnfinishedFreeInvite'), u.indexOf('/** Record that the invited person'));
    assert.ok(f.includes('notInArray(plans.planType, [...FREE_PLAN_TYPES])'));
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}\n`);
})();
