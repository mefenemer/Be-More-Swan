// tests/repro-issue-121.test.ts
// Prod #121 (workspace 41, Lead Generator): outreach drafts for found leads were sent for approval
// some WITH the sender's contact details and some WITHOUT. With no typed signature the prompts said
// "sign off as <business>" and the model ended every draft "Kind regards,\n<business>" — no website,
// no contact line — so only the drafts the owner edited by hand carried contact details.
// Fix: the contact details are built in code from Business Information (name + website) and added to
// every outreach email like a typed signature; the drafts are told not to sign off.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sigMod from '../src/utils/outreach-signature';
import { senderIdentityBlock } from '../src/config/sender-identity';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const m = sigMod as unknown as Record<string, (...a: unknown[]) => unknown>;
const biz = { name: 'Talkalot', websiteUrl: 'https://talkalot.example.co.uk/' };
const fallback = () => {
    assert.strictEqual(typeof m.outreachSignatureFor, 'function', 'no signature fallback exists');
    return m.outreachSignatureFor({}, biz) as { text: string; source: string };
};

check('no typed signature → a signature is built from Business Information (name + website)', () => {
    const sig = fallback();
    assert.strictEqual(sig.source, 'business_info');
    assert.match(sig.text, /Talkalot/);
    assert.match(sig.text, /talkalot\.example\.co\.uk/);
});

check('a typed signature still wins', () => {
    assert.strictEqual(typeof m.outreachSignatureFor, 'function');
    const sig = m.outreachSignatureFor({ outreachSignature: 'Sam\n07000 000000' }, biz) as { text: string; source: string };
    assert.deepStrictEqual([sig.text, sig.source], ['Sam\n07000 000000', 'typed']);
});

check('the drafting prompt no longer leaves the sign-off (and contact details) to the model', () => {
    const block = senderIdentityBlock({ businessName: 'Talkalot', websiteUrl: biz.websiteUrl });
    assert.match(block, /do NOT add a sign-off/);
    assert.match(block, /talkalot\.example\.co\.uk/);
    assert.ok(!/sign off as Talkalot/.test(block));
});

check('every model draft ends with the same contact details — and an old model sign-off is not doubled', () => {
    const sig = fallback();
    const bare = 'Hi Jo,\n\nWould a short call help?';
    const signed = `${bare}\n\nKind regards,\nTalkalot`;
    const a = sigMod.appendSignature(bare, sig as never);
    const b = sigMod.appendSignature(signed, sig as never);
    assert.strictEqual(a, b, 'a draft that signed off and one that did not end the same');
    assert.ok(a.endsWith('Kind regards,\nTalkalot\nhttps://talkalot.example.co.uk'), JSON.stringify(a));
    assert.strictEqual(a.match(/Kind regards/g)?.length, 1);
});

check('a draft the owner already gave contact details is left alone', () => {
    const sig = fallback();
    const edited = 'Hi Jo,\n\nWould a short call help?\n\nKind regards,\n\nSam\nEmail: sam@talkalot.example.co.uk\nWebsite: https://talkalot.example.co.uk';
    assert.strictEqual(sigMod.appendSignature(edited, sig as never), edited);
});

check('a website mentioned in the body is not mistaken for contact details', () => {
    const sig = fallback();
    const draft = 'Hi Jo,\n\nSee talkalot.example.co.uk/work for examples. Worth a call?';
    assert.ok(sigMod.appendSignature(draft, sig as never).endsWith('Kind regards,\nTalkalot\nhttps://talkalot.example.co.uk'));
});

check('the first email and follow-ups add it at send; the review card and chat card show it', () => {
    const lg = read('netlify/functions/lead-generation.ts');
    assert.match(lg, /appendSignature\(bodyText, outreachSignatureFor\(assistant\.onboardingContext, \{ name: orgRow\?\.name, websiteUrl: orgRow\?\.websiteUrl \}\)\)/);
    assert.match(lg, /signatureSource: sig\?\.source \?\? null/);
    const seq = read('netlify/functions/process-sequence-sends.ts');
    assert.match(seq, /appendOutreachFooter\(appendSignature\(draft\.body, senderSignature\(sender\)\), footer\)/);
    assert.match(read('src/utils/chat-lead-action.ts'), /card\.signatureSource = sig\?\.source \?\? null/);
    assert.match(read('assistants.js'), /signatureSource === 'business_info'/);
    assert.match(read('src/components/disruptive-ui-registry.js'), /ui\.signatureSource === 'business_info'/);
});

console.log(`\n${passed} checks passed.`);
