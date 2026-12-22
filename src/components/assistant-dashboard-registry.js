/**
 * src/components/assistant-dashboard-registry.js
 *
 * Post-hire dashboard configuration for assistant-detail.html, keyed by the
 * assistant's roleKey (db/seed-catalog.ts — snake_case, verbatim). Each entry
 * declares the four Performance Metric (KPI) cards and which social-specific
 * UI modules the page should show — so an AR Clerk isn't offered an Instagram
 * strategy or a Review Queue.
 *
 * Usage (assistants.js → _applyDashboardRegistry):
 *   const cfg = window.AssistantDashboardRegistry.get(roleKey);
 *   cfg.kpis     // → [{ label, title, desc }, …4] injected into #kpi-N-label/-title/-desc
 *   cfg.modules  // → per-role UI toggles. Anything omitted defaults to SHOWN (!== false), so the
 *                //   social_media_manager entry can leave them all out; non-social roles set the
 *                //   social-only ones false. Keys:
 *                //     hasPostingSchedule, hasSocialStrategy
 *                //     ...hasPostingSchedule doubles as "this role publishes": the Calendar tab
 *                //        reads it (assistant-calendar.js) to drop the platform filter and the
 *                //        posted/overdue legend for roles that publish nothing.
 *                //     (There was a third original flag, hasReviewQueue. Deleted: the Review Queue
 *                //      became a core tab on every role, so it gated nothing — while every
 *                //      non-social entry went on declaring `false`, which then read as an
 *                //      explanation for UI that was in fact still rendering. Gate on
 *                //      reviewQueue.kind instead, and don't reintroduce a flag nothing reads.)
 *                //     hasImpactRoi            → Overview "Impact & ROI" card (post-based ROI)
 *                //     hasCreativeBrief        → Profile ▸ Creative Brief social cards
 *                //                               (Objective & Message, Audience & Voice, Reference)
 *                //     hasSalesContext         → Profile ▸ Creative Brief ▸ Sales Context card
 *                //     hasContentAutomation    → the Automation main tab (post/media autonomy)
 *                //     hasEmptyLibraryFallback → Profile ▸ Brand Safety ▸ Empty-Library Draft card
 *                //     hasReviewCadence        → Profile ▸ Notifications ▸ Review-alert cadence card
 *                //     hasContentPublishing    → Profile ▸ Notifications ▸ "Content & Publishing"
 *                //                               preference (post/draft alerts — social-only)
 *                //     hasLeadOutreach         → Calendar tab also draws the PENDING follow-up
 *                //                               emails (sequence_enrolments), draggable to
 *                //                               reschedule the send. lead roles only.
 *   cfg.activitySource // → OPTIONAL. Which feed the Activity tab reads. Omitted → the content
 *                //   feed (get-assistant-activity). 'lead' → get-lead-activity.ts (the revenue
 *                //   ledger + task runs), for roles whose work never touches a content table.
 *                //   Both return the same item shape, so only the URL differs.
 *   cfg.roiSource // → OPTIONAL. Where the hero's Effort/Money Saved strip gets its figures.
 *                //   Omitted → the post-based get-assistant-metrics path, gated by
 *                //   modules.hasImpactRoi. 'lead' → get-lead-roi.ts (the revenue ledger). The two
 *                //   are separate switches on purpose; see the note on lead_qualifier.
 *   cfg.primaryAction // → OPTIONAL. The workspace tab's primary button { label, kind }. kind:
 *                //   'generate_post' opens the post sheet (social); 'chat' opens the assistant's
 *                //   chat intake (Data Hub roles); with `send` it also asks that, as the user, in the
 *                //   chat docked beside the tab when there is one (the Shopkeeper). 'meetingForm' opens the
 *                //   Meeting Note Taker's "New meeting" form (meeting-minutes-form.js). Omit it for a role with no single "do the
 *                //   thing" action and the button is hidden outright — see lead_qualifier.
 *   cfg.reviewQueue // → the Review Queue tab's data model (ALWAYS present — every assistant has a
 *                //   review/approve gate). Shape: { kind: 'posts' | 'records', recordType? }.
 *                //   A records queue may add newAction { label, kind } for its tab header's "+ New" button.
 *                //   'posts'   → scheduled_posts lifecycle (social/blog), rendered by _detailRq*.
 *                //   'records' → assistant_records awaiting approval (approval_status), recordType
 *                //               matches hubTab.recordType.
 *                //   'mailbox' (with source: 'mailbox') → the Email Assistant's owner-only list of
 *                //               drafted replies + clean-ups (assistant-mailbox.js renderReview); no columns.
 *   cfg.hubTab   // → the Data Hub tab config (ALWAYS present — every assistant has a workspace).
 *                //   kind: 'records' (default) → assistant_records table (Leads/Ledger/Tickets/…);
 *                //   kind: 'content_library'   → the social/blog post library, with source:
 *                //   'social_drafts' (scheduled_posts) | 'blog_posts'. See assistant-data-hub.js.
 *   cfg.kbTab    // → optional Knowledge Base tab config (assistant-knowledge-base.js);
 *                //   only tier1_support_agent has one — { label, description }
 *   cfg.goalsTab // → optional { label, bringsResults }. Every role defaults to
 *                //   { label: 'Results', bringsResults: true }: the Goals tab is called "Results"
 *                //   and holds the Goal Progress, Performance Metrics and Autopilot cards, above the
 *                //   goals (owner, 2026-10-21 — trialled on Social Media, then rolled out). A role
 *                //   with hideGoals still gets the tab, with its cards and no goals section.
 *   cfg.resultsTabAfter // → optional tab key (e.g. 'review-queue'); the Results tab is moved to sit
 *                //   straight after that tab instead of its default place before Activity.
 *   cfg.tabChat // → optional { placeholder }: the words in the box of the chat docked on the right. WHERE it docks
 *                //   is not per role: every main tab of every role (chatDocksOn below; Fix pipeline #114),
 *                //   one conversation across them (assistants.js _setupTabChat). The tabs that dock their own
 *                //   chat (OWN_CHAT_TABS: Briefs, Videos, Campaigns, Mentor, Website) are the only exceptions.
 *   cfg.inspoTab // → optional Inspo tab config (assistant-inspo.js); the content roles
 *                //   (social_media_manager, blog_writer) only — { label, description }
 *   cfg.engagementTab // → optional Engagement tab config (assistant-engagement.js); social_media_manager only —
 *                //   { label }. ONE tab holding the three sources below (messagesTab, commentsTab, engageTab)
 *                //   in two sections, Replies and Join conversations. Each source key is still what turns it on.
 *   cfg.messagesTab // → optional Messages tab config (assistant-messages.js); social_media_manager only —
 *                   Facebook Page + Instagram messages (social-messages.ts).
 *   cfg.commentsTab // → optional Comments tab config (assistant-comments.js); social_media_manager only —
 *                //   { label }. LinkedIn Company Page comments with replies a person posts as the Page.
 *   cfg.engageTab // → optional Engage tab config (assistant-engage.js); social_media_manager only —
 *                //   { label }. Posts worth commenting on + the weekly engagement report, behind the
 *                //   engage_tab feature flag (the endpoint answers 404 and the tab stays hidden when off).
 *   cfg.myContentTab // → optional My Content tab config (assistant-my-content.js); the content
 *                //   roles (social_media_manager, blog_writer) only — { label }. Reuses the
 *                //   org-wide content library (my-content.html/.js), not assistant-scoped.
 *
 * UNIFORM TEMPLATE: every role exposes the same four core tabs in the same order —
 *   Overview · Data Hub · Review Queue · Calendar — so the layout builds user muscle
 *   memory. Only labels/content differ per role (via hubTab/reviewQueue). Calendar has no config
 *   block of its own — assistant-calendar.js scopes the global calendar to this assistant — but it
 *   does read modules.hasPostingSchedule to strip the publishing-only chrome for records roles.
 *   Secondary tabs (Goals, Automation, Activity, KB, Inspo, My Content) follow the core four
 *   and stay role-gated via `modules` (Automation) / `kbTab` (Knowledge Base) /
 *   `inspoTab` (Inspo) / `myContentTab` (My Content).
 *
 * hubTab shape:
 *   { id, label, recordType,            // recordType matches assistant_records.record_type
 *     description,                      // one-liner under the tab heading
 *     columns: [{ key, label }],        // table columns, key into record.data (or 'title'/'status'/'updatedAt')
 *     importHint,                       // CSV-import helper copy (Spreadsheet Fallback)
 *     importColumns: [ ... ] }          // suggested CSV headers, shown in the import panel
 *
 * Unknown or missing roleKeys fall back to the `social_media_manager` entry —
 * legacy assistants (hired before roleKey existed) are all Social Media
 * Managers, so the historic hardcoded layout is the correct generic default.
 * Adding a new assistant? Add its roleKey here; until then it inherits the
 * default dashboard.
 */
(function () {
  'use strict';

  const REGISTRY = {
    social_media_manager: {
      kpis: [
        {
          label: 'Engagement Rate by Reach',
          title: 'The Thumb Stopper',
          desc: 'Of everyone who saw your content, how many actually stopped to engage with it.',
        },
        {
          label: 'Organic Reach Growth',
          title: 'Escaping the Echo Chamber',
          desc: 'How far your content is spreading beyond your existing followers into new audiences.',
        },
        {
          label: 'Click-Through Rate',
          title: 'The "Pack Your Bags" Metric',
          desc: 'How many viewers clicked through and took the action your content asked for.',
        },
        {
          label: 'Meaningful Engagement',
          title: 'Saves, Shares & DMs',
          desc: 'The signals that convert trust into business — weighed above likes and view count.',
        },
      ],
      modules: { hasPostingSchedule: true, hasSocialStrategy: true },
      primaryAction: { label: 'New post', kind: 'generate_post' },
      // The Review Queue IS the social command centre — surfaced as "Posts" and used as the
      // landing tab (defaultMainTab) so users open straight into their content pipeline.
      reviewQueue: { kind: 'posts', label: 'Posts' },
      defaultMainTab: 'review-queue',
      tabChat: { placeholder: 'Ask for a post or a change…' },
      // The old "Content Library" Data Hub tab is retired for social — the Posts pipeline is the
      // single home for every drafted/scheduled/published post, so the separate library tab is hidden.
      hideDataHub: true,
      // Data Hub = the content library: every post this assistant has drafted, across the
      // whole lifecycle (draft → scheduled → published). Backed by scheduled_posts via
      // get-social-drafts (assistant-data-hub.js content_library kind), not assistant_records.
      hubTab: {
        id: 'datahub',
        kind: 'content_library',
        source: 'social_drafts',
        label: 'Content Library',
        recordType: null,
        description: 'Every post this assistant has drafted — browse the full library across drafts, scheduled and published.',
        columns: [
          { key: 'title', label: 'Post' },
          { key: 'platform', label: 'Platform' },
          { key: 'status', label: 'Status' },
          { key: 'updatedAt', label: 'Updated' },
        ],
      },
      // Inspo tab (assistant-inspo.js) — the styles/tones/ideas this assistant studies
      // and keeps applying, so the user stops re-explaining their taste every time.
      inspoTab: {
        label: 'Inspo',
        description: 'The styles, tones and ideas you want your posts to sound like. Add a link, a file, a quick note or a voice memo — and say what you like about it. Your assistant studies these and applies them to everything it drafts.',
      },
      // My Content tab (assistant-my-content.js) — the org-wide media library (uploads, links,
      // AI-generated images/video) this assistant draws on for posts, or that feeds Inspo.
      // Placed right after Calendar (issue #213).
      myContentTab: { label: 'My Content' },
      // Engagement tab (assistant-engagement.js, owner 2026-12-21) — one tab for the three below, in two
      // sections: Replies (Comments + Messages, one queue) and Join conversations (Engage). The three keys
      // below say which sources the tab has; this one names the tab. ⚠️ The chat prompts name the tab and
      // its sections; rename them together.
      engagementTab: { label: 'Engagement' },
      // Comments tab (assistant-comments.js → page-comments.ts) — comments on the posts this assistant
      // published to a LinkedIn Company Page, each with a drafted reply a person posts AS the Page.
      // Sits straight after Posts. ⚠️ The chat-orchestrator prompt names this tab; rename both together.
      commentsTab: { label: 'Comments' },
      // Engage tab (assistant-engage.js → engage.ts) — other people's posts worth commenting on, each
      // with a comment the assistant drafts and the user posts from their own account, plus the weekly
      // engagement report. Shown only where the engage_tab feature flag is on (the server decides).
      engageTab: { label: 'Engage' },
      // Messages tab (assistant-messages.js → social-messages.ts) — Facebook Page + Instagram private
      // messages, each with a drafted reply a person sends inside Meta's 24-hour window. Hidden on a
      // server where messages are switched off. ⚠️ The chat prompt names this tab; rename both together.
      messagesTab: { label: 'Messages' },
    },

    // Email Marketing Assistant. Its primary action ("Write Email") is special-cased in assistants.js
    // to open the Email Studio view. Single emails live in newsletter_issues and its automatic series
    // ("Email Flows" to the user) in newsletter_sequences — NOT assistant_records.
    newsletter_editor: {
      // Rules tab: its drafting reads blueprint §4 (newsletter-generate.ts → buildBlueprintGuardrailsBlock),
      // so its rules DO reach every email — the review-queue kind ('newsletter') cannot say that.
      rulesScope: 'brief',
      // ⚠️ Four cards the data can actually answer. There are no opens and no clicks here, and that
      // is deliberate: measuring either needs a tracking pixel or link rewriting, neither of which
      // is built, and a card labelled "Open Rate" over a number that can never populate is the exact
      // failure the Blog Writer's KPIs were rebuilt to fix.
      kpis: [
        {
          label: 'Audience',
          title: 'Subscribers',
          desc: 'People who confirmed they want to hear from you and have not unsubscribed. Shared with every assistant you hire.',
        },
        {
          label: 'Publishing Consistency',
          title: 'Emails Sent',
          desc: 'Emails drafted, approved by you, and delivered.',
        },
        {
          // ⚠️ INDICATIVE, and the description says so on purpose. An open is a 1×1 image, and Apple
          // Mail Privacy Protection pre-fetches it whether or not a human looks — so the figure is
          // inflated for Apple Mail readers and invisible for anyone blocking images. It is a trend
          // worth watching and not a measurement, and the card must never imply otherwise.
          label: 'Engagement',
          title: 'Open Rate',
          desc: 'Share of recipients whose mail client loaded the email. Indicative only — Apple Mail and image blockers both distort it, so watch the trend rather than the number.',
        },
        {
          // The honest half of the pair: a click is a deliberate act by a person, so this is the
          // number to trust when the two disagree.
          label: 'Engagement',
          title: 'Click Rate',
          desc: 'Share of recipients who followed a link. Unlike opens this is a deliberate action, so it is the more reliable of the two.',
        },
      ],
      // ⚠️ Delivery rate, unsubscribes and spam complaints are NOT on these four cards — the grid is
      // exactly four and opens/clicks earned two of the slots. They are not lost: every issue's own
      // Results line in the Email Studio carries sent / delivered / bounced / marked-as-spam /
      // unsubscribed, which is the per-issue grain where those figures are actually actionable.
      // Routes _loadAssistantMetrics to _loadNewsletterMetrics / get-newsletter-performance.
      // Without it this role falls through to the social post_insights endpoint, which holds
      // none of its data.
      metricsSource: 'newsletter',
      // ⚠️ The Overview's Audience block is FOLLOWER COUNTS, one bar per connected social platform.
      // This role has no connected platforms and never will: its audience is an email list that
      // lives in this product, not a following on somebody else's. The block sat there reporting
      // "no connected accounts yet — connect a platform to track your follower growth here" on the
      // one assistant whose entire job is a mailing list, which reads as a broken dashboard and
      // sends people looking for an Instagram connector they do not need.
      // Routes _fetchAndRenderAssistantAudience → the list's own shape and its growth.
      audienceSource: 'newsletter_list',
      modules: {
        // Every social-only module off: this role writes no posts and has no social strategy.
        hasPostingSchedule: true,
        // ⚠️ hasPostingSchedule stays true so its emails show on the Calendar — but the SOCIAL
        // schedule card (frequency, preferred days/times, "generate posts ahead") drives nothing
        // here: its autopilot reads the setup questions (Drafting cadence, Day you usually send).
        // The card offered "Daily" for an email list, beside the real cadence control.
        hasScheduleCard: false,
        hasSocialStrategy: false,
        hasImpactRoi: false,
        hasCreativeBrief: false,
        hasSalesContext: false,
        // Off 2026-10-09. Content suggestions run for the Social Media Assistant only, and goal
        // seeking may rewrite posting_frequency up to "twice a day" — which this role's autopilot
        // reads as its EMAIL cadence. A switch that could email a list twice daily stays off.
        hasContentAutomation: false,
        hasEmptyLibraryFallback: false,
        hasReviewCadence: true,
        hasContentPublishing: true,
      },
      // ⊕ The hero's "Time Saved / Money Saved" strip. A SECOND, independent switch from
      // modules.hasImpactRoi — same pairing as the Blog Writer and the Lead Generator. hasImpactRoi
      // stays false so the post-based "Content by platform" breakdown stays off a role that writes
      // no posts; roiSource re-reveals the strip alone, now that src/utils/roi-activity.ts prices
      // newsletter issues (it did not until 2026-08-20, so the strip would have read a flat zero).
      roiSource: 'newsletter',
      // Opens the Email Studio, the same way the Blog Writer opens Blog Studio — special-cased
      // in assistants.js because both are bespoke pipelines rather than a chat intake.
      primaryAction: { kind: 'newsletter_studio', label: 'New email' },
      defaultMainTab: 'review-queue',
      // "Emails", like the Social Media Assistant's "Posts" and the Blog Writer's "Blogs" — without a
      // label this tab fell back to "Review" and read as a different kind of thing (2026-10-06).
      reviewQueue: { kind: 'newsletter', source: 'newsletter_issues', label: 'Emails' },
      // The Campaigns tab (assistant-email-campaigns.js): the automatic series, beside the one-off
      // emails moving through Review → Scheduled → Sent.
      emailCampaignsTab: true,
      hideDataHub: true,
      hubTab: {
        id: 'datahub',
        kind: 'content_library',
        source: 'newsletter_issues',
        label: 'Emails',
        recordType: null,
        description: 'Every email this assistant has written — drafts, scheduled and sent.',
        columns: [
          { key: 'subject', label: 'Email' },
          { key: 'status', label: 'Status' },
          { key: 'updatedAt', label: 'Updated' },
        ],
      },
    },

    // Content Engine — Blog Writer. Its primary action is special-cased in assistants.js to open the
    // Blog Studio modal ("Write Blog Post"). Long-form drafts live in blog_posts, NOT
    // assistant_records — so no hubTab, and its review and scheduling happen in Blog Studio.
    blog_writer: {
      // ⚠️ These four labels must describe what get-blog-performance.ts actually returns. They used
      // to sit over cards fed by get-assistant-performance (engagement rate, reach growth, CTR,
      // meaningful engagement, all off the Instagram post_insights table) — so the label and the
      // number underneath it were about different things, on a card that could never populate.
      // `metricsSource: 'blog'` below is what routes them to the right source.
      kpis: [
        {
          label: 'Publishing Consistency',
          title: 'Posts Published',
          desc: 'Long-form posts drafted, approved and published on the cadence you set.',
        },
        {
          // "Organic Traffic" was the old title and it over-claimed: what is stored is the peak
          // search IMPRESSIONS per post (blog_posts.traffic_baseline, kept by ingest-gsc-metrics
          // to detect decay). Clicks are not recorded anywhere, so the card cannot report them.
          label: 'Search Visibility',
          title: 'Search Impressions',
          desc: 'How often your posts have appeared in Google search results, from Search Console.',
        },
        {
          // Was "Hours Reclaimed / Time Saved". It moved out, it did not disappear: the hero's
          // Time Saved / Money Saved strip (roiSource: 'blog' below) is now the ONE place that
          // figure appears, and leaving a copy here meant the same page printed two different
          // numbers for the same thing over two different windows.
          //
          // Clicks are the honest partner to Search Impressions above. That card says Google SHOWED
          // the post; this one says somebody actually came — which is the only one of the two that
          // tells the author whether their titles and meta descriptions are doing any work.
          label: 'Organic Clicks',
          title: 'Search Visits',
          desc: 'Visitors who clicked through from Google search results to read your posts.',
        },
        {
          // Was "Needs You / Awaiting Approval". That count still has a home — the Blogs tab badge
          // carries it, and it is a live number better read where the drafts actually are.
          //
          // This card is the quality counterweight to the three above it, and the one that matters
          // most for an AI writer: cards 1-3 can all look healthy while the content is thin. High
          // impressions with a short read time is precisely that failure, and nothing else on this
          // page would catch it.
          //
          // ⚠️ Measured on the widget embed only — a customer who republishes to their own CMS has
          // readers we never see. The description says "measured reads" for that reason; do not
          // reword it to imply total audience.
          label: 'Reader Engagement',
          title: 'Average Read Time',
          desc: 'How long readers actually spend with your posts, averaged over measured reads on your embedded blog.',
        },
      ],
      // Routes _loadAssistantMetrics to _loadBlogMetrics / get-blog-performance. Without it the
      // Blog Writer falls through to the social post_insights endpoint, which holds none of its data.
      metricsSource: 'blog',
      modules: {
        // hasPostingSchedule drives BOTH the schedule controls in Operational Setup and the
        // Autopilot status card. Blog Autopilot (blog-horizon-fill → process-blog-jobs) gives the
        // Blog Writer its own scheduled-drafting engine, reusing the same posting_frequency /
        // posting_days / posting_times / posting_timezone context keys as the social path — so the
        // same controls configure it, with the copy retitled for long-form.
        hasPostingSchedule: true, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        // Mirrors PUBLISHING_ROLE_KEYS in src/utils/notification-prefs.ts, which is the source of
        // truth — the two must agree or the "Content & Publishing" toggle renders but the write is
        // rejected server-side. Blog Writer drafts and publishes, so it gets the category.
        hasContentPublishing: true,
      },
      // Ignored for blog_writer (assistants.js special-cases the button to open Blog Studio),
      // but kept coherent for any generic reader of the registry.
      primaryAction: { label: 'New blog post', kind: 'chat' },
      // The "Blogs" tab is the single home for long-form work — create, edit, review, approve,
      // schedule and delete drafts (blog-posts.ts). It's the landing tab, and the old separate
      // Content Library / Data Hub tab is retired (hideDataHub) since it showed the same posts.
      reviewQueue: { kind: 'posts', source: 'blog_posts', label: 'Blogs' },
      // The Overview's "Audience" block is follower/subscriber counts pulled from the SOCIAL
      // platform APIs — Instagram, Facebook, YouTube, X. A Blog Writer publishes to none of them,
      // so it was showing this assistant a chart of an audience it does not write for (and the
      // counts are org-wide, so they moved for reasons nothing on this page caused).
      //
      // Its blog connectors live in a different store entirely (workspace_integrations, via
      // src/utils/blog-destinations), and none of those platforms exposes a follower count — so the
      // honest replacement is WHERE this assistant publishes, not how many read it.
      audienceSource: 'blog_destinations',
      // ⊕ The hero's "Time Saved / Money Saved" strip.
      //
      // ⚠️ A SECOND, independent switch from modules.hasImpactRoi — same pairing as the Lead
      // Generator above, and for the same reason. hasImpactRoi stays false so the post-based
      // "Content by platform" breakdown (scheduled_posts) is kept off a role that writes none;
      // roiSource re-reveals the strip alone.
      //
      // Why it is 'blog' and not simply true: the figures come from get-assistant-metrics, whose
      // hours are counted by src/utils/roi-activity.ts — and that module already prices blog_posts.
      // So a Blog Writer's hours were correct at the source the whole time and simply had nowhere
      // to appear: the strip was hidden, and "Time Saved" instead showed up as one of the four KPI
      // cards, in a different shape, in a different place, over a different window from the same
      // figure on the Social Media Manager and Lead Generator pages.
      roiSource: 'blog',
      defaultMainTab: 'review-queue',
      // An article open in Blog Studio has its own chat beside it, remembered per article (blog-studio-modal.js).
      tabChat: { placeholder: 'Ask for an article or a change…' },
      hideDataHub: true,
      // hubTab is retained (used by the Calendar's from/to feed + generic registry readers) even
      // though its tab is hidden; its data model still reads blog_posts.
      hubTab: {
        id: 'datahub',
        kind: 'content_library',
        source: 'blog_posts',
        label: 'Content Library',
        recordType: null,
        description: 'Every long-form post this assistant has written — drafts, scheduled and published.',
        columns: [
          { key: 'title', label: 'Post' },
          { key: 'status', label: 'Status' },
          { key: 'updatedAt', label: 'Updated' },
        ],
      },
      // Inspo tab (assistant-inspo.js) — see social_media_manager above. Blog drafts get
      // the same treatment via their own prompt path in generate-blog.ts.
      inspoTab: {
        label: 'Inspo',
        description: 'The styles, tones and ideas you want your writing to sound like. Add a link, a file, a quick note or a voice memo — and say what you like about it. Your assistant studies these and applies them to every draft.',
      },
      // My Content tab (assistant-my-content.js) — see social_media_manager above.
      myContentTab: { label: 'My Content' },
    },

    // Campaign Assistant. The only role whose output is other assistants' work, so nearly every
    // social module is off and the Data Hub lists ORDERS it issued rather than artefacts it made.
    //
    // ⚠️ This entry is load-bearing purely by existing. A missing roleKey falls back to
    // social_media_manager, and for this role that fallback is wrong in every cell — it would show
    // "Engagement Rate by Reach" for an assistant that has never published anything.
    campaign_orchestrator: {
      // Rules tab: read by its chat (RULE_READING_ROLES) — every plan/proposal comes from chat.
      rulesScope: 'chat',
      // Campaign-LIFETIME window, not "last 30 days". A 30-day window across a 6-week flight is
      // arithmetic that cliff-drops at rollover; roi-hero-defaults-all-time already cost us this
      // once. Card 2 swaps its unit by campaign mode — an organic campaign showing
      // "Cost per Outcome: £0" is a lie about a real cost, so it reports tasks instead.
      //
      // These four cards are fed by get-campaign-performance, NOT by the shared
      // get-assistant-performance the other roles use — that one reads post_insights scoped to the
      // assistant's own id, and this assistant owns no posts, so it returned hasData:false for
      // ever and the section rendered its "nothing to report" panel permanently. `metricsSource`
      // below is what routes it. A role without the flag keeps the social endpoint.
      metricsSource: 'campaign',
      kpis: [
        {
          label: 'Outcomes Delivered',
          title: 'What It Actually Produced',
          desc: 'Leads, replies and published work this campaign caused — not clicks, not impressions.',
        },
        {
          label: 'Effort per Outcome',
          title: 'The Real Price',
          desc: 'Every task your assistants spent, divided by the outcomes those tasks produced.',
        },
        // ⚠️ This card used to read "Decisions Taken For You / Reallocations — work it moved
        // between your assistants without waking you". Nothing in the product does that. The
        // autonomy dial that would authorise it (campaign_budgets.autonomy_threshold_work) is
        // written and validated by campaigns.ts and then read by NOTHING: no path auto-approves a
        // decision, so every reallocation waits for a human and the card could only ever have
        // reported 0. Reworded 2026-08-07 to what the autonomous run genuinely does — it spots
        // these unprompted and files them with their evidence, which is the real product claim and
        // is measurable today. Restore the old wording only in the commit that ships auto-approval.
        {
          label: 'Decisions Raised',
          title: 'Spotted Without You Asking',
          desc: 'Escalations and halts the assistant found in your own numbers and put to you, each with its evidence.',
        },
        {
          label: 'Needs You',
          title: 'Awaiting Approval',
          desc: 'Decisions waiting on your answer, and finished work sitting in another assistant’s review queue.',
        },
      ],
      // Publishes nothing, sells nothing, writes no content of its own. hasPostingSchedule:false
      // also strips the platform filter and posted/overdue legend from the Calendar tab.
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      // Chat is where an objective becomes a strategy proposal. `kind: 'chat'` only redirects to
      // the chat page, which is honest here — unlike the Lead Generator's retired "Score New
      // Leads", setting an objective genuinely IS a conversation and has no one-click form.
      //
      // ⚠️ It cannot start anything. Approving in chat SAVES a draft campaign; starting it is a
      // separate human click on the Campaigns tab, with the numbers visible. See
      // chat-creates-draft-campaigns and plan §1.3.
      primaryAction: { label: 'Set an Objective', kind: 'chat' },
      // Decisions the assistant wants to take, above the user's autonomy threshold. Records-kind,
      // so the existing approve/reject gate renders it with no new client code.
      //
      // Reject captures a reason chip AND has a built consumer: the reason is written to the
      // campaign's constraint set and restated in the prompt that generates the next proposal
      // (src/config/campaign-reject-reasons.ts → renderCampaignConstraints, reaching generation
      // via campaign-directive.ts). lead-rejection-teaches-nothing was the alternative.
      reviewQueue: {
        kind: 'records',
        recordType: 'campaign_decision',
        label: 'Decisions',
        // The Be More Swan "i" explainer on the heading (explainers.js GLOSSARY).
        explain: 'campaign-decisions',
        // Explicitly not the generic "approve, schedule or reject" line: approving a decision
        // issues ORDERS to other assistants, whose output then comes back for review separately.
        // Approving here is never the last gate before something reaches the outside world.
        subtitle: 'Decisions your Campaign Assistant wants to make — each with the evidence behind it and what happens if you do nothing. Approving briefs your other assistants; their work still comes back to you for approval.',
      },
      // Data Hub = ORDERS, not artefacts. This is the role's defining difference: its workspace is
      // a ledger of instructions it issued to other assistants. The Result column carries the chain
      // objective → order → artefact, which nothing else in the product can show.
      // Shown as "Briefs" (owner, 2026-10-22): "Orders" also named the Website Assistant's shop
      // orders. Internally these stay campaign_orders; only the words the user reads changed.
      hubTab: {
        id: 'datahub',
        label: 'Briefs',
        recordType: 'campaign_order',
        // The Be More Swan "i" explainer on the heading (explainers.js GLOSSARY).
        explain: 'campaign-orders',
        description: 'Every brief this assistant has given your other assistants — what it asked for, what it cost, and what came back.',
        columns: [
          { key: 'title', label: 'Brief' },
          { key: 'campaign', label: 'Campaign' },
          { key: 'assignedTo', label: 'Assigned to' },
          { key: 'taskCost', label: 'Tasks' },
          { key: 'status', label: 'Status' },
          { key: 'result', label: 'Result' },
        ],
        // ⚠️ NO IMPORT. These rows are mirrors of real campaign_orders, written by campaigns.ts;
        // assistant-records.ts refuses to import them (a CSV row would be an "order" no assistant
        // was ever given). The old "import last quarter's numbers as a baseline" promise had no
        // consumer and its button could only fail — removed 2026-10-08.
        noImport: true,
        emptyMessage: 'Nothing yet. When you approve a campaign\'s plan, or use "Add work" on the Campaigns tab, each piece of work it asks for appears here — who got it, how many tasks it used, and what came back.',
      },
      // ⊕ Campaigns tab (assistant-campaigns.js → campaigns.ts). One row per campaign, each row
      // stating what it is doing right now. Modelled on the Searches tab, whose lesson was learned
      // expensively: a list that does not say what is happening reads as broken.
      //
      // ⚠️ If you rename this tab, grep the chat-orchestrator system prompt too — it names the tab
      // to the assistant, and tests/campaign-prompt-surfaces.test.ts fails until both agree.
      campaignsTab: {
        label: 'Campaigns',
      },
      // The Campaigns tab is the landing tab: it is the thing the role is FOR. Stated explicitly
      // rather than relying on _activateDefaultMainTab's "first visible tab" fallback, which gives
      // the right answer only by accident of tab order.
      defaultMainTab: 'campaigns',
      // The Calendar draws each campaign's start and end (calendar.js datedItems 'campaigns').
      calendarItems: 'campaigns',
      // Its Budget & Control strip shows the month's allowance, so the hero's "Tasks this month"
      // strip is not drawn as well (_renderAssistantTaskShare).
      allowanceInControlStrip: true,
      // ⊕ The hero's Time Saved / Money Saved strip, from get-assistant-metrics: roi-activity.ts
      // prices this role's campaign briefs and decisions (campaign_managed).
      roiSource: 'campaign',
      // A campaign's target IS its goal. A Goals tab beside it was a second place to say what
      // success is, and the owner found it confusing (docs/campaign-orchestrator-flow.md §3).
      hideGoals: true,
    },

    // Brand Designer (docs/brand-designer-plan.md §4). Its work is BRIEFS and the options they
    // produce; nothing it makes is used until the user approves it, and an approved picture goes to
    // the shared library rather than to a post of its own — so every social module is off.
    //
    // ⚠️ hideReviewQueue is load-bearing. The Review Queue tab is otherwise shown for EVERY role and
    // defaults to the SOCIAL post queue; this role puts nothing in it, and its own review surface is
    // the option grid on the Briefs tab. hideDataHub likewise: there is no record type to list.
    brand_designer: {
      // Fed by brand-briefs.ts `performance` (routed by metricsSource in assistants.js), NOT the
      // shared post_insights endpoint, which would report hasData:false for ever — this assistant
      // publishes nothing.
      metricsSource: 'brand',
      // ⊕ The hero's Time Saved / Money Saved strip: each picture you choose is priced in
      // roi-activity.ts (picture_chosen, 10 min by default, admin-tunable). Hidden until one is.
      roiSource: 'brand',
      kpis: [
        {
          label: 'Pictures Approved',
          title: 'In Your Library',
          desc: 'Options you chose, now in your library for every assistant to use.',
        },
        {
          label: 'Needs You',
          title: 'Briefs Waiting',
          desc: 'Briefs with options waiting for you to choose or turn down.',
        },
        {
          label: 'Hit Rate',
          title: 'Options You Used',
          desc: 'Of the options you decided on, the share you approved.',
        },
        {
          label: 'AI Credits',
          title: 'Spent on Images',
          desc: 'AI credits this assistant has used. Stock photos and branded cards are free.',
        },
      ],
      hideReviewQueue: true,
      hideDataHub: true,
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      // No primaryAction: it rendered only inside the Data Hub, which this role hides, so "Brief a
      // Picture" could never appear. "New brief" on the Briefs tab and the header Chat button are
      // the two doors to a brief.
      // ⚠️ If you rename this tab, grep the chat-orchestrator prompt: it names the tab to the
      // assistant, and tests/brand-designer.test.ts fails until both agree.
      briefsTab: {
        label: 'Briefs',
      },
      // My Content tab (assistant-my-content.js): where every picture and flyer it makes lands once
      // approved. The chat lists the same files (src/utils/chat-my-content.ts).
      myContentTab: { label: 'My Content' },
      // Calendar tab: each brief received, drafted, approved and due (calendar.js _datedItems).
      calendarItems: 'briefs',
      // Rules tab: read by its art direction and its chat (visual-briefs.ts, RULE_READING_ROLES).
      rulesScope: 'designer',
      defaultMainTab: 'briefs',
    },

    // Video Producer (docs/video-producer-studio-plan.md). A STUDIO since 2026-11-09: a finished video
    // goes to My Content, never to a post of its own, so it has no Review Queue tab (owner, 2026-11-10)
    // — posting is the Social Media Assistant's, and that post is approved in ITS queue. The Videos tab
    // is where a video is briefed, its storyboard checked and "Make the video" pressed
    // (assistant-videos.js); My Content opens on its videos (myContentTab.type).
    video_producer: {
      // A studio's results, not post engagement — it never posts (owner, 2026-11-10). Fed by
      // video-projects.ts ?performance=1 (routed by metricsSource in assistants.js, src/lib/video-results.ts).
      metricsSource: 'video',
      kpis: [
        { label: 'Videos Made', title: 'Finished Videos', desc: 'Every video it has finished and saved to My Content, in any shape or version.' },
        { label: 'Made Without Changes', title: 'Right First Time', desc: 'Of the storyboards it planned and you made, how many you made exactly as planned — no scene changed, nothing re-planned, no new version after.' },
        { label: 'Average Turnaround', title: 'Brief to Finished Video', desc: 'How long it takes from the brief to the finished file, over the last 90 days — including the time a storyboard waited for you.' },
        // "Times Used" (in posts & articles) removed 2026-11-10 (owner): nothing about other assistants.
        // Three KPIs, so the fourth card is hidden (_applyDashboardRegistry).
      ],
      hideReviewQueue: true,
      hideDataHub: true,
      // Goals: 'videos_published' (goal-metrics.ts) — labelled Videos Made, counts its finished videos.
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      // ⚠️ If you rename this tab, change videoProducerSurfaces() in chat-orchestrator.ts too —
      // tests/video-producer-role.test.ts fails until both agree.
      videosTab: { label: 'Videos' },
      // My Content tab (assistant-my-content.js): the library its finished videos land in, opened on
      // Videos so they are found first. The chat lists the same files (src/utils/chat-my-content.ts).
      myContentTab: { label: 'My Content', type: 'video' },
      // Calendar tab: each video on the day it was started and the day it was finished (calendar.js
      // _datedItems, video-projects.ts ?calendar=1). It posts nothing, so there are no posting days.
      calendarItems: 'videos',
      // Rules tab: read by its storyboard planner and its chat (video-producer.ts, RULE_READING_ROLES).
      rulesScope: 'video',
      defaultMainTab: 'videos',
    },

    // Website Assistant (docs/website-assistant-plan.md). Its work is ONE site — a draft edited on the
    // Website tab (and in chat), published from the Publish card there. No posts, records or review
    // queue: the preview IS its review surface. Its Activity tab reads its drafts, publishes, import,
    // enquiries, orders and bookings (src/utils/role-activity.ts websiteItems). Goals still hidden:
    // none is measured for it yet.
    website_assistant: {
      // Fed by sites.ts `get` (routed by metricsSource in assistants.js).
      metricsSource: 'site',
      kpis: [
        // Visitors are counted on the live site at the edge, with no cookies (src/utils/site-visits.ts);
        // sites.ts `visits` feeds these. The draft's own figures are on the Website tab (Pages badge).
        { label: 'Visitors', title: 'In the Last 30 Days', desc: 'People who visited your live site. Counted without cookies, so your site needs no cookie banner.' },
        { label: 'Page Views', title: 'Pages Read', desc: 'Every page they opened across your site in the last 30 days.' },
        { label: 'Brought In', title: 'Enquiries, Orders & Bookings', desc: 'What your site brought in over the same 30 days.' },
        { label: 'Status', title: 'Draft or Live', desc: 'Your site stays a private draft until you publish it.' },
      ],
      hideReviewQueue: true,
      hideDataHub: true,
      hideGoals: true,
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      // ⚠️ If you rename this tab, change websiteAssistantSurfaces() in chat-orchestrator.ts too —
      // tests/website-assistant-wiring.test.ts fails until both agree.
      siteEditorTab: {
        label: 'Website',
      },
      // Rules tab: read by every AI draft of the site and by its chat (site-store.ts, RULE_READING_ROLES).
      rulesScope: 'site',
      defaultMainTab: 'sitebuilder',
      // The card beside the hero: enquiries, orders and bookings to deal with (assistant-site-editor.js).
      needsYou: { tab: 'siteenquiries', where: 'Enquiries' },
    },

    // Mystery Shopper (docs/mystery-shopper-plan.md §4). Its work is CHECKS of the business's website
    // and the fixes they suggest; it publishes nothing, files no records and has no post queue, so
    // every social module is off and the Review Queue / Data Hub are hidden — its review surface is
    // the fix list on the Website tab, and its history is the checks listed there.
    business_mentor: {
      // docs/business-mentor-plan.md. Suggestions (what it produces, by stage — the §14 screen
      // twin of its chat cards), Results and Activity; chat
      // from the header button. It publishes nothing, so no review queue, data hub, posting schedule
      // or content modules.
      // ⚠️ Rename this tab and businessMentorSurfaces() in chat-orchestrator.ts must change too
      // (tests/mentor-page.test.ts).
      mentorTab: {
        label: 'Suggestions',
      },
      // Phase 2 (§4): the idea check, business and marketing plans, break-even calculator, research and
      // the playbook in use (assistant-mentor-plan.js → mentor.ts ?plan=1). Same rename rule as above.
      mentorPlanTab: {
        label: 'Plan',
      },
      // Phase 3 (§5.1): the Commitments list at the top of its Results tab (mentor-commitments.js).
      mentorCommitments: true,
      defaultMainTab: 'mentor',
      // The card beside the hero: its suggestions waiting (assistant-mentor-overview.js feeds it).
      needsYou: { tab: 'mentor', where: 'Suggestions' },
      hideReviewQueue: true,
      hideDataHub: true,
      hideGoals: true,
      // Nothing dated to show yet: no Calendar tab, and no Calendar shortcut on its card.
      hideCalendar: true,
      // Included on every plan: Quiet mode instead of pause, and never archived (manage-assistant.ts).
      noPauseOrArchive: true,
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
    },

    mystery_shopper: {
      // Fed by site-audits.ts `performance` (routed by metricsSource in assistants.js).
      metricsSource: 'site_audit',
      // No "Website Score" tile: the Overall Website Score card just above it already shows the score (2026-12-04).
      metricsTitle: 'Fixes and competitors',
      kpis: [
        {
          label: 'Needs You',
          title: 'Fixes to Decide',
          desc: 'Suggested changes you have not yet said you\'ll make or turned down.',
        },
        {
          label: 'Proven',
          title: 'Fixes Live',
          desc: 'Fixes a later check confirmed are on your site — the old wording has gone.',
        },
        {
          label: 'Competitor Radar',
          title: 'Changes Spotted',
          desc: 'Changes to your competitors\' headlines, prices, proof and offers noticed in the last 30 days.',
        },
      ],
      hideReviewQueue: true,
      hideDataHub: true,
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      // No primaryAction: "Check my site now" lives on the Website tab beside the score it changes,
      // and the header's Chat button covers talking to it. Omitting the key hides the button.
      // ⚠️ If you rename this tab, change mysteryShopperSurfaces() in chat-orchestrator.ts too —
      // tests/mystery-shopper-wiring.test.ts fails until both agree.
      siteAuditTab: {
        label: 'Website',
      },
      tabChat: { placeholder: 'Ask about your site or its score…' },
      // Calendar tab: past checks on the day they ran (calendar.js _datedItems).
      calendarItems: 'checks',
      // Rules tab: read by its chat AND by the rewrites every check suggests (site-audit.ts).
      rulesScope: 'audit',
      defaultMainTab: 'website',
      // The card beside the hero: suggested fixes not decided on (assistant-site-audit.js).
      needsYou: { tab: 'website', where: 'Website' },
      // Results tab = one "Goals & Metrics" section: Goals, then Metrics (the website score cards and Performance
      // Metrics). Goal Progress is hidden as a repeat of the Goals card (owner, 2026-12-04; assistants.js
      // _layoutGoalsAndMetrics).
      goalsAndMetrics: true,
    },

    lead_qualifier: {
      // Rules tab: read by its outreach drafting (discovery scoring) and its chat — never its scores.
      rulesScope: 'outreach',
      // Results straight after Outreach (owner, 2026-10-27): the tabs read as the funnel —
      // Searches → All leads → Outreach → Results — with Calendar and Activity after. (It sat after
      // Conversations until that tab became Outreach's Following up / Replied / Finished stages.)
      resultsTabAfter: 'review-queue',
      // These four cards are fed by get-lead-performance, NOT by the shared
      // get-assistant-performance the social roles use — that one reads post_insights, and this
      // assistant publishes nothing, so it returned hasData:false for ever and the section told
      // every Lead Generator user that "nothing has been published in the last 30 days". True,
      // permanent, and about a different product. `metricsSource` is what routes it; a role
      // without the flag keeps the social endpoint.
      metricsSource: 'lead',
      // ⚠️ The window is 90 days, not the 30 the social cards use — a B2B cycle runs weeks to
      // months and a 30-day window reports zero closed deals for a healthy pipeline. The endpoint
      // returns periodDays and the client prints it; never hardcode a period into this copy.
      //
      // Rewritten 2026-08-15. The four labels here used to be "Pipeline Volume / Quality Signal /
      // Hours Reclaimed / Data Quality" — written before anything computed them, and two of them
      // were unmeasurable in principle: nothing in the platform times a human doing this work by
      // hand, so "Hours Reclaimed" could only ever have been an estimate presented as a
      // measurement. Each card below is now one question in the standard lead funnel, and each is
      // a figure the ledger genuinely holds.
      kpis: [
        {
          label: 'Pipeline Volume',
          title: 'Qualified Leads',
          // ⚠️ The last sentence exists because a SMART goal on the same page carries the same two
          // words and a different number, and users read the pair as one figure computed twice.
          // This card counts `lead_approved` events in the 90-day window (get-lead-performance.ts →
          // the revenue ledger), so it is a record of what HAPPENED and never falls. The goal
          // (qualified_leads in src/config/goal-metrics.ts) counts the Approved + Awaiting-reply
          // columns as they stand RIGHT NOW, over all time, so it drops when a lead is rejected or
          // deleted. Both are correct; only their being unlabelled was not. Keep the two
          // descriptions in step — they are the only thing on the page that reconciles them.
          desc: 'Leads this assistant found that you judged worth pursuing, against how many it sifted to get there. '
            + 'Counts approvals made in the window — a lead you approved and later deleted still counts here, which is '
            + 'why this can read higher than a Qualified Leads goal (that one counts the leads sitting in Approved and '
            + 'Awaiting reply right now).',
        },
        {
          label: 'Targeting Accuracy',
          title: 'Qualification Rate',
          desc: 'Of the leads you ruled on, the share you kept. Measured over decided leads only, so a review backlog never reads as bad targeting.',
        },
        {
          label: 'Outreach Engagement',
          title: 'Reply Rate',
          desc: 'Prospects who wrote back, out of those actually emailed. Opt-outs are shown beside it — a reply rate means little without them.',
        },
        {
          label: 'Conversion',
          title: 'Deals Won',
          desc: 'Closed-won value from these leads, and how many of the prospects contacted became customers.',
        },
      ],
      modules: {
        // hasImpactRoi stays FALSE and must. It gates the POST-based ROI pair fed by
        // get-assistant-metrics, whose formula is posts × content_drafted (+ task runs, + the
        // wrong `leads` table) — structurally zero for an assistant that publishes nothing.
        // The strip is still shown for this role, from a different source: see `roiSource` below.
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
        // ⊕ The Calendar tab also draws this role's PENDING OUTREACH — the follow-up emails the
        // cadence is going to send (sequence_enrolments.next_send_at, via lead-threads.ts
        // `calendar`). Opt-in, because this is the only role with a send queue that is not
        // scheduled_posts: everything else on a records-role calendar is a reminder or a
        // completed run, and neither is a thing the product is about to do to a third party.
        //
        // ⚠️ Distinct from the yellow 🗓 record chips, which are ALSO on this calendar and mean
        // very nearly the opposite — a lead's `scheduled_for` is the chase reminder left behind
        // AFTER its email went out. See calendar.js on _recordChip vs _followUpChip.
        hasLeadOutreach: true,
      },
      // ⊕ The Activity tab's source. Omitted → get-assistant-activity, which reads content
      // generation jobs, scheduled posts, post ideas and media jobs: all four are tables this role
      // never writes to, so the tab read "No activity yet" in every timeframe for an assistant
      // that had spent the week finding, scoring, emailing and closing leads. 'lead' routes it to
      // get-lead-activity.ts (the revenue ledger + task runs) — the same routing the KPI grid does
      // via `metricsSource`, and the same wire shape, so the renderer is unchanged.
      activitySource: 'lead',
      // ⊕ The hero's "Effort Saved / Money Saved" strip, fed by get-lead-roi.ts (the revenue
      // ledger + the platform's own time multipliers + the user's hourly rate) rather than by
      // get-assistant-metrics.
      //
      // ⚠️ This is a SECOND, independent switch from modules.hasImpactRoi, and both are needed.
      // hasImpactRoi=false keeps the post-based fetch and the "Content by platform" breakdown away
      // from a role that has neither; roiSource='lead' re-reveals the strip alone and points it at
      // the endpoint that can actually answer for this role. Setting hasImpactRoi=true instead
      // would fetch the post endpoint, get zeroes, and hide the strip again — which is exactly the
      // state this key exists to end. See _applyDashboardRegistry / _fetchAndRenderAssistantMetrics.
      //
      // ⚠️ The figure is an ESTIMATE at the platform's configured rate card, and the strip says so
      // in its own caption. That distinction is why "Hours Reclaimed" was struck off the four KPI
      // cards below and this is still fair: the KPI grid prints measurements, this prints a costing
      // that shows its workings on hover.
      roiSource: 'lead',
      // No primaryAction — deliberately. It read "Score New Leads", which promised an action it
      // could not perform: `kind: 'chat'` only redirects to the chat page. Scoring is not a thing
      // the user triggers here anyway — discovery runs score what they find (dispatch-discovery-runs
      // hourly + process-discovery-jobs), CSV imports are scored on import, and the one genuinely
      // manual path already has its own button ("Add Lead" in the Leads tab → score_lead). The
      // always-visible header "Chat" CTA covers talking to the assistant. Omitting the key HIDES
      // the button (assistants.js gates on `!!pa`); it does not fall back to a default label.
      // `subtitle` overrides the generic records-queue line: approving a lead SENDS its drafted
      // email straight away (lead-generation.ts `send_outreach`) rather than scheduling it, so
      // the generic "approve, schedule or reject" copy described the wrong action entirely.
      reviewQueue: {
        kind: 'records',
        recordType: 'lead',
        // "Outreach", not the default "Review". For every other role this tab is a generic approval
        // gate; here the approve button is literally labelled "Approve & send email" and pressing it
        // puts a cold email in front of a stranger. "Review" understated that, and it is a large
        // part of why this tab read as a duplicate of Leads — two tabs called something generic,
        // showing the same rows. The label also makes the columns below cohere: pending → approved
        // → awaiting reply → rejected is one story, and that story is about emails.
        //
        // ⚠️ Renaming this fails tests/lead-prompt-surfaces.test.ts until leadGeneratorSurfaces()
        // in chat-orchestrator.ts names the tab too — the assistant tells users which tab to go to,
        // and a stale name there sends them to a tab that does not exist.
        label: 'Outreach',
        // Per-column label overrides, keyed by the column's `data-status`. Only the ones that differ
        // from the shared lifecycle wording need to appear.
        //
        // ⚠️ "Scheduled" was an outright lie on this role. It reads as "an email is queued to go out
        // later"; it means the OPPOSITE — the email has already gone, and `scheduled_for` is the
        // chase reminder that appears on the Calendar. "Awaiting reply" states the true state, and
        // deliberately reuses the wording of the Conversations tab's own filter chip so the two
        // tabs describe one fact with one phrase.
        //
        // Post-backed queues keep "Scheduled", where it is correct — hence an override rather than
        // an edit to the markup.
        //
        // ⚠️ ORDER IS LOAD-BEARING HERE, in two directions at once.
        // tests/lead-outreach-lifecycle.test.ts reads `label:` within 1400 characters of
        // `reviewQueue: {` and `columnLabels` within 2400. So this block sits AFTER the label and
        // BEFORE the subtitle: growing the subtitle once pushed columnLabels past 2400, and moving
        // this to the top to fix that pushed `label` past 1400. Either way the assertion silently
        // stops reaching the thing it checks. Long prose goes below both keys.
        // Since the tab became staged (below), these name the STAGE each column's leads are now in,
        // because card and toast copy reads them ("it's in the … column") through _rqColumnLabel.
        columnLabels: { review: 'To approve', approved: 'To approve', scheduled: 'Following up' },
        // Hedged on the send because it's conditional: a user who picked manual outreach during
        // onboarding (outreachMode 'none'), or who hasn't connected an inbox, gets the draft to
        // send themselves — send_outreach returns 'no_provider' / 'not_connected' and nothing goes out.
        //
        // ⚠️ THE LAST SENTENCE IS THE CONSENT DISCLOSURE — do not trim it back. This copy used to stop
        // at "sets a chase reminder", which describes a diary entry; what approving actually starts is
        // further emails to a stranger — the assistant's follow-up plan, gated on the `outreachFollowUps`
        // setup answer. A user cannot consent to a sequence they were told was a reminder. The plan is
        // editable (assistant-follow-up-plan.js), so its length and timing are NOT typed here: the
        // To approve note under the stage strip quotes the saved plan, and this names where it lives.
        subtitle: 'Every lead you email, step by step. Approving a drafted email sends it from your connected inbox, if you have one, '
          + 'and sets a chase reminder. With automatic chasing on, it also starts your follow-up plan — more emails, each stopping '
          + 'the moment they reply. See and change it with Follow-up plan.',
        // The tab is laid out as the steps a lead goes through — To approve → Following up → Replied
        // → Finished, plus Archived — instead of the shared lifecycle columns, and the old
        // Conversations tab is its middle three stages (assistant-lead-outreach.js,
        // docs/lead-outreach-restructure-plan.md). Which stage a lead is in is ONE function,
        // src/config/lead-outreach-phase.ts. columnLabels above still names the shared columns for
        // any code that asks, but this role no longer shows them.
        staged: true,
      },
      hubTab: {
        id: 'datahub',
        // "Enrichment", not "Leads". The strip reads Searches → Enrichment → Outreach →
        // Conversations, and each tab is now named for the WORK done on it rather than for the
        // noun it contains — "Leads" sat between two verbs and was the only one that did not say
        // what you go there to do.
        //
        // ⚠️ The tab is still the role's Data Hub, and it still holds every lead in every state.
        // The name is a promise about what happens here, so the enrichment actions have to be
        // real: "Send back for enrichment" runs an actual scrape + paid-lookup pass on the spot
        // (lead-generation.ts `send_back_for_enrichment`), rather than clearing a stamp and
        // waiting for a discovery run the way "Look again" does.
        //
        // ⚠️ Renaming this fails tests/lead-prompt-surfaces.test.ts until leadGeneratorSurfaces()
        // in chat-orchestrator.ts names the tab too — the assistant tells users which tab to go
        // to, and a stale name there sends them to a tab that does not exist. Same coupling the
        // reviewQueue label above carries.
        label: 'All leads',
        recordType: 'lead',
        // ⚠️ The last two sentences state the RETENTION RULES, and they belong here rather than
        // only on the Deleted section below. The table on this tab carries a "Deletes in" column
        // on every row, so a user reads a countdown to a deletion before they reach any copy
        // explaining it — and the two notices that DO explain it (LeadRetention.NOTICE above the
        // Outreach columns, LeadRetention.DELETED_NOTICE on the Deleted section) both sit
        // somewhere the user has to already be looking. A countdown nobody has explained reads as
        // a threat to their data.
        //
        // The day count is read from window.LeadRetention rather than typed, so it cannot drift
        // from LEAD_RETENTION_DAYS (src/config/lead-retention.ts) — platform-constants.js loads
        // before this file in workspace.html, so the global is there when this literal evaluates.
        // The `?? 30` is the load-order insurance, not a second opinion about the number.
        //
        // ⚠️ Says "moved", never "permanently deleted". A retained lead is still readable, still
        // countable and still recoverable through "Send back for enrichment"; overstating it would
        // make the Deleted section that follows look like a bug rather than the destination.
        // One line up front; the retention rules behind a disclosure (descriptionMore) — five sentences
        // of them were the tab's whole introduction (review, 2026-10-22). Wording unchanged.
        description: 'Every lead this assistant has scored — with its outreach draft — plus any lead lists you import. '
          + 'This is where a lead is enriched: contact details found, details corrected, and cold leads worked up into warm ones.',
        descriptionMore: { summary: 'How long leads are kept', text: `A lead you delete, and any lead left sitting in Outreach ▸ Review or ▸ Archived for ${(window.LeadRetention && window.LeadRetention.DAYS) || 30} days without a decision, `
          + 'is moved to the Deleted section at the foot of this tab — nothing is destroyed, and the reason it was dropped is kept with it '
          + 'so a later search does not put the same company back in front of you as though it were new. '
          + 'Any action on a lead restarts its clock, and "Send back for enrichment" returns it to the pipeline.' },
        // Manual entry: the Data Hub shows an "Add Lead" button (assistant-data-hub.js) that
        // scores a single hand-typed lead via netlify/functions/lead-generation.ts (score_lead).
        manualAdd: true,
        // Below sm the table restacks as one card per lead (assistant-data-hub.js, .hub-cards): eight
        // columns plus a checkbox scrolled sideways on a phone, with the actions off-screen.
        phoneCards: true,
        // `approvalStatus` sits second, right after the name: this tab holds every lead in every
        // state, so "where is it in the gate" is the first thing you need after "which one is it".
        // Without it a pending, an approved and a rejected lead were pixel-identical here — which
        // is exactly why the Review tab (the same rows, filtered to pending_approval) read as a
        // pointless duplicate of this one. Resolved off the record ENVELOPE, not record.data —
        // assistant-data-hub.js cellValue special-cases it alongside title/status/updatedAt.
        // `contact` is SYNTHETIC — there is no such field on the record. assistant-data-hub.js
        // `contactState()` derives it from contactEmail + emailKind + the rating, because outreach
        // is email-only and a lead with no address cannot be worked at all. It sits beside Approval
        // so the two "can I act on this?" questions read together.
        columns: [
          { key: 'title', label: 'Lead' },
          { key: 'approvalStatus', label: 'Approval' },
          { key: 'contact', label: 'Contact' },
          // `phone: false` — left off the phone card layout (hubTab.phoneCards); the row's detail
          // panel still shows it. Lead, Approval, Contact, Rating and Next step are what a decision
          // on a phone needs.
          { key: 'score', label: 'Score', phone: false },
          { key: 'status', label: 'Rating' },
          // `whyNow` is SYNTHETIC, like `contact`: assistant-data-hub.js `whyNowCell()` derives it
          // from data.intel.whyNow through window.LeadWhyNow (src/config/lead-why-now.ts) — the dated
          // reason to contact this lead NOW, kept apart from Rating, which is fit. Shown on phones:
          // it is the column that says who to call today. docs/lead-why-now-and-watching-plan.md.
          { key: 'whyNow', label: 'Why now' },
          { key: 'suggestedNextStep', label: 'Next step' },
          // The 30-day retention countdown (src/config/lead-retention.ts). SYNTHETIC, like
          // `contact` above — there is no such field on the record; assistant-data-hub.js
          // `retentionCell()` derives it from the approval state and the envelope's updatedAt.
          //
          // It sits immediately before Updated because the two are the same fact read in opposite
          // directions: Updated is when the clock last restarted, Deletes in is what that means
          // for this lead. Reading them side by side is what makes the countdown explicable
          // rather than arbitrary.
          { key: 'retention', label: 'Deletes in', phone: false },
          { key: 'updatedAt', label: 'Updated', phone: false },
        ],
        importHint: 'Upload a CSV of inbound leads — one row per lead. Exporting from Excel or Google Sheets? Use File → Download → CSV.',
        importColumns: ['name', 'company', 'email', 'website', 'industry', 'headcount', 'notes'],
      },
      // "Review Lead Ideas" (assistant-lead-ideas.js), in the Searches toolbar. The assistant
      // proposes lead-generation ideas; on approval it finds, scores and files leads and tags
      // a next-best-action owner (handled here vs handed off). Backed by lead-generation.ts.
      ideasReview: {
        label: 'Review lead ideas',
        title: 'Lead Ideas',
        description: 'Ideas for where to find your next customers. Approve one and the {role:lead_qualifier} finds matching companies, scores them onto your Leads tab, and suggests the next best action for each.',
      },
      // "Find New Leads" (assistant-discovery-campaigns.js) — the outbound discovery engine:
      // author an Idea/Blueprint + cadence + guardrails; a background run searches the web,
      // scores what it finds, and files leads for approval. Backed by discovery-campaigns.ts.
      // Design: docs/lead-generator-discovery-plan.md.
      //
      // Its button lives in the SEARCHES toolbar, not the Leads tab action bar: creating a search
      // is an act about searches, and the Leads-tab entry point sat downstream of its own result.
      // assistant-signal-inbox.js reads this config from the registry itself; nothing in
      // assistants.js wires it any more.
      //
      // ⚠️ This comment used to say a search "files its results into the inbox and nothing into
      // Leads directly". That has not been true since the worker began mirroring each scored
      // company on the spot (process-discovery-jobs.ts promoteOne): EVERY company a search finds —
      // hot, warm or cold — is an assistant_records lead as soon as it is scored, and the Searches
      // tab only projects those same rows. Approving is a decision about OUTREACH, not about
      // becoming a lead, and it belongs to the Leads tab.
      discoveryCampaigns: {
        label: 'New search',
        title: 'New search',
      },
      // "Searches" tab (assistant-signal-inbox.js → signal-inbox.ts). Everything that came IN
      // before it became a lead. Populated from saved searches with ONLY this assistant hired;
      // the social feed is additive (Phase 1b). Design: docs/lead-generator-revenue-engine-plan.md.
      //
      // The internals are all still named "signal inbox" — the key, the component, the function,
      // the table — because that is what the thing IS. Only the user-facing label changed, and it
      // changed because users read this tab as "where my searches live": both of its buttons
      // ("Find New Leads", "Review Lead Ideas") start a search, and the filter chips ARE searches.
      // ⚠️ If you rename it again, grep the chat-orchestrator system prompt too — it names this
      // tab to the assistant, and a stale name there sends users to a tab that does not exist.
      signalInbox: {
        label: 'Searches',
      },
      // "Leads" board (assistant-lead-board.js → lead-board.ts). ONE board grouped by stage — New,
      // To approve, Emailed, Replied, Won, Closed — replacing All leads + Outreach. docs/lead-board-plan.md,
      // feature request #82. ON for everyone since step 5b (2026-12-02): it is the landing tab, All leads
      // and Outreach are tucked away and every link to them lands here (assistant-lead-board.js
      // redirectTab). ⚠️ This `enabled` is the OFF-SWITCH: set it to false to bring the old tabs back for
      // everyone — and put back the chat prompt's old description (chat-orchestrator.ts
      // leadGeneratorSurfaces), which describes the board.
      leadBoard: {
        label: 'Leads',
        enabled: true,
      },
      // "Discussions" tab (assistant-discussions.js → discussions.ts). Public forum threads where
      // someone asks for what the business sells, each with a drafted reply THE USER posts from their
      // own account — nothing here posts anywhere (src/config/discussion-sites.ts says why). Sits
      // after Searches: both are where prospects are found, before they are leads.
      // ⚠️ The chat-orchestrator system prompt names this tab and its buttons; rename both together.
      // Back on 2026-11-11, Reddit and LinkedIn only (paused 2026-11-10). To hide it again, comment
      // this out AND set DISCUSSIONS_ENABLED false in src/config/discussion-sites.ts.
      discussionsTab: {
        label: 'Discussions',
      },
      // "Watch list" tab (assistant-watch-list.js → lead-watch.ts). Buying triggers Phase 2: Companies
      // House news on customers (won), leads with a register match and companies added by hand. Fixed
      // wording, no model; nothing is sent to anyone. ⚠️ The chat-orchestrator prompt names this tab.
      watchListTab: {
        label: 'Watch list',
      },
      // No conversationsTab (retired 2026-10-27): the conversations are the Outreach tab's
      // Following up / Replied / Finished stages — see reviewQueue.staged above.
      // Strategy tab (assistant-strategy.js → strategy-proposals.ts). Phase 5a §7: changes the
      // agent proposes to how it targets and writes, each with its evidence, none applied until a
      // human clicks Apply.
      //
      // ⚠️ Declaring it here does NOT reveal it. The tab is additionally gated on the
      // `strategy_agent` plan feature, which is DEFAULT OFF, and the component hides its own button
      // until the server confirms the workspace has it. Deliberately not the `autonomous` tier gate
      // that admits the goal optimizer — that rewrites brand voice for an org's own content, where
      // this redirects cold outreach at real strangers. §7.1: "the difference is blast radius".
      strategyTab: {
        label: 'Strategy',
      },
      // The Signal Inbox is the landing tab: it's the top of the funnel, so it's what the user
      // should see first. Stated explicitly rather than relying on _activateDefaultMainTab's
      // "first visible tab" fallback, which gave the right answer only by accident of tab order.
      defaultMainTab: 'signals',
      tabChat: { placeholder: 'Ask about your leads…' },
      // ⚠️ There is no `memoryPanel` key any more, and re-adding one wires up nothing — the
      // component is deleted. It declared the "Ask your memory" panel that sat above this tab's
      // table (Phase 3 §5.5): an account picker, a question box and an Ask button, answering from
      // account_memory. Retired because a question box INSIDE the Leads tab reads as a search over
      // the leads, and it could not see them — "how many hot leads do I have" got a truthful,
      // useless answer about a store the user had never heard of. One door for questions (the
      // header's Chat button), and the lead_qualifier prompt now carries the live record counts.
    },

    accounts_receivable_clerk: {
      // Calendar tab: invoices on their due date (calendar.js _datedItems, assistant-records ?dated=1).
      calendarItems: 'records',
      // Overview cards: counts its records really hold (assistant-records ?metrics=1). The
      // previous four (time saved, money recovered, resolution speed, accuracy) were measured by
      // nothing and read the SOCIAL stats endpoint, so they said "nothing published" for ever.
      metricsSource: 'records',
      metricKeys: ['made', 'approved', 'awaiting', 'turnedDown'],
      kpis: [
        {
          label: 'Collections',
          title: 'Invoices Picked Up',
          desc: 'Overdue invoices your assistant has drafted a chase for.',
        },
        {
          label: 'Approved',
          title: 'Chases You Approved',
          desc: 'Chasing emails you approved or scheduled.',
        },
        {
          label: 'Needs You',
          title: 'Waiting for You',
          desc: 'Chases drafted and waiting for your approval.',
        },
        {
          label: 'Turned Down',
          title: 'Chases Rejected',
          desc: 'Chases you turned down — what you said is used next time.',
        },
      ],
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      primaryAction: { label: 'Chase an Invoice', kind: 'chat' },
      reviewQueue: { kind: 'records', recordType: 'invoice' },
      hubTab: {
        id: 'datahub',
        label: 'Ledger',
        recordType: 'invoice',
        description: 'Outstanding invoices this assistant is chasing — who has been emailed, when, and what stage each debt is at.',
        columns: [
          { key: 'title', label: 'Client' },
          { key: 'invoices.0.daysPastDue', label: 'Days overdue' },
          { key: 'invoices.0.amount', label: 'Amount' },
          { key: 'status', label: 'Stage' },
          { key: 'lastChasedAt', label: 'Last chased' },
        ],
        importHint: 'Upload a CSV of outstanding invoices — one row per invoice. Exporting from Excel or Google Sheets? Use File → Download → CSV.',
        importColumns: ['client', 'amount', 'days overdue', 'invoice number', 'due date'],
      },
    },

    tier1_support_agent: {
      // Overview cards: counts its records really hold (assistant-records ?metrics=1). The
      // previous four (time saved, money recovered, resolution speed, accuracy) were measured by
      // nothing and read the SOCIAL stats endpoint, so they said "nothing published" for ever.
      metricsSource: 'records',
      metricKeys: ['made', 'approved', 'awaiting', 'turnedDown'],
      kpis: [
        {
          label: 'Throughput',
          title: 'Tickets Triaged',
          desc: 'Support tickets your assistant has read, categorised and drafted a reply for.',
        },
        {
          label: 'Approved',
          title: 'Replies You Approved',
          desc: 'Drafted replies you approved or scheduled.',
        },
        {
          label: 'Needs You',
          title: 'Waiting for You',
          desc: 'Tickets with a drafted reply waiting for your approval.',
        },
        {
          label: 'Turned Down',
          title: 'Replies Rejected',
          desc: 'Replies you turned down — what you said is used next time.',
        },
      ],
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      primaryAction: { label: 'Handle a Query', kind: 'chat' },
      reviewQueue: {
        kind: 'records',
        recordType: 'ticket',
        subtitle: 'Triaged queries awaiting your approval — read the drafted reply on each one. Approving files it for you to send; nothing is emailed automatically.',
      },
      hubTab: {
        id: 'datahub',
        label: 'Tickets',
        recordType: 'ticket',
        description: 'Triaged support queries with their drafted replies — forward your support@ emails into chat, or import a CSV of tickets.',
        columns: [
          { key: 'title', label: 'Ticket' },
          { key: 'status', label: 'Status' },
          { key: 'confidenceScore', label: 'Confidence' },
          { key: 'updatedAt', label: 'Updated' },
        ],
        importHint: 'Upload a CSV of open tickets or customer emails — one row per query. Exporting from Excel or Google Sheets? Use File → Download → CSV.',
        importColumns: ['subject', 'customer', 'email', 'message'],
      },
      // Knowledge Base tab (assistant-knowledge-base.js) — the support articles this
      // assistant grounds its Resolved answers in (kb_articles via kb-articles.ts).
      kbTab: {
        label: 'Knowledge Base',
        description: 'The support articles your assistant answers from — returns policies, pricing, product guides. Questions your Knowledge Base can\'t answer are escalated to you instead of guessed at.',
      },
    },

    crm_enricher: {
      // Rules tab: read by its chat (RULE_READING_ROLES) — every plan/proposal comes from chat.
      rulesScope: 'chat',
      // Overview cards: counts its records really hold (assistant-records ?metrics=1). The
      // previous four (time saved, money recovered, resolution speed, accuracy) were measured by
      // nothing and read the SOCIAL stats endpoint, so they said "nothing published" for ever.
      metricsSource: 'records',
      metricKeys: ['made', 'approved', 'awaiting', 'turnedDown'],
      kpis: [
        {
          label: 'Coverage',
          title: 'Records Researched',
          desc: 'Contacts and companies your assistant has proposed updates for.',
        },
        {
          label: 'Approved',
          title: 'Updates You Accepted',
          desc: 'Proposed updates you approved.',
        },
        {
          label: 'Needs You',
          title: 'Waiting for You',
          desc: 'Proposed updates waiting for your review.',
        },
        {
          label: 'Turned Down',
          title: 'Updates Rejected',
          desc: 'Proposed updates you turned down.',
        },
      ],
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      primaryAction: { label: 'Enrich Records', kind: 'chat' },
      reviewQueue: { kind: 'records', recordType: 'enrichment' },
      hubTab: {
        id: 'datahub',
        label: 'Database',
        recordType: 'enrichment',
        description: 'Current vs. enriched diffs for every record this assistant has researched — apply them to your CRM or export as CSV.',
        columns: [
          { key: 'title', label: 'Record' },
          { key: 'fields', label: 'Fields enriched' },
          { key: 'crmProvider', label: 'CRM' },
          { key: 'status', label: 'Status' },
          { key: 'updatedAt', label: 'Updated' },
        ],
        importHint: 'Upload a CSV of accounts with missing fields — populated columns are kept as current values, blank ones get enriched. Exporting from Excel or Google Sheets? Use File → Download → CSV.',
        importColumns: ['name', 'company', 'website', 'industry', 'company size', 'linkedin url'],
      },
    },

    meeting_note_taker: {
      // Calendar tab: meetings on their own date (calendar.js _datedItems, assistant-records ?dated=1).
      calendarItems: 'records',
      // Overview cards: counts its records really hold (assistant-records ?metrics=1). The
      // previous four (time saved, money recovered, resolution speed, accuracy) were measured by
      // nothing and read the SOCIAL stats endpoint, so they said "nothing published" for ever.
      metricsSource: 'records',
      metricKeys: ['made', 'actionItems', 'approved', 'awaiting'],
      kpis: [
        {
          label: 'Throughput',
          title: 'Meetings Written Up',
          desc: 'Meetings turned into a summary, decisions and action items.',
        },
        {
          label: 'Follow-Through',
          title: 'Action Items Captured',
          desc: 'Action items across every meeting write-up, each with an owner where one was named.',
        },
        {
          label: 'Approved',
          title: 'Write-Ups You Approved',
          desc: 'Meeting write-ups you approved — approving runs your hand-off recipes.',
        },
        {
          label: 'Needs You',
          title: 'Waiting for You',
          desc: 'Meeting write-ups waiting in your Inbox.',
        },
      ],
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      // "New meeting" writes a meeting up without the chat (meeting-minutes-form.js → meeting-minutes.ts),
      // with the same prompt and parsing as the chat (finish plan step 5, GUI-and-chat rule).
      primaryAction: { label: 'New meeting', kind: 'meetingForm' },
      // Paste notes or attach a transcript in the docked chat (Fix pipeline #70); its approve / add email / edit
      // follow-up / reject cards already work in chat.
      tabChat: { placeholder: 'Paste meeting notes, attach a transcript, or ask about a meeting…' },
      // Per-role tab label ("Inbox") — the brief forbids heavy "Review Queue" terminology for
      // the note-taker; other roles keep the default. Applied in _applyDashboardRegistry.
      reviewQueue: {
        kind: 'records',
        recordType: 'meeting',
        label: 'Inbox',
        // The tab header's "+ New" button on a records queue (assistants.js); same form as primaryAction.
        newAction: { label: 'New meeting', kind: 'meetingForm' },
        subtitle: 'Meetings awaiting your approval — read the drafted follow-up email on each one. Approving runs your handoff recipes, which can email the attendees and file action items.',
      },
      hubTab: {
        id: 'datahub',
        label: 'Meeting Notes',
        recordType: 'meeting',
        // NOT the same thing as a check-in with this assistant — this is a library
        // of the user's own business meetings.
        description: 'Notes from your business meetings — browse summaries and tick off action items.',
        columns: [
          { key: 'title', label: 'Meeting' },
          { key: 'tasks', label: 'Action items' },
          { key: 'targetDestination', label: 'Destination' },
          { key: 'status', label: 'Status' },
          { key: 'updatedAt', label: 'Updated' },
        ],
        importHint: 'Use "New meeting" on the Inbox tab (or the chat) to write up a meeting from notes or a transcript file — or upload a CSV of past meetings (one row per meeting) to build your library.',
        importColumns: ['meeting title', 'date', 'summary', 'action items'],
      },
    },

    // Email Assistant (docs/email-assistant-plan.md §5.1). Phase 1: Outlook, read-only — it sorts,
    // prioritises and sums up the owner's email; nothing is written to the mailbox. Its workspace tab is
    // the sorted email list (hubTab kind 'mailbox', src/components/assistant-mailbox.js), not
    // assistant_records. ⚠️ Only the mailbox's owner sees its email, so the tab reads
    // netlify/functions/mailboxes.ts for the signed-in person, never the workspace.
    email_assistant: {
      // Results cards from mailboxes.ts `stats` (assistants.js _loadMailboxMetrics), the owner's own mailboxes only.
      metricsSource: 'mailbox',
      kpis: [
        {
          label: 'Needs You',
          title: 'Emails Waiting for You',
          desc: 'Emails sorted as Now or Today — a person is waiting, or it is time-critical.',
        },
        {
          label: 'Sorted',
          title: 'Emails Sorted',
          desc: 'New emails put into a category with a one-line summary.',
        },
        {
          label: 'Without AI',
          title: 'Sorted by Your Rules',
          desc: 'Emails sorted by a sender you sorted before, or recognised as a newsletter or notification — no AI needed.',
        },
        {
          label: 'Private',
          title: 'Private Senders',
          desc: 'Senders whose email is never sent to AI, not even the subject.',
        },
      ],
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      primaryAction: { label: 'What needs me today?', kind: 'chat' },
      tabChat: { placeholder: 'Ask about your email — "what needs me today?", "anything from Jo?"' },
      // Drafted replies and clean-up batches waiting for the mailbox OWNER (mailbox_actions, read via
      // mailboxes.ts — never assistant_records). One list, no lifecycle columns: assistant-mailbox.js
      // renderReview draws it, and each item opens the Emails tab, where it is sent or applied.
      reviewQueue: {
        kind: 'mailbox',
        source: 'mailbox',
        subtitle: 'Replies the assistant drafted and emails it suggests clearing, waiting for your OK. Only you see them. Nothing is sent or moved until you press the button for it on the Emails tab.',
      },
      hubTab: {
        id: 'datahub',
        kind: 'mailbox',
        label: 'Emails',
        // No recordType: this tab reads netlify/functions/mailboxes.ts, never assistant-records.
        description: 'Your email, sorted: what needs you first, everything else put away. Only you can see it.',
        columns: [],
      },
    },

    // Shopkeeper Assistant (docs/online-shop-review-plan.md §10). The shell: Stripe, the Delivery &
    // returns details UK law asks for, and the workspace's orders, on its Shop tab (hubTab kind 'shop',
    // src/components/assistant-shop.js → netlify/functions/shop.ts). Workspace-level, so it works
    // without a Be More Swan website. Basket, stock and delivery rates arrive in Phase 1.
    shopkeeper: {
      // Results cards from shop.ts `get` stats (assistants.js _loadShopMetrics).
      metricsSource: 'shop',
      kpis: [
        { label: 'New Orders', title: 'Orders Waiting for You', desc: 'Paid orders you have not marked as dealt with yet.' },
        { label: 'Orders', title: 'Orders in the Last 30 Days', desc: 'Every paid order from your Buy buttons in the last 30 days.' },
        { label: 'Taken', title: 'Money Taken in the Last 30 Days', desc: 'Paid orders in pounds, less refunds. The money is in your own Stripe account.' },
        { label: 'Refunds', title: 'Refunded Orders', desc: 'Orders refunded in full or in part in the last 30 days (refunds are made in Stripe).' },
      ],
      modules: {
        hasPostingSchedule: false, hasSocialStrategy: false,
        hasImpactRoi: false, hasCreativeBrief: false, hasSalesContext: false,
        hasContentAutomation: false, hasEmptyLibraryFallback: false, hasReviewCadence: false,
        hasContentPublishing: false,
      },
      // `send`: the label is a question, so the button asks it (in the chat docked beside the Shop tab).
      primaryAction: { label: 'Is my shop ready to sell?', kind: 'chat', send: 'Is my shop ready to sell?' },
      tabChat: { placeholder: 'Ask about your shop — "is my shop ready?", "any new orders?"' },
      hubTab: {
        id: 'datahub',
        kind: 'shop',
        label: 'Shop',
        // No recordType: this tab reads netlify/functions/shop.ts, never assistant-records.
        description: 'Take payments, show buyers what the law asks for, and see every order.',
        columns: [],
      },
    },
  };

  /**
   * Dashboard config for a roleKey. Unknown/missing keys fall back to the
   * social_media_manager entry (the pre-registry hardcoded layout).
   */
  function get(roleKey) {
    return REGISTRY[roleKey] || REGISTRY.social_media_manager;
  }

  /**
   * Where the assistant page's shared chat docks on the right (assistants.js _setupTabChat). Fix pipeline #114
   * (prod, 2026-12-01): it came from a per-role list of tabs, so some roles docked it on one tab, some on three
   * and eight on none; everywhere else Chat opened the centred pop-up. Now it is the same for every role: every
   * main tab, except a tab that docks its own chat beside its own work (also a ChatPane, with the same header).
   * `tabChat: false` would opt a role out; none does.
   */
  const OWN_CHAT_TABS = Object.freeze([
    'briefs',       // Brand Designer (assistant-briefs.js)
    'videos',       // Video Producer (assistant-videos.js)
    'campaigns',    // Campaign Orchestrator (assistant-campaigns.js)
    'mentor',       // Business Mentor's Suggestions (assistant-mentor-overview.js)
    'mentorplan',   // Business Mentor's Plan (assistant-mentor-plan.js)
    'sitebuilder',  // Website Assistant's Website tab (assistant-site-editor.js)
  ]);
  function chatDocksOn(cfg, tab) {
    if (!tab || (cfg && cfg.tabChat === false)) return false;
    return !OWN_CHAT_TABS.includes(tab);
  }

  /**
   * Write a tab button's label with its record count: "Enrichment (48)".
   *
   * ── Why this is one function and not four ────────────────────────────────
   * The Lead Generator's four tabs had four different answers to "how many?", and the
   * inconsistency read as four unrelated features rather than one funnel:
   *   Searches      "Searches (12)" + an amber pill
   *   Leads         "Leads (48)"
   *   Outreach      no number at all — just an amber pill holding a DIFFERENT quantity
   *                 (pending approvals, not the tab's contents)
   *   Conversations nothing
   *
   * One rule now, and it separates two questions that were being answered in the same place:
   *   • the PARENTHETICAL is inventory — what this tab holds. Always this function.
   *   • the amber PILL is "needs you now" — a subset, and never the same number.
   * The pill stays where each component sets it; only the parenthetical is centralised, because
   * that is the part that has to look identical across tabs to read as one strip.
   *
   * `(0)` is suppressed on every tab, matching what Searches and the Data Hub already did
   * independently: an empty tab says so in its own body, and a zero on the button reads as a
   * counter that failed to load rather than an empty list.
   *
   * ⚠️ Callers pass the BASE label, never the current textContent. Reading the element back would
   * re-wrap an already-wrapped label into "Enrichment (48) (49)" on the second call, and these are
   * all called repeatedly — every refresh, every approve, every filter change.
   *
   * @param {string} elId       id of the <span> inside the tab button
   * @param {string} baseLabel  the role's label for this tab, from the registry
   * @param {number|null} count null/undefined leaves the bare label (the count is not known yet)
   */
  // ⚠️ Owner, 2026-11-07 (one tab header everywhere): main tabs carry NO bracketed total any more. A tab shows only
  // its amber "needs you" pill; what a tab holds is counted on its own sub-tab pills. Kept as the one writer of a
  // tab's label so callers need not change, and so the label never keeps an old "(48)".
  function setTabCount(elId, baseLabel, count) { // eslint-disable-line no-unused-vars
    const el = document.getElementById(elId);
    if (!el || !baseLabel) return;
    el.textContent = baseLabel;
  }

  /**
   * Which saved settings belong to which card on Profile ▸ settings, keyed by the SAME registry flags
   * that show or hide those cards (assistants.js _applyDashboardRegistry). The settings page saves the
   * whole onboarding_context in one PUT, and it used to write every Social Media field for every role:
   * renaming a Shopkeeper on staging (2026-11-16) wrote posting_frequency "3 times a week", posting
   * days and times, platform_strategy, publishPolicy, strategyAgentEnabled… into its set-up answers.
   * _detailCollect now leaves out the fields of every card the role does not show, so a stored value
   * rides through unchanged and an absent one stays absent.
   * Pure: tests/detail-autosave-role-fields.test.ts loads this file in a vm.
   */
  const PROFILE_FIELD_GROUPS = [
    { card: 'module-posting-schedule', keys: ['posting_frequency', 'posting_days', 'posting_times', 'posting_timezone'],
      on: (m) => m.hasPostingSchedule !== false && m.hasScheduleCard !== false },
    { card: 'module-social-strategy', keys: ['platform_strategy'], on: (m) => m.hasSocialStrategy !== false },
    { card: 'module-creative-objective', keys: ['primary_objective', 'core_message', 'cta', 'incentive'], on: (m) => m.hasCreativeBrief !== false },
    { card: 'module-creative-audience', keys: ['target_audience', 'tone_of_voice'], on: (m) => m.hasCreativeBrief !== false },
    { card: 'module-reference-style', keys: ['reference_style_url'], on: (m) => m.hasCreativeBrief !== false },
    { card: 'module-sales-context', keys: ['sales_objections'], on: (m) => m.hasSalesContext !== false },
    { card: 'module-content-automation', keys: ['publishPolicy', 'allowAiMediaAutoPublish'], on: (m) => m.hasContentAutomation !== false },
    { card: 'module-strategy-agent', keys: ['strategyAgentEnabled'], on: (m, cfg) => !!cfg.strategyTab },
  ];

  /** The onboarding_context keys the settings page must NOT write for this role (its cards are hidden). */
  function profileKeysOff(roleKey) {
    const cfg = get(roleKey);
    const mods = cfg.modules || {};
    return PROFILE_FIELD_GROUPS.filter((g) => !g.on(mods, cfg)).flatMap((g) => g.keys);
  }

  window.AssistantDashboardRegistry = { get, REGISTRY, setTabCount, PROFILE_FIELD_GROUPS, profileKeysOff, chatDocksOn, OWN_CHAT_TABS };
})();
