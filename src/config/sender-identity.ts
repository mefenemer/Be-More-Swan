// src/config/sender-identity.ts
// WHO the outreach is from, in ONE place.
//
// ⚠️ Every drafting prompt in the Lead Generator opened with the same line:
//
//     You write ... for "${assistant.name}", a business using Be More Swan
//
// which told the model two things, neither of them the sender's identity. `assistant.name` is the
// name of the ASSISTANT ("Lead Generator", "Sales Assistant") — a piece of workspace furniture the
// prospect has never heard of — and "Be More Swan" is the PLATFORM. So the only proper noun in the
// whole system prompt that looked like a company was ours, and the model signed off with it:
// approved drafts for a Restorative Futures campaign went out signed "Be More Swan". That is not a
// brand string to grep for (see the rebrand audit) — the string was never wrong, it was simply the
// only name on offer. The fix is to give the model the real one.
//
// The sender's actual business identity already exists, on the `organisations` row: `name`,
// `businessDescription`, `industry` and `websiteUrl`, captured on the Business Information page.
// The compliance footer has always used `organisations.name` (src/config/outreach-footer.ts), which
// is why a wrongly-signed email still footed "This message was sent by Restorative Futures." — the
// body and the footer were reading different sources for the same fact.
//
// This module renders that identity as prompt text. Loading it lives in
// src/utils/sender-identity.ts — the same split as icp-profile.ts / icp-snapshot.ts: config renders,
// utils reads the DB.

import { SPECIAL_CATEGORY_RULE } from '../constants/special-category-rule';
import type { ResolvedOutreachOffer } from './outreach-offer';
import { businessInfoSignature } from '../utils/outreach-signature';

/**
 * The sender's own business, as the prospect should perceive it. Every field except `businessName`
 * is optional because the Business Information page does not require them.
 */
export interface SenderIdentity {
    /** `organisations.name`. Blank when the org row has never been named. */
    businessName: string;
    businessDescription?: string | null;
    industry?: string | null;
    websiteUrl?: string | null;
    /**
     * The business's Products & Services, already rendered by renderProductsBlock()
     * (src/utils/org-products.ts) — carried as text so this file stays free of DB imports. An
     * outreach email that names a product names a real one, at its real price, or none at all.
     */
    productsBlock?: string | null;
    /**
     * The pages of the sender's website (src/utils/site-directory.ts siteDirectoryPromptBlock), as
     * text — so an email about garden design can point at the garden-design page, not the homepage.
     */
    siteDirectoryBlock?: string | null;
    /**
     * The sending assistant's email signature (src/utils/outreach-signature.ts), when one is set.
     * Its presence changes ONE instruction: the draft must not sign off, because the signature is
     * appended in code after the last sentence and a model sign-off would print twice.
     */
    signature?: string | null;
    /**
     * 'typed' = the assistant's own signature; 'business_info' = built in code from the business name
     * and website because none was typed (#121) — either way the draft must not sign off.
     */
    signatureSource?: 'typed' | 'business_info' | null;
    /**
     * What this assistant's outreach offers (src/config/outreach-offer.ts), resolved against the
     * workspace's real forms and intro offer. Rendered by outreachFirstEmailBlock /
     * outreachFollowUpBlock, NOT here — the first email and a follow-up are told different things.
     * Absent = no assistant known = reply-only.
     */
    outreachOffer?: ResolvedOutreachOffer | null;
}

/**
 * Render the sender's identity for a prompt that writes prospect-facing prose.
 *
 * ⚠️ The no-name branch does NOT fall back to the assistant name, the platform, or a placeholder.
 * A borrowed name is worse than no name: "the sender" in a draft is an obvious blank for a reviewer
 * to fill, whereas a confident sign-off under the wrong company reads as finished work and ships.
 * That is exactly how the original bug reached approved drafts.
 */
export function senderIdentityBlock(sender: SenderIdentity): string {
    const name = (sender.businessName || '').trim();
    const lines: string[] = [];

    // No typed signature → the one built from Business Information (#121), which every send site
    // appends too (src/utils/outreach-signature.ts appendSignature). Resolved HERE as well as in the
    // loader so a prompt fed a hand-built sender (the enrichment sweep) agrees with the send site.
    const signature = (sender.signature || '').trim() || businessInfoSignature({ name, websiteUrl: sender.websiteUrl });
    if (signature) {
        // ⚠️ Checked FIRST: with a signature set, every sign-off instruction below would double it.
        lines.push(`${name ? `You are writing on behalf of ${name}. Every email here comes FROM ${name}. ` : ''}END THE EMAIL WITH ITS LAST SENTENCE — do NOT add a sign-off ("Best", "Kind regards", "Thanks"), a name, a job title or a company name. The sender's email signature is added automatically below your last line, and a second sign-off would print twice. For reference, it reads:\n${signature}`);
    } else {
        // Reached only with no business name AND no website (a name alone still builds a signature).
        lines.push('The sender business has not been named in this workspace. Do NOT guess a name, do NOT borrow one from anywhere in these instructions, and do NOT invent a sign-off — end the email with the sender\'s first name only, or with no company name at all.');
    }

    const description = (sender.businessDescription || '').trim();
    if (description) lines.push(`What ${name || 'they'} do: ${description}`);

    const industry = (sender.industry || '').trim();
    if (industry) lines.push(`Their industry: ${industry}`);

    const website = (sender.websiteUrl || '').trim();
    if (website) lines.push(`Their website: ${website}`);

    const products = (sender.productsBlock || '').trim();
    if (products) lines.push(products);

    // Which page fits the prospect. The email's own rules still decide whether a link goes in at all.
    const pages = (sender.siteDirectoryBlock || '').trim();
    if (pages) lines.push(`${pages}\nIn outreach: when the email's rules allow a link, use the page that matches what this prospect needs, never the homepage by default.`);

    // Every outreach prompt — src/constants/special-category-rule.ts.
    lines.push(SPECIAL_CATEGORY_RULE);

    return lines.join('\n');
}

/**
 * The rule that makes the block above bite.
 *
 * Stated as a prohibition and not just an instruction to sign off correctly, because the failure
 * was not the model ignoring a sign-off rule — there wasn't one — it was the model reaching for the
 * only company name it could see. Naming the two names it must never use closes that off directly.
 */
export const SENDER_IDENTITY_RULE =
    'NEVER mention Be More Swan, this platform, an AI assistant, or the name of the assistant producing this email in anything the prospect will read — not in the subject, the body, or the sign-off. The prospect has no relationship with any of them, and a sign-off carrying a name the sender does not trade under makes a genuine email look like it came from a stranger. The only business you may name as the sender is the one identified above.';
