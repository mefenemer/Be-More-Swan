// tests/discussions.test.ts
// The Lead Generator's Discussions tab: forum threads worth replying to, each with a drafted reply
// the user posts themselves.
//
// WHY THIS EXISTS. The owner asked (2026-10-29) for Reddit-style listening that recommends the
// business. The line it must hold is that NOTHING posts for the user and EVERY reply says it comes
// from the business — automated or undisclosed self-promotion breaks the sites' rules and the DMCC
// Act. These pin: the disclosure line is added in code and never doubled; searches stay on the
// watched site and recent; one thread is one row; the chat card is rebuilt, never trusted; the GUI
// and chat call the same endpoint; and no code path talks to a site's posting API.
//
// Run:  npx tsx tests/discussions.test.ts

import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
    DISCUSSION_SITE_KEYS, MAX_TOPICS, disclosesInline, inlineDisclosurePattern, discussionDisclosure, discussionQuery, hasDisclosure, looksLikeThread,
    normaliseSites, normaliseThreadUrl, normaliseTopics, plainForSite, postedAgeDays, siteForUrl, withDisclosure,
    MAX_OWN_FORUMS, normaliseForumAddress, sitesFromChat, sourceInfo, DISCUSSIONS_ENABLED,
    DEFAULT_DISCUSSION_SITES, SUGGESTED_FORUMS,
} from '../src/config/discussion-sites';
import { buildDiscussionsChatBlock, dispatchDueScans, startScan } from '../src/utils/discussions';
import { TEAM_FEATURES } from '../src/config/team-features';
import { discussionActionFromUiElement } from '../src/utils/chat-discussion-action';
import { SITE_PAGES_IN_DISCUSSIONS, PLATFORM_SITE_PAGES_IN_DISCUSSIONS, businessBlock, discussionAudienceBlock, replyRules, senderIsPlatform, topicSuggestionsFromModel, PLATFORM_WEBSITE_PUBLISH_FACT, PLATFORM_SITE_IMPORT_FACT, PLATFORM_LINK_RULE } from '../src/lib/discussion-triage';
import { renderMentorSnapshot, renderTeamFeatures } from '../src/utils/mentor-snapshot';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void) {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); }
}
const root = path.resolve(__dirname, '..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');

console.log('\n──── the disclosure line ────');

check('every reply ends with exactly one disclosure line naming the business', () => {
    const r = withDisclosure('Try a booking tool with reminders.', 'Petal & Stem');
    assert.ok(r.endsWith('(Full disclosure: I work at Petal & Stem, so I’m biased.)'));
    assert.strictEqual(withDisclosure(r, 'Petal & Stem'), r, 'a redraft must not stack a second line');
    assert.strictEqual((withDisclosure(r, 'Other Ltd').match(/Full disclosure/g) || []).length, 1);
});
check('no business name still discloses an interest', () => {
    assert.match(discussionDisclosure(''), /I sell something in this space/);
});
check('hasDisclosure spots a reply the user stripped it from', () => {
    assert.strictEqual(hasDisclosure(withDisclosure('Hi.', 'X')), true);
    assert.strictEqual(hasDisclosure('Hi, use X.'), false);
});
check('the prompt asks for "I work at …" where the business is named, never a separate disclosure line', () => {
    const r = replyRules({ businessName: 'Petal & Stem' });
    assert.match(r, /say plainly, in the first person, that you work there — for example "I work at Petal & Stem, and …" — never hide it/);
    assert.match(r, /Do NOT add a separate "\(Full disclosure …\)" line, a sign-off or a link( \(one exception below\))?\. If the reply names the business without saying you work there, a disclosure line is added automatically\./);
    assert.doesNotMatch(r, /Do NOT add any disclosure/);
    assert.match(read('src/utils/discussions.ts'), /draftReply: withDisclosure\(plainForSite\(v\.reply, c\.site\), sender\.businessName\)/);
});

// 2026-12-01 owner: drop the "(Full disclosure: …, so I'm biased.)" tagline — say it where the business
// is named instead. The tagline stays as the fallback, so a reply that names the business always says
// who it is from (DMCC Act 2024; Reddit rule 5).
check('a reply that says "I work at …" where it names the business gets no tagline', () => {
    const own = 'Compress your photos first. I work at Petal & Stem, and we deliver same day across Leeds.';
    assert.strictEqual(withDisclosure(own, 'Petal & Stem'), own);
    assert.strictEqual(withDisclosure(`${own}\n\n(Full disclosure: I work at Petal & Stem, so I’m biased.)`, 'Petal & Stem'), own, 'an old tagline is taken off once the words disclose');
    for (const ok of ['Petal & Stem, where I work, delivers same day.', 'I’m the founder of Petal & Stem.', 'I run Petal & Stem.', "I'm on the team at Petal & Stem.", 'I work for petal & stem and we deliver.', 'I am the owner of Petal  &  Stem.']) {
        assert.ok(disclosesInline(ok, 'Petal & Stem'), ok);
        assert.ok(!withDisclosure(ok, 'Petal & Stem').includes('Full disclosure'), ok);
    }
});
check('the tagline is still added when the words don’t disclose', () => {
    const tag = '(Full disclosure: I work at Petal & Stem, so I’m biased.)';
    // Names the business, never says the writer works there.
    assert.ok(withDisclosure('Petal & Stem delivers same day.', 'Petal & Stem').endsWith(tag));
    // Says "I work at" — but somewhere else.
    assert.ok(withDisclosure('I work at a florist. Petal & Stem is good.', 'Other Ltd').endsWith('(Full disclosure: I work at Other Ltd, so I’m biased.)'));
    assert.ok(!disclosesInline('I work at Bloom & Co.', 'Petal & Stem'));
    // No business name → never trusts the words; the generic line goes on.
    assert.match(withDisclosure('I work at Petal & Stem.', ''), /I sell something in this space/);
    // Never two taglines.
    const twice = withDisclosure(withDisclosure('Use a booking tool.', 'Petal & Stem'), 'Petal & Stem');
    assert.strictEqual((twice.match(/Full disclosure/g) || []).length, 1);
});
// Review of #986 (Changes needed): the phrase and the name were checked separately, so ordinary English
// dropped the disclosure. The phrase must now be followed by THIS business's name.
check('everyday "I work with / I run / I own" never counts — the phrase must name the business', () => {
    for (const r of [
        'I work with a lot of small shops. Petal & Stem does same-day delivery.',
        'When I run the numbers, Petal & Stem comes out cheapest.',
        'I own a Canon, but Petal & Stem delivers the photos for you.',
        'I run into this a lot. Petal & Stem fixes it.',
        'I work at night mostly, so Petal & Stem suits me.',
        'I work at Bloom & Co. Petal & Stem is good too.',
        'I work with Petal & Stem on weddings.',
    ]) {
        assert.ok(!disclosesInline(r, 'Petal & Stem'), r);
        assert.ok(withDisclosure(r, 'Petal & Stem').endsWith('(Full disclosure: I work at Petal & Stem, so I’m biased.)'), r);
    }
    // Names that are a prefix of another word don't count either.
    assert.ok(!disclosesInline('I work at Acmeworks.', 'Acme'));
    // Regex characters in a business name are matched literally.
    assert.ok(disclosesInline('I work at A+B (UK) Ltd. and we can help.', 'A+B (UK) Ltd.'));
    assert.ok(!disclosesInline('I work at AxB (UK) Ltd.', 'A+B (UK) Ltd.'));
    assert.strictEqual(inlineDisclosurePattern(''), null);
});
check('hasDisclosure: the tagline or own words naming this business; the card gets the server’s pattern', () => {
    assert.ok(hasDisclosure('I work at Petal & Stem, and we deliver.', 'Petal & Stem'));
    assert.ok(!hasDisclosure('Petal & Stem delivers.', 'Petal & Stem'));
    assert.ok(!hasDisclosure('I run into this. Petal & Stem helps.', 'Petal & Stem'));
    assert.ok(hasDisclosure('Hi.\n\n(Full disclosure: I work at X, so I’m biased.)', 'X'));
    assert.ok(!hasDisclosure('I work at Petal & Stem.'), 'no name given → only the line counts');
    const api = read('netlify/functions/discussions.ts');
    assert.match(api, /inlineDisclosure: inline \? inline\.source : null/);
    assert.match(api, /const inline = inlineDisclosurePattern\(sender\.businessName\);/);
    const card = read('src/components/assistant-discussions.js');
    assert.match(card, /state\.inlineDisclosure = typeof data\.inlineDisclosure === 'string' \? data\.inlineDisclosure : null;/);
    assert.match(card, /new RegExp\(state\.inlineDisclosure, 'i'\)\.test\(t\)/);
    assert.doesNotMatch(card, /INLINE_DISCLOSURE_RE/, 'the card has no pattern of its own');
    assert.match(card, /const disclosed = isDisclosed\(text\);/);
    // The source survives the trip to the browser: rebuilt from .source it behaves the same.
    const rebuilt = new RegExp(inlineDisclosurePattern('Petal & Stem')!.source, 'i');
    assert.ok(rebuilt.test('I’m the founder of Petal & Stem.'));
    assert.ok(!rebuilt.test('I run into this. Petal & Stem helps.'));
});
check('markdown emphasis is kept on Reddit and stripped elsewhere', () => {
    const r = 'Try **Letterboxd** lists, or *Searching for Sugar Man*. Use `site:` search. 2 * 3 stays.';
    assert.strictEqual(plainForSite(r, 'reddit'), r);
    assert.strictEqual(plainForSite(r, 'linkedin'), 'Try Letterboxd lists, or Searching for Sugar Man. Use site: search. 2 * 3 stays.');
    assert.match(read('src/utils/discussions.ts'), /withDisclosure\(plainForSite\(reply, site\), sender\.businessName\)/);
});

console.log('\n──── Reddit and LinkedIn only (2026-11-11) ────');

check('only Reddit and LinkedIn are searched, both ticked for a new watch', () => {
    assert.deepStrictEqual([...DISCUSSION_SITE_KEYS], ['reddit', 'linkedin']);
    assert.deepStrictEqual(DEFAULT_DISCUSSION_SITES, ['reddit', 'linkedin']);
    assert.strictEqual(MAX_OWN_FORUMS, 0, 'own forums are off');
    assert.deepStrictEqual(SUGGESTED_FORUMS, []);
});
check('a saved watch that named only retired sites keeps scanning Reddit and LinkedIn', () => {
    assert.deepStrictEqual(normaliseSites(['ukbf', 'quora']), ['reddit', 'linkedin']);
    assert.deepStrictEqual(normaliseSites(['forum:indiehackers.com']), ['reddit', 'linkedin']);
    assert.deepStrictEqual(normaliseSites(['quora', 'linkedin', 'forum:indiehackers.com']), ['linkedin'], 'a surviving site is kept as chosen');
    assert.deepStrictEqual(normaliseSites([]), [], 'unticking both stays unticked');
    assert.deepStrictEqual(normaliseSites(['facebook']), [], 'junk is not a retired site');
});
check('chat asking for any other site or forum is refused out loud, not swapped', () => {
    const r = sitesFromChat(['Reddit', 'ukbf', 'https://www.quora.com/', 'contractortalk.com', 'LinkedIn']);
    assert.deepStrictEqual(r.sites, ['reddit', 'linkedin']);
    assert.deepStrictEqual(r.rejected, ['ukbf', 'https://www.quora.com/', 'contractortalk.com']);
    assert.strictEqual(r.tooMany, false);
    assert.deepStrictEqual(sitesFromChat(['quora']).sites, [], 'no fallback for a chat request');
    assert.match(read('src/utils/chat-discussion-action.ts'), /I can only watch Reddit and LinkedIn, so I can’t add “\$\{bad\}”\. If you’d like it added, ask me here in chat and I’ll send the request to the Be More Swan team\./);
    assert.match(read('netlify/functions/discussions.ts'), /Discussions watches Reddit and LinkedIn only\. To ask for another site, ask your Lead Generator in chat\./);
});
check('asking for another site points the user to a request in chat, sent by the support card', () => {
    for (const f of ['src/utils/discussions.ts', 'netlify/functions/chat-orchestrator.ts']) {
        const src = read(f);
        assert.match(src, /request (it|more sites) right here in chat/, `${f} must offer the request`);
        assert.match(src, /mentor_support_request card/, `${f} must name the card that sends it`);
    }
    assert.match(read('src/constants/assistant-shared-prompts.ts'), /"type":"mentor_support_request"/, 'the card every route keeps');
    assert.match(read('db/help-articles-2026-12zzzzzzzzzzzzzzzzzzzzzzzzzzz-discussions-back-reddit-linkedin.sql'), /Want another site\? Ask your Lead Generator in chat/);
});
check('threads already found on retired sites are not listed or counted', () => {
    const s = read('src/utils/discussions.ts');
    assert.match(s, /inArray\(discussions\.site, \[\.\.\.DISCUSSION_SITE_KEYS\]\)/);
    const list = s.slice(s.indexOf('export async function listDiscussions'), s.indexOf('export async function listDiscussions') + 700);
    assert.strictEqual((list.match(/\.where\(scope\)/g) ?? []).length, 2, 'rows and counts both filtered');
    assert.match(read('src/utils/mentor-snapshot.ts'), /inArray\(discussions\.aiAssistantId, leadIds\), listedSitesFilter\(\)\)/);
});
check('the tab hides "Your own forums" while the cap is 0, and nothing names the retired sites', () => {
    const js = read('src/components/assistant-discussions.js');
    assert.match(js, /if \(!state\.maxOwnForums\) return '';/);
    assert.match(js, /state\.maxOwnForums = Number\.isInteger\(data\.maxOwnForums\) \? data\.maxOwnForums : 0;/);
    for (const f of ['src/utils/discussions.ts', 'src/config/team-features.ts', 'netlify/functions/chat-orchestrator.ts', 'src/lib/discussion-triage.ts']) {
        assert.doesNotMatch(read(f), /Reddit, UK Business Forums, Quora|"ukbf" \| "quora"|indiehackers\.com \(founders/, `${f} still offers a retired site`);
    }
});
check('the own-forum parsing still works for when the cap goes back up', () => {
    assert.strictEqual(normaliseForumAddress('https://www.ContractorTalk.com/forums/?x=1#top'), 'contractortalk.com/forums');
    assert.strictEqual(normaliseForumAddress('reddit.com/r/smallbusiness'), null, 'tick Reddit instead');
    assert.strictEqual(normaliseForumAddress('localhost'), null);
    assert.strictEqual(discussionQuery('need a roofer', 'forum:contractortalk.com'), 'site:contractortalk.com need a roofer');
    assert.strictEqual(sourceInfo('forum:example-forum.org').label, 'example-forum.org');
    assert.strictEqual(looksLikeThread('https://forum.wordreference.com/threads/a-question.123/', 'forum:forum.wordreference.com'), true);
    assert.strictEqual(looksLikeThread('https://forum.wordreference.com/members/jane.12/', 'forum:forum.wordreference.com'), false);
});

console.log('\n──── searching ────');

check('a query is the site filter plus the topic', () => {
    assert.strictEqual(discussionQuery('need a florist in Leeds', 'reddit'), 'site:reddit.com need a florist in Leeds');
    assert.strictEqual(discussionQuery('x', 'linkedin'), 'site:linkedin.com/posts x');
});
check('topics are cleaned, deduped and capped — a user cannot rewrite the site filter', () => {
    const t = normaliseTopics(['  best CRM  ', 'best crm', '"quoted" site:evil.com thing', '', 'a', 'b', 'c', 'd', 'e']);
    assert.strictEqual(t.length, MAX_TOPICS);
    assert.deepStrictEqual(t.slice(0, 2), ['best CRM', 'quoted thing']);
});
check('unknown sites are dropped', () => {
    assert.deepStrictEqual(normaliseSites(['reddit', 'facebook', 'linkedin']), ['reddit', 'linkedin']);
});
check('results off the watched site are dropped', () => {
    assert.strictEqual(siteForUrl('https://old.reddit.com/r/smallbusiness/comments/abc/x', ['reddit']), 'reddit');
    assert.strictEqual(siteForUrl('https://notreddit.com/r/a', ['reddit']), null);
    assert.strictEqual(siteForUrl('https://www.ukbusinessforums.co.uk/threads/x.1/', ['reddit']), null);
});
check('only threads, not listing or profile pages', () => {
    assert.strictEqual(looksLikeThread('https://reddit.com/r/smallbusiness/comments/1abc2/need_help', 'reddit'), true);
    assert.strictEqual(looksLikeThread('https://reddit.com/r/smallbusiness', 'reddit'), false);
    assert.strictEqual(looksLikeThread('https://linkedin.com/posts/jane_need-a-bookkeeper-activity-1', 'linkedin'), true);
    assert.strictEqual(looksLikeThread('https://linkedin.com/in/jane', 'linkedin'), false);
});
check('one thread is one URL however it was reached', () => {
    const a = normaliseThreadUrl('https://www.reddit.com/r/x/comments/abc/t/?utm_source=share#c1');
    const b = normaliseThreadUrl('https://old.reddit.com/r/x/comments/abc/t');
    assert.strictEqual(a, 'https://reddit.com/r/x/comments/abc/t');
    assert.strictEqual(a, b);
    assert.strictEqual(normaliseThreadUrl('javascript:alert(1)'), null);
    // Script-page forums keep the thread id, minus tracking and session params.
    assert.strictEqual(normaliseThreadUrl('https://forum.blu-ray.com/showthread.php?t=123&s=abc&utm_source=x'), 'https://forum.blu-ray.com/showthread.php?t=123');
    assert.notStrictEqual(normaliseThreadUrl('https://x.org/viewtopic.php?t=1'), normaliseThreadUrl('https://x.org/viewtopic.php?t=2'));
});
check('Google’s age label is read; a thread past a week is old', () => {
    assert.strictEqual(postedAgeDays('3 days ago'), 3);
    assert.strictEqual(postedAgeDays('2 weeks ago'), 14);
    assert.strictEqual(postedAgeDays(null), null);
    assert.ok((postedAgeDays('1 Oct 2026', new Date('2026-10-29T00:00:00Z')) ?? 0) > 7);
});
check('the scan asks Google for the last week only', () => {
    assert.match(read('src/utils/discussions.ts'), /recency: 'week'/);
    assert.match(read('src/lib/discovery-search.ts'), /recency === 'week' \? 'qdr:w'/);
});

console.log('\n──── nothing posts ────');

check('no Discussions code calls a site’s API or posts anywhere', () => {
    const files = ['src/config/discussion-sites.ts', 'src/lib/discussion-triage.ts', 'src/utils/discussions.ts',
        'src/utils/chat-discussion-action.ts', 'netlify/functions/discussions.ts', 'src/components/assistant-discussions.js'];
    for (const f of files) {
        const s = read(f);
        assert.doesNotMatch(s, /oauth\.reddit\.com|api\/comment|api\/submit|quora\.com\/api|api\.linkedin\.com/i, `${f} reaches a posting API`);
    }
});
check('Reddit is read only through Google and robots.txt is honoured for thread pages', () => {
    const s = read('src/utils/discussions.ts');
    assert.match(s, /robotsAllows\(u\.hostname, u\.pathname/);
    assert.doesNotMatch(s, /\.json['"`]/, 'reddit .json endpoints are the Data API');
});
check('a scan spends one task, asked before and recorded after the work', () => {
    const s = read('src/utils/discussions.ts');
    const run = s.slice(s.indexOf('export async function runScan'));
    assert.ok(run.indexOf('hasTaskCapacity') > -1 && run.indexOf('hasTaskCapacity') < run.indexOf('triageThreads('));
    assert.ok(run.indexOf("recordCompletedWork(db, orgId, 'lead_search'") > run.indexOf('triageThreads('));
});

console.log('\n──── chat ────');

check('a proposal is shape-checked; ids accept "#12"', () => {
    assert.deepStrictEqual(discussionActionFromUiElement({ type: 'discussion_action_proposal', action: 'mark_replied', discussionId: '#12' })?.discussionId, 12);
    assert.strictEqual(discussionActionFromUiElement({ type: 'discussion_action_proposal', action: 'dismiss' }), null, 'needs a thread');
    assert.strictEqual(discussionActionFromUiElement({ type: 'discussion_action_proposal', action: 'post_reply', discussionId: 1 }), null, 'there is no post action');
    assert.strictEqual(discussionActionFromUiElement({ type: 'discussion_action_proposal', action: 'set_watch' }), null, 'set_watch must change something');
    const w = discussionActionFromUiElement({ type: 'discussion_action_proposal', action: 'set_watch', topics: ['a', 'a', 'b'], sites: ['reddit', 'myspace'] });
    assert.deepStrictEqual(w?.topics, ['a', 'b']);
    assert.deepStrictEqual(w?.sites, ['reddit']);
});
check('the chat card is rebuilt server-side and the prompt names the tab', () => {
    const o = read('netlify/functions/chat-orchestrator.ts');
    assert.match(o, /resolveDiscussionActionProposal\(db, orgId, session\.aiAssistantId, discussionReq\)/);
    // Paused 2026-11-10, back 2026-11-11 for Reddit and LinkedIn only (see DISCUSSIONS_ENABLED).
    if (DISCUSSIONS_ENABLED) assert.match(o, /"Discussions" \(in Find more leads\) — public Reddit threads and LinkedIn posts/);
    else assert.doesNotMatch(o, /"Discussions" tab — /);
    assert.match(o, /buildDiscussionsChatBlock\(db, orgId, session\.aiAssistantId\)/);
});
check('the chat may not claim a card’s action has happened, and sends one card at a time', () => {
    const s = read('src/utils/discussions.ts');
    assert.match(s, /have marked, dismissed or rewritten anything, or are doing so/);
    assert.match(s, /ONE card per message\. When they ask for two things at once/);
});
check('GUI and chat call the same endpoint', () => {
    assert.match(read('src/components/assistant-discussions.js'), /const API = '\/\.netlify\/functions\/discussions'/);
    assert.match(read('src/components/chat-session.js'), /fetch\('\/\.netlify\/functions\/discussions'/);
    assert.match(read('src/components/disruptive-ui-registry.js'), /register\('discussion_action_proposal', renderDiscussionActionProposalCard\);/);
});

console.log('\n──── chat: other sites ────');

check('a site the chat can’t watch reaches the card — never dropped quietly', () => {
    const bad = discussionActionFromUiElement({ type: 'discussion_action_proposal', action: 'set_watch', sites: ['reddit', 'my local forum'] });
    assert.deepStrictEqual(bad?.rejectedSites, ['my local forum']);
    const forums = discussionActionFromUiElement({ type: 'discussion_action_proposal', action: 'set_watch', sites: ['a.com', 'b.com', 'c.com', 'd.com', 'e.com', 'f.com'] });
    assert.strictEqual(forums?.tooManyForums, false);
    assert.strictEqual(forums?.rejectedSites?.length, 6);
});

console.log('\n──── "Ask … to improve" topic wording ────');

check('suggestions line up with the user’s topics, cleaned like a saved topic', () => {
    const r = topicSuggestionsFromModel(['can anyone recommend a really good bookkeeper for my small cafe', 'google reviews'], [
        { topic: 'site:reddit.com "recommend a bookkeeper"', why: 'Shorter — the words people post.' },
        { topic: 'google reviews', why: 'unchanged' },
    ]);
    assert.deepStrictEqual(r, [
        { from: 'can anyone recommend a really good bookkeeper for my small cafe', to: 'recommend a bookkeeper', why: 'Shorter — the words people post.' },
        { from: 'google reviews', to: 'google reviews', why: '' },
    ]);
    // A missing or junk row keeps the user's own topic — never drops it.
    assert.deepStrictEqual(topicSuggestionsFromModel(['a', 'b'], [{ topic: 'x' }])?.map((x) => x.to), ['x', 'b']);
    assert.strictEqual(topicSuggestionsFromModel(['a'], null), null);
    assert.strictEqual(topicSuggestionsFromModel(['a'], []), null);
});
check('one wording rule for the swan and the chat, written for site: searches', () => {
    assert.match(read('src/config/discussion-sites.ts'), /export const TOPIC_WORDING_RULES = `HOW A DISCUSSIONS TOPIC IS WORDED — each topic is searched on Google as "site:<forum> <topic>"/);
    assert.match(read('src/lib/discussion-triage.ts'), /\$\{TOPIC_WORDING_RULES\}\n\nRewrite EACH topic/);
    assert.match(read('src/utils/discussions.ts'), /from what this business sells — not the business's own name\.\n\$\{TOPIC_WORDING_RULES\}/);
});
// 2026-11-03: "Ask Zaphod to improve" told Be More Swan "You don't build websites" and swapped
// "I need a website" for a blog topic — it saw only the description and catalogue, which named the
// Blog Writer. Every Discussions prompt now sees the site's pages, Brand Knowledge, Rules and who
// the business sells to, and the wording rule keeps the owner's subject.
check('every Discussions prompt sees the site pages, Brand Knowledge, Rules and audience', () => {
    const block = businessBlock({
        businessName: 'Be More Swan', businessDescription: 'AI assistants that write your blog',
        siteDirectoryBlock: "YOUR WEBSITE'S PAGES — …\n- /ai-website-assistant — Website Assistant: builds and hosts your website",
        knowledgeBlock: 'BUSINESS KNOWLEDGE — …', rulesBlock: 'RULES FROM YOUR USER — …\n- never mention price',
        audienceBlock: 'Who it sells to: start-ups.',
    }, { discussionReply: true });
    for (const part of ['Website Assistant: builds and hosts your website', PLATFORM_SITE_PAGES_IN_DISCUSSIONS, 'BUSINESS KNOWLEDGE', 'RULES FROM YOUR USER', 'Who it sells to: start-ups.']) {
        assert.ok(block.includes(part), `missing: ${part}`);
    }
    assert.match(block, /a service named anywhere in it \(its website's pages included\) is one it really provides/);
    assert.ok(block.indexOf('RULES FROM YOUR USER') > block.indexOf('BUSINESS KNOWLEDGE'), 'Rules come last');
    // Absent blocks print nothing — no empty headings.
    assert.doesNotMatch(businessBlock({ businessName: 'X' }), /PAGES|KNOWLEDGE|RULES|Who it sells/);
    const s = read('src/utils/discussions.ts');
    assert.strictEqual((s.match(/loadDiscussionSender\(db, (orgId|organisationId), assistantId\)/g) ?? []).length, 3, 'scan, Redraft and improve all load it');
    assert.strictEqual((s.match(/loadSenderIdentity\(/g) ?? []).length, 1, 'only loadDiscussionSender loads the bare sender');
    const fn = s.slice(s.indexOf('export async function loadDiscussionSender'), s.indexOf('/** "Redraft"'));
    for (const l of ['loadBusinessKnowledgeBlock(db, organisationId)', 'loadAssistantRulesBlock(db, { assistantId, organisationId })', 'getIcpSnapshot(db, { aiAssistantId: assistantId })']) assert.ok(fn.includes(l), l);
});
// 2026-12-01: a Be More Swan draft for "simple 1-page website" named Wix, Squarespace, Shopify,
// WordPress and Google Sites — never Be More Swan — then said "Full disclosure: I work at Be More
// Swan". "Never mention Be More Swan" (for customers) beat "mention the business once". It also
// answered Google Sites, which the poster never raised (Reddit is snippet-only). Then a prod
// redraft toured five rivals before naming the business; owner: at most two other options.
check('Be More Swan may name itself; every other business still never names the platform', () => {
    assert.ok(senderIsPlatform({ businessName: 'Be More Swan' }));
    assert.ok(senderIsPlatform({ businessName: ' be more swan ltd' }));
    assert.ok(!senderIsPlatform({ businessName: 'Love Cat Cafe' }));
    assert.ok(!senderIsPlatform({ businessName: '' }));
    const own = replyRules({ businessName: 'Be More Swan' });
    assert.doesNotMatch(own, /Never mention Be More Swan/);
    assert.match(own, /Be More Swan IS the business here/);
    assert.match(own, /Never mention AI writing this reply/);
    const other = replyRules({ businessName: 'Love Cat Cafe' });
    assert.match(other, /- Never mention Be More Swan, this platform, AI, or an assistant\./);
    for (const r of [own, other]) {
        assert.match(r, /Answer what the ORIGINAL POSTER asked/);
        assert.match(r, /Mention the business at most ONCE/);
        assert.match(r, /Other companies' products \(competitors\): AT MOST TWO named in the whole reply, COUNTING the one the poster already uses, together in ONE short sentence\./);
        assert.match(r, /When it fits, give it two or three sentences/);
    }
    const tri = read('src/lib/discussion-triage.ts');
    assert.strictEqual((tri.match(/\$\{replyRules\(sender\)\}/g) ?? []).length, 2, 'scan and Redraft both use it');
    assert.doesNotMatch(tri, /REPLY_RULES/);
});
// 2026-12-01: a prod redraft said the Website Assistant's work waits for approval "unless you choose
// otherwise" — the Draft Approvals wording (posts, articles, emails) carried over to websites, which
// only go live from the Publish button.
check('replies never carry one product’s publishing setting over to another; websites never auto-publish', () => {
    const own = replyRules({ businessName: 'Be More Swan' });
    const other = replyRules({ businessName: 'Love Cat Cafe' });
    for (const r of [own, other]) assert.match(r, /A setting or behaviour described for one product \(approvals, auto-publishing, limits\) belongs to that product only/);
    assert.ok(own.includes(PLATFORM_WEBSITE_PUBLISH_FACT), 'Be More Swan drafts get the website fact');
    assert.ok(!other.includes(PLATFORM_WEBSITE_PUBLISH_FACT), 'customers never get a Be More Swan product fact');
    assert.match(PLATFORM_WEBSITE_PUBLISH_FACT, /stay a draft until the owner presses Publish/);
    // The fact is only true while the chat can't publish a site — fail here if that changes.
    assert.match(read('netlify/functions/sites.ts'), /address \/ publish \/ unpublish \/ restore are buttons on the Website tab's Publish card ONLY — the\n\/\/ chat cards never send them/);
});
// 2026-12-01: a prod draft for someone leaving Wix said switching "means rebuilding rather than
// copying across" — the prompt never knew the Website import exists.
check('Be More Swan drafts know the Website import; customers never get it', () => {
    const own = replyRules({ businessName: 'Be More Swan' });
    const other = replyRules({ businessName: 'Love Cat Cafe' });
    assert.ok(own.includes(PLATFORM_SITE_IMPORT_FACT), 'Be More Swan drafts get the import fact');
    assert.ok(!other.includes(PLATFORM_SITE_IMPORT_FACT), 'customers never get a Be More Swan product fact');
    assert.match(PLATFORM_SITE_IMPORT_FACT, /into a draft the owner checks before publishing/);
    assert.match(PLATFORM_SITE_IMPORT_FACT, /Shop products, bookings, members' areas and other apps are not copied/);
    assert.match(PLATFORM_SITE_IMPORT_FACT, /never say moving to the business means rebuilding from scratch/);
    // Every builder the fact names must still have an import adapter — fail here if one is removed.
    const index = read('src/utils/site-builders/index.ts');
    for (const file of ['wix', 'squarespace', 'wordpress', 'shopify', 'webflow', 'godaddy']) {
        assert.match(index, new RegExp(`from '\\./${file}';`), `${file} adapter is imported`);
    }
});
// 2026-12-01 (owner): www.bemoreswan.com only when the poster asks for a recommendation — never a footer.
check('Be More Swan drafts link the site only when asked; customers never get the link rule', () => {
    const own = replyRules({ businessName: 'Be More Swan' });
    const other = replyRules({ businessName: 'Love Cat Cafe' });
    assert.ok(own.includes(PLATFORM_LINK_RULE));
    assert.ok(!other.includes(PLATFORM_LINK_RULE));
    assert.ok(!other.includes('www.bemoreswan.com'), 'customers never get Be More Swan’s address');
    assert.match(own, /a sign-off or a link \(one exception below\)\./);
    assert.match(other, /a sign-off or a link\. If the reply/, 'customers keep the plain no-link rule');
    assert.match(PLATFORM_LINK_RULE, /ONLY when the original poster directly asks for a recommendation, a tool, or what people use/);
    assert.match(PLATFORM_LINK_RULE, /www\.bemoreswan\.com — once, no other link, never on a line of its own\. When they did not ask, no link at all\./);
});
// Review of PR #999: "never put a link or web address" in the site-pages note came before the
// link-when-asked exception and would have silenced it in Be More Swan's prompt.
check('site-pages note leaves room for the link rule in Be More Swan’s prompt only', () => {
    const dir = "YOUR WEBSITE'S PAGES — …\n- /pricing — Prices";
    const own = businessBlock({ businessName: 'Be More Swan', siteDirectoryBlock: dir }, { discussionReply: true });
    const other = businessBlock({ businessName: 'Love Cat Cafe', siteDirectoryBlock: dir }, { discussionReply: true });
    // Review of PR #1001: the FB/IG message and LinkedIn comment prompts share businessBlock but have no
    // link exception — they keep the flat note even for Be More Swan.
    const elsewhere = businessBlock({ businessName: 'Be More Swan', siteDirectoryBlock: dir });
    assert.ok(elsewhere.includes(SITE_PAGES_IN_DISCUSSIONS) && !elsewhere.includes(PLATFORM_SITE_PAGES_IN_DISCUSSIONS));
    const tri = read('src/lib/discussion-triage.ts');
    assert.strictEqual((tri.match(/\$\{businessBlock\(sender, \{ discussionReply: true \}\)\}/g) ?? []).length, 2, 'scan and Redraft only');
    for (const f of ['src/utils/social-messages.ts', 'src/utils/page-comments.ts']) assert.doesNotMatch(read(f), /discussionReply/, f);
    assert.ok(own.includes(PLATFORM_SITE_PAGES_IN_DISCUSSIONS));
    assert.doesNotMatch(own, /never put a link or web address/, 'no flat ban before the exception');
    assert.ok(other.includes(SITE_PAGES_IN_DISCUSSIONS), 'customers keep the flat no-link note');
    assert.ok(!other.includes(PLATFORM_SITE_PAGES_IN_DISCUSSIONS));
    assert.match(PLATFORM_SITE_PAGES_IN_DISCUSSIONS, /The reply rules below allow one exception, for the home page address only\./);
});
check('audience block: target industries and exclusions, null when unanswered', () => {
    assert.strictEqual(discussionAudienceBlock({ targetIndustries: ['salons', ' ', 'cafés'], excludeProfile: 'agencies' }), 'Who it sells to: salons, cafés.\nNot its customers: agencies.');
    assert.strictEqual(discussionAudienceBlock({ targetIndustries: 'trades' }), 'Who it sells to: trades.');
    assert.strictEqual(discussionAudienceBlock({ targetIndustries: null, excludeProfile: null }), null);
    assert.strictEqual(discussionAudienceBlock(null), null);
});
check('topic wording keeps the owner’s subject — never swaps it for another service', () => {
    const rules = read('src/config/discussion-sites.ts');
    assert.match(rules, /Keep the owner's subject: reword it, never swap it for a different product or service\./);
    assert.match(rules, /say in "why" that it isn't in Products & Services yet/);
    assert.doesNotMatch(rules, /never widen a topic into something it doesn't offer/);
    assert.match(read('src/lib/discussion-triage.ts'), /wording most likely to find relevant threads about the SAME subject/);
});
check('the suggestion saves nothing, is metered as a helper, and uses the role’s model', () => {
    const s = read('src/utils/discussions.ts');
    const fn = s.slice(s.indexOf('export async function suggestTopicWording'), s.indexOf('// ── Chat ──'));
    assert.ok(fn.indexOf("meterInteraction(db, organisationId, 'helpers')") > -1 && fn.indexOf("meterInteraction(db, organisationId, 'helpers')") < fn.indexOf('improveTopicWording('));
    assert.match(fn, /loadRoleModel\(db, roleKey \?\? 'lead_qualifier'\)/);
    assert.doesNotMatch(fn, /saveWatch|db\.(update|insert)/, 'improving topics must not write the watch');
    const tri = read('src/lib/discussion-triage.ts');
    const call = tri.slice(tri.indexOf('export async function improveTopicWording'), tri.indexOf('export function topicSuggestionsFromModel'));
    assert.match(call, /withRoleModel\(modelChoice, TRIAGE_MODEL/);
    assert.match(call, /adaptForModel\(/);
    assert.match(call, /replyText\(resp\.content\)/);
    assert.match(read('netlify/functions/discussions.ts'), /if \(action === 'improve_topics'\) \{\n\s+const r = await suggestTopicWording\(db, orgId, assistantId, body\.topics\);/);
});
check('the swan sits beside Topics, names the assistant, and only fills the box on “Use”', () => {
    const js = read('src/components/assistant-discussions.js');
    assert.match(js, /const askLabel = \(\) => `Ask \$\{state\.assistantName \|\| 'your assistant'\} to improve`;/);
    const topicsAt = js.indexOf('for="disc-topics">Topics</label>');
    const swanAt = js.indexOf('data-disc-improve-topics title=');
    assert.ok(topicsAt > -1 && swanAt > topicsAt && swanAt < js.indexOf('<textarea id="disc-topics"'), 'swan button between the Topics label and the box');
    assert.match(js, /<img src="\$\{SWAN\}" alt=""/);
    assert.match(js, /const SWAN = '\/images\/BeMoreSwan_SwanAI\.png';/);
    const improve = js.slice(js.indexOf('async function improveTopics'), js.indexOf('function useSuggestions'));
    assert.match(improve, /call\('improve_topics', \{ topics \}\)/);
    assert.doesNotMatch(improve, /watchDraft =|save_watch/, 'asking must not touch the box or save');
    const use = js.slice(js.indexOf('function useSuggestions'), js.indexOf('async function scanNow'));
    assert.doesNotMatch(use, /call\(/, '"Use" fills the box; the user still presses Save');
    assert.match(js, /data-disc-topic-keep/);
});
check('the chat proposes improve_topics; its card calls the same action and saves only on “Use these topics”', () => {
    assert.strictEqual(discussionActionFromUiElement({ type: 'discussion_action_proposal', action: 'improve_topics' })?.action, 'improve_topics');
    assert.match(read('src/utils/discussions.ts'), /When the user asks you to improve, reword or check their topics[\s\S]{0,300}send "improve_topics"/);
    const act = read('src/utils/chat-discussion-action.ts');
    assert.match(act, /There are no topics to improve yet — add one first\./);
    assert.match(act, /const topics = w\.topics;/, 'the card rewords the SAVED topics, never the model’s list');
    assert.match(read('src/utils/discussions.ts'), /don't say you have suggested anything yet/);
    const cs = read('src/components/chat-session.js');
    assert.match(cs, /await call\(\{ action: 'improve_topics', topics: d\.topics \|\| undefined \}\);\n\s+respond\(\{ ok: true, suggestions: r\.suggestions \|\| \[\] \}\);\n\s+return;/);
    const reg = read('src/components/disruptive-ui-registry.js');
    assert.match(reg, /improve_topics: \{ head: 'Better wording for your topics', button: 'Suggest wording', busy: 'Thinking…' \},/);
    assert.match(reg, /action: 'set_watch', assistantId: Number\(ui\.assistantId\) \|\| null, proposed: \{ topics: suggested \},/);
});

console.log('\n──── Business Mentor ────');

check('the Mentor is told about the Discussions tab and where it stands, as counts only (only while it is on)', () => {
    const base = {
        business: { description: 'Bookkeeping', industry: null, website: null }, products: [], productCount: 0,
        offerKinds: ['services'], introOfferAnswered: true, goals: [], plan: { status: 'active' as const, freeSlots: 1 },
        team: [{ id: 7, name: 'Lena', role: 'Lead Generator', state: 'active' as const, roleKey: 'lead_qualifier' }],
    };
    if (!DISCUSSIONS_ENABLED) {
        // Paused: no feature line, and buildMentorSnapshot passes discussions: undefined.
        assert.ok(!TEAM_FEATURES.lead_qualifier);
        assert.deepStrictEqual(renderTeamFeatures({ ...base, discussions: undefined }), []);
        assert.match(read('src/utils/mentor-snapshot.ts'), /!DISCUSSIONS_ENABLED \? undefined/);
        return;
    }
    const off = renderTeamFeatures({ ...base, discussions: [] }).join('\n');
    assert.match(off, /Lena — Discussions tab \(new 2026-10-30\)/);
    assert.match(off, /the USER posts it/);
    assert.match(off, /Lena's Discussions: not set up yet/);
    const on = renderTeamFeatures({ ...base, discussions: [{ assistantId: 7, topics: ['need a bookkeeper'], sites: ['Reddit', 'LinkedIn'], enabled: true, newCount: 3, repliedCount: 1, lastScannedAt: new Date('2026-10-30T07:00:00Z') }] }).join('\n');
    assert.match(on, /watching "need a bookkeeper" on Reddit, LinkedIn; daily scan on; last scan 2026-10-30; 3 new threads waiting for a reply, 1 replied/);
    assert.match(renderTeamFeatures({ ...base, discussions: null }).join('\n'), /never assume it isn't set up/);
    assert.deepStrictEqual(renderTeamFeatures({ ...base, team: [{ ...base.team[0], roleKey: 'social_media_manager' }] }), []);
    assert.match(renderMentorSnapshot({ ...base, discussions: [] }), /WHAT YOUR TEAM CAN DO/);
});

console.log('\n──── wiring ────');

check('the tab is declared, placed and loaded', () => {
    const reg = read('src/components/assistant-dashboard-registry.js');
    if (DISCUSSIONS_ENABLED) assert.match(reg, /^\s*discussionsTab: \{\s*label: 'Discussions',/m);
    else assert.doesNotMatch(reg, /^\s*discussionsTab:/m, 'paused: the registry entry must stay commented out');
    const html = read('assistant-detail.html');
    assert.match(html, /id="maintab-btn-discussions" data-maintab="discussions"/);
    assert.match(html, /<div id="discussions-host"><\/div>/);
    assert.match(read('workspace.html'), /<script src="\/src\/components\/assistant-discussions\.js"><\/script>/);
    const js = read('assistants.js');
    assert.match(js, /if \(name === 'discussions'\) window\.AssistantDiscussions\?\.activate\(\);/);
    assert.match(js, /window\.AssistantDiscussions\?\.init\(\{ assistantId: data\.id, assistantName: data\.name \}\);/);
});
check('paused: the endpoint answers 410 and chat cards are dropped', () => {
    if (DISCUSSIONS_ENABLED) return;
    assert.match(read('netlify/functions/discussions.ts'), /if \(!DISCUSSIONS_ENABLED\) return json\(410/);
    assert.match(read('src/utils/chat-discussion-action.ts'), /if \(!DISCUSSIONS_ENABLED\) return null;/);
});
check('the daily scan is scheduled, and staging pokes it', () => {
    assert.match(read('netlify.toml'), /\[functions\.dispatch-discussion-scans\]\n {2}schedule = "50 6 \* \* \*"/);
    assert.match(read('.github/workflows/staging-crons.yml'), /run-discussion-scan-dispatch 21600 120/);
    assert.ok(readdirSync(path.join(root, 'netlify/functions')).includes('run-discussion-scan-background.ts'));
});
check('the SQL and the Drizzle mirror agree on the checks', () => {
    const sqlFile = read('db/z-discussions.sql');
    const schema = read('db/schema.ts');
    for (const v of ["'asking_for', 'can_help'", "'page', 'snippet'", "'new', 'replied', 'dismissed'", "'idle', 'running'"]) {
        assert.ok(sqlFile.includes(v), `SQL lacks ${v}`);
        assert.ok(schema.includes(v.replace(/, /g, ',')), `schema lacks ${v}`);
    }
});

// Paused: no scan starts (daily or "Scan now") and chat gets no Discussions block — checked against a DB
// that throws if touched.
(async () => {
    if (!DISCUSSIONS_ENABLED) {
        total++;
        try {
            const fakeDb = new Proxy({}, { get() { throw new Error('paused code must not touch the DB'); } }) as any;
            assert.deepStrictEqual(await dispatchDueScans(fakeDb), { considered: 0, queued: 0, alreadyRunning: 0, failedToStart: 0, deferred: 0 });
            assert.strictEqual(((await startScan(fakeDb, 1, 1)) as { code?: string }).code, 'paused');
            assert.strictEqual(await buildDiscussionsChatBlock(fakeDb, 1, 1), null);
            passed++; console.log('  ✓ paused: no scan starts and chat gets no Discussions block');
        } catch (err) { console.error(`  ✗ paused: no scan starts\n    ${(err as Error).message}`); }
    }
    console.log(`\n${passed}/${total} passed`);
    if (passed !== total) process.exit(1);
})();
