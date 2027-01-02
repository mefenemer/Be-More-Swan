// src/utils/notification-templates-catalog.ts
// US-COMMS-2: Default catalog for every IN-APP notification.
//
// The in-app twin of email-templates-catalog.ts, and the SINGLE SOURCE OF TRUTH in two ways:
//   1. DEFAULT  — the admin "Notification Templates" UI lists these and inserts a
//      notification_templates row only on first edit ("Restore to Default" deletes it again).
//   2. FALLBACK — createNotification() renders from here whenever the DB row is missing,
//      blank, or the table isn't migrated yet, so copy can never go missing from the feed.
//
// ── Why templateKey and not notifications.type ───────────────────────────────
// `type` is NOT unique per message: 'system' alone backs 10 distinct notifications and
// 'billing' 4. It also drives category/priority/dismissibility routing (notification-actions.ts)
// and resolve-on-success matching, so it must stay code-owned. templateKey identifies ONE
// piece of copy; the type it stamps is declared here, not editable by admins.
//
// ── Variables are per-template, not global ───────────────────────────────────
// Unlike EMAIL_VARIABLES (one global list), each entry declares exactly the variables its
// call site passes. That makes the admin's "Insert variable" list accurate per template and
// lets save-time validation reject a variable the call site will never supply (AC5) — a
// stronger guarantee than a global list can give.
//
// ── Pluralisation stays at the call site ─────────────────────────────────────
// The merge engine has no plural rules. Where copy varies by count, the call site passes a
// resolved noun phrase (e.g. postCount: "3 posts" / "1 post") rather than a bare number.
// Conditional copy is split into separate keys so admins can edit each variant.

export interface NotificationVariable {
    /** Merge path, e.g. "assistant.name". */
    key: string;
    /** Human label for the admin dropdown. */
    label: string;
    /** Dummy value used by preview (AC6). */
    sample: string;
}

export interface NotificationTemplateDefault {
    /** Stable, code-owned copy id — never renamed once shipped. */
    templateKey: string;
    /** Display name in the admin list. */
    name: string;
    category:
        | 'Onboarding' | 'Billing' | 'Content' | 'Connections'
        | 'Assistants' | 'Compliance' | 'Security' | 'Support' | 'Platform';
    /** The notifications.type stamped on the row — drives routing. NOT admin-editable. */
    type: string;
    title: string;
    message: string;
    /** Exactly the variables the call site supplies. */
    variables: NotificationVariable[];
}

const v = (key: string, label: string, sample: string): NotificationVariable => ({ key, label, sample });

// Frequently reused variable declarations.
const ASSISTANT_NAME = v('assistant.name', 'Assistant name', 'Social Media Assistant');
const PLAN_NAME = v('plan.name', 'Plan name', 'Growth');
const ORG_NAME = v('org.name', 'Workspace name', 'Acme Marketing');
const PLATFORM_LABEL = v('platform.label', 'Platform name', 'LinkedIn');
const AMOUNT = v('billing.amount', 'Amount', '£49.00');

export const NOTIFICATION_DEFAULTS: NotificationTemplateDefault[] = [
    // ── Onboarding ───────────────────────────────────────────────────────────
    {
        templateKey: 'welcome_verified',
        name: 'Welcome (after verification)',
        category: 'Onboarding',
        type: 'welcome',
        title: 'Welcome to Be More Swan!',
        message: 'Thanks for registering and welcome to Be More Swan. Your workspace is ready.',
        variables: [],
    },
    {
        templateKey: 'welcome_paid',
        name: 'Welcome (after payment)',
        category: 'Onboarding',
        type: 'welcome',
        title: 'Welcome to Be More Swan!',
        message: 'Your workspace is ready. Open the Setup Wizard to build your AI assistant and go live.',
        variables: [],
    },
    {
        templateKey: 'onboarding_prompt',
        name: 'Finish workspace setup',
        category: 'Onboarding',
        type: 'onboarding_prompt',
        title: 'Finish setting up your workspace',
        message: 'Open the Setup Wizard to build your AI assistant — it walks you through every step, from your business details to going live.',
        variables: [],
    },
    {
        templateKey: 'onboarding_incomplete',
        name: 'Assistant setup incomplete',
        category: 'Onboarding',
        type: 'onboarding_incomplete',
        title: 'Complete your assistant setup',
        message: 'You have not yet completed the onboarding of your digital assistant. Pick up where you left off.',
        variables: [],
    },
    {
        templateKey: 'setup_complete',
        name: 'Setup complete',
        category: 'Onboarding',
        type: 'setup_complete',
        title: 'Setup complete 🎉',
        message: 'Your business profile and assistant are ready — your assistant is now working for you.',
        variables: [],
    },
    {
        templateKey: 'assistant_setup_received',
        name: 'Assistant setup received',
        category: 'Onboarding',
        type: 'system',
        title: 'Assistant Setup Received',
        message: '{{assistant.name}} is being built. We\'ll notify you when it\'s ready.',
        variables: [ASSISTANT_NAME],
    },

    // ── Assistants ───────────────────────────────────────────────────────────
    {
        templateKey: 'assistant_hired',
        name: 'Assistant hired',
        category: 'Assistants',
        type: 'system',
        title: '{{assistant.name}} has joined your team',
        message: '{{assistant.name}} is hired and ready — finish its setup to put it to work.',
        variables: [ASSISTANT_NAME],
    },
    {
        templateKey: 'provisioning_complete',
        name: 'Assistant provisioned',
        category: 'Assistants',
        type: 'provisioning_complete',
        title: 'Ready for Work',
        message: '{{assistant.name}} is provisioned and ready for work. Open it and Initiate Kick-Off to put it to work.',
        variables: [ASSISTANT_NAME],
    },
    {
        templateKey: 'assistant_kickoff_complete',
        name: 'Assistant kicked off',
        category: 'Assistants',
        type: 'assistant_kickoff_complete',
        title: '{{assistant.name}} is now working',
        message: '{{assistant.name}} ({{assistant.directive}}) has been kicked off and is now actively working. {{assistant.connection_sentence}}',
        variables: [
            ASSISTANT_NAME,
            v('assistant.directive', 'Directive', 'Grow inbound leads'),
            v('assistant.connection_sentence', 'Connection summary sentence', 'It is connected to LinkedIn and Gmail.'),
        ],
    },
    {
        templateKey: 'assistant_reinstated',
        name: 'Assistant reinstated',
        category: 'Assistants',
        type: 'assistant_reinstated',
        title: '"{{assistant.name}}" has been reinstated',
        message: '"{{assistant.name}}" is back in your active workspace.',
        variables: [ASSISTANT_NAME],
    },
    {
        // Signal Inbox (Phase 1a). Raised ONCE per completed discovery run, never once per lead —
        // a run can find 50, and 50 notifications for one action is how a notification centre
        // becomes something users mute. Idempotency comes from discovery_jobs.signals_published_at.
        //
        // ⚠️ Says "companies", not "signals". "Signal" is our internal word for a row in this tab
        // and it reads as jargon in a notification, which arrives with none of the tab's
        // explanatory copy around it. A user who has never opened the tab cannot tell whether a
        // signal is a lead, an alert or a metric. The tab itself already explains itself in plain
        // words ("approved companies become leads") — this matches it, and names the destination
        // by its user-facing label ("Searches", assistant-dashboard-registry.js `signalInbox`).
        templateKey: 'search_signals_published',
        name: 'Saved search found new companies',
        category: 'Assistants',
        type: 'search_signals_published',
        title: '{{assistant.name}} found {{search.companies}} to review',
        message: 'Your saved search "{{search.name}}" {{search.ending}} and found {{search.companies}} matching your criteria. {{search.coverage}} {{search.outcome}}',
        variables: [
            ASSISTANT_NAME,
            v('search.name', 'Saved search name', 'UK retreat venues'),
            // Resolved noun phrase, not a bare number — the merge engine has no plural rules, and
            // the old copy said "found 1 new signals" on a single-hit run.
            v('search.companies', 'Companies found (noun phrase)', '14 companies'),
            // ── Added 2026-08-25, docs/lead-generator-completeness-plan.md §3 ────────────────────
            //
            // ⚠️ ADDED, never renamed. Renaming a merge variable blanks every tenant override that
            // used the old key, and these three sit beside two that shipped long ago.
            //
            // The message used to end in "Approve the ones worth pursuing", unconditionally — the
            // same sentence whether the run had worked its whole plan or stopped at a cap with the
            // market half-read. A customer read that, counted the addresses and asked a human
            // "does that seem right?". All three of these are facts the run already recorded on
            // discovery_jobs.cursor and never surfaced.
            v('search.ending', 'How the run ended', 'finished running'),
            v('search.coverage', 'What the run covered', 'It ran all 14 searches it planned and read 120 results — most were companies it had not seen before, so there is likely more of this market left to find.'),
            v('search.outcome', 'What happened and what to do next', 'They are already on your Leads tab, under New — open the ones worth pursuing to find their contact and get an email ready.'),
        ],
    },
    {
        templateKey: 'review_link_response',
        name: 'Review link response',
        category: 'Assistants',
        type: 'review_link_response',
        title: '{{review.guest}} {{review.outcome}}',
        message: 'A response to the post you shared for review. Open it to see what they said and decide what happens next.',
        variables: [
            ASSISTANT_NAME,
            v('review.guest', 'Name the guest typed', 'Sarah'),
            v('review.outcome', 'What they did', 'approved it'),
        ],
    },
    {
        // The Mystery Shopper finished a check (src/utils/site-audit.ts executeAuditRun). Only sent
        // for a check that re-scored — an unchanged week is not news. The score is passed as a
        // string ('—' when the page couldn't be scored) so the merge never prints "null".
        templateKey: 'site_audit_ready',
        name: 'Website check ready',
        category: 'Assistants',
        type: 'site_audit_ready',
        title: 'Your website scored {{audit.score}}/100',
        message: '{{assistant.name}} has read {{audit.site}} the way a buyer would and lined up the changes that matter most.',
        variables: [
            ASSISTANT_NAME,
            v('audit.score', 'Overall score', '64'),
            v('audit.site', 'Website', 'yourbusiness.co.uk'),
        ],
    },
    {
        // The Business Mentor finished a "Look this up" (src/utils/mentor-jobs.ts). The answer and its
        // links are also posted into the chat it was asked from and listed on its Plan tab.
        templateKey: 'mentor_research_ready',
        name: 'Business Mentor research ready',
        category: 'Assistants',
        type: 'mentor_research_ready',
        title: '{{assistant.name}} looked it up',
        message: 'The answer to "{{research.question}}" is ready, with its sources, {{research.where}}.',
        variables: [
            ASSISTANT_NAME,
            v('research.question', 'The question asked (shortened at a word)', 'How many UK small businesses use social media?'),
            v('research.where', 'Where to find it', 'in your chat and on the Plan tab'),
        ],
    },
    {
        // The Business Mentor's weekly review is written (src/utils/mentor-review.ts). The review and its
        // suggestions are in the owner's or admin's chat with the Mentor; the suggestions also wait in
        // Notifications ▸ Needs you. Sent to owners and admins, each by their own preferences (§2.4).
        templateKey: 'mentor_weekly_review',
        name: 'Business Mentor weekly review',
        category: 'Assistants',
        type: 'mentor_weekly_review',
        title: 'Your weekly review from {{assistant.name}}',
        message: '{{review.summary}} ({{review.proposals}} — in your chat with {{assistant.name}}.)',
        variables: [
            ASSISTANT_NAME,
            v('review.summary', 'The review’s headline (up to 200 characters)', 'A steady week: 12 posts out and the follower goal on track.'),
            v('review.proposals', 'How many suggestions it made', '2 suggestions to look at'),
        ],
    },
    {
        // The Business Mentor's morning summary (src/utils/mentor-morning.ts), built by rules — no model.
        // The full summary is in the owner's or admin's chat with the Mentor.
        templateKey: 'mentor_morning_summary',
        name: 'Business Mentor morning summary',
        category: 'Assistants',
        type: 'mentor_morning_summary',
        title: 'Your morning summary from {{assistant.name}}',
        message: '{{morning.headline}}',
        variables: [
            ASSISTANT_NAME,
            v('morning.headline', 'One line: the summary’s main points', '2 sales (£85) · 3 bookings today · 1 new enquiry'),
        ],
    },
    // The Email Assistant (src/utils/mailbox-notify.ts). To the MAILBOX OWNER only, counts and their own
    // address only — never a sender, subject or summary.
    {
        templateKey: 'email_needs_you',
        name: 'Email Assistant: emails need you now',
        category: 'Assistants',
        type: 'email_needs_you',
        title: '{{emails.now}}',
        message: 'In {{mailbox.address}}. Open your Inbox to see them.',
        variables: [v('emails.now', 'How many need you now', '2 emails need you now'), v('mailbox.address', 'Mailbox address', 'hello@example.com')],
    },
    {
        templateKey: 'email_morning_digest',
        name: 'Email Assistant: your email this morning',
        category: 'Assistants',
        type: 'email_morning_digest',
        title: 'Your email this morning',
        message: '{{digest.line}}',
        variables: [v('digest.line', 'The morning line', '3 emails need you (1 now) · 12 sorted yesterday · 5 ready to clear'), v('mailbox.address', 'Mailbox address', 'hello@example.com')],
    },
    {
        // The Business Mentor drafted a strategy document (src/utils/mentor-jobs.ts). Nothing is saved
        // until the user chooses "Use this draft".
        templateKey: 'mentor_draft_ready',
        name: 'Business Mentor draft ready',
        category: 'Assistants',
        type: 'mentor_draft_ready',
        title: 'Your {{document.name}} draft is ready',
        message: '{{assistant.name}} has drafted it for you to check. Nothing is saved until you choose "Use this draft" on the Plan tab or in your chat.',
        variables: [
            ASSISTANT_NAME,
            v('document.name', 'Document', 'business plan'),
        ],
    },
    {
        // The Website Assistant finished an AI draft of the whole site (site-store.ts runSiteDraft).
        // Nothing is live: a draft is only ever published by the owner's click (step 3).
        templateKey: 'site_draft_ready',
        name: 'Website draft ready',
        category: 'Assistants',
        type: 'site_draft_ready',
        title: 'Your website draft is ready to look at',
        message: '{{assistant.name}} has drafted {{site.pages}}. Open the preview to read it, change anything, and fill in the parts in [square brackets]. Nothing is live yet.',
        variables: [
            ASSISTANT_NAME,
            v('site.pages', 'Pages drafted (noun phrase)', '4 pages'),
        ],
    },
    {
        // A competitor the Mystery Shopper watches changed its page (site-audit.ts executeAuditRun).
        // Names the first change; `competitor.more` is a full sentence or empty, so the merge never
        // has to pluralise.
        templateKey: 'site_audit_competitor_change',
        name: 'Competitor changed their website',
        category: 'Assistants',
        type: 'site_audit_competitor_change',
        title: '{{competitor.site}} changed their website',
        message: '{{assistant.name}} spotted it on this week\'s check: {{competitor.change}}. {{competitor.more}}',
        variables: [
            ASSISTANT_NAME,
            v('competitor.site', 'Competitor website', 'rival-agency.co.uk'),
            v('competitor.change', 'The first change, in words', 'Headline changed from "Bookkeeping for agencies" to "Agency bookkeeping — or your first month free"'),
            v('competitor.more', 'Sentence when there is more, or empty', 'More changes are listed on the Results tab.'),
        ],
    },
    {
        // The website reached its target score (site-audit.ts). Sent once — the audit moves to
        // 'goal_met' and keeps being checked weekly.
        templateKey: 'site_audit_goal_met',
        name: 'Website reached its target score',
        category: 'Assistants',
        type: 'site_audit_goal_met',
        title: '{{audit.site}} reached {{audit.score}}/100',
        message: 'That hits your target of {{audit.target}}. {{assistant.name}} will keep checking it every week — and on the Website tab you can move on to your next most important page.',
        variables: [
            ASSISTANT_NAME,
            v('audit.site', 'Website', 'yourbusiness.co.uk'),
            v('audit.score', 'Score', '87'),
            v('audit.target', 'Target', '85'),
        ],
    },
    {
        // A PROSPECT wrote back (Phase 2a reply ingest, netlify/functions/inbound-email.ts).
        //
        // ⚠️ This is the one notification in the lead pipeline that is genuinely time-critical, and
        // it shipped with nothing at all: the reply was recorded, the cadence halted and the ledger
        // written, and the only way to find out was to happen to open the Conversations tab. A warm
        // reply left unanswered for a week is the most expensive silence this product can produce,
        // which is why it sits in `approvals` (push ON) rather than beside the run summaries.
        //
        // Names the company, never the prospect's address: the address is third-party personal data
        // and a notification row is the least controlled place in the product to put it (it is
        // rendered in the bell, emailed by the fallback, and pushed to a lock screen).
        templateKey: 'lead_reply_received',
        name: 'A prospect replied to outreach',
        category: 'Assistants',
        type: 'lead_reply_received',
        title: '{{lead.company}} replied to your outreach',
        message: 'A prospect has written back to {{assistant.name}}. Follow-up emails to them have stopped automatically — read the reply and answer it from the lead on the Leads tab (under Replied).',
        variables: [
            ASSISTANT_NAME,
            // Falls back to the contact's domain, then to a plain "A prospect", at the call site —
            // a thread whose lead record has been deleted still deserves a readable sentence.
            v('lead.company', 'Company that replied', 'Harbour View Retreats'),
        ],
    },
    {
        // A booking made on a site's booking section (bookings.ts announceNewBooking). `booking.next`
        // is a full sentence: confirm/decline for a request, "it is confirmed" for instant bookings.
        templateKey: 'site_booking_received',
        name: 'New booking from your website',
        category: 'Assistants',
        type: 'site_booking_received',
        title: '{{booking.who}}: {{booking.what}}, {{booking.when}}',
        message: '{{booking.next}}',
        variables: [
            ASSISTANT_NAME,
            v('booking.who', 'Who booked', 'Sam Patel'),
            v('booking.what', 'What they booked', 'Cut & blow-dry with Elena'),
            v('booking.when', 'When', 'Friday 16 October, 10am–10:45am'),
            v('booking.next', 'What happens next (sentence)', 'Confirm or decline it on the Bookings tab.'),
        ],
    },
    {
        // A customer cancelled or moved their own booking from the link in their email (bookings.ts
        // announceCustomerChange). `booking.change` is a phrase; `booking.next` a full sentence.
        templateKey: 'site_booking_changed',
        name: 'A customer changed their booking',
        category: 'Assistants',
        type: 'site_booking_changed',
        title: '{{booking.who}} {{booking.change}}',
        message: '{{booking.next}}',
        variables: [
            ASSISTANT_NAME,
            v('booking.who', 'Who', 'Sam Patel'),
            v('booking.change', 'What they did (phrase)', 'moved their booking from Friday 16 October, 10am to Saturday 17 October, 11am'),
            v('booking.next', 'What happens next (sentence)', 'The new time is confirmed — the old one is free again.'),
        ],
    },
    {
        // A customer answered a review request email (site-review.ts). The review is 'pending' until
        // the owner approves it in Audience ▸ Reviews. `review.stars` is "5★" or "no stars".
        templateKey: 'site_review_received',
        name: 'A customer sent a review',
        category: 'Assistants',
        type: 'site_review_received',
        title: 'New review from {{review.who}} ({{review.stars}})',
        message: '{{review.next}}',
        variables: [
            ASSISTANT_NAME,
            v('review.who', 'Their name, as they want it shown', 'Sam P.'),
            v('review.stars', 'Their stars', '5★'),
            v('review.next', 'What happens next (sentence)', 'Approve it in Audience ▸ Reviews to show it on your website.'),
        ],
    },
    {
        // The workspace's Stripe account became able to take payments (site-shop.ts
        // announcePaymentsReady — on return from Stripe's onboarding, or Stripe's account.updated).
        templateKey: 'site_payments_ready',
        name: 'Stripe connected — your website can take payments',
        category: 'Assistants',
        type: 'site_payments_ready',
        title: 'Stripe is connected — your website can take payments',
        message: 'Buy buttons on your products and any booking deposits are now live on your website. The money goes straight to your Stripe account; Be More Swan takes no fee.',
        variables: [ASSISTANT_NAME],
    },
    {
        // A client paid an invoice from the Clients page by card (client-invoice-pay.ts). `invoice.next` is a full
        // sentence: it is marked as paid, or the money came after it was already paid or cancelled.
        templateKey: 'client_invoice_paid',
        name: 'A client paid an invoice by card',
        category: 'Billing',
        type: 'client_invoice_paid',
        title: '{{invoice.client}} paid {{invoice.amount}} for invoice {{invoice.number}}',
        message: '{{invoice.next}}',
        variables: [
            v('invoice.client', 'The client', 'Harbour Bakery'),
            v('invoice.amount', 'Amount paid', '£480.00'),
            v('invoice.number', 'Invoice number', 'INV-004'),
            v('invoice.next', 'What happens next (sentence)', 'It’s marked as paid. The money is in your Stripe account.'),
        ],
    },
    {
        // A client approved a task on their private project page (client-share.ts). Who and the note are typed by whoever has the link.
        templateKey: 'client_project_answer',
        name: 'A client approved something',
        category: 'Assistants',
        type: 'client_project_answer',
        title: '{{answer.client}} approved “{{answer.task}}”',
        message: '{{answer.project}}: {{answer.detail}}',
        variables: [
            v('answer.client', 'The client', 'Harbour Bakery'),
            v('answer.task', 'The task', 'Menu design, second draft'),
            v('answer.project', 'The project', 'Spring menu'),
            v('answer.detail', 'Who answered and what they wrote', 'Ana answered from the project’s client page. The task is ticked off.'),
        ],
    },
    {
        // The client asked for a change instead. It needs the owner until the task is finished or the client answers again
        // (client-work.ts closeChangeRequests).
        templateKey: 'client_change_requested',
        name: 'A client asked for a change',
        category: 'Assistants',
        type: 'client_change_requested',
        title: '{{answer.client}} asked for a change to “{{answer.task}}”',
        message: '{{answer.project}}: {{answer.detail}}',
        variables: [
            v('answer.client', 'The client', 'Harbour Bakery'),
            v('answer.task', 'The task', 'Menu design, second draft'),
            v('answer.project', 'The project', 'Spring menu'),
            v('answer.detail', 'Who answered and what they wrote', 'Ana answered from the project’s client page. They wrote: Could the prices be bigger? The task is still open.'),
        ],
    },
    {
        // Someone accepted or declined a quote on its private page (client-quote.ts). Who and the note are typed by whoever has the link.
        templateKey: 'client_quote_answer',
        name: 'A quote was accepted or declined',
        category: 'Assistants',
        type: 'client_quote_answer',
        title: '{{quote.client}} {{quote.said}} quote {{quote.number}}',
        message: '{{quote.title}}: {{quote.detail}}',
        variables: [
            v('quote.client', 'Who the quote is for', 'Harbour Bakery'),
            v('quote.said', 'accepted or declined', 'accepted'),
            v('quote.number', 'Quote number', 'QU-004'),
            v('quote.title', 'What the quote is for', 'Spring menu'),
            v('quote.detail', 'Who answered and what happens next', 'Ana answered from the quote’s page. The work is on your Clients page, ready to invoice when you are.'),
        ],
    },
    {
        // They asked for a change instead. It needs the owner until the quote is changed, withdrawn or answered again
        // (client-quote.ts closeQuoteRequests).
        templateKey: 'client_quote_change',
        name: 'A change to a quote was asked for',
        category: 'Assistants',
        type: 'client_quote_change',
        title: '{{quote.client}} asked for a change to quote {{quote.number}}',
        message: '{{quote.title}}: {{quote.detail}}',
        variables: [
            v('quote.client', 'Who the quote is for', 'Harbour Bakery'),
            v('quote.number', 'Quote number', 'QU-004'),
            v('quote.title', 'What the quote is for', 'Spring menu'),
            v('quote.detail', 'Who answered and what they wrote', 'Ana answered from the quote’s page. They wrote: Could we leave out the photos? Change it and send it again when you’re ready.'),
        ],
    },
    {
        // A visitor paid on a site's products section (site-shop.ts recordPaidCheckout, from the
        // Connect webhook). The owner is also emailed the order with the delivery address.
        templateKey: 'site_order_received',
        name: 'New order from your website',
        category: 'Assistants',
        type: 'site_order_received',
        title: 'New order: {{order.item}} ({{order.total}})',
        message: 'Someone paid on your website. The money is in your Stripe account; the order and any delivery address are on the Website tab under Orders, and in your email.',
        variables: [
            ASSISTANT_NAME,
            v('order.item', 'What they bought', 'House Blend, 1kg'),
            v('order.total', 'Amount paid', '£24'),
        ],
    },
    {
        // A paid order took a product (or option) down to its low-stock level or to 0 (shop-stock-alerts.ts,
        // online shop Phase 2). Title and message are written from the counts; the Shopkeeper also says it in Team Chat.
        templateKey: 'shop_stock_alert',
        name: 'Low stock or sold out',
        category: 'Assistants',
        type: 'shop_stock_alert',
        title: '{{stock.title}}',
        message: '{{stock.message}}',
        variables: [
            v('stock.title', 'What ran low', 'Low stock: 3 left of Lavender candle'),
            v('stock.message', 'What to do', "3 left of Lavender candle — that's the low-stock level you set. Set a new count on the Shop tab when more arrive."),
        ],
    },
    {
        // Someone messaged the business's Facebook Page or Instagram account (meta-webhook.ts →
        // social-messages.ts notifyConversationOpened): one card per conversation that starts waiting.
        templateKey: 'social_message_received',
        name: 'New Facebook / Instagram message',
        category: 'Assistants',
        type: 'social_message_received',
        title: 'Someone messaged you on {{platform.name}}',
        message: 'It is in Replies on {{assistant.name}}’s Engagement tab, with a reply ready to draft. Meta only lets you answer within 24 hours of their last message.',
        variables: [
            ASSISTANT_NAME,
            v('platform.name', 'Facebook or Instagram', 'Instagram'),
        ],
    },
    {
        // The "4 hours left" reminder for a conversation still waiting (social-messages.ts runMessagesTick).
        templateKey: 'social_message_window_closing',
        name: 'Facebook / Instagram message: 4 hours left to reply',
        category: 'Assistants',
        type: 'social_message_window_closing',
        title: '4 hours left to answer {{person.name}} on {{platform.name}}',
        message: 'After that Meta closes the conversation and the reply can only be written in the {{platform.name}} app. It is in Replies on {{assistant.name}}’s Engagement tab.',
        variables: [
            ASSISTANT_NAME,
            v('platform.name', 'Facebook or Instagram', 'Instagram'),
            v('person.name', 'Who sent the message', 'Sam Patel'),
        ],
    },
    {
        // A visitor sent a message from a site's contact section (site-forms.ts). The owner is also
        // emailed the message itself; this card points at the Website tab's enquiries list.
        templateKey: 'site_enquiry_received',
        name: 'New enquiry from your website',
        category: 'Assistants',
        type: 'site_enquiry_received',
        title: '{{enquiry.name}} sent a message from your website',
        message: 'It is on the Website tab under Enquiries, and in your email. Reply to them directly — {{assistant.name}} does not answer enquiries for you.',
        variables: [
            ASSISTANT_NAME,
            v('enquiry.name', 'Who sent it', 'Sam Patel'),
        ],
    },
    {
        // An erasure request took a COMPANY-grain block (lead-generation.ts `erase_prospect`).
        //
        // Raised only when the erased prospect had no address. With one, `lead_opt_outs` stops us
        // contacting that person and the company stays a legitimate prospect — nothing worth
        // telling anyone. Without one there is no address grain to block at, so the erasure excludes
        // the company's domain from every search in the workspace, and a whole company silently
        // leaves everyone's pipeline on one person's press. The teammate who built that search finds
        // out by noticing an absence, which is the worst way to learn anything.
        //
        // ⚠️ Names the DOMAIN and nothing else about the person — not their name, not their address.
        // The domain has to be here or the alert is unactionable ("a company was blocked" — which?),
        // and it is already held in plaintext on the search's own exclusion list, so this puts no
        // new personal data anywhere. Everything that identified the individual has just been
        // deleted on purpose; a notification row is the last place to write it back.
        templateKey: 'lead_company_blocked',
        name: 'A company was blocked by an erasure request',
        category: 'Assistants',
        type: 'lead_company_blocked',
        title: '{{lead.domain}} will no longer appear in your searches',
        message: 'Someone asked {{assistant.name}} to erase their data, and there was no email address on that lead to add to your do-not-contact list. {{lead.domain}} has been excluded from {{lead.searches}} instead, so nobody at that company will be found again. You can undo this in the search’s own settings if it was not what you intended.',
        variables: [
            ASSISTANT_NAME,
            v('lead.domain', 'Company domain blocked', 'harbourviewretreats.co.uk'),
            // A noun phrase, not a bare number: "excluded from 3" reads as nonsense, and the
            // singular case ("your search") is the common one on a workspace with one saved search.
            v('lead.searches', 'Searches it was added to (noun phrase)', 'all 3 of your searches'),
        ],
    },
    {
        // Leads about to fall out of the Outreach queue on the 30-day retention clock
        // (netlify/functions/lead-retention-sweep.ts). ONE digest per assistant per run, never one
        // per lead: a tenant back from a fortnight away would otherwise be handed forty rows.
        //
        // The warning exists because the sweep was silent in both directions — nothing before it
        // moved a lead and nothing after. A user who had never opened the All leads tab's Deleted
        // section had no way to learn that unreviewed leads expire at all.
        templateKey: 'leads_expiring_soon',
        name: 'Leads about to be retired',
        category: 'Assistants',
        type: 'leads_expiring_soon',
        title: '{{lead.count}} waiting on your decision',
        message: '{{assistant.name}} has {{lead.count}} that will be moved to the Deleted section in {{lead.days}} unless you approve, archive or act on them. Nothing is destroyed — but they leave your To approve list.',
        variables: [
            ASSISTANT_NAME,
            v('lead.count', 'Leads expiring (noun phrase)', '7 leads'),
            v('lead.days', 'Time remaining (noun phrase)', '3 days'),
        ],
    },
    {
        // Leads board Phase 1b: a background "Approve & send" finished (process-lead-sends.ts).
        templateKey: 'lead_send_job_finished',
        name: 'Background sending finished',
        category: 'Assistants',
        type: 'lead_send_job_finished',
        title: 'Your emails have all gone out',
        message: '{{assistant.name}} finished sending: {{job.sent}} sent{{job.skipped}}. Replies land in Leads.',
        variables: [
            ASSISTANT_NAME,
            v('job.sent', 'Emails sent (noun phrase)', '1,238 emails'),
            v('job.skipped', 'Skipped part, empty when none', ', 2 skipped and back in To approve'),
        ],
    },
    {
        // Leads board Phase 1b: ONE waiting email (over the daily cap) that won't go after all.
        templateKey: 'lead_send_skipped',
        name: 'A waiting email was not sent',
        category: 'Assistants',
        type: 'lead_send_skipped',
        title: 'An approved email wasn’t sent',
        message: '{{assistant.name}} didn’t send your email to {{lead.name}}: {{lead.reason}} It’s back in To approve.',
        variables: [
            ASSISTANT_NAME,
            v('lead.name', 'The lead (company)', 'Acme Retreats'),
            v('lead.reason', 'Why (a sentence)', 'Your sending inbox is disconnected.'),
        ],
    },
    {
        // Leads board Phase 1b: a background "Approve & send" paused on a workspace-wide problem.
        templateKey: 'lead_send_job_paused',
        name: 'Background sending paused',
        category: 'Assistants',
        type: 'lead_send_job_paused',
        title: 'Sending has paused',
        message: '{{assistant.name}} paused sending your approved emails: {{job.reason}} Open Leads to resume once it is fixed.',
        variables: [
            ASSISTANT_NAME,
            v('job.reason', 'Why it paused (a sentence)', 'Your sending inbox is disconnected.'),
        ],
    },
    {
        // Buying triggers Phase 2: the Watch list's once-a-day note (src/utils/lead-watch-effects.ts).
        templateKey: 'watch_list_news',
        name: 'News on companies you watch',
        category: 'Assistants',
        type: 'watch_list_news',
        title: '{{watch.title}}',
        message: '{{assistant.name}}: {{watch.body}}',
        variables: [
            ASSISTANT_NAME,
            v('watch.title', 'Headline', 'News on 3 companies you watch'),
            v('watch.body', 'What changed', '2 new reasons to get in touch from Companies House: Acme Ltd, Bolt Ltd. See the Watch list tab.'),
        ],
    },
    {
        templateKey: 'assistant_archived',
        name: 'Assistant archived',
        category: 'Assistants',
        type: 'assistant_archived',
        title: '"{{assistant.name}}" has been archived',
        message: '"{{assistant.name}}" has been archived and removed from your active workspace. You have until {{archive.deletion_date}} ({{archive.grace_days}} days) to reinstate it, subject to your plan\'s assistant limit. After that date, this assistant and all of its associated data will be permanently deleted and cannot be recovered.',
        variables: [
            ASSISTANT_NAME,
            v('archive.deletion_date', 'Scheduled deletion date', '30 August 2026'),
            v('archive.grace_days', 'Grace period (days)', '30'),
        ],
    },
    {
        // Sent by milestone-progress.ts only for BETA roles (built, early access) — never a coming-soon
        // teaser, which no task count unlocks (assistant-go-live.ts hireDecision).
        templateKey: 'milestone_unlock',
        name: 'Early access unlocked',
        category: 'Assistants',
        type: 'milestone_unlock',
        title: 'You\'ve unlocked early access to {{assistant.name}}!',
        message: 'You\'ve earned early access to {{assistant.name}} — you\'re in! Head to the assistant catalogue to hire this role.',
        variables: [ASSISTANT_NAME],
    },
    {
        templateKey: 'milestone_unlocked',
        name: 'Milestone unlocked',
        category: 'Assistants',
        type: 'milestone',
        title: 'Milestone Unlocked',
        message: '{{milestone.message}}',
        variables: [v('milestone.message', 'Milestone description', 'You published your first 10 posts!')],
    },
    {
        templateKey: 'roi_milestone',
        name: 'ROI milestone reached',
        category: 'Assistants',
        type: 'roi_milestone',
        title: 'Your assistants are paying for themselves!',
        message: '£{{roi.saved}} saved this month — {{roi.multiplier}}× your subscription cost — your assistants are paying for themselves.',
        variables: [
            v('roi.saved', 'Amount saved', '412.50'),
            v('roi.multiplier', 'Multiple of subscription cost', '4.2'),
        ],
    },
    {
        templateKey: 'goal_autonomous_adjustment',
        name: 'Autonomous goal adjustment',
        category: 'Assistants',
        type: 'goal_autonomous_adjustment',
        title: 'Autonomous adjustment made',
        message: 'Assistant {{assistant.name}} automatically adjusted its {{goal.label}} to improve engagement. View Changes.',
        variables: [ASSISTANT_NAME, v('goal.label', 'Adjusted setting', 'posting schedule')],
    },
    {
        // Phase 5a §7.1 — the Strategy Agent has a change to propose and is WAITING. The wording
        // has to carry that: this notification is the only thing standing between a proposal and it
        // lapsing unread after 14 days, and the whole design principle of the phase is "proposal
        // review, never apply-then-notify". Contrast goal_autonomous_adjustment above, which is a
        // state_change because the change has already happened.
        //
        // One per org per RUN, not per proposal (§9.4) — the call site passes a resolved noun
        // phrase, since the merge engine has no plural rules.
        templateKey: 'strategy_proposal_pending',
        name: 'Strategy change proposed',
        category: 'Assistants',
        type: 'strategy_proposal_pending',
        title: 'A strategy change is waiting for you',
        message: '{{assistant.name}} has {{proposal.count}} to review — {{proposal.summary}}. Nothing changes until you approve it.',
        variables: [
            ASSISTANT_NAME,
            v('proposal.count', 'Number of proposals', '1 suggested change'),
            v('proposal.summary', 'What it wants to change', 'a new Outreach Playbook based on 7 of your edits'),
        ],
    },
    {
        // The Campaign Assistant's autonomous run has filed a decision and is waiting. Structurally
        // identical to strategy_proposal_pending above and deliberately worded the same way: the
        // decision is inert until approved, and saying so is what stops the alert reading as
        // "something has already happened to your campaign".
        //
        // Until 2026-08-07 this template did not exist and the agent sent nothing at all — the
        // Review Queue badge was the only surface, so a decision with a 2-to-14-day expiry could
        // lapse entirely unseen. The agent could not simply call createNotification() first:
        // an unknown key logs and returns false, which is a silent no-op that looks wired.
        //
        // One per org per RUN, not per decision — the call site resolves the noun phrase, since the
        // merge engine has no plural rules.
        templateKey: 'campaign_decision_pending',
        name: 'Campaign decision waiting',
        category: 'Assistants',
        type: 'campaign_decision_pending',
        title: 'Your campaign needs a decision',
        message: '{{assistant.name}} has {{decision.count}} waiting on you — {{decision.summary}}. Nothing moves until you approve it.',
        variables: [
            ASSISTANT_NAME,
            v('decision.count', 'Number of decisions', '1 decision'),
            v('decision.summary', 'What it wants to do', 'a post doing 3× your average is worth building on'),
        ],
    },
    {
        templateKey: 'paid_campaign_optimised',
        name: 'Advertising adjusted',
        category: 'Assistants',
        type: 'paid_campaign_optimised',
        title: 'We adjusted your advertising',
        // ⚠️ Names WHAT changed and WHY, because this notification reports an action already taken
        // with the customer's money. "We optimised your campaign" tells them nothing they can
        // check, disagree with, or undo.
        message: '{{assistant.name}} paused {{change.summary}}. {{change.reason}} Your daily budget is unchanged.',
        variables: [
            ASSISTANT_NAME,
            v('change.summary', 'What was paused', '1 ad on "Book 20 demos"'),
            v('change.reason', 'Why', 'Its click-through fell to 0.20% against a 1.00% average.'),
        ],
    },
    {
        templateKey: 'paid_campaign_halted',
        name: 'Advertising stopped',
        category: 'Assistants',
        type: 'paid_campaign_halted',
        title: 'We stopped your advertising',
        // The two cases that reach this: we lost control of the ad account, or we stopped being
        // able to check on the campaign. Both mean money was at risk, so both say so plainly and
        // both name the way back.
        message: '{{campaign.name}} has been stopped. {{campaign.reason}} You can restart it once things are working again.',
        variables: [
            v('campaign.name', 'Campaign objective', 'Book 20 demos with ops leads'),
            v('campaign.reason', 'Why it stopped', 'We could not reach your LinkedIn ad account.'),
        ],
    },
    {
        templateKey: 'goal_data_disconnected',
        name: 'Goal tracking paused',
        category: 'Assistants',
        type: 'goal_data_disconnected',
        title: 'Goal tracking paused',
        message: 'We lost connection to {{integration.name}}. Please re-authenticate so your assistant can continue tracking its goals.',
        variables: [v('integration.name', 'Integration name', 'Google Analytics')],
    },
    {
        // The manual-metric counterpart of goal_data_disconnected, and deliberately NOT that template.
        // Nothing is broken here and there is no integration to re-authenticate — we are simply waiting
        // on a figure only the user has. Sending the disconnection alert instead would put an
        // undismissible red "we lost connection" banner in front of someone whose goal is working
        // exactly as designed. Categorised 'informational' in notification-actions.ts for the same reason.
        templateKey: 'goal_metric_update_due',
        name: 'Goal figure due',
        category: 'Assistants',
        type: 'goal_metric_update_due',
        title: 'Time to update {{metric.label}}',
        message: 'Your goal "{{goal.label}}" tracks a figure you report yourself. Add this period\'s {{metric.label}} to keep its progress accurate.',
        variables: [
            v('goal.label', 'Goal name', 'Grow Q4 wholesale revenue'),
            v('metric.label', 'Metric name', 'Revenue (you report)'),
        ],
    },
    {
        templateKey: 'orchestration_handoff',
        name: 'Assistant hand-off',
        category: 'Assistants',
        type: 'orchestration_handoff',
        title: '{{handoff.source_name}} handed off to {{handoff.target_name}}',
        message: '{{handoff.target_name}} is now working on: {{handoff.target_action}}.',
        variables: [
            v('handoff.source_name', 'Source assistant', 'Social Media Manager'),
            v('handoff.target_name', 'Target assistant', 'Blog Writer'),
            v('handoff.target_action', 'Hand-off action', 'draft a long-form article'),
        ],
    },
    {
        templateKey: 'orchestration_limit_reached',
        name: 'Hand-off limit reached',
        category: 'Assistants',
        type: 'orchestration_limit_reached',
        title: 'Daily hand-off limit reached',
        message: 'Your assistants have reached today\'s cross-assistant hand-off limit ({{handoff.cap}}). Further hand-offs are paused until tomorrow.',
        variables: [v('handoff.cap', 'Daily hand-off cap', '25')],
    },

    // ── Content ──────────────────────────────────────────────────────────────
    {
        templateKey: 'post_generation_queued',
        name: 'Post generation queued',
        category: 'Content',
        type: 'post_generation_queued',
        title: 'Generating your post…',
        message: 'Your post is being generated. This usually takes 30–60 seconds.',
        variables: [],
    },
    {
        templateKey: 'post_generation_queued_on_demand',
        name: 'Post generation queued (on demand)',
        category: 'Content',
        type: 'post_generation_queued',
        title: 'Generating your post on demand…',
        message: 'Your post is being generated. This usually takes 30–60 seconds.',
        variables: [],
    },
    {
        templateKey: 'post_generation_queued_conversion',
        // "Sales post", the name the Review card uses (2026-10-23). The key stays conversion.
        name: 'Sales post queued',
        category: 'Content',
        type: 'post_generation_queued',
        title: 'Generating a sales post…',
        message: '{{assistant.name}} is drafting a sales post to invite your audience to work with you. It\'ll appear in Review shortly.',
        variables: [ASSISTANT_NAME],
    },
    {
        templateKey: 'post_revision_queued',
        name: 'Post revision queued',
        category: 'Content',
        type: 'post_generation_queued',
        title: 'Revising your post…',
        message: 'Your feedback was sent to the assistant. The revised draft will be ready to review shortly.',
        variables: [],
    },
    {
        templateKey: 'post_draft_ready',
        name: 'Post draft ready',
        category: 'Content',
        type: 'post_draft_ready',
        title: '{{assistant.name}}: {{platform.label}} post draft ready',
        message: 'Your {{platform.label}} post draft is ready to review.',
        variables: [ASSISTANT_NAME, PLATFORM_LABEL],
    },
    {
        templateKey: 'post_draft_ready_on_demand',
        name: 'Post draft ready (on demand)',
        category: 'Content',
        type: 'post_draft_ready',
        title: '{{assistant.name}}: {{platform.label}} post draft ready',
        message: 'Your on-demand post draft is ready to review.',
        variables: [ASSISTANT_NAME, PLATFORM_LABEL],
    },
    {
        templateKey: 'draft_ready_no_media',
        name: 'Draft ready — media needed',
        category: 'Content',
        type: 'ai_review',
        title: '{{assistant.name}}: draft ready — media needed',
        message: 'Your {{platform.label}} post draft is ready to review, but we couldn\'t source any media for it. Check the assistant\'s Media Sources settings or add media in Review.',
        variables: [ASSISTANT_NAME, PLATFORM_LABEL],
    },
    {
        templateKey: 'draft_ready_no_credits',
        name: 'Draft ready — out of AI credits',
        category: 'Content',
        type: 'ai_review',
        title: '{{assistant.name}}: draft ready — out of AI credits',
        message: 'Your {{platform.label}} post draft is ready to review, but we couldn\'t generate an AI image — your AI credit balance is empty. Top up credits or add media in Review.',
        variables: [ASSISTANT_NAME, PLATFORM_LABEL],
    },
    {
        // Single task allowance (docs/task-metering.md): the same situation, in its new words.
        templateKey: 'draft_ready_no_tasks',
        name: 'Draft ready — no tasks left for AI media',
        category: 'Content',
        type: 'ai_review',
        title: '{{assistant.name}}: draft ready — media needed',
        message: 'Your {{platform.label}} post draft is ready to review, but there weren\'t enough tasks left this month to generate an AI image for it. Add media in Review, or switch on stock photos or branded cards in the assistant\'s Media Sources — they use no extra tasks. Your tasks reset on the 1st.',
        variables: [ASSISTANT_NAME, PLATFORM_LABEL],
    },
    {
        templateKey: 'post_revised',
        name: 'Revised post ready',
        category: 'Content',
        type: 'post_revised',
        title: '{{assistant.name}}: Your revised post is ready to review',
        // Sent when the redraft of a post the user SENT BACK lands (process-content-jobs). The
        // feedback may have been typed or spoken — it said "voice feedback" for both until 2026-10-01.
        message: '{{assistant.name}} has rewritten the post you sent back, using your feedback. Open it to review the new version.',
        variables: [ASSISTANT_NAME],
    },
    {
        templateKey: 'post_published',
        name: 'Post published',
        category: 'Content',
        type: 'post_published',
        title: 'Post published to {{platform.label}}',
        message: 'Your post has been published to {{platform.label}}.',
        variables: [PLATFORM_LABEL],
    },
    {
        templateKey: 'post_published_instagram',
        name: 'Post published (Instagram)',
        category: 'Content',
        type: 'post_published',
        title: 'Post published to Instagram',
        message: 'Your post has been published to Instagram — tap to view.',
        variables: [],
    },
    {
        templateKey: 'post_publish_failed',
        name: 'Post publish failed',
        category: 'Content',
        type: 'post_publish_failed',
        title: 'Post failed to publish',
        message: 'Publishing to {{platform.label}} failed: {{failure.reason}}',
        variables: [PLATFORM_LABEL, v('failure.reason', 'Failure reason', 'The access token has expired.')],
    },
    {
        templateKey: 'post_publish_failed_instagram',
        name: 'Post publish failed (Instagram)',
        category: 'Content',
        type: 'post_publish_failed',
        title: 'Post failed to publish',
        message: '{{failure.reason}}',
        variables: [v('failure.reason', 'Failure reason', 'Instagram rejected the image format.')],
    },
    {
        // `failure.reason` is generation-failure.ts's plain-words explanation — never the raw error
        // (it can carry our provider's billing state). "See why" opens the assistant's Activity tab
        // on that post, where "Try again" re-queues it (notifications.js → retry-generation.ts).
        templateKey: 'post_generation_failed',
        name: 'Post generation failed',
        category: 'Content',
        type: 'post_generation_failed',
        title: 'A post couldn\'t be written',
        message: '{{failure.reason}}',
        variables: [v('failure.reason', 'Why, in plain words', 'Our writing service was very busy and did not answer in time. Trying again usually works.')],
    },
    {
        // ⚠️ The one above says "Please try again or contact support", and for eleven days in
        // September 2026 that was the wrong advice, sent ~1,200 times to four customers. The
        // Anthropic account's balance had run out; no amount of trying again was going to write a
        // post, and support already knew. Telling someone to retry a failure that cannot clear
        // wastes their afternoon and reads as their fault.
        //
        // Same `type`, so routing, preferences and the action mapping are untouched — a new type
        // touches five places and none of them needed to change. Only the words differ, and the
        // words are the whole point: it is ours, we know, nothing for you to do, your work is safe.
        //
        // No variables. A customer does not want the upstream error, and the raw body carries our
        // billing state — that leak is exactly what the review banner was fixed for.
        templateKey: 'post_generation_blocked_upstream',
        name: 'Post generation paused (our end)',
        category: 'Content',
        type: 'post_generation_failed',
        title: 'We could not write this post',
        message: 'Our writing service is unavailable at the moment — this is at our end, not yours, and we are on it. Nothing you need to do: your settings and schedule are untouched, and this post can be generated again once service is back.',
        variables: [],
    },
    {
        // Sent ONCE, on the first retry of a job someone is waiting on. Without it the only
        // notification is "Generating your post…" at enqueue, so a job that failed and is retrying
        // is indistinguishable from a job that has hung — which is exactly how it was reported.
        // Deliberately not sent per attempt (that would be three notifications for one post) and
        // not sent for scheduled drafting, where nobody is watching the clock.
        templateKey: 'post_generation_retrying',
        name: 'Post generation retrying',
        category: 'Content',
        type: 'post_generation_queued',
        title: 'Still working on your post…',
        message: 'The first attempt didn\'t come back cleanly, so {{assistant.name}} is trying again. This adds a few minutes — we\'ll let you know when the draft is ready.',
        variables: [ASSISTANT_NAME],
    },
    {
        templateKey: 'instagram_rate_limited',
        name: 'Instagram publishing delayed',
        category: 'Content',
        type: 'instagram_rate_limited',
        title: 'Instagram publishing delayed',
        message: 'Some posts have been delayed due to Instagram rate limits. They will publish automatically when the limit resets.',
        variables: [],
    },
    {
        templateKey: 'post_rescheduled',
        name: 'Post rescheduled',
        category: 'Content',
        type: 'post_rescheduled',
        title: 'Post rescheduled',
        message: '{{post.confirmation}}',
        variables: [v('post.confirmation', 'Reschedule confirmation', 'Your LinkedIn post has moved to Friday at 09:00.')],
    },
    {
        templateKey: 'review_red_urgency',
        name: 'Post due soon — approval needed',
        category: 'Content',
        type: 'review_red_urgency',
        title: 'Action needed — post due soon',
        message: '{{platform.label}} post scheduled for {{post.publish_label}} needs your approval in the next {{post.hours_left}} hours or it will be missed.',
        variables: [
            PLATFORM_LABEL,
            v('post.publish_label', 'Scheduled time', 'Friday at 09:00'),
            v('post.hours_left', 'Hours remaining', '4'),
        ],
    },
    {
        templateKey: 'post_missed',
        name: 'Post missed approval window',
        category: 'Content',
        type: 'post_missed',
        title: 'Post not published — approval window passed',
        message: '{{platform.label}} post scheduled for {{post.publish_label}} was not approved in time and has not been published. You can reschedule it from your Missed Posts tab.',
        variables: [PLATFORM_LABEL, v('post.publish_label', 'Scheduled time', 'Friday at 09:00')],
    },
    {
        templateKey: 'ai_auto_publish_post',
        name: 'Post auto-scheduled',
        category: 'Content',
        type: 'ai_auto_publish',
        title: '{{assistant.name}}: {{platform.label}} post scheduled automatically',
        message: 'Autopilot scheduled a {{platform.label}} post without review. Open the calendar to change or cancel it before it goes live.',
        variables: [ASSISTANT_NAME, PLATFORM_LABEL],
    },
    {
        templateKey: 'ai_auto_publish_batch',
        name: 'Posts auto-scheduled (batch)',
        category: 'Content',
        type: 'ai_auto_publish',
        title: 'New posts scheduled automatically',
        message: 'Your AI assistant scheduled {{batch.post_count}} automatically. Open the calendar to change or cancel {{batch.them}} before {{batch.they_go}} live.',
        variables: [
            v('batch.post_count', 'Post count phrase', '3 new posts'),
            v('batch.them', '"it" or "them"', 'them'),
            v('batch.they_go', '"it goes" or "they go"', 'they go'),
        ],
    },
    {
        templateKey: 'ai_review_batch',
        name: 'New AI drafts ready',
        category: 'Content',
        type: 'ai_review',
        title: 'New AI drafts ready for review',
        message: 'Your AI assistant drafted {{batch.post_count}} for your review.',
        variables: [v('batch.post_count', 'Post count phrase', '3 new posts')],
    },
    {
        templateKey: 'ai_review_media_needed',
        name: 'Media needed for auto-drafts',
        category: 'Content',
        type: 'ai_review',
        title: 'Media needed for auto-drafts',
        message: 'Your AI assistant couldn\'t source media for {{batch.post_count}}. Check the assistant\'s Media Sources settings or add to your content library.',
        variables: [v('batch.post_count', 'Post count phrase', '3 planned posts')],
    },
    {
        templateKey: 'autopilot_setup_blocked',
        name: 'Autopilot blocked by setup',
        category: 'Content',
        type: 'autopilot_setup_blocked',
        title: '{{assistant.name}} is not drafting — one step left',
        // Number-neutral on purpose — the blocker list is 1-3 items and the merge engine has no
        // plural rules, so the sentence around it must read correctly at any count.
        message: '{{assistant.name}} has not drafted anything because its setup is incomplete: {{setup.blockers}}. Nothing will reach your Review Queue until that is sorted.',
        variables: [ASSISTANT_NAME, v('setup.blockers', 'Outstanding setup steps', 'Accept the Data Processing Agreement and Choose a plan — no active subscription')],
    },
    {
        templateKey: 'autopilot_schedule_unreadable',
        name: 'Autopilot schedule unreadable',
        category: 'Content',
        type: 'autopilot_schedule_unreadable',
        title: '{{assistant.name}} is not drafting — check the posting schedule',
        message: '{{assistant.name}} has a posting schedule we cannot read ("{{schedule.frequency}}"), so it has not been drafting anything. Open the assistant\'s settings and pick a posting frequency from the list to start it again.',
        variables: [ASSISTANT_NAME, v('schedule.frequency', 'Stored posting frequency', 'Every Monday, Tuesday, Wednesday, and Thursday at 8 am.')],
    },
    {
        templateKey: 'content_library_empty',
        name: 'Content library empty',
        category: 'Content',
        type: 'content_library_empty',
        title: '{{assistant.name}}: add media to keep posts flowing',
        message: '{{assistant.name}} skipped its scheduled drafts because My Content has no available media and the Empty-Library Draft Fallback is turned off. Upload new media, or switch the fallback on so it can draft with AI or stock imagery for you to review.',
        variables: [ASSISTANT_NAME],
    },
    {
        templateKey: 'media_ready',
        name: 'AI video ready',
        category: 'Content',
        type: 'media_ready',
        title: 'Your AI video is ready',
        message: 'Your generated video has been added to My Content.',
        variables: [],
    },
    {
        // src/utils/library-retention.ts warnExpiringFiles — once per file, a week before deletion.
        templateKey: 'library_files_expiring',
        name: 'Files due to be deleted',
        category: 'Content',
        type: 'library_files_expiring',
        title: '{{files.count}} in My Content will be deleted on {{files.date}}',
        message: 'Review them in My Content and press Keep on any you want to keep for good. Kept files are never deleted.',
        variables: [
            { key: 'files.count', label: 'Number of files ("3 files")', sample: '3 files' },
            { key: 'files.date', label: 'Deletion date', sample: '17 November 2026' },
        ],
    },
    {
        templateKey: 'draft_horizon_expanded',
        name: 'Draft horizon extended',
        category: 'Content',
        type: 'draft_horizon_expanded',
        title: 'Draft horizon extended',
        message: '{{assistant.name}} is generating {{horizon.draft_count}} to cover through {{horizon.to_date}}. They\'ll appear in your Review shortly.',
        variables: [
            ASSISTANT_NAME,
            v('horizon.draft_count', 'Draft count phrase', '4 new drafts'),
            v('horizon.to_date', 'Horizon end date', '30 August'),
        ],
    },
    {
        templateKey: 'draft_horizon_shrunk',
        name: 'Draft horizon shortened',
        category: 'Content',
        type: 'draft_horizon_shrunk',
        title: 'Draft horizon shortened',
        message: '{{horizon.archived_count}} beyond your new {{horizon.days}}-day window have been moved to Archived Drafts.',
        variables: [
            v('horizon.archived_count', 'Archived draft phrase', '4 unreviewed drafts'),
            v('horizon.days', 'Horizon length in days', '14'),
        ],
    },
    {
        templateKey: 'blog_draft_ready',
        name: 'Blog draft ready for review',
        category: 'Content',
        type: 'blog_draft_ready',
        title: 'New blog draft: “{{post.title}}”',
        message: '{{assistant.name}} has written a new draft for you to review before it publishes.',
        variables: [
            v('post.title', 'Post title', 'How to automate your marketing'),
            v('assistant.name', 'Assistant name', 'Marketing Mike'),
        ],
    },
    {
        templateKey: 'newsletter_issue_ready',
        name: 'Email ready for review',
        category: 'Content',
        type: 'newsletter_issue_ready',
        title: 'New email draft: “{{issue.subject}}”',
        message: '{{assistant.name}} has written your next email. Nothing is sent until you approve it.',
        variables: [
            v('issue.subject', 'Email subject line', 'Five ways to shorten your quote turnaround'),
            v('assistant.name', 'Assistant name', 'Wren'),
        ],
    },
    {
        templateKey: 'newsletter_issue_sent',
        name: 'Email sent',
        category: 'Content',
        // ⚠️ The recipient count is passed as a resolved noun phrase, not a bare number — the merge
        // engine has no plural rules (see the header note).
        type: 'newsletter_issue_sent',
        title: 'Sent: “{{issue.subject}}”',
        message: 'Your email went out to {{issue.recipients}}.',
        variables: [
            v('issue.subject', 'Email subject line', 'Five ways to shorten your quote turnaround'),
            v('issue.recipients', 'Recipient phrase', '1,204 subscribers'),
        ],
    },
    {
        // Written by processDueSequenceSteps when a welcome sequence / email campaign has no way to
        // send (no verified sending domain, no connected mailbox). It used to stop silently.
        templateKey: 'newsletter_sequence_blocked',
        name: 'Automated emails cannot send',
        category: 'Content',
        type: 'newsletter_sequence_blocked',
        title: 'Emails from {{sequence.name}} are waiting to send',
        message: 'New subscribers are queued for {{sequence.name}}, but {{reason}}',
        variables: [
            v('sequence.name', 'Sequence or campaign, as a phrase', 'your welcome sequence'),
            v('reason', 'What is wrong and how to fix it', 'there is no way to send them yet. Verify a sending domain or connect a mailbox in Email Studio ▸ Sending.'),
        ],
    },
    {
        templateKey: 'blog_content_decay',
        name: 'Blog traffic decay',
        category: 'Content',
        type: 'blog_content_decay',
        title: 'Traffic dropping: “{{post.title}}”',
        message: 'Search impressions for “{{post.title}}” have fallen to {{post.current_impressions}} from a peak of {{post.peak_impressions}}. Consider refreshing the post to recover its ranking.',
        variables: [
            v('post.title', 'Post title', 'How to automate your marketing'),
            v('post.current_impressions', 'Current impressions', '120'),
            v('post.peak_impressions', 'Peak impressions', '1,450'),
        ],
    },

    // ── Connections ──────────────────────────────────────────────────────────
    // NOTE: the *_connected types are matched by CONNECTION_RESTORED_TYPES in
    // notification-actions.ts to auto-resolve open "reconnect" action items. Keep the
    // declared type exactly as-is when editing these.
    {
        templateKey: 'linkedin_connected',
        name: 'LinkedIn connected',
        category: 'Connections',
        type: 'linkedin_connected',
        title: 'LinkedIn connected',
        message: 'LinkedIn connected successfully. Your assistant can now post on your behalf.',
        variables: [],
    },
    {
        templateKey: 'linkedin_reconnected',
        name: 'LinkedIn reconnected',
        category: 'Connections',
        type: 'linkedin_connected',
        title: 'LinkedIn reconnected',
        message: 'LinkedIn connected successfully. Your assistant can now post on your behalf.',
        variables: [],
    },
    {
        templateKey: 'x_connected',
        name: 'X connected',
        category: 'Connections',
        type: 'x_connected',
        title: 'X connected',
        message: 'X (Twitter) connected successfully. Your assistant can now post on your behalf.',
        variables: [],
    },
    {
        templateKey: 'x_reconnected',
        name: 'X reconnected',
        category: 'Connections',
        type: 'x_connected',
        title: 'X reconnected',
        message: 'X (Twitter) connected successfully. Your assistant can now post on your behalf.',
        variables: [],
    },
    {
        templateKey: 'instagram_connected',
        name: 'Instagram connected',
        category: 'Connections',
        type: 'instagram_connected',
        title: 'Instagram connected',
        message: 'Instagram account connected successfully. You can now schedule and publish posts.{{instagram.page_warning}}',
        variables: [v('instagram.page_warning', 'No-Facebook-Page warning (may be empty)', ' Note: No Facebook Page linked — some features may be limited.')],
    },
    {
        templateKey: 'instagram_reconnected',
        name: 'Instagram reconnected',
        category: 'Connections',
        type: 'instagram_connected',
        title: 'Instagram reconnected',
        message: 'Instagram account connected successfully. Token refreshed.',
        variables: [],
    },
    {
        templateKey: 'facebook_connected',
        name: 'Facebook connected',
        category: 'Connections',
        type: 'facebook_connected',
        title: 'Facebook connected',
        message: 'Facebook Page connected successfully ({{facebook.page_name}}). You can now schedule and publish posts.',
        variables: [v('facebook.page_name', 'Connected Facebook Page name', 'your Page')],
    },
    {
        templateKey: 'facebook_reconnected',
        name: 'Facebook reconnected',
        category: 'Connections',
        type: 'facebook_connected',
        title: 'Facebook reconnected',
        message: 'Facebook Page connected successfully ({{facebook.page_name}}). Token refreshed.',
        variables: [v('facebook.page_name', 'Connected Facebook Page name', 'your Page')],
    },
    {
        templateKey: 'x_credits_exhausted',
        name: 'X monthly limit reached',
        category: 'Connections',
        type: 'x_credits_exhausted',
        title: 'X posting paused — monthly limit reached',
        message: 'You’ve used this month’s X (Twitter) posting allowance, so new X posts are paused. They resume automatically at the start of next month — or upgrade your plan for a higher allowance.',
        variables: [],
    },
    {
        // The OTHER way X posting stops, and it needs different words. 'x_credits_exhausted' above
        // is our own ledger saying the workspace has spent its allowance — the user fixes that by
        // waiting for the reset or upgrading. This one is X's API answering 402 while our ledger
        // still showed credit: the X developer account itself is out of quota, which no plan
        // upgrade here can resolve. Telling the user to upgrade would send them to buy something
        // that cannot fix it. Same `type` so category routing and resolve-on-reconnect matching are
        // unchanged.
        templateKey: 'x_api_quota_exhausted',
        name: 'X API quota reached',
        category: 'Connections',
        type: 'x_credits_exhausted',
        title: 'X posting paused — X rejected the post',
        message: 'X declined the post because the connected X account has reached its own API posting quota. Your posts are paused and will retry automatically at the start of next month. If this is unexpected, check the X developer account’s plan and usage.',
        variables: [],
    },
    {
        templateKey: 'x_credits_purchased',
        name: 'X credits added',
        category: 'Connections',
        type: 'x_credits_purchased',
        title: 'X credits added',
        message: '{{x.credits}} X posting credits have been added to your account. Any paused X posts will resume on the next publish run.',
        variables: [v('x.credits', 'Number of X credits purchased', '1500')],
    },
    {
        templateKey: 'bonus_tasks_added',
        name: 'Bonus tasks added',
        category: 'Billing',
        type: 'bonus_tasks_added',
        title: '{{tasks.count}} bonus tasks added',
        message: '{{tasks.count}} bonus tasks have been added to your account. Bonus tasks never expire — they are used only after your monthly allowance runs out.',
        variables: [v('tasks.count', 'Bonus tasks added', '1500')],
    },
    {
        // The notice for the 17 October 2026 move to one task allowance. Sent once by an
        // admin broadcast; worded so it is true whatever balance the reader holds.
        templateKey: 'tasks_model_change_notice',
        name: 'Usage is becoming one task allowance',
        category: 'Billing',
        type: 'tasks_model_change_notice',
        title: 'Everything now runs on one monthly task allowance',
        message: 'From 17 October 2026, AI media credits and X posting credits are replaced by your monthly task allowance. A task is one finished piece of work — a post, an email, an article, a lead search. An AI image counts as 1 task, an AI video or music track as 20, and an X post with a link as 10. Chatting with your assistants and using the editing helpers no longer uses tasks at all. Any AI credits you had left have become 4 bonus tasks each, and unused purchased X credits 1 bonus task each — bonus tasks never expire. As always, work pauses if you run out and you are never charged extra. Your plan\'s monthly allowance has been raised to cover the media it used to include. The updated terms are on our website.',
        variables: [],
    },
    {
        // The 30 days' notice (terms 5.2 / 20.2) for AI video priced by the second
        // (docs/ai-video-per-second-notice.md). Nothing sends it automatically; the date is in the
        // copy because the notice is the record of when the change was announced.
        templateKey: 'ai_video_per_second_notice',
        name: 'AI video will count by length',
        category: 'Billing',
        type: 'ai_video_per_second_notice',
        title: 'From 3 December, AI video clips count by their length',
        message: 'From 3 December 2026, an AI video clip counts as 4 tasks for each second of video instead of 20 for any clip: a 5-second clip stays 20, a 10-second clip becomes 40, and shorter clips use fewer. Stock footage, your own pictures and branded cards still use none, and your assistants always show what a video will use first. If your plan doesn\'t include AI video, nothing changes. The updated terms take effect the same day.',
        variables: [],
    },
    {
        // DPA clause 5 notice: ElevenLabs added as a sub-processor (docs/elevenlabs-sub-processor-notice.md).
        templateKey: 'subprocessor_elevenlabs_notice',
        name: 'New sub-processor: ElevenLabs',
        category: 'Compliance',
        type: 'subprocessor_elevenlabs_notice',
        title: 'We have added ElevenLabs to our list of sub-processors',
        message: 'ElevenLabs (US) speaks the AI voiceovers for your videos and the Read aloud samples, and transcribes the audio you upload so captions line up. It acts as our processor under its Data Processing Addendum, with Standard Contractual Clauses and the UK Addendum. If you have a data protection reason to object, email privacy@bemoreswan.com within 14 days. The full list is on our Trust page.',
        variables: [],
    },
    {
        // Courtesy notice: Recall.ai + AssemblyAI for the Note Taker meeting bot (docs/note-taker-launch-notices-draft.md §2).
        templateKey: 'subprocessor_recall_notice',
        name: 'New sub-processor: Recall.ai (Note Taker meetings)',
        category: 'Compliance',
        type: 'subprocessor_recall_notice',
        title: 'A new sub-processor for the Note Taker: Recall.ai',
        message: 'From 27 November 2026, when you send your Note Taker to a Google Meet or Teams call, Recall.ai\'s bot joins and records it only to make the transcript; its sub-processor AssemblyAI turns the audio into text. UK and EU meetings stay in the EU, though Recall.ai\'s US support staff may access data when they need to fix the service. We delete the recording and transcript at Recall.ai once the minutes are written and do not keep the transcript. Nothing reaches them unless an owner or admin accepts DPA version 1.2 and someone sends the Note Taker. Ask privacy@bemoreswan.com to switch it off for your workspace.',
        variables: [],
    },
    {
        // DPA clause 5 notice: Google Cloud Pub/Sub added as a sub-processor (docs/google-cloud-sub-processor-notice.md).
        templateKey: 'subprocessor_google_cloud_notice',
        name: 'New sub-processor: Google Cloud',
        category: 'Compliance',
        type: 'subprocessor_google_cloud_notice',
        title: 'We are adding Google Cloud to our list of sub-processors',
        message: 'When you connect Gmail to your Email Assistant, Gmail\'s "new mail" notices pass through Google Cloud Pub/Sub (US). They carry only the mailbox address and a reference number, never email content, and can continue for at most 7 days after you disconnect. Google Cloud acts as our processor under its Data Processing Addendum, with Standard Contractual Clauses and the UK Addendum. Not used for customer mailboxes until 14 days after this notice. If you have a data protection reason to object, email privacy@bemoreswan.com within 14 days. The full list is on our Trust page.',
        variables: [],
    },
    {
        // One-off (owner, 2026-11-27): booking emails need the business's own address (broadcast 'bookings_no_address').
        templateKey: 'booking_emails_need_address_notice',
        name: 'Booking emails need your own email address',
        category: 'Connections',
        type: 'booking_emails_need_address_notice',
        title: 'Your booking emails need your own email address',
        message: 'Customers now get booking confirmations, reminders and cancellations from your own email address, not Be More Swan. Your workspace has none set up, so they are not being sent. Connect Gmail or Outlook, or verify your domain, in Email Studio ▸ Sending. Until then, please confirm recent bookings with your customers yourself.',
        variables: [],
    },
    {
        // A change to task costs (Admin → Money → Task costs). Each change has its own `type`
        // (task_cost_change_<id>), the once-each mark, so this one template serves all of them.
        templateKey: 'task_cost_change',
        name: 'Task costs are changing',
        category: 'Billing',
        type: 'task_cost_change',
        title: 'Task costs change on {{change.date}}: please review',
        message: 'From {{change.date}}: {{change.summary}} {{change.reason}} The workspace owner is asked to review and accept this in the workspace. Your assistants always show what something will use first, and you are never charged extra. If you would rather not continue, you can cancel from Billing.',
        variables: [],
    },
    {
        templateKey: 'task_cost_change_cancelled',
        name: 'Task cost change withdrawn',
        category: 'Billing',
        type: 'task_cost_change_cancelled',
        title: 'The task cost change on {{change.date}} is not going ahead',
        message: 'We told you task costs would change on {{change.date}}. That is not going ahead, so nothing changes and there is nothing to accept.',
        variables: [],
    },
    {
        templateKey: 'social_disconnected',
        name: 'Connection disconnected',
        category: 'Connections',
        type: 'social_oauth_revoked',
        title: '{{platform.label}} disconnected',
        message: '{{platform.label}} disconnected successfully.',
        variables: [PLATFORM_LABEL],
    },
    {
        templateKey: 'social_disconnected_posts_cancelled',
        name: 'Connection disconnected (posts cancelled)',
        category: 'Connections',
        type: 'social_oauth_revoked',
        title: '{{platform.label}} disconnected',
        message: '{{platform.label}} disconnected. {{cancelled.post_count}} been cancelled. Reconnect to resume publishing.',
        variables: [PLATFORM_LABEL, v('cancelled.post_count', 'Cancelled post phrase', '3 scheduled posts have')],
    },
    {
        templateKey: 'social_token_refresh_failed',
        name: 'Social connection expired',
        category: 'Connections',
        // NOTE: the call site stamps a per-service type (`${serviceName}_token_refresh_failed`)
        // so resolve-on-reconnect can match a single platform. `type` here is the fallback for
        // an unrecognised service; the call site's explicit typeOverride wins.
        type: 'social_token_refresh_failed',
        title: '{{platform.label}} connection expired',
        message: 'Your {{platform.label}} account needs to be reconnected. Any scheduled posts will not be published until you reconnect.',
        variables: [PLATFORM_LABEL],
    },
    {
        templateKey: 'instagram_token_refresh_failed',
        name: 'Instagram connection expired',
        category: 'Connections',
        type: 'instagram_token_refresh_failed',
        title: 'Instagram connection expired',
        message: 'Your Instagram account needs to be reconnected. Your scheduled posts will not be published until you reconnect.',
        variables: [],
    },
    {
        templateKey: 'integration_alert_expiring',
        name: 'Integration expiring soon',
        category: 'Connections',
        type: 'integration_alert',
        title: '{{platform.label}} connection expires in {{expiry.days_left}}',
        message: 'Your {{platform.label}} connection will expire in {{expiry.days_left}}. Re-authorise to avoid interruption.',
        variables: [PLATFORM_LABEL, v('expiry.days_left', 'Days-left phrase', '3 days')],
    },
    {
        templateKey: 'integration_alert_expired',
        name: 'Integration disconnected',
        category: 'Connections',
        type: 'integration_alert',
        title: '{{platform.label}} disconnected — action required',
        message: 'Your {{platform.label}} integration has been disconnected. Re-authorise it to keep your assistants running.',
        variables: [PLATFORM_LABEL],
    },
    {
        templateKey: 'profile_sync_complete',
        name: 'Social profile sync complete',
        category: 'Connections',
        type: 'profile_sync_complete',
        title: 'Social profile sync complete',
        message: '{{sync.summary}}',
        variables: [v('sync.summary', 'Sync summary', 'Business profile synced to LinkedIn, Facebook.')],
    },

    // ── Billing ──────────────────────────────────────────────────────────────
    {
        templateKey: 'payment_successful_setup',
        name: 'Payment successful — set up assistant',
        category: 'Billing',
        type: 'billing',
        title: 'Payment Successful — Set Up Your Assistant',
        message: 'Your subscription is active. Click "Resume Setup" on your dashboard to build your Digital Assistant now.',
        variables: [],
    },
    {
        templateKey: 'subscription_active_setup',
        name: 'Subscription active — set up assistant',
        category: 'Billing',
        type: 'billing',
        title: 'Subscription Active — Set Up Your Assistant',
        message: 'Your subscription is active. Click "Resume Setup" on your dashboard to build your Digital Assistant now.',
        variables: [],
    },
    {
        templateKey: 'invoice_ready',
        name: 'Invoice ready',
        category: 'Billing',
        type: 'invoice_ready',
        title: 'Your invoice for {{plan.name}} is ready',
        message: 'Invoice {{invoice.number}} has been generated for your {{plan.name}} subscription. View it in your Invoice History.',
        variables: [PLAN_NAME, v('invoice.number', 'Invoice number', 'INV-2026-0142')],
    },
    {
        templateKey: 'invoice_ready_renewal',
        name: 'Invoice ready (renewal)',
        category: 'Billing',
        type: 'invoice_ready',
        title: 'Your invoice for {{plan.name}} is ready',
        message: 'Invoice {{invoice.number}} has been generated. View it in your Invoice History.',
        variables: [PLAN_NAME, v('invoice.number', 'Invoice number', 'INV-2026-0142')],
    },
    {
        templateKey: 'billing_renewal_due',
        name: 'Renewal due soon',
        category: 'Billing',
        type: 'billing_renewal_due',
        title: 'Subscription Renewal Due Soon',
        message: 'Your subscription will renew on {{billing.renewal_day}}{{billing.amount_suffix}}. Make sure your payment details are up to date.',
        variables: [
            v('billing.renewal_day', 'Renewal date', '1 September 2026'),
            v('billing.amount_suffix', 'Amount clause (may be empty)', ' for £99.00'),
        ],
    },
    {
        templateKey: 'billing_renewed',
        name: 'Subscription renewed',
        category: 'Billing',
        type: 'billing_renewed',
        title: 'Subscription Renewed',
        message: 'Your subscription has been renewed successfully{{billing.charged_suffix}}{{billing.until_suffix}}',
        variables: [
            v('billing.charged_suffix', 'Charged clause (may be empty)', ' — £99.00 charged'),
            v('billing.until_suffix', 'Active-until clause', '. Active until 1 September 2026.'),
        ],
    },
    {
        templateKey: 'billing_payment_received',
        name: 'Payment received',
        category: 'Billing',
        type: 'billing_payment_received',
        title: 'Payment Received',
        message: 'A payment of {{billing.amount}} has been received and your account is up to date.',
        variables: [AMOUNT],
    },
    {
        templateKey: 'billing_payment_received_restored',
        name: 'Payment received — assistants restored',
        category: 'Billing',
        type: 'billing_payment_received',
        title: 'Payment Received — Assistants Restored',
        message: 'A payment of {{billing.amount}} has been received. Your account is back to active and your assistants have been re-enabled.',
        variables: [AMOUNT],
    },
    {
        templateKey: 'billing_payment_failed',
        name: 'Payment failed',
        category: 'Billing',
        type: 'billing_payment_failed',
        title: 'Payment Failed',
        message: 'We were unable to charge {{billing.amount}} for your subscription. {{billing.urgency}}Update your payment details in the Billing section.',
        variables: [AMOUNT, v('billing.urgency', 'Urgency clause (may be empty)', 'This was our final attempt. ')],
    },
    {
        templateKey: 'billing_payment_failed_paused',
        name: 'Payment failed — assistants paused',
        category: 'Billing',
        type: 'billing_payment_failed',
        title: 'Payment Failed — Assistants Paused',
        message: 'We were unable to charge {{billing.amount}} for your subscription. {{billing.urgency}}Update your payment details in the Billing section.',
        variables: [AMOUNT, v('billing.urgency', 'Urgency clause (may be empty)', 'This was our final attempt. ')],
    },
    {
        templateKey: 'billing_cancelled',
        name: 'Subscription cancelled',
        category: 'Billing',
        type: 'billing_cancelled',
        title: 'Subscription Cancelled — Assistants Paused',
        message: 'Your subscription has been cancelled and your Digital Assistants have been paused. You can re-subscribe at any time from the Billing area to restore full access.',
        variables: [],
    },
    {
        templateKey: 'subscription_paused_survey',
        name: 'Account paused (cancellation survey)',
        category: 'Billing',
        type: 'subscription_paused',
        title: 'Account paused — access continues until {{billing.period_end}}',
        message: 'Your subscription will not renew. You\'ll have full access until {{billing.period_end}} — come back any time and your setup will be exactly as you left it.',
        variables: [v('billing.period_end', 'Access end date', '1 September 2026')],
    },
    {
        templateKey: 'subscription_paused_admin',
        name: 'Subscription paused by admin',
        category: 'Billing',
        type: 'billing',
        title: 'Your subscription has been paused',
        message: '{{pause.message}}',
        variables: [v('pause.message', 'Pause explanation', 'Your subscription is paused until 1 September 2026.')],
    },
    {
        templateKey: 'plan_upgraded',
        name: 'Plan upgraded',
        category: 'Billing',
        type: 'plan_upgraded',
        title: 'Plan upgraded to {{plan.name}}',
        message: 'Your plan has been upgraded to {{plan.name}}. Your new limits are active immediately.',
        variables: [PLAN_NAME],
    },
    {
        templateKey: 'downgrade_scheduled',
        name: 'Downgrade scheduled',
        category: 'Billing',
        type: 'downgrade_scheduled',
        title: 'Downgrade to {{plan.name}} scheduled',
        message: 'Your plan will downgrade to {{plan.name}} on {{billing.period_end}}. Your current plan remains active until then.',
        variables: [PLAN_NAME, v('billing.period_end', 'Downgrade date', '1 September 2026')],
    },
    {
        templateKey: 'downgrade_cancelled',
        name: 'Downgrade cancelled',
        category: 'Billing',
        type: 'downgrade_cancelled',
        title: 'Scheduled downgrade cancelled',
        message: 'Your plan will continue at its current tier — no change has been made.',
        variables: [],
    },
    {
        templateKey: 'downgrade_complete',
        name: 'Downgrade complete',
        category: 'Billing',
        type: 'downgrade_complete',
        title: 'Downgrade to {{plan.name}} complete',
        message: 'Your plan has switched to {{plan.name}}. Your new limits are now active.',
        variables: [PLAN_NAME],
    },
    {
        templateKey: 'assistants_paused_downgrade',
        name: 'Assistants paused — plan limit',
        category: 'Billing',
        type: 'assistants_paused_downgrade',
        title: 'Assistants Paused — Plan Limit Reached',
        message: 'Your plan change reduced your assistant limit to {{plan.assistant_limit}}. The following {{paused.assistant_phrase}} been paused: {{paused.names}}. You can delete or swap assistants from your workspace.',
        variables: [
            v('plan.assistant_limit', 'New assistant limit', '3'),
            v('paused.assistant_phrase', '"assistant has" or "assistants have"', 'assistants have'),
            v('paused.names', 'Paused assistant names', 'Social Media Assistant, Blog Writer'),
        ],
    },
    {
        templateKey: 'task_limit_reached',
        name: 'Monthly task limit reached',
        category: 'Billing',
        type: 'task_limit_reached',
        title: 'Monthly Task Limit Reached — Your Assistants Are Paused',
        // NB: manual/on-command tasks are NOT exempt. atomicCapCheck gates every task, including
        // chat turns (chat-orchestrator.ts → consumeTaskCredit), so the old "manual tasks still
        // work" line promised something the enforcement code refuses.
        message: 'You\'ve used all {{usage.limit}} tasks included in your {{plan.tier_name}} plan for {{usage.month}}, so your assistants have paused. You are never charged for going over — the limit is a hard stop, not an overage. Upgrade for a higher allowance and they restart overnight, or they restart automatically on the 1st of next month.',
        variables: [
            v('usage.limit', 'Task limit', '2,500'),
            v('plan.tier_name', 'Plan tier name', 'Growth'),
            v('usage.month', 'Month label', 'July 2026'),
        ],
    },
    {
        templateKey: 'task_limit_resumed',
        name: 'Assistants resumed after task limit',
        category: 'Billing',
        type: 'task_limit_resumed',
        title: 'Your assistants are back to work',
        message: 'Your monthly task allowance has reset, so the {{resumed.assistant_phrase}} paused when you reached your {{plan.tier_name}} limit {{resumed.verb}} been switched back on: {{resumed.names}}. Nothing else changed — any assistant you paused yourself stays paused.',
        variables: [
            v('resumed.assistant_phrase', '"assistant" or "assistants"', 'assistants'),
            v('resumed.verb', '"has" or "have"', 'have'),
            v('resumed.names', 'Resumed assistant names', 'Social Media Assistant, Blog Writer'),
            v('plan.tier_name', 'Plan tier name', 'Growth'),
        ],
    },
    {
        templateKey: 'task_limit_warning',
        name: 'Task allowance warning',
        category: 'Billing',
        type: 'task_limit_warning',
        title: 'You\'ve used {{usage.pct}}% of your monthly task allowance',
        message: 'Your {{plan.tier_name}} plan includes {{usage.limit}} tasks per month. You have used {{usage.count}} ({{usage.pct}}%) with {{usage.remaining}} remaining. Automated tasks will pause if you reach 100%. Consider upgrading for a higher limit.',
        variables: [
            v('usage.pct', 'Percent used', '80'),
            v('plan.tier_name', 'Plan tier name', 'Growth'),
            v('usage.limit', 'Task limit', '2,500'),
            v('usage.count', 'Tasks used', '2,000'),
            v('usage.remaining', 'Tasks remaining', '500'),
        ],
    },
    {
        templateKey: 'referral_reward',
        name: 'Referral free month earned',
        category: 'Billing',
        type: 'referral_reward',
        title: '🎉 You\'ve Earned a Free Month',
        message: 'A friend you referred just made their first payment — you\'ve earned a free month! It\'s ready to claim on your Refer a Friend page once their 14-day refund window has passed.',
        variables: [],
    },
    {
        templateKey: 'partner_approved',
        name: 'Partner application approved',
        category: 'Billing',
        type: 'referral_reward',
        title: '🤝 Welcome to the partner team',
        message: 'You’re a Be More Swan partner. Open your Partner page for your invite link and a first-week plan from your Partner Assistant.',
        variables: [],
    },
    {
        templateKey: 'partner_invite_page_live',
        name: 'Partner invite page approved',
        category: 'Billing',
        type: 'referral_reward',
        title: '🖼️ Your invite page is live',
        message: 'Your photo and words are now on your invite page. Everyone who opens your link sees them.',
        variables: [],
    },
    {
        templateKey: 'partner_invite_page_changes',
        name: 'Partner invite page — changes asked',
        category: 'Billing',
        type: 'referral_reward',
        title: '✏️ A change to your invite page, please',
        message: 'Before it goes live: {{partner.note}} Open your Partner page to edit and resend it.',
        variables: [v('partner.note', 'What to change', 'Please use a photo of you rather than a logo.')],
    },
    {
        templateKey: 'partner_invite_page_removed',
        name: 'Partner invite page taken down',
        category: 'Billing',
        type: 'referral_reward',
        title: 'Your invite page is back to the standard version',
        message: 'We’ve taken your photo and words off your invite page for now. Your link still works. {{partner.note}}',
        variables: [v('partner.note', 'Why', 'Please update the headline to match the Partner Terms.')],
    },
    {
        templateKey: 'partner_weekly_summary',
        name: 'Partner weekly summary',
        category: 'Billing',
        type: 'referral_reward',
        title: '📈 {{partner.title}}',
        message: '{{partner.summary}} This week: {{partner.action}}',
        variables: [v('partner.title', 'Title', 'Your week as a partner: 12 visits, 2 sign-ups'), v('partner.summary', 'Numbers', 'Last 7 days: 12 visits, 2 sign-ups, 1 in a free trial now, 0 new paying customers.'), v('partner.action', 'This week', 'Offer to help the person in their free trial get going.')],
    },
    {
        templateKey: 'partner_commission_earned',
        name: 'Partner commission earned',
        category: 'Billing',
        type: 'referral_reward',
        title: '💷 You earned up to {{partner.amount}}',
        message: 'A customer you introduced just paid. Your commission of up to {{partner.amount}} is worked out after that month’s costs and is ready to pay from {{partner.ready_on}}, once the refund window has passed.',
        variables: [v('partner.amount', 'Commission', '£7.25'), v('partner.ready_on', 'Ready to pay on', '18 November 2026')],
    },
    {
        templateKey: 'partner_payout_sent',
        name: 'Partner payout sent',
        category: 'Billing',
        type: 'referral_reward',
        title: '✅ Your payout of {{partner.amount}} is on its way',
        message: 'We have paid {{partner.amount}} of partner commission to {{partner.payout_display}}. It can take a few working days to arrive.',
        variables: [v('partner.amount', 'Payout', '£86.25'), v('partner.payout_display', 'Paid to', 'PayPal · s***@example.com')],
    },
    {
        templateKey: 'partner_inactivity_notice',
        name: 'Partner inactivity notice (Terms 7.5)',
        category: 'Billing',
        type: 'referral_reward',
        title: '⏳ Partner notice: until {{partner.notice_ends}}',
        message: 'Nobody you introduced has started paying for 6 months, so we have given you notice under Partner Terms 7.5. A new customer who starts paying before {{partner.notice_ends}} cancels it.',
        variables: [v('partner.notice_ends', 'Notice ends', '23 January 2027'), v('partner.notice_months', 'Notice length (months)', '1')],
    },
    {
        templateKey: 'partner_ended_change_declined',
        name: 'Partnership ended — new Terms not accepted (8.1)',
        category: 'Billing',
        type: 'referral_reward',
        title: 'Your partnership has ended',
        message: 'You did not accept Partner Terms v{{partner.version}} within {{partner.days}} days, so you are treated as leaving (Partner Terms 8.1). Customers on the standard commission period keep earning you commission until it ends, and everything you have earned is paid.',
        variables: [v('partner.version', 'Terms version', '1.4'), v('partner.days', 'Days', '60')],
    },
    {
        templateKey: 'partner_inactivity_withdrawn',
        name: 'Partner inactivity notice withdrawn',
        category: 'Billing',
        type: 'referral_reward',
        title: '🎉 Your partner notice is cancelled',
        message: 'A customer you introduced started paying on {{partner.first_payment_on}}, so the notice under Partner Terms 7.5 is withdrawn. Your partnership carries on.',
        variables: [v('partner.first_payment_on', 'First payment on', '10 January 2027')],
    },
    {
        templateKey: 'payment_dispute_opened',
        name: 'Payment dispute opened (customer)',
        category: 'Billing',
        type: 'system',
        title: '⚠️ Payment Dispute Opened',
        message: 'A dispute of {{billing.amount}} has been opened on your account. Our team will be in touch. Evidence deadline: {{dispute.deadline}}.',
        variables: [AMOUNT, v('dispute.deadline', 'Evidence deadline', '1 August 2026')],
    },

    // ── Workspace & access ───────────────────────────────────────────────────
    {
        templateKey: 'org_joined',
        name: 'Joined workspace',
        category: 'Onboarding',
        type: 'org_joined',
        title: 'Welcome to {{org.name}}!',
        message: 'You\'ve successfully joined {{org.name}} as a {{org.role}}.',
        variables: [ORG_NAME, v('org.role', 'Assigned role', 'Editor')],
    },
    {
        templateKey: 'org_invite_accepted',
        name: 'Added to workspace',
        category: 'Onboarding',
        type: 'org_invite_accepted',
        title: 'You\'ve been added to {{org.name}}',
        message: '{{org.inviter_name}} has added you to {{org.name}} as a {{org.role}}.',
        variables: [ORG_NAME, v('org.inviter_name', 'Inviter name', 'Jane Doe'), v('org.role', 'Assigned role', 'Editor')],
    },
    {
        templateKey: 'domain_join_request',
        name: 'Workspace join request',
        category: 'Onboarding',
        type: 'domain_join_request',
        title: 'Workspace join request',
        message: '{{requester.label}} signed up with a {{requester.domain}} email and would like to join your workspace. Invite them to keep your team on one account?',
        variables: [
            v('requester.label', 'Requester name or email', 'jane@acme.com'),
            v('requester.domain', 'Email domain', 'acme.com'),
        ],
    },
    {
        templateKey: 'workspace_access_request',
        name: 'Connection access request',
        category: 'Onboarding',
        type: 'workspace_access_request',
        title: 'Connection access request',
        message: '{{request.message}}',
        variables: [v('request.message', 'Request detail', 'jane@acme.com would like access to your LinkedIn connection.')],
    },
    {
        templateKey: 'workspace_access_request_upgrade',
        name: 'Connection access request — upgrade needed',
        category: 'Onboarding',
        type: 'workspace_access_request',
        title: 'Connection access request — upgrade needed',
        message: '{{request.message}}',
        variables: [v('request.message', 'Request detail', 'jane@acme.com would like access, but your plan has no seats left.')],
    },

    // ── Governance / HITL ────────────────────────────────────────────────────
    {
        templateKey: 'hitl_approval_required',
        name: 'Action needs approval',
        category: 'Compliance',
        type: 'hitl_approval_required',
        title: 'Approval required: {{action.type}}',
        message: '{{action.warning}} Run #{{run.id}} proposes: {{action.type}}{{action.record_clause}}. Expires in 24 hours.',
        variables: [
            v('action.type', 'Action type', 'send_email'),
            v('action.warning', 'Warning prefix (may be empty)', 'This action is irreversible.'),
            v('run.id', 'Task run ID', '4821'),
            v('action.record_clause', 'Affected-records clause (may be empty)', ' (12 records affected)'),
        ],
    },
    {
        templateKey: 'action_rejected',
        name: 'Action rejected',
        category: 'Compliance',
        type: 'action_rejected',
        title: 'Action rejected: {{action.type}}',
        message: 'You rejected the pending {{action.type}} action for run #{{run.id}}. Reason: {{action.rejection_reason}}',
        variables: [
            v('action.type', 'Action type', 'send_email'),
            v('run.id', 'Task run ID', '4821'),
            v('action.rejection_reason', 'Rejection reason', 'Wrong recipient list'),
        ],
    },
    {
        templateKey: 'action_expired',
        name: 'Pending action expired',
        category: 'Compliance',
        type: 'action_expired',
        title: 'Pending action expired: {{action.type}}',
        message: 'The {{action.type}} action for run #{{run.id}} was not approved within 24 hours and has been automatically cancelled.',
        variables: [v('action.type', 'Action type', 'send_email'), v('run.id', 'Task run ID', '4821')],
    },
    {
        templateKey: 'action_rate_limited',
        name: 'Publishing rate limit reached',
        category: 'Compliance',
        type: 'action_rate_limited',
        title: 'Publishing rate limit reached',
        message: 'Rate limit reached for {{action.type}} actions in run #{{run.id}}. Review and release pending actions in your workspace.',
        variables: [v('action.type', 'Action type', 'publish_post'), v('run.id', 'Task run ID', '4821')],
    },
    {
        templateKey: 'run_budget_suspended',
        name: 'Run suspended — budget ceiling',
        category: 'Compliance',
        type: 'run_budget_suspended',
        title: 'Agent Run Suspended — Budget Ceiling Reached',
        message: 'Run #{{run.id}} has been suspended because it reached the {{run.suspend_reason}} ceiling. Review the run to resume or cancel.',
        variables: [v('run.id', 'Task run ID', '4821'), v('run.suspend_reason', 'Ceiling type', 'max cost')],
    },
    {
        templateKey: 'run_cost_warning',
        name: 'Run cost warning (80%)',
        category: 'Compliance',
        type: 'run_cost_warning',
        title: 'Agent Run Cost Warning — 80% of Budget Used',
        message: 'Run #{{run.id}} has used £{{run.cost}} of the £{{run.budget}} budget ({{run.pct}}%). The run will suspend if the ceiling is reached.',
        variables: [
            v('run.id', 'Task run ID', '4821'),
            v('run.cost', 'Cost so far', '0.8123'),
            v('run.budget', 'Budget ceiling', '1.00'),
            v('run.pct', 'Percent used', '81'),
        ],
    },
    {
        templateKey: 'agent_run_suspended',
        name: 'Agent run suspended (anomaly)',
        category: 'Compliance',
        type: 'agent_anomaly',
        title: '⚠ Agent Run Suspended: {{anomaly.type}} detected',
        message: 'Run #{{run.id}} has been paused due to a {{anomaly.type}} anomaly. Review the tool call sequence and manually resume when ready.',
        variables: [v('anomaly.type', 'Anomaly type', 'tool loop'), v('run.id', 'Task run ID', '4821')],
    },
    {
        templateKey: 'agent_run_terminated',
        name: 'Agent run terminated (anomaly)',
        category: 'Compliance',
        type: 'agent_anomaly',
        title: '⚠ Agent Run Terminated: {{anomaly.type}} detected',
        message: 'Run #{{run.id}} has been permanently terminated after a repeated anomaly ({{anomaly.type}}). Review the audit trail for details.',
        variables: [v('anomaly.type', 'Anomaly type', 'tool loop'), v('run.id', 'Task run ID', '4821')],
    },
    {
        templateKey: 'bias_flag_suspended',
        name: 'Bias flag — assistant suspended',
        category: 'Compliance',
        type: 'system',
        title: 'Bias flag raised — {{assistant.name}} suspended',
        message: 'A {{bias.metric}} distributional skew of {{bias.skew_pct}}% was detected in your assistant "{{assistant.name}}". It has been suspended pending investigation (Incident #{{bias.incident_id}}). Please review the bias audit report in your admin dashboard.',
        variables: [
            ASSISTANT_NAME,
            v('bias.metric', 'Skewed metric', 'sentiment'),
            v('bias.skew_pct', 'Skew percentage', '34'),
            v('bias.incident_id', 'Incident ID', '17'),
        ],
    },
    {
        templateKey: 'bias_reactivated',
        name: 'Assistant reactivated after bias review',
        category: 'Compliance',
        type: 'system',
        title: 'Assistant reactivated after bias review',
        message: 'You acknowledged the corrective actions for bias incident #{{bias.incident_id}}. The assistant has been reactivated.',
        variables: [v('bias.incident_id', 'Incident ID', '17')],
    },
    {
        templateKey: 'quarterly_bias_reminder',
        name: 'Quarterly bias review due',
        category: 'Compliance',
        type: 'system',
        title: 'Quarterly Bias Review Due',
        message: 'A quarterly bias review of every active assistant\'s system prompt is due. Complete the checklist and record it in Admin → Security → Bias audit.',
        variables: [],
    },
    {
        templateKey: 'risk_assessment_submitted',
        name: 'Risk assessment submitted',
        category: 'Compliance',
        type: 'risk_assessment_submitted',
        title: 'Risk Assessment Submitted',
        message: 'A risk assessment has been submitted for master assistant #{{risk.master_assistant_id}} and requires review.',
        variables: [v('risk.master_assistant_id', 'Master assistant ID', '12')],
    },
    {
        templateKey: 'risk_assessment_approved',
        name: 'Risk assessment approved',
        category: 'Compliance',
        type: 'risk_assessment_decision',
        title: 'Risk Assessment Approved',
        message: 'Your EU AI Act conformity assessment for assistant #{{risk.master_assistant_id}} has been approved. You may now activate the assistant in EU-market workspaces.',
        variables: [v('risk.master_assistant_id', 'Master assistant ID', '12')],
    },
    {
        templateKey: 'risk_assessment_rejected',
        name: 'Risk assessment rejected',
        category: 'Compliance',
        type: 'risk_assessment_decision',
        title: 'Risk Assessment Rejected',
        message: 'Your EU AI Act conformity assessment for assistant #{{risk.master_assistant_id}} has been rejected. Please review the findings and resubmit.',
        variables: [v('risk.master_assistant_id', 'Master assistant ID', '12')],
    },
    {
        templateKey: 'sar_export_ready',
        name: 'SAR export ready',
        category: 'Compliance',
        type: 'system',
        title: '📦 SAR Export Ready — {{sar.user_email}}',
        message: 'The Subject Access Request data package for {{sar.user_email}} is ready. Download it within 72 hours.',
        variables: [v('sar.user_email', 'Subject email', 'jane@example.com')],
    },

    // ── Security (admin-facing) ──────────────────────────────────────────────
    {
        templateKey: 'security_incident_p0',
        name: 'P0 security incident',
        category: 'Security',
        type: 'security_incident_p0',
        title: '⚠ P0 Security Incident: {{incident.title}}',
        message: 'Severity: {{incident.severity}}. A security incident has been detected. Visit the Admin Portal → Breach Response to review timelines and take action.',
        variables: [
            v('incident.title', 'Incident title', 'Credential stuffing detected'),
            v('incident.severity', 'Severity', 'CRITICAL'),
        ],
    },
    {
        templateKey: 'prompt_probe_flagged',
        name: 'Prompt extraction probe flagged',
        category: 'Security',
        type: 'security',
        title: 'Prompt extraction probe flagged: {{probe.user_label}}',
        message: 'User {{probe.user_label}} has triggered {{probe.attempt_count}} probe attempt(s) in the last 24 hours. Review account and consider rate-limiting or suspending access.',
        variables: [
            v('probe.user_label', 'User label', 'jane@example.com'),
            v('probe.attempt_count', 'Attempts in 24h', '7'),
        ],
    },
    {
        templateKey: 'super_admin_promotion_approval',
        name: 'Super admin promotion approval',
        category: 'Security',
        type: 'system',
        title: '🔐 Super Admin Promotion Requires Your Approval',
        message: 'A request to promote {{promotion.target_email}} to super_admin has been initiated. Your approval is required within 24 hours. Request ID: {{promotion.request_id}}',
        variables: [
            v('promotion.target_email', 'Target email', 'jane@example.com'),
            v('promotion.request_id', 'Request ID', 'req_8f2a1c'),
        ],
    },
    {
        templateKey: 'admin_dispute_opened',
        name: 'Dispute opened (admin alert)',
        category: 'Security',
        type: 'system',
        title: '🚨 Dispute Opened — {{billing.amount}}',
        message: 'Dispute ID: {{dispute.id}}. Reason: {{dispute.reason}}. Affected user ID: {{dispute.user_id}}. Evidence deadline: {{dispute.deadline}}.',
        variables: [
            AMOUNT,
            v('dispute.id', 'Dispute ID', 'dp_1a2b3c'),
            v('dispute.reason', 'Dispute reason', 'fraudulent'),
            v('dispute.user_id', 'Affected user ID', '412'),
            v('dispute.deadline', 'Evidence deadline', '1 August 2026'),
        ],
    },
    {
        templateKey: 'billing_reconciliation_failed',
        name: 'Billing reconciliation job failed',
        category: 'Security',
        type: 'billing_alert',
        title: '🚨 Billing Reconciliation Job Failed',
        message: 'The nightly reconciliation job failed with error: {{job.error}}. Investigate within 4 hours.',
        variables: [v('job.error', 'Error message', 'Stripe API timeout')],
    },
    {
        templateKey: 'billing_reconciliation_mismatch',
        name: 'Billing reconciliation mismatches found',
        category: 'Security',
        type: 'billing_alert',
        title: '⚠️ Billing Reconciliation: {{reconciliation.mismatch_phrase}} found',
        message: 'The nightly Stripe↔DB reconciliation detected {{reconciliation.mismatch_phrase}}. Open the Reconciliation Queue in the Admin Portal to review and sync.',
        variables: [v('reconciliation.mismatch_phrase', 'Mismatch count phrase', '3 plan mismatches')],
    },

    // ── Support ──────────────────────────────────────────────────────────────
    {
        templateKey: 'ticket_created',
        name: 'Support ticket created',
        category: 'Support',
        type: 'ticket_created',
        title: 'Ticket #{{ticket.id}} Created',
        message: 'Your support request "{{ticket.subject}}" has been logged successfully.',
        variables: [v('ticket.id', 'Ticket ID', '482'), v('ticket.subject', 'Ticket subject', 'Cannot connect LinkedIn')],
    },
    {
        templateKey: 'ticket_reply',
        name: 'Support ticket reply',
        category: 'Support',
        type: 'ticket_reply',
        title: 'New reply on Ticket #{{ticket.id}}',
        message: 'Support has responded to your request: "{{ticket.subject}}".',
        variables: [v('ticket.id', 'Ticket ID', '482'), v('ticket.subject', 'Ticket subject', 'Cannot connect LinkedIn')],
    },
    {
        templateKey: 'ticket_auto_closed',
        name: 'Support ticket closed after 7 days (automatic)',
        category: 'Support',
        type: 'ticket_reply',
        title: 'Ticket #{{ticket.id}} closed',
        message: 'We closed "{{ticket.subject}}" as we hadn\'t heard back in 7 days. Reply within 30 days if you still need help and we\'ll reopen it.',
        variables: [v('ticket.id', 'Ticket ID', '482'), v('ticket.subject', 'Ticket subject', 'Cannot connect LinkedIn')],
    },
    {
        templateKey: 'feature_released',
        name: 'Backed feature released',
        category: 'Support',
        type: 'feature_released',
        title: '🎉 A feature you backed has shipped: {{feature.title}}',
        message: '"{{feature.title}}" is now Released. Thanks for helping shape Be More Swan.',
        variables: [v('feature.title', 'Feature title', 'Bulk post scheduling')],
    },
    {
        templateKey: 'feature_status_change',
        name: 'Backed feature status changed',
        category: 'Support',
        type: 'feature_status_change',
        title: 'Feature update: {{feature.title}}',
        message: '"{{feature.title}}" moved to {{feature.status_label}}.',
        variables: [
            v('feature.title', 'Feature title', 'Bulk post scheduling'),
            v('feature.status_label', 'New status', 'In Progress'),
        ],
    },

    // ── Issue reports (one key per status — the status-specific CTA is the copy) ──
    {
        templateKey: 'issue_fixed_ready_to_test',
        name: 'Issue fixed',
        category: 'Support',
        type: 'issue_update',
        title: '✅ Issue #{{issue.id}} fixed',
        message: 'We\'ve pushed a fix — there\'s nothing you need to do. If anything still isn\'t right, just reply and we\'ll pick it straight back up.{{issue.admin_message}}',
        variables: [
            v('issue.id', 'Issue ID', '129'),
            v('issue.admin_message', 'Admin note (may be empty)', ' — “Fixed in today\'s release.”'),
        ],
    },
    {
        templateKey: 'issue_more_info_required',
        name: 'Issue — more info needed',
        category: 'Support',
        type: 'issue_update',
        title: '❓ Issue #{{issue.id}} — more info needed',
        message: 'We\'d love to help, but we need a bit more detail from you first.{{issue.admin_message}}',
        variables: [
            v('issue.id', 'Issue ID', '129'),
            v('issue.admin_message', 'Admin note (may be empty)', ' — “Which browser were you using?”'),
        ],
    },
    {
        templateKey: 'issue_fix_in_progress',
        name: 'Issue — fix in progress',
        category: 'Support',
        type: 'issue_update',
        title: '🔧 Issue #{{issue.id}} updated: {{issue.status_label}}',
        message: 'We\'ve picked this up and are working on a fix now.{{issue.admin_message}}',
        variables: [
            v('issue.id', 'Issue ID', '129'),
            v('issue.status_label', 'Status label', 'Fix in progress'),
            v('issue.admin_message', 'Admin note (may be empty)', ''),
        ],
    },
    {
        templateKey: 'issue_backlog',
        name: 'Issue added to backlog',
        category: 'Support',
        type: 'issue_update',
        title: '🗂️ Issue #{{issue.id}} added to the backlog',
        message: 'We\'ve added this to our backlog and will investigate as soon as we can.{{issue.admin_message}}',
        variables: [
            v('issue.id', 'Issue ID', '129'),
            v('issue.admin_message', 'Admin note (may be empty)', ''),
        ],
    },
    {
        templateKey: 'issue_on_hold',
        name: 'Issue waiting on others',
        category: 'Support',
        type: 'issue_update',
        title: '⏸️ Issue #{{issue.id}}: waiting on others',
        message: 'We\'re waiting on someone outside Be More Swan (such as a partner like Meta) before we can go further. We\'ll pick it straight back up as soon as we hear back.{{issue.admin_message}}',
        variables: [
            v('issue.id', 'Issue ID', '129'),
            v('issue.admin_message', 'Admin note (may be empty)', ''),
        ],
    },
    {
        templateKey: 'issue_merge',
        name: 'Issue fix queued to merge',
        category: 'Support',
        type: 'issue_update',
        title: '🔧 Issue #{{issue.id}} updated: {{issue.status_label}}',
        message: 'The fix is done and queued to be merged to staging — nearly there!{{issue.admin_message}}',
        variables: [
            v('issue.id', 'Issue ID', '129'),
            v('issue.status_label', 'Status label', 'Merge'),
            v('issue.admin_message', 'Admin note (may be empty)', ''),
        ],
    },
    {
        templateKey: 'issue_roadmap',
        name: 'Issue added to roadmap',
        category: 'Support',
        type: 'issue_update',
        title: '🗺️ Issue #{{issue.id}} added to our roadmap',
        message: 'We\'ve added your request to our roadmap — we\'ll get to it as soon as we can.{{issue.admin_message}}',
        variables: [
            v('issue.id', 'Issue ID', '129'),
            v('issue.admin_message', 'Admin note (may be empty)', ''),
        ],
    },
    {
        templateKey: 'issue_closed',
        name: 'Issue closed',
        category: 'Support',
        type: 'issue_update',
        title: '🔧 Issue #{{issue.id}} updated: {{issue.status_label}}',
        message: 'We\'ve closed this one out. Thanks again for flagging it!{{issue.admin_message}}',
        variables: [
            v('issue.id', 'Issue ID', '129'),
            v('issue.status_label', 'Status label', 'Closed'),
            v('issue.admin_message', 'Admin note (may be empty)', ''),
        ],
    },
    // The two automatic issue messages (src/utils/issue-fix-live.ts): sent by the scheduled live
    // check, never by an admin, so they carry no admin note.
    {
        templateKey: 'issue_fixed_live',
        name: 'Issue fixed — live now (automatic)',
        category: 'Support',
        type: 'issue_update',
        title: '✅ Issue #{{issue.id}} is fixed and live',
        message: 'It\'s fixed and live now — there\'s nothing you need to do. If anything still isn\'t right, just reply and we\'ll pick it straight back up.',
        variables: [
            v('issue.id', 'Issue ID', '129'),
        ],
    },
    {
        templateKey: 'issue_auto_closed',
        name: 'Issue closed after 7 days (automatic)',
        category: 'Support',
        type: 'issue_update',
        title: 'Issue #{{issue.id}} closed',
        message: 'We\'ve closed this — the fix went out a week ago. If anything still isn\'t right, reply and we\'ll reopen it.',
        variables: [
            v('issue.id', 'Issue ID', '129'),
        ],
    },
    {
        templateKey: 'issue_updated',
        name: 'Issue updated (generic)',
        category: 'Support',
        type: 'issue_update',
        title: '🔧 Issue #{{issue.id}} updated: {{issue.status_label}}',
        message: 'There\'s an update on the issue you reported.{{issue.admin_message}}',
        variables: [
            v('issue.id', 'Issue ID', '129'),
            v('issue.status_label', 'Status label', 'Under review'),
            v('issue.admin_message', 'Admin note (may be empty)', ''),
        ],
    },

    // ── Platform ─────────────────────────────────────────────────────────────
    {
        templateKey: 'new_role_availability',
        name: 'New assistant role available',
        category: 'Platform',
        type: 'new_role_availability',
        title: 'New Role Available: {{assistant.name}}',
        message: '{{assistant.name}} is now available to hire. Visit the Assistant Catalog to get started.',
        variables: [ASSISTANT_NAME],
    },
    {
        templateKey: 'risk_reclassification',
        name: 'High-risk reclassification',
        category: 'Compliance',
        type: 'risk_reclassification',
        title: 'High-Risk Reclassification: {{assistant.name}}',
        message: '{{assistant.name}} has been reclassified as High Risk under the EU AI Act. EU-market workspaces have a 30-day grace period before enforcement begins. A conformity assessment must be submitted to continue EU deployment.',
        variables: [ASSISTANT_NAME],
    },
    {
        templateKey: 'outbound_email_sent',
        name: 'Outbound email sent by assistant',
        category: 'Platform',
        type: 'system',
        title: 'Email sent by {{assistant.name}}',
        message: 'An outbound email was sent to {{email.to}} with subject "{{email.subject}}". AI disclosure footer v{{email.footer_version}} was appended.',
        variables: [
            ASSISTANT_NAME,
            v('email.to', 'Recipient', 'lead@example.com'),
            v('email.subject', 'Subject line', 'Following up on your enquiry'),
            v('email.footer_version', 'Footer version', '2'),
        ],
    },
];

// ── Lookup helpers ───────────────────────────────────────────────────────────

const BY_KEY = new Map(NOTIFICATION_DEFAULTS.map((d) => [d.templateKey, d]));

export function getNotificationDefault(templateKey: string): NotificationTemplateDefault | undefined {
    return BY_KEY.get(templateKey);
}

/** Dummy-data context for one template's preview (AC6). */
export function sampleNotificationContext(templateKey: string): Record<string, Record<string, string>> {
    const def = BY_KEY.get(templateKey);
    const ctx: Record<string, Record<string, string>> = {};
    for (const variable of def?.variables ?? []) {
        const [group, field] = variable.key.split('.');
        (ctx[group] ||= {})[field] = variable.sample;
    }
    return ctx;
}
