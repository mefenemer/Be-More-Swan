// tests/lead-approve-surface.test.ts
// "Approving sends the email" is TRUE in one place and FALSE in another, and the same card renders
// in both.
//
// The Review Queue's approve calls send_outreach and the mail goes out (assistants.js). The Leads
// tab's approve records the decision and sends nothing — its own status line says so. The lead
// scoring card was written for the first case and rendered unchanged in the second, so a lead
// opened in the Leads tab carried "Approving sends the outreach email automatically" in an amber
// box directly above an Approve button that would not send. That is a compliance warning pointed at
// the wrong control, on the one class of lead (a named individual's inbox) where it matters most.
//
// Run:  npx tsx tests/lead-approve-surface.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { landmark } from './landmark';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const CARD = read('src/components/disruptive-ui-registry.js');
const HUB = read('src/components/assistant-data-hub.js');
const SHELL = read('assistants.js');

console.log('\n──── the two approve paths really are different ────');

check('the Review Queue approve sends; the Leads tab move does not', () => {
    // Pin the premise. If these ever converge, the surface-aware copy below becomes unnecessary
    // rather than wrong — but the two must be reasoned about together.
    // ⚠️ Re-anchored: the send flow moved out of the approve handler into _rqSendLeadOutreach, so
    // that "Send email now" on an already-approved lead takes the identical path (same
    // do-not-contact, suppression and personal-inbox gates). Both halves are asserted — the
    // approve handler must still call it, and it must still be the thing that POSTs.
    assert.match(SHELL, /action === 'approve' && \(window\._detailReviewQueue \|\| \{\}\)\.recordType === 'lead'/,
        'the Review Queue approve must still branch on a lead');
    assert.match(SHELL, /await _rqSendLeadOutreach\(patch\.id\)/,
        'and it must still send that lead’s outreach');
    assert.match(SHELL, /action: 'send_outreach', assistantId: window\._currentAssistantId, recordId,/,
        'which is the one place that POSTs send_outreach');
    // ⚠️ Anchored on the PUSH, not on the bare key. `key: 'move-to-outreach'` also occurs in
    // nextStepGuidance(), which offers it as the next-step button and appears FIRST in the file —
    // a slice starting there runs through half the file and stops asserting anything about this
    // handler. `primary: true` is only on the push.
    // ⚠️ The button was "Approve" until 2026-08-24, when it stopped writing `approved` and started
    // moving the lead into the review column instead. The label is a template now (it names a tab
    // the role may rename), so the key is the stable handle.
    const hubApprove = HUB.slice(landmark(HUB, "primary: true, key: 'move-to-outreach'"));
    const body = hubApprove.slice(0, landmark(hubApprove, '}});'));
    assert.ok(!/send_outreach/.test(body),
        'the Leads tab move must not send — the split is deliberate: judging a company is fast '
        + 'and high-volume, judging an email is slow and low-volume');
    assert.match(body, /Nothing has been sent/,
        'and it must say so, because a user who has used the Review Queue has learned that '
        + 'approving sends');
});

console.log('\n──── the card says what THIS surface does ────');

check('the card takes a surface flag rather than assuming', () => {
    assert.match(CARD, /function renderLeadScoringCard\(ui, esc, opts\)/,
        'the renderer must accept surface options');
    assert.match(CARD, /const sendsOnApproval = !opts \|\| opts\.sendsOnApproval !== false;/,
        'default TRUE: chat and the Review Queue are where this card came from, and the surface '
        + 'that really does send must never be the one that forgets to say so');
});

check('the Leads tab renders it with sending switched off', () => {
    // ⚠️ slice(start) then take a window — `slice(start, 0)` returns EMPTY, which asserts nothing
    // and passes nothing, and is the standard way these source scans quietly stop testing.
    const call = HUB.slice(landmark(HUB, 'DisruptiveUIRegistry.render(record.data')).slice(0, 200);
    assert.match(call, /sendsOnApproval: false/,
        'the detail panel must tell the card that approving here sends nothing');
});

check('the personal-inbox warning still warns, either way', () => {
    // The warning itself is load-bearing — a scraped address belonging to a named individual is the
    // weakest footing for cold B2B outreach. Only the CONSEQUENCE sentence changes.
    const block = CARD.slice(landmark(CARD, 'One person’s address — check before approving'));
    const warning = block.slice(0, 700);
    assert.match(warning, /one person’s work address rather than a shared one like info@/,
        'the warning must survive on both surfaces');
    assert.match(warning, /Approving sends the outreach email automatically/,
        'the sending surface must still say it sends');
    assert.match(warning, /records your decision only/,
        'the non-sending surface must say what it actually does instead');
});

check('the chat transcript is untouched', () => {
    // chat-session.js calls render() with no options, so it keeps the original wording. If it ever
    // starts passing the flag, that is a decision to review, not a refactor.
    const chat = read('src/components/chat-session.js');
    assert.ok(!/sendsOnApproval/.test(chat),
        'chat must keep the default — its cards describe the Review Queue flow');
});

console.log('\n──── the email belongs to Review, the record to Leads ────');

check('the Leads tab offers nothing that acts on the outreach email', () => {
    // The tab's job: read a lead, progress its next step, enrich it, decide on it, delete it.
    // Copying a draft from a screen that never shows the draft is a blind action, and a second
    // "push it into Gmail" button is how a user ends up with two drafts and no idea which is which.
    const hub = HUB.slice(landmark(HUB, "function detailActions("), landmark(HUB, '\n  // A post that failed to publish'));
    // ⚠️ Matched on the BUTTON, not the phrase: the comment recording why this moved necessarily
    // quotes the label it removed, and a bare phrase search would fail on the fix's own docs.
    assert.ok(!/label: 'Copy outreach draft'/.test(hub),
        'the Leads tab must not copy the outreach draft — that lives in the Review tab, on the card '
        + 'that actually shows the email');
    assert.ok(!/gmail_create_draft/.test(HUB),
        'the Leads tab must not push drafts into Gmail');
    // What it keeps: the lead-record actions.
    // ⚠️ 'Reject' left this list on 2026-08-15 and its absence is now an ASSERTION of its own
    // below. Delete performs the rejection (it marks the lead rejected, banks the reason and files
    // it under Deleted), so the two buttons had become two names for one act.
    for (const kept of ['Add an address', 'Look again', 'Record outcome', 'Delete']) {
        assert.ok(hub.includes(`'${kept}'`) || hub.includes(`: '${kept}'`) || new RegExp(`'${kept}`).test(hub),
            `the Leads tab lost "${kept}", which is a lead-record action and belongs here`);
    }
    // ⚠️ The triage decision is keyed, not labelled — its label names a tab the role may rename.
    assert.ok(/key: 'move-to-outreach'/.test(hub),
        'the Leads tab lost its triage decision, which is the action the panel exists for');
});

check('no surface pushes a draft into Gmail through the API', () => {
    // 2026-08-26: the Gmail grant narrowed from gmail.compose to gmail.send for Google's OAuth
    // verification. compose is a RESTRICTED scope (CASA assessment); send is merely sensitive.
    // drafts.create is not authorised by send, so every route to it had to go — the card's
    // "Draft Outreach in Gmail" button, the Review tab's "Draft in Gmail", and the
    // gmail_create_draft action itself. This check is what stops one quietly coming back and
    // silently re-opening restricted-scope verification.
    assert.ok(!/gmail_create_draft/.test(CARD), 'the lead scoring card must not create Gmail drafts');
    assert.ok(!/gmail_create_draft/.test(SHELL), 'the Review tab must not create Gmail drafts');
    assert.ok(!/data-draft-gmail/.test(CARD), 'the card must not render a draft-in-Gmail button');
    assert.ok(!/outreachActions/.test(CARD) && !/outreachActions/.test(HUB),
        'the flag existed only to gate that button — it must not linger as dead plumbing');
});

check('the Review tab gained the route the Leads tab gave up', () => {
    // Moving a capability without a destination is a regression dressed as tidying.
    // ⚠️ Was TWO routes. "Draft in Gmail" left on 2026-08-26 with the gmail.compose scope, so
    // Copy draft is now the whole self-send path — see the restricted-scope check above.
    assert.match(SHELL, /btn\('Copy draft', 'copyEmail', secondary\)/, 'Review must offer Copy draft');
    assert.match(SHELL, /action === 'copyEmail'/, 'and handle it');
    // Leads only: a ticket has no outreach email, and a meeting's mail is built at send time.
    assert.match(SHELL, /const selfSend = \(isLead && hasDraft\)/,
        'these two must be gated on a LEAD that actually has a draft');
});

check('the copy and the send read the same stored draft', () => {
    // A copy taken after an edit must be the edited text — otherwise the user pastes one email into
    // their inbox while Approve would have sent another.
    const branch = SHELL.slice(landmark(SHELL, "if (action === 'copyEmail') {"));
    const body = branch.slice(0, 1600);
    assert.ok(body.length > 100, 'landmark went stale — an empty slice passes every assertion below');
    assert.match(body, /_rqDraft\(rec\)/,
        'the copy must read the stored draft through _rqDraft, the same accessor saveEmail writes '
        + 'and send_outreach sends');
});

console.log('\n──── a decision already taken is not an offer ────');

check('the move stops being pressable once pressed', () => {
    // Was 'Approve and Reject'. Reject is gone from this tab (2026-08-15), and Approve became
    // "Move to Outreach" (2026-08-24) when it stopped writing `approved` — see the checks below.
    // Anchored on the action KEY, which is the stable handle the next-step footer presses; the
    // label is a template now and would not survive a rename of the tab it names.
    for (const key of ['move-to-outreach']) {
        const branch = HUB.slice(landmark(HUB, `key: '${key}'`));
        const body = branch.slice(0, landmark(branch, '}});'));
        assert.match(body, /btn\.disabled = true;/,
            `the ${key} button stayed enabled after succeeding, so the obvious next thing to do `
            + 'with it was press it again — which re-sent the same decision');
    }
});

check('Reject is gone, and Delete carries what it did', () => {
    // Asking a reader to choose between Reject and Delete, where the difference (one keeps the
    // record and teaches the search, the other destroyed both) was invisible from the screen, was
    // a decision no user could take correctly. The server changed instead.
    const hub = HUB.slice(landmark(HUB, 'function detailActions('), landmark(HUB, '\n  // A post that failed to publish'));
    assert.ok(!/buttons\.push\(\{ label: 'Reject'/.test(hub),
        'the row action bar offers Reject beside Delete again');
    assert.ok(/buttons\.push\(\{ label: 'Delete'/.test(hub), 'Delete has gone too — nothing decides a lead here');
    // The Outreach tab's Approve / Reject is a DIFFERENT gate (approving there sends the drafted
    // email) and must be untouched by this.
    assert.match(SHELL, /_rqShowRejectReasonStrip/, "the Review Queue's own reject went with it — that one declines to SEND the drafted email and has no substitute");
});

check('the panel has exactly one emphasised action', () => {
    // Five identical ghost buttons ("Edit · Record outcome · Copy outreach draft · Approve ·
    // Reject") gave a reader no way in. Moving the lead on is the decision the panel exists for;
    // everything else is a tool.
    //
    // ⚠️ The label is a TEMPLATE now — `Move to ${reviewTabLabel()}` — because a role may rename
    // the tab it names, and copy that points at a tab the user cannot see is the dead end the
    // column labels were fixed for. So the pattern accepts either quote style.
    const primaries = [...HUB.matchAll(/buttons\.push\(\{ label: [`']([^`']+)[`'], primary: true/g)].map((m) => m[1]);
    assert.deepStrictEqual(primaries, ['Move to ${reviewTabLabel()}'],
        `exactly one primary action is expected, found: ${primaries.join(', ') || 'none'}`);
    assert.match(HUB, /b\.primary\s*\n?\s*\? 'btn-primary /,
        'primary must render as the button system\'s .btn-primary, not a bespoke style');
});

console.log(`\n${passed} checks passed.`);
