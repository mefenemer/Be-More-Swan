/**
 * src/utils/site-audit-advice.ts — how to put each Mystery Shopper score check right, in plain words.
 *
 * Owner 2026-12-04: a missed check offered "Ask <name> how to fix this", which opened the chat to ask. The
 * suggestion should sit next to the item instead, and be copyable — for an owner whose site we don't host, who
 * pastes it into their own site builder or sends it to whoever runs the site.
 *
 * Fixed text, one line per check (site-score.ts DETERMINISTIC_CHECKS + RUBRIC): free, the same every time, and
 * it never invents a fact about the business. Where the shopper wrote a suggested fix for that check
 * (site_audit_fixes.check_id), the Website tab shows that wording instead, which quotes the page.
 * tests/site-audit-suggest.test.ts fails when a check has no line here.
 */
export const CHECK_ADVICE: Readonly<Record<string, string>> = {
    // ── First impression ──
    one_h1: 'Give the page one main headline (one H1). If your site builder marks several lines as "Heading 1", keep the most important one and set the others to Heading 2.',
    h1_length: 'Rewrite the headline in 3 to 14 words: what you do, for whom, and the result — e.g. "Bookkeeping for busy salons, done in a day".',
    has_subheadline: 'Add one short line under the headline that says how you do it or what the buyer gets, e.g. "Fixed monthly price, a named accountant, no jargon".',
    has_primary_cta: 'Put one clear button near the top of the page, above the fold, that takes the visitor to the next step you want (book, buy, call or enquire).',
    cta_outcome: 'Change the top button text from "Learn more" or "Submit" to what the visitor gets, e.g. "Book a free call", "Get my quote" or "See prices".',
    proof_present: 'Add proof near the top: two or three short customer quotes with a name, a review score, or one short case study.',
    proof_quantified: 'Put a number into your proof: a result ("saved 14 hours a week"), a count ("312 clients") or a rating ("4.9 from 120 reviews"). Use real figures only.',
    risk_reversal: 'Show a low-risk first step: a starting price, a guarantee, a free trial or a free first call — whichever is true for you.',
    says_what: 'Rewrite the headline and the line under it so a stranger can say in five seconds what you sell. Name the product or service in plain words.',
    says_who: 'Name who it is for in the headline or the line under it, e.g. "for independent cafés" or "for families in Leeds".',
    says_outcome: 'Lead with the result the buyer gets (time saved, money made, a problem gone), then how you do it.',
    h1_generic: 'Make the headline specific to you: name your service, your type of customer or your place, so no other business could use the same words.',
    jargon: 'Swap buzzwords such as "solutions", "innovative" or "empowering" for plain words that say what you actually do.',
    cta_fits_goal: 'Point the main button at the action you want most (set in Settings, "What should a visitor do?"), and give it words that match.',
    // ── AI search readiness ──
    title_ok: 'Set the page title (the words in the browser tab and on Google) to 10–65 characters: your service, then your business name.',
    description_ok: 'Write a search description of 50–170 characters that says what you offer, for whom and where. It is in your site builder\'s SEO settings for the page.',
    schema_present: 'Add structured data (schema.org) to the page. Most site builders have an SEO or "structured data" setting; on others, ask whoever runs the site to add it.',
    schema_entity: 'In the structured data, say what kind of business this is: Organization, LocalBusiness or a more exact type, with your name, address and website.',
    faq_present: 'Add a short questions-and-answers section with the 4–6 things buyers ask before they buy (price, how it works, how long it takes, who it suits).',
    indexable: 'Remove the "noindex" setting so search engines can show this page. It is usually a "hide from search engines" switch in the page\'s SEO settings.',
    https: 'Serve the site over https. Turn on SSL in your hosting or site-builder settings, or ask your web host.',
    mobile_viewport: 'Add a viewport tag so the page fits phones (<meta name="viewport" content="width=device-width, initial-scale=1">). Modern site builders add it for you.',
    images_alt: 'Give each image a short description (alt text) that says what it shows, e.g. "Owner Sam fitting a boiler in a family kitchen".',
    lang_set: 'Declare the page\'s language (for example <html lang="en-GB">). It is a site-wide language setting in most site builders.',
    // ── Against competitors ──
    proof_vs: 'Add more proof than your competitors show: more reviews, named testimonials, client logos or a case study.',
    pricing_vs: 'Show a price, a "from" price or a guarantee, as your competitors do, so a buyer doesn\'t have to ask before they can compare.',
    schema_vs: 'Add structured data (schema.org) describing your business, as your competitors do, so search engines and AI assistants can read it.',
    faq_vs: 'Answer buyers\' common questions on the page, as your competitors do, in a short questions-and-answers section.',
    cta_vs: 'Make your top button promise an outcome, as your competitors\' buttons do, e.g. "Get my free quote" rather than "Contact us".',
    clearer_promise: 'Sharpen your promise: say exactly what the buyer gets and by when, more clearly than the clearest competitor.',
    feels_safer: 'Make choosing you feel safe: show reviews, a guarantee, visible prices and who is behind the business.',
    distinct: 'Say one specific thing that sets you apart and that no competitor claims: a method, a speciality, a promise or a fact about you.',
    category_clear: 'Name your category in plain words in the page title, headline and first paragraph, e.g. "family law firm in Bristol".',
    audience_place_clear: 'Say who you serve and where: a town or region, or that you work with customers remotely.',
    citable_facts: 'Add concrete facts someone could quote: years trading, number of clients, named methods, qualifications or awards. Real ones only.',
    answers_questions: 'Answer what buyers ask before they buy: price or a price range, how it works, how long it takes, and who it is right for.',
};

/** The advice for one check id, or null when there is none (an unknown or retired check). */
export function checkAdvice(id: unknown): string | null {
    return typeof id === 'string' && Object.prototype.hasOwnProperty.call(CHECK_ADVICE, id) ? CHECK_ADVICE[id] : null;
}
