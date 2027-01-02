// src/config/mentor-data-inventory.ts
// Every table that holds a workspace's data, and whether the Business Mentor may read it
// (docs/business-mentor-plan.md §12). Pure.
//
//   always      — in its <workspace> block every turn (src/utils/mentor-snapshot.ts), or in a block
//                 every chat already gets (business identity, products, Brand Knowledge, team activity,
//                 plan and tasks).
//   on_request  — may be read when the conversation needs it, only once its loader is written, and only
//                 for the stated purpose. Those with a `shown` line are read today (the customers, §5.2).
//   never       — the Mentor must not read it, for the reason given.
//
// tests/mentor-data-inventory.test.ts fails when a table with an organisation column is missing here,
// when the snapshot reads a table not marked `always`, or when a `never` has no reason. So a new table
// forces a decision rather than being quietly visible or quietly missing. The "What I can see" panel
// and the help article are written from this file.

export type MentorAccess = 'always' | 'on_request' | 'never';
/** `shown` = how the Mentor page's "What I can see" panel and the Mentor's prompt say it to the customer. */
export interface MentorInventoryEntry { access: MentorAccess; reason: string; shown?: string }

function group(access: MentorAccess, reason: string, tables: string[], shown?: string): Record<string, MentorInventoryEntry> {
    return Object.fromEntries(tables.map((t) => [t, shown ? { access, reason, shown } : { access, reason }]));
}

export const MENTOR_DATA_INVENTORY: Readonly<Record<string, MentorInventoryEntry>> = {
    // ── always ────────────────────────────────────────────────────────────────────────────────
    ...group('always', 'The business: what it does and sells (Business Information gaps)', [
        'org_products', 'org_offer_profile', 'org_intro_offer',
    ], 'Your business: Business Information, Products & Services and your offers'),
    ...group('always', 'The team: every assistant, its state and its set-up answers', ['ai_assistants'], 'Your team: each assistant, whether it is active or paused, and its set-up answers'),
    ...group('always', 'Goals and their progress across the team', ['goals'], 'Goals and how close each one is'),
    ...group('always', 'Your brand files and links, as every chat reads it (business-knowledge.ts)', ['workspace_assets'], 'Your brand files and links (Brand Assets)'),
    ...group('always', 'The website\'s pages and the pages it lacks, as every chat reads it (site-directory.ts)', ['site_directories'], 'Your website\'s pages and what each one offers'),
    ...group('always', 'What the team did and has booked, as every chat reads it (team-activity.ts)', [
        'scheduled_posts', 'blog_posts', 'newsletter_issues',
    ], 'What your assistants did in the last two weeks and what is booked next'),
    ...group('always', 'The Lead Generator\'s Discussions tab: what it watches and how many threads wait, as counts — never the threads or the drafted replies', [
        'discussion_watches', 'discussions',
    ], 'What your Lead Generator watches on forums, and how many threads are waiting'),
    ...group('always', 'The Social Media assistant\'s Engage section (Join conversations on its Engagement tab), while it is switched on: its topics, how many accounts and groups it watches, and how many posts wait or were commented on, as counts — never the posts or the drafted comments', [
        'engage_watches', 'engage_suggestions',
    ], 'What your Social Media assistant looks for under Join conversations, and how many posts are waiting'),
    ...group('always', 'The Clients page, while it is switched on: client and project names, dates, fees and hours, and quote, invoice and task counts. In its chat, for someone who can change the page, everything on it that they can open (client-chat-view.ts): contacts, email addresses, notes, task words, quotes and who they are for, invoice lines, the board, the monthly income goal, assistants\' work, reports, advice, and what a client answered on their project page. Never bank details (only whether the invoice details are filled in), calendar events or what an email says', [
        'work_clients', 'work_projects', 'work_tasks', 'work_invoices', 'work_boards', 'work_income_goals', 'work_client_items', 'work_invoice_settings', 'work_quotes', 'work_quote_settings',
    ], 'Your Clients page, if you have it: clients and their details, projects, tasks, quotes, invoices and reports, but never your bank details'),
    ...group('always', 'Plan and task balance, as every chat reads it (chat-plan-snapshot.ts)', [
        'plans', 'usage_counters',
    ], 'Your plan and the tasks used this month'),

    // ── on request ────────────────────────────────────────────────────────────────────────────
    ...group('always', 'The Google search terms the workspace tracks and what Google Trends says about them — busy months, rising interest, related searches (chat-search-trends.ts); relative interest only, never counts', ['org_trend_terms'], 'The search terms you track on Google Trends, and their busy months'),
    ...group('always', 'The Google searches that showed the workspace\'s own site, from its Search Console (chat-search-queries.ts) — search text and counts, never who searched', ['search_console_queries'], 'The searches that found your website, from your Google Search Console'),
    ...group('always', 'Its own strategy documents: the idea check, business plan and marketing plan (§4.4)', ['strategy_documents'], 'Your plans: the idea check, business plan and marketing plan'),
    ...group('always', 'Its own research answers and drafting jobs, with their links (§4.5)', ['mentor_jobs'], 'What it has looked up for you, with the links'),
    ...group('always', 'Its own suggestions and what the user did with them: the weekly cap and what not to suggest again (§3.13)', ['mentor_proposals'], 'Its own suggestions and the ones you dismissed'),
    ...group('always', 'Its own weekly reviews (§5)', ['mentor_reviews'], 'Its weekly reviews'),
    ...group('always', 'Its morning summaries (docs/morning-summary-plan.md): the newest sent in the last two days', ['mentor_mornings'], 'Its morning summaries'),
    ...group('always', 'Commitments and why a missed one was missed (§5.1), with each owner\'s name', ['mentor_commitments'], 'What you and your team committed to each week, and why any were missed'),
    ...group('always', 'Its track record: accepted suggestions and what happened since (§5.3)', ['mentor_outcomes'], 'What changed since you accepted its suggestions'),
    ...group('on_request', 'The Lead Generator\'s Watch list: companies watched on Companies House and the public register news found on them (buying triggers Phase 2)', [
        'lead_watch', 'lead_watch_signals', 'lead_watch_settings',
        // Why now Phase 2: the same Watch list's website and SEC checks (lead-site-watch.ts).
        'lead_site_watch', 'lead_site_watch_signals',
    ]),
    ...group('on_request', 'The daily follower snapshots behind the Engagement tab\'s weekly report (engage.ts)', [
        'engage_snapshots',
    ]),
    ...group('on_request', 'Task detail: what spent tasks this month and bonus tasks', ['task_ledger', 'task_bonus', 'chat_task_tally', 'task_cost_acceptances']),
    ...group('on_request', 'Drafting jobs in progress, and the compiled assistant brief', ['content_generation_jobs', 'ai_blueprints']),
    // The active pillars' NAMES already reach the Mentor every turn, as the derived content_pillars
    // set-up answer on ai_assistants. The records add descriptions and switched-off pillars.
    ...group('on_request', 'A Social Media assistant\'s content pillars with their descriptions (the names are in its set-up answers)', ['content_pillars']),
    ...group('on_request', 'Results: goal measurements and post performance', ['goal_telemetry', 'post_insights', 'manual_follower_counts']),
    // Phase 3b (§5.2): read by src/utils/mentor-customers.ts — in chat when the user asks about their
    // customers, and always in the weekly review and on the Customers panel. Only while the assistant
    // that records them is ACTIVE; names and dates only, never contact details or message bodies.
    ...group('on_request', 'Customers: won, lost and why (Lead Generator active); won customers\' company and contact NAME only', [
        'revenue_events', 'discovered_leads',
    ], 'Your customers: deals won and lost and why, and won customers you haven\'t contacted lately (names and dates only) — when you ask, and in the weekly review'),
    ...group('on_request', 'Quiet customers: the last-contact DATE only — never addresses or message bodies', ['lead_threads']),
    ...group('on_request', 'Customer reviews: rating and a short excerpt, never the author', ['org_reviews'], 'Your customer reviews: ratings and short excerpts — when you ask, and in the weekly review'),
    ...group('on_request', 'Support Agent tickets (subjects and counts) and Accounts Receivable overdue invoice counts, when those assistants are active', ['assistant_records'],
        'Your Support Agent\'s ticket subjects and your Accounts Receivable assistant\'s overdue invoice counts, when those assistants are active'),
    ...group('on_request', 'Sales detail: why leads were rejected, outreach edit reasons, searches (counts, not people)', [
        'lead_reject_feedback', 'template_feedback', 'discovery_campaigns', 'discovery_guardrails',
    ]),
    ...group('on_request', 'Customers: counts and segments; review requests — never contact details', [
        'audience_segments', 'review_requests', 'review_settings',
    ]),
    ...group('on_request', 'Meeting action items, when the Meeting Note Taker is active', ['action_items']),
    ...group('on_request', 'Campaigns and their orders: status, who asked for what', [
        'campaigns', 'campaign_orders', 'orchestration_runs', 'orchestration_links', 'campaign_learnings',
    ]),
    ...group('on_request', 'Website checks and site status, when those assistants are active', [
        'site_audits', 'site_audit_fixes', 'site_audit_briefs', 'site_audit_check_work', 'sites',
    ]),
    ...group('on_request', 'Email results: sends and link clicks (totals)', ['newsletter_sends', 'newsletter_link_clicks', 'newsletter_sequences']),
    ...group('on_request', 'Brand Designer briefs and Inspo titles', ['visual_briefs', 'inspo_items']),
    ...group('on_request', 'Video Producer videos: titles, status and what they cost', ['video_projects']),
    // The owner's own videos as the Video Producer understood them (shot lists, spoken words) — only
    // the Video Producer reads them; nothing the Mentor needs.
    ...group('never', 'Video Producer footage reviews: shot lists and transcripts of the owner\'s own videos', ['footage_analyses']),
    // docs/email-assistant-plan.md §7.3: a mailbox is ONE person's — not even the workspace owner sees it.
    ...group('never', 'Email Assistant mailboxes: one person\'s own email (senders, subjects, summaries), private even from the workspace owner', ['mailboxes', 'mailbox_messages', 'mailbox_actions']),
    ...group('on_request', 'The user\'s own support tickets and issue reports, with status', ['support_tickets', 'issue_reports']),
    ...group('on_request', 'A half-finished assistant set-up, to offer picking it up', ['onboarding_drafts']),
    ...group('on_request', 'Bookings: counts and upcoming, when bookings are in use', ['bookings', 'booking_settings', 'class_sessions']),
    ...group('on_request', 'Shop product options: each product\'s sizes or colours, their prices and stock (shop-options.ts), when the shop is in use', ['product_options']),
    ...group('on_request', 'Team Chat notes addressed to the Mentor', ['team_messages']),
    ...group('on_request', 'Its own chat history with this user (never other assistants\' — §2.8)', ['chat_sessions']),

    // ── never ─────────────────────────────────────────────────────────────────────────────────
    ...group('never', 'Guest review links: private addresses, and names and comments typed by people outside the workspace. Guest text reaches a model only on the user\'s click', [
        'review_links', 'review_link_responses',
    ]),
    ...group('never', 'Facebook and Instagram messages: words typed by people outside the workspace, sent privately to the business. Read only by the Social Media assistant\'s Engagement tab (Replies) and its own chat (meta-messaging.ts)', ['social_conversations', 'social_messages']),
    ...group('never', 'Meeting pick-up bookkeeping (meeting-pickup.ts): which Google Meet, Teams and Zoom meetings were seen and written up. The minutes themselves are meeting records the Note Taker owns', ['meeting_imports', 'meeting_pickup_state']),
    ...group('never', 'Note Taker bot bookkeeping (meeting-bot-db.ts): which calls a bot was sent to, its state and charge. The minutes themselves are meeting records the Note Taker owns', ['meeting_bots']),
    ...group('never', 'Which Audience contacts belong to which client (client-contacts.ts): people\'s details, shown only on the Audience and Clients pages', ['work_client_contacts']),
    ...group('never', 'The files and links kept for a client (client-files.ts): the client\'s own documents, kept away from every assistant', ['work_files']),
    ...group('never', 'LinkedIn Company Page comments: words typed by people outside the workspace (no names are kept). Read only by the Social Media assistant\'s own chat and Engagement tab (Replies) (page-comments.ts)', ['page_comments']),
    ...group('never', 'Secrets and connection credentials', [
        'vault_secrets', 'api_keys', 'system_connections', 'workspace_integrations', 'stripe_connect_accounts',
        'newsletter_sending_domains', 'webhook_endpoints',
    ], 'Passwords, connection keys and other secrets'),
    ...group('never', 'Contacts\' personal details and consent records (it coaches from counts and segments)', [
        'audience_contacts', 'audience_consent_events', 'audience_confirmations', 'audience_custom_fields',
        'audience_form_submissions', 'lead_opt_outs', 'review_opt_outs', 'suppression_list', 'site_enquiries',
    ], 'Your contacts\' email addresses, phone numbers and consent records'),
    ...group('never', 'Website visitor counts — the Website Assistant reports them; the hashed visitor ids are only for counting each visitor once a day', ['site_visit_days', 'site_visit_pages', 'site_visit_refs', 'site_visit_seen'], 'How many people visit your website'),
    // Holiday lets and B&B rooms (db/z-stays.sql). stay_types holds the door codes and Wi-Fi passwords
    // emailed to guests — never for a model. The Mentor sees stays as bookings (kind 'stay').
    ...group('never', 'Holiday lets and B&B rooms: rates, rooms, blocked dates, and the arrival details (door codes) sent to guests; the Website Assistant manages them', [
        'stay_types', 'stay_rates', 'stay_fees', 'stay_units', 'stay_blocks', 'booking_units',
    ], 'Your holiday let\'s door codes and arrival details'),
    ...group('never', 'Website listings (events and directory entries) — they hold the names and emails of visitors who sent entries in; the Website Assistant manages them', ['site_listings'], 'Your website\'s listings and who sent them in'),
    ...group('never', 'Message bodies and transcripts (size and privacy; the owning assistant reads them)', [
        'lead_messages', 'chat_attachments',
    ], 'The emails and messages your leads send'),
    ...group('never', 'People\'s personal details: who belongs to the workspace, logins, IP addresses', [
        'user_organisations', 'login_events', 'team_reads',
    ], 'Your team members\' email addresses and logins'),
    ...group('never', 'Billing and payment internals', [
        'invoices', 'payments', 'stripe_disputes', 'site_orders', 'site_order_lines', 'site_baskets', 'shop_settings', 'shop_waitlist', 'reward_redemptions', 'reward_audits', 'ai_credit_ledger', 'ai_credit_balance', 'trials', 'plan_moves',
    ], 'Card details and payments'),
    ...group('never', 'What Be More Swan records about the customer, and compliance records', [
        'dpa_acceptances', 'legal_holds', 'beta_endings', 'platform_reviews', 'risk_assessments', 'security_audits', 'agent_anomalies',
        'agent_anomaly_thresholds', 'feature_requests',
    ]),
    ...group('never', 'Platform machinery: queues, logs, runs, caches and internal state, with nothing to coach on', [
        'account_edges', 'account_memory', 'account_nodes', 'action_policies', 'active_scenarios', 'agent_run_events',
        'agent_run_summaries', 'calendar_busy', 'canva_import_jobs', 'content_provenance', 'discovery_jobs',
        'discovery_schedules', 'inspo_chunks', 'inspo_style_profiles', 'kb_chunks', 'media_generation_jobs',
        'pending_actions', 'post_render_jobs', 'rate_limit_states', 'scenario_jobs', 'site_audit_item_checks', 'site_audit_runs', 'site_imports',
        'storage_usage', 'swan_index_posts', 'swan_index_profiles', 'task_runs', 'vector_embeddings', 'webhook_deliveries',
        'webhook_events', 'widget_configs', 'site_domains', 'lead_send_jobs', 'lead_send_queue',
    ]),
    ...group('never', 'Assistant-owned detail the Mentor sees through counts and results instead', [
        'ad_variant_metrics', 'ad_variants', 'audience_forms', 'audience_import_jobs', 'bookable_resources', 'calendar_events',
        'campaign_assets', 'campaign_attributions', 'campaign_budgets', 'campaign_click_events', 'campaign_decisions',
        'campaign_experiments', 'campaign_links', 'campaign_spend_events', 'class_waitlist', 'content_assets', 'kb_articles',
        'newsletter_sequence_enrolments', 'newsletter_sequence_sends', 'newsletter_sequence_steps', 'outreach_sequences',
        'post_idea_suggestions', 'posted_assets', 'relationship_building_tasks', 'sequence_enrolments', 'sequence_steps',
        'strategy_proposals', 'visual_brief_options', 'design_templates',
    ]),
};

/**
 * What the customer is told the Mentor sees and never sees: the "What I can see" section of its Assistant
 * Settings (netlify/functions/mentor.ts) and the same list in its prompt, so chat and page say the same.
 * `sees` is only what it reads today (`always`); other workspaces and other assistants' chats are never
 * tables of this workspace, so they are added in words.
 */
export function mentorVisibility(): { sees: string[]; never: string[] } {
    const uniq = (access: MentorAccess) => [...new Set(Object.values(MENTOR_DATA_INVENTORY).filter((e) => e.access === access && e.shown).map((e) => e.shown!))];
    return {
        // On-request entries with a `shown` line are read today (Phase 3b customers), so they're listed too.
        sees: [...uniq('always'), ...uniq('on_request')],
        never: [...uniq('never'), 'Any other workspace, even one you also belong to', 'Your chats with your other assistants'],
    };
}

/** The same list for the Mentor's prompt, so "what can you see?" in chat matches the panel. */
export function mentorVisibilityPromptBlock(): string {
    const v = mentorVisibility();
    return `WHAT YOU CAN SEE — if asked, answer from this list only (the same list is in your Assistant Settings, under "What I can see"):
Sees: ${v.sees.join('; ')}.
Never sees: ${v.never.join('; ')}.`;
}
