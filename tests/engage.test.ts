// tests/engage.test.ts
// The Social Media assistant's Engage tab: other people's posts worth commenting on, each with a drafted
// comment the user posts themselves, steered by SMART goals, with a weekly report. docs/engage-tab-plan.md.
//
// WHY THIS EXISTS. The owner asked (2026-12-20) for help growing followers by commenting "as a human
// would". The line it must hold is that NOTHING comments, likes or posts for the user — LinkedIn and Meta
// ban automated engagement and restrict accounts caught at it. These pin: no code path calls a platform's
// write API; searches stay on LinkedIn posts and an account search keeps only that account's posts; one
// post is one row; goals steer the drafts and the daily split; the report never invents a follower change;
// and the tab is behind its feature flag end to end.
//
// Run:  npx tsx tests/engage.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
    ENGAGE_FLAG, ENGAGE_GOAL_METRICS, MAX_ACCOUNTS, MAX_TOPICS, buildWeeklyReport, clampDailyLimit, commentRules,
    displayNameFromSlug, engageGoalFocus, engageQueries, goalSteeringBlock, goalUrgency, normaliseAccount, normaliseAccounts,
    normalisePostUrl, normaliseTopics, plainComment, postAuthorSlug, postedAgeDays, unreadableAccounts, type EngageGoal,
    accountsFor, captionTitle, facebookPlaceLabel, normaliseFacebookPlaces, normaliseInstagramAccount, normaliseInstagramPostUrl,
    normalisePastedUrl, unreadableFacebookPlaces, facebookGroupsFromResults, linkedinAuthorsFromResults,
} from '../src/config/engage';
import { renderTeamFeatures, type MentorSnapshotData } from '../src/utils/mentor-snapshot';
import { keepByShare } from '../src/utils/engage';
import { classifyGraphError, postsFromDiscovery } from '../src/utils/engage-instagram';
import { alignVerdicts, clampVerdict, engageBusinessBlock } from '../src/lib/engage-triage';
import { getGoalMetric } from '../src/config/goal-metrics';
import { DEFAULT_TASK_WEIGHTS, WORK_KIND_LABELS } from '../src/config/task-weights';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void) {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); }
}
const root = path.resolve(__dirname, '..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');

const goal = (metricKey: string, status: EngageGoal['status'], extra: Partial<EngageGoal> = {}): EngageGoal => ({
    metricKey, label: getGoalMetric(metricKey)?.label ?? metricKey, status, isPrimary: false, latestValue: 100, targetValue: 200, ...extra,
});

console.log('\n──── nothing posts for the user ────');

check('no Engage file calls a platform write API or signs in as anyone', () => {
    for (const f of ['src/utils/engage.ts', 'src/lib/engage-triage.ts', 'src/config/engage.ts', 'netlify/functions/engage.ts',
        'netlify/functions/run-engage-scan-background.ts', 'netlify/functions/dispatch-engage-scans.ts', 'src/components/assistant-engage.js']) {
        const src = read(f);
        assert.ok(!/api\.linkedin\.com|graph\.facebook\.com|graph\.instagram\.com/.test(src), `${f} must not call a platform API`);
        assert.ok(!/socialActions|\/comments['"`]|\/likes['"`]|replyToComment|publish(Facebook|Instagram|LinkedIn)/i.test(src), `${f} must not comment, like or publish`);
        assert.ok(!/getSecret|vault/i.test(src), `${f} must not read anyone's tokens`);
    }
});

check('the Instagram reader only ever GETs Business Discovery', () => {
    const src = read('src/utils/engage-instagram.ts');
    const fetches = src.match(/fetch\(/g) ?? [];
    assert.strictEqual(fetches.length, 1, 'exactly one network call');
    assert.match(src, /method: 'GET'/);
    assert.match(src, /business_discovery\.username\(/);
    assert.ok(!/method: '(POST|DELETE|PUT)'|\/comments|\/likes|\/media_publish|\/replies|getSecret|vault/i.test(src), 'no writes');
});

check('the card copies and opens; the user marks it commented', () => {
    const ui = read('src/components/assistant-engage.js');
    assert.match(ui, /Copy comment &amp; open post/);
    assert.match(ui, /navigator\.clipboard\.writeText/);
    assert.match(ui, /window\.open\(t\.url, '_blank', 'noopener'\)/);
    assert.match(ui, /Mark commented/);
    assert.match(ui, /You post, not us/);
});

check('the comment rules forbid selling, links, empty praise and invented experience', () => {
    const r = commentRules('Acme Bakery');
    assert.match(r, /Never sell/);
    assert.match(r, /never add a link/);
    assert.match(r, /Great post!/);
    assert.match(r, /Never invent/);
    assert.match(r, /Never mention AI/);
    assert.match(r, /Acme Bakery/);
});

console.log('\n──── topics, accounts and searches ────');

check('topics are trimmed, de-duplicated, stripped of quotes and capped', () => {
    assert.deepStrictEqual(normaliseTopics(['  small   business ', 'Small Business', '"hiring"', '']), ['small business', 'hiring']);
    assert.strictEqual(normaliseTopics(Array.from({ length: 9 }, (_, i) => `t${i}`)).length, MAX_TOPICS);
    assert.deepStrictEqual(normaliseTopics('a\nb'), ['a', 'b']);
});

check('accounts read from any LinkedIn address the user pastes', () => {
    assert.strictEqual(normaliseAccount('https://www.linkedin.com/in/jane-doe/'), 'linkedin:jane-doe');
    assert.strictEqual(normaliseAccount('uk.linkedin.com/in/Jane-Doe?trk=x'), 'linkedin:jane-doe');
    assert.strictEqual(normaliseAccount('linkedin.com/company/acme-ltd/posts/'), 'linkedin:acme-ltd');
    assert.strictEqual(normaliseAccount('https://www.linkedin.com/posts/jane-doe_great-thing-activity-123'), 'linkedin:jane-doe');
    assert.strictEqual(normaliseAccount('@jane-doe'), 'linkedin:jane-doe');
    assert.strictEqual(normaliseAccount('jane-doe'), 'linkedin:jane-doe');
    assert.strictEqual(normaliseAccount('https://instagram.com/jane'), null);
    assert.strictEqual(normaliseAccount('Jane Doe'), null);
    assert.strictEqual(normaliseAccount('linkedin.com/feed/'), null);
});

check('unreadable accounts are reported, and the list is capped and de-duplicated', () => {
    assert.deepStrictEqual(unreadableAccounts(['jane-doe', 'Jane Doe', ' ']), ['Jane Doe']);
    assert.deepStrictEqual(normaliseAccounts(['jane-doe', 'linkedin.com/in/jane-doe']), ['linkedin:jane-doe']);
    assert.strictEqual(normaliseAccounts(Array.from({ length: 15 }, (_, i) => `person-${i}`)).length, MAX_ACCOUNTS);
});

check('one search per topic and account, LinkedIn posts only', () => {
    const q = engageQueries(['small business marketing'], ['linkedin:jane-doe']);
    assert.deepStrictEqual(q, [
        { query: 'site:linkedin.com/posts small business marketing', matched: 'small business marketing', reason: 'in_niche' },
        { query: 'site:linkedin.com/posts inurl:jane-doe', matched: 'linkedin:jane-doe', reason: 'watched_account' },
    ]);
});

check('only LinkedIn post URLs are kept, normalised so one post is one row', () => {
    assert.strictEqual(normalisePostUrl('https://www.linkedin.com/posts/jane-doe_tip-activity-71234-abcd?utm_source=x#c'), 'https://linkedin.com/posts/jane-doe_tip-activity-71234-abcd');
    assert.strictEqual(normalisePostUrl('https://uk.linkedin.com/posts/jane-doe_tip-activity-71234-abcd/'), 'https://linkedin.com/posts/jane-doe_tip-activity-71234-abcd');
    assert.strictEqual(normalisePostUrl('https://www.linkedin.com/in/jane-doe'), null);
    assert.strictEqual(normalisePostUrl('https://www.linkedin.com/pulse/some-article'), null);
    assert.strictEqual(normalisePostUrl('https://evil.example/linkedin.com/posts/a_b'), null);
    assert.strictEqual(postAuthorSlug('https://linkedin.com/posts/Jane-Doe_tip-activity-1'), 'jane-doe');
    assert.strictEqual(displayNameFromSlug('jane-doe-4b2a1'), 'Jane Doe');
    assert.strictEqual(displayNameFromSlug(null), null);
});

check('an account search keeps only that account\'s own posts', () => {
    const src = read('src/utils/engage.ts');
    assert.match(src, /s\.q\.reason === 'watched_account' && authorSlug !== s\.q\.matched\.replace\(\/\^linkedin:\/, ''\)/);
});

check('post age reads Google\'s labels', () => {
    const now = new Date('2026-12-20T12:00:00Z');
    assert.strictEqual(postedAgeDays('3 days ago', now), 3);
    assert.strictEqual(postedAgeDays('2 weeks ago', now), 14);
    assert.strictEqual(postedAgeDays('5 hours ago', now)! < 1, true);
    assert.strictEqual(Math.floor(postedAgeDays('14 Dec 2026', now)!), 6);
    assert.strictEqual(postedAgeDays(null, now), null);
    assert.strictEqual(postedAgeDays('sometime', now), null);
});

check('the daily limit is clamped', () => {
    assert.strictEqual(clampDailyLimit(0), 1);
    assert.strictEqual(clampDailyLimit(99), 20);
    assert.strictEqual(clampDailyLimit('abc', 8), 8);
    assert.strictEqual(clampDailyLimit(7.6), 8);
});

console.log('\n──── SMART goals ────');

check('every Engage goal metric is a real catalog metric', () => {
    for (const k of Object.keys(ENGAGE_GOAL_METRICS)) assert.ok(getGoalMetric(k), `${k} is not in goal-metrics.ts`);
});

check('urgency orders off track > at risk > waiting > on track', () => {
    assert.ok(goalUrgency('off_track') > goalUrgency('at_risk'));
    assert.ok(goalUrgency('at_risk') > goalUrgency('pending'));
    assert.ok(goalUrgency('pending') > goalUrgency('on_track'));
});

check('the most urgent movable goal steers; primary breaks ties; others are ignored', () => {
    const f = engageGoalFocus([
        goal('content_published', 'off_track'),
        goal('instagram_followers', 'on_track', { isPrimary: true }),
        goal('linkedin_followers', 'at_risk'),
    ], 8);
    assert.strictEqual(f.goal?.metricKey, 'linkedin_followers');
    const tie = engageGoalFocus([goal('instagram_reach', 'at_risk'), goal('linkedin_followers', 'at_risk', { isPrimary: true })], 8);
    assert.strictEqual(tie.goal?.metricKey, 'linkedin_followers');
    assert.strictEqual(engageGoalFocus([goal('content_published', 'off_track')], 8).goal, null);
});

check('the daily limit is split by how far behind each platform is, at least one each, summing to the limit', () => {
    const goals = [goal('linkedin_followers', 'off_track'), goal('instagram_followers', 'on_track')];
    const f = engageGoalFocus(goals, 10, ['linkedin', 'instagram']);
    assert.strictEqual((f.allocation.linkedin ?? 0) + (f.allocation.instagram ?? 0), 10);
    assert.ok((f.allocation.linkedin ?? 0) > (f.allocation.instagram ?? 0));
    assert.ok((f.allocation.instagram ?? 0) >= 1);
    const one = engageGoalFocus([], 1, ['linkedin', 'instagram', 'facebook']);
    assert.strictEqual(Object.values(one.allocation).reduce((n, v) => n + (v ?? 0), 0), 1);
    assert.deepStrictEqual(engageGoalFocus([], 8, ['linkedin']).allocation, { linkedin: 8 });
    assert.deepStrictEqual(engageGoalFocus([], 8).allocation, { linkedin: 4, instagram: 4 });
});

check('the steering block names the goal and its angle, never its numbers', () => {
    const b = goalSteeringBlock(engageGoalFocus([goal('linkedin_followers', 'off_track', { title: 'Reach 2k', latestValue: 1234, targetValue: 2000 })], 8));
    assert.match(b, /LinkedIn Followers/);
    assert.match(b, /Reach 2k/);
    assert.match(b, /Never ask anyone to follow/);
    assert.ok(!/1234|2000|off_track|off track/i.test(b));
    assert.strictEqual(goalSteeringBlock({ goal: null, allocation: {} }), '');
});

console.log('\n──── the model\'s answer ────');

check('verdicts are clamped and comments made plain', () => {
    assert.deepStrictEqual(clampVerdict({ score: 140, why: ' good\n fit ', comment: '**Strong** point — `tip`' }), { score: 100, why: 'good fit', comment: 'Strong point — tip' });
    assert.strictEqual(clampVerdict({ score: 'x' }), null);
    assert.strictEqual(clampVerdict({ score: 40, comment: '   ' })!.comment, null);
    assert.strictEqual(plainComment('x'.repeat(2000)).length, 1250);
});

check('the business block carries knowledge and rules, never the website pages', () => {
    const b = engageBusinessBlock({ businessName: 'Acme', businessDescription: 'Bakes bread', knowledgeBlock: 'KNOW', rulesBlock: 'RULES', siteDirectoryBlock: 'PAGES' } as any);
    assert.match(b, /Acme/); assert.match(b, /KNOW/); assert.match(b, /RULES/);
    assert.ok(!/PAGES/.test(b));
});

console.log('\n──── the weekly report ────');

const now = new Date('2026-12-20T09:00:00Z');

check('follower change compares with the snapshot nearest a week ago, and says nothing without one', () => {
    const r = buildWeeklyReport({
        now, insights: {}, commentsThisWeek: [], commentsLastWeek: 0, goals: [],
        snapshots: [
            { takenOn: '2026-12-20', followers: { linkedin: 520, instagram: 300 } },
            { takenOn: '2026-12-13', followers: { linkedin: 500 } },
            { takenOn: '2026-12-10', followers: { linkedin: 400, instagram: 100 } },
        ],
    });
    assert.deepStrictEqual(r.followers.map((f) => [f.platform, f.now, f.change]), [['instagram', 300, null], ['linkedin', 520, 20]]);
    const fresh = buildWeeklyReport({ now, insights: {}, commentsThisWeek: [], commentsLastWeek: 0, goals: [], snapshots: [{ takenOn: '2026-12-20', followers: { linkedin: 520 } }] });
    assert.strictEqual(fresh.followers[0].change, null, 'no week-old snapshot = baseline, never a zero');
});

check('comments are counted per platform, posts compared with the week before', () => {
    const r = buildWeeklyReport({
        now, snapshots: [], goals: [],
        commentsThisWeek: [{ platform: 'linkedin' }, { platform: 'linkedin' }], commentsLastWeek: 1,
        insights: { linkedin: { thisWeek: { posts: 2, reach: 900, interactions: 40 }, lastWeek: { posts: 2, reach: 600, interactions: 50 } } },
    });
    assert.deepStrictEqual(r.comments, { total: 2, lastWeek: 1, byPlatform: { linkedin: 2 } });
    assert.strictEqual(r.posts[0].reachChange, 300);
    assert.strictEqual(r.posts[0].interactionsChange, -10);
    assert.strictEqual(r.periodStart, '2026-12-13');
});

check('goal progress is shown, and the advice follows the goal that is behind', () => {
    const r = buildWeeklyReport({
        now, snapshots: [], insights: {}, commentsThisWeek: [{ platform: 'linkedin' }], commentsLastWeek: 0,
        goals: [goal('linkedin_followers', 'off_track', { latestValue: 500, targetValue: 2000 })],
    });
    assert.strictEqual(r.goals[0].progressPct, 25);
    assert.match(r.suggestion, /LinkedIn Followers is off track/);
    const none = buildWeeklyReport({ now, snapshots: [], insights: {}, commentsThisWeek: [], commentsLastWeek: 0, goals: [] });
    assert.match(none.suggestion, /No comments marked as posted/);
});

console.log('\n──── wiring and the flag ────');

check('the endpoint, the worker and the daily tick all check the engage_tab flag', () => {
    assert.strictEqual(ENGAGE_FLAG, 'engage_tab');
    assert.match(read('netlify/functions/engage.ts'), /isEngageEnabled\(orgId\)[\s\S]*404/);
    const util = read('src/utils/engage.ts');
    assert.match(util, /export async function runScan[\s\S]*isEngageEnabled\(orgId\)/);
    assert.match(util, /export async function dispatchDueScans[\s\S]*isEngageEnabled\(r\.organisationId\)/);
    assert.match(read('db/z-engage.sql'), /'engage_tab', false, 0/);
});

check('Join conversations is hidden until the server says yes', () => {
    const html = read('assistant-detail.html');
    assert.match(html, /<div id="engagement-join" class="hidden">\s*<div id="engage-host"><\/div>/);
    assert.match(html, /<div id="engagement-switch" class="hidden"><\/div>/);
    assert.match(read('src/components/assistant-engage.js'), /available: state\.loaded && !state\.off/);
    assert.match(read('src/components/assistant-engagement.js'), /if \(!s\.eng\) return 'replies';/);
    assert.match(read('src/components/assistant-engage.js'), /state\.off = err\.code === 'off'/);
    assert.match(read('src/components/assistant-dashboard-registry.js'), /engageTab: \{ label: 'Engage' \}/);
    assert.match(read('workspace.html'), /<script src="\/src\/components\/assistant-engage\.js"><\/script>/);
    assert.match(read('assistants.js'), /window\.AssistantEngage\?\.init\(/);
});

check('the daily scan is scheduled on production and poked on staging', () => {
    assert.match(read('netlify.toml'), /\[functions\.dispatch-engage-scans\]\n\s+schedule = "55 6 \* \* \*"/);
    assert.match(read('.github/workflows/staging-crons.yml'), /run-engage-scan-dispatch\s+21600/);
});

check('a scan is one task, named for what it is', () => {
    assert.strictEqual(DEFAULT_TASK_WEIGHTS.engage_scan, 1);
    assert.strictEqual(WORK_KIND_LABELS.engage_scan, 'Engage scans');
    assert.match(read('db/z-task-costs.sql'), /\(1, 'engage_scan', 1\)/);
    assert.match(read('src/utils/engage.ts'), /recordCompletedWork\(db, orgId, 'engage_scan'/);
});

check('every suggestion read and write is scoped to the organisation and the assistant', () => {
    const util = read('src/utils/engage.ts');
    const writers = util.match(/db\.update\(engageSuggestions\)[\s\S]*?\.where\([^;]*/g) ?? [];
    assert.ok(writers.length >= 3);
    for (const w of writers) {
        if (/eq\(engageSuggestions\.id, row\.id\)/.test(w)) continue;   // redraft: row loaded org+assistant-scoped just before
        assert.match(w, /engageSuggestions\.organisationId, organisationId/);
        assert.match(w, /engageSuggestions\.aiAssistantId, assistantId/);
    }
});

console.log('\n──── review fixes ────');

check('verdicts are matched to posts by index, so a skipped post never shifts the comments', () => {
    const v = (index: number | undefined, score: number) => ({ ...(index === undefined ? {} : { index }), score, why: 'w', comment: `c${score}` });
    // The model skipped post 7 of 6..8: post 8's comment stays on post 8.
    const got = alignVerdicts([v(6, 70), v(8, 90)], 3, 6);
    assert.strictEqual(got[0]?.comment, 'c70');
    assert.strictEqual(got[1], null);
    assert.strictEqual(got[2]?.comment, 'c90');
    // No indexes: trusted by position only when the count matches.
    assert.strictEqual(alignVerdicts([v(undefined, 60), v(undefined, 61)], 2, 0)[1]?.comment, 'c61');
    assert.deepStrictEqual(alignVerdicts([v(undefined, 60)], 2, 0), [null, null]);
});

check('a scan whose every search failed says so and charges nothing', () => {
    const util = read('src/utils/engage.ts');
    assert.match(util, /searches\.every\(\(s\) => 'failed' in s\)\) \{\s*summary\.error = [^;]+;\s*return;/);
    // The early return sits before the task is recorded.
    assert.ok(util.indexOf("'failed' in s") < util.indexOf("recordCompletedWork(db, orgId, 'engage_scan'"));
});

check('"Find posts now" refuses a paused or archived assistant', () => {
    assert.match(read('src/utils/engage.ts'), /export async function startScan[\s\S]*?lifecycleStatus[\s\S]*?code: 'not_working'/);
    assert.match(read('netlify/functions/engage.ts'), /not_working: 409/);
});

console.log('\n──── Instagram, Facebook and pasted posts ────');

check('Instagram accounts read from @handles and profile links, not post links', () => {
    assert.strictEqual(normaliseInstagramAccount('@Acme.Studio'), 'instagram:acme.studio');
    assert.strictEqual(normaliseInstagramAccount('https://www.instagram.com/acme_studio/?hl=en'), 'instagram:acme_studio');
    assert.strictEqual(normaliseInstagramAccount('instagram.com/p/ABC123'), null);
    assert.strictEqual(normaliseInstagramAccount('bad..name'), null);
    assert.deepStrictEqual(unreadableAccounts(['@ok', 'not a handle!'], 'instagram'), ['not a handle!']);
});

check('LinkedIn and Instagram accounts share one list, capped per platform', () => {
    const mixed = normaliseAccounts([...Array.from({ length: 12 }, (_, i) => `li-name-${i}`), 'instagram:acme']);
    assert.strictEqual(accountsFor(mixed, 'linkedin').length, MAX_ACCOUNTS);
    assert.deepStrictEqual(accountsFor(mixed, 'instagram'), ['instagram:acme']);
    // Only LinkedIn accounts become Google searches.
    assert.ok(engageQueries([], mixed).every((q) => q.query.includes('linkedin.com')));
});

check('Facebook groups and Pages are kept as clean links', () => {
    assert.deepStrictEqual(normaliseFacebookPlaces(['https://www.facebook.com/groups/smallbizuk/?ref=share', 'facebook.com/AcmeBakery', 'facebook.com/groups/smallbizuk']),
        ['https://facebook.com/groups/smallbizuk', 'https://facebook.com/AcmeBakery']);
    assert.deepStrictEqual(unreadableFacebookPlaces(['https://example.com/x', 'facebook.com/marketplace']), ['https://example.com/x', 'facebook.com/marketplace']);
    assert.strictEqual(facebookPlaceLabel('https://facebook.com/groups/smallbizuk'), 'smallbizuk (group)');
});

check('a pasted post address is recognised on all three platforms', () => {
    assert.deepStrictEqual(normalisePastedUrl('https://www.linkedin.com/posts/jane-doe_hiring-activity-123/'), { url: 'https://linkedin.com/posts/jane-doe_hiring-activity-123', platform: 'linkedin' });
    assert.strictEqual(normalisePastedUrl('https://www.instagram.com/acme/p/Cx_1/')?.url, 'https://instagram.com/p/Cx_1');
    assert.strictEqual(normalisePastedUrl('facebook.com/groups/smallbizuk/posts/987')?.platform, 'facebook');
    assert.strictEqual(normalisePastedUrl('https://facebook.com/'), null);
    assert.strictEqual(normalisePastedUrl('https://example.com/post'), null);
    assert.strictEqual(normaliseInstagramPostUrl('https://instagram.com/reel/AbC/'), 'https://instagram.com/reel/AbC');
});

check('Business Discovery answers become cards; errors become plain words', () => {
    const posts = postsFromDiscovery('acme', { business_discovery: { username: 'Acme', media: { data: [
        { permalink: 'https://www.instagram.com/p/AAA/', caption: 'First line\nmore', timestamp: '2026-12-18T10:00:00+0000', like_count: 4, comments_count: 1 },
        { caption: 'no permalink' },
    ] } } });
    assert.strictEqual(posts.length, 1);
    assert.strictEqual(posts[0].title, 'First line');
    assert.strictEqual(posts[0].username, 'acme');
    assert.strictEqual(captionTitle(''), 'Instagram post');
    assert.strictEqual(classifyGraphError({ code: 190 }), 'token');
    assert.strictEqual(classifyGraphError({ code: 10 }), 'permission');
    assert.strictEqual(classifyGraphError({ code: 4 }), 'rate_limited');
    assert.strictEqual(classifyGraphError({ code: 110 }), 'not_business_account');
    assert.strictEqual(classifyGraphError(null), 'failed');
});

check('pasting a post is metered, charged and sends nothing to the platform', () => {
    const util = read('src/utils/engage.ts');
    assert.match(util, /export async function draftFromPaste[\s\S]*meterInteraction\(/);
    assert.match(util, /export async function draftFromPaste[\s\S]*chargeHelper\(/);
    assert.match(read('netlify/functions/engage.ts'), /action === 'draft_from_paste'/);
    assert.match(read('db/z-engage.sql'), /'in_niche', 'watched_account', 'conversation', 'pasted'/);
});

check('a pasted Facebook address must name one post, and keeps the id that says which', () => {
    assert.strictEqual(normalisePastedUrl('https://www.facebook.com/photo/?fbid=123&set=a.9')?.url, 'https://facebook.com/photo?fbid=123');
    assert.notStrictEqual(normalisePastedUrl('facebook.com/photo/?fbid=123')?.url, normalisePastedUrl('facebook.com/photo/?fbid=999')?.url);
    assert.strictEqual(normalisePastedUrl('https://www.facebook.com/watch/?v=555')?.url, 'https://facebook.com/watch?v=555');
    assert.strictEqual(normalisePastedUrl('https://m.facebook.com/permalink.php?story_fbid=1&id=2&ref=x')?.url, 'https://facebook.com/permalink.php?story_fbid=1&id=2');
    assert.strictEqual(normalisePastedUrl('https://www.facebook.com/groups/smallbiz/?multi_permalinks=77')?.url, 'https://facebook.com/groups/smallbiz?multi_permalinks=77');
    assert.strictEqual(normalisePastedUrl('https://www.facebook.com/AcmeBakery/posts/pfbid02abc')?.url, 'https://facebook.com/AcmeBakery/posts/pfbid02abc');
    for (const bad of ['https://facebook.com/photo', 'https://facebook.com/watch', 'https://facebook.com/login', 'https://facebook.com/AcmeBakery', 'https://facebook.com/groups/smallbiz']) {
        assert.strictEqual(normalisePastedUrl(bad), null, bad);
    }
});

check('a platform’s unused share goes to the next best posts elsewhere, up to the daily limit', () => {
    const j = (platform: string, score: number) => ({ c: { platform }, score });
    // Instagram was given 4 of 8 but had one good post: LinkedIn fills the rest.
    const judged = [j('linkedin', 95), j('linkedin', 90), j('linkedin', 85), j('linkedin', 80), j('linkedin', 75), j('linkedin', 70), j('instagram', 65), j('linkedin', 60), j('linkedin', 58)];
    const kept = keepByShare(judged, { linkedin: 4, instagram: 4 }, 8);
    assert.strictEqual(kept.length, 8);
    assert.strictEqual(kept.filter((x) => x.c.platform === 'instagram').length, 1);
    assert.ok(!kept.some((x) => x.score === 58), 'the worst one is left out');
    assert.strictEqual(keepByShare(judged.slice(0, 2), { linkedin: 4 }, 8).length, 2);
});

check('re-pasting a post already marked Commented keeps it Commented', () => {
    assert.match(read('src/utils/engage.ts'), /status: sql`CASE WHEN \$\{engageSuggestions\.status\} = 'commented' THEN 'commented' ELSE 'new' END`/);
});

// ── "Suggest for me" (2026-12-21: the owner asked for the boxes to be filled from what the assistant knows) ──

check('suggested LinkedIn people come only from real search results, once each', () => {
    const found = linkedinAuthorsFromResults([
        { url: 'https://www.linkedin.com/posts/jane-doe-4b2a1_true-story-activity-1', title: 'Jane on true stories', snippet: 'x' },
        { url: 'https://www.linkedin.com/posts/jane-doe-4b2a1_another-activity-2', title: 'again', snippet: 'y' },
        { url: 'https://www.linkedin.com/in/someone', title: 'a profile, not a post', snippet: '' },
        { url: 'https://example.com/posts/x_y', title: 'not LinkedIn', snippet: '' },
    ]);
    assert.deepStrictEqual(found.map((f) => f.key), ['jane-doe-4b2a1']);
    assert.strictEqual(found[0].label, 'Jane Doe');
});

check('suggested Facebook places are groups found by search, not Pages', () => {
    const found = facebookGroupsFromResults([
        { url: 'https://www.facebook.com/groups/smallbizuk/posts/123', title: 'Small Business UK | Facebook', snippet: '' },
        { url: 'https://www.facebook.com/groups/smallbizuk/', title: 'dup', snippet: '' },
        { url: 'https://www.facebook.com/SomeBrand', title: 'a Page', snippet: '' },
    ]);
    assert.deepStrictEqual(found.map((f) => f.key), ['https://facebook.com/groups/smallbizuk']);
    assert.strictEqual(found[0].label, 'Small Business UK');
});

check('"Suggest for me" saves nothing and offers no account it did not find or confirm', () => {
    const src = read('src/utils/engage.ts');
    const fn = src.slice(src.indexOf('export async function suggestWatch'), src.indexOf('// ── Chat'));
    assert.ok(fn.length > 200);
    assert.ok(!/db\.(insert|update|delete)\(/.test(fn), 'suggestWatch must not write the watch');
    assert.match(fn, /confirmInstagramAccounts\(/);
    assert.match(fn, /linkedinAuthorsFromResults\(/);
    assert.match(fn, /facebookGroupsFromResults\(/);
    const triage = read('src/lib/engage-triage.ts');
    assert.match(triage, /from\.some\(\(c\) => c\.key === k\)/, 'the pick keeps only keys that were offered');
    const ig = read('src/utils/engage-instagram.ts');
    assert.match(ig, /if \(out\.connection\) out\.confirmed = \[\]/, 'a connection problem offers no unchecked names');
});

check('the tab puts suggestions in the boxes as unsaved edits', () => {
    const ui = read('src/components/assistant-engage.js');
    assert.match(ui, /data-eng-suggest/);
    assert.match(ui, /call\('suggest_watch'\)/);
    const fn = ui.slice(ui.indexOf('async function suggestWatch'), ui.indexOf('async function scanNow'));
    assert.ok(!/save_watch/.test(fn), 'Suggest for me must not save');
    assert.match(fn, /state\.watchDraft = next/);
    // What to look for starts folded: the card opens once so the filled boxes and notes are seen.
    assert.match(fn, /state\.openWatchOnce = true/);
    assert.match(ui, /state\.openWatchOnce \? '<span hidden data-fold-open><\/span>'/);
    assert.match(ui, /<\/div>`;\n\s+\/\/ One repaint only[^\n]*\n\s+state\.openWatchOnce = false;/);
});

check('the Social Media chat knows the Engage tab only while the flag is on', () => {
    const src = read('src/utils/engage.ts');
    const fn = src.slice(src.indexOf('export async function buildEngageChatBlock'));
    assert.match(fn, /if \(!\(await isEngageEnabled\(organisationId\)\)\) return null;/);
    assert.match(fn, /Suggest for me/);
    assert.match(fn, /nothing is ever posted/);
    assert.match(read('netlify/functions/chat-orchestrator.ts'), /buildEngageChatBlock\(db, orgId, session\.aiAssistantId\)/);
});

check('the Business Mentor hears about Engage only while the flag is on', () => {
    const team = [{ id: 9, name: 'Felix', roleKey: 'social_media_manager', state: 'active' }] as unknown as MentorSnapshotData['team'];
    const base = { team } as unknown as MentorSnapshotData;
    assert.deepStrictEqual(renderTeamFeatures({ ...base, engage: undefined }), []);
    const notSet = renderTeamFeatures({ ...base, engage: [] }).join('\n');
    assert.match(notSet, /ENGAGE TAB/);
    assert.match(notSet, /Felix's Engage: not set up yet/);
    const on = renderTeamFeatures({ ...base, engage: [{ assistantId: 9, topics: ['true story films'], accounts: 2, places: 1, enabled: true, newCount: 6, commentedThisWeek: 3, lastScannedAt: new Date('2026-12-20T16:29:00Z') }] }).join('\n');
    assert.match(on, /"true story films"/);
    assert.match(on, /6 new posts to comment on; 3 comments made/);
    assert.match(renderTeamFeatures({ ...base, engage: null }).join('\n'), /never assume it isn't set up/);
});

console.log(`\n${passed}/${total} passed`);
if (passed !== total) process.exit(1);
