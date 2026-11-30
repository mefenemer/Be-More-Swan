/**
 * db/seed-catalog.ts
 *
 * Upserts every master assistant role into the database.
 *
 * Safe to re-run, and INSERT-ONLY for master assistants: ON CONFLICT (role_key) DO NOTHING.
 * It seeds roles that don't exist yet; it never edits one that does.
 *
 * This used to DO UPDATE every field, which silently reverted admin work on each run — a role rename
 * or copy edit made in Admin → Master Data → Assistants was undone, and because isActive is the
 * soft-delete field (src/utils/delete-tiers.ts), a soft-deleted role came back to life. Those fields
 * are now admin-owned and the DB is their source of truth: change them in the admin UI, not here.
 * The values below therefore only matter for a role's FIRST insert (and for fresh environments).
 *
 * Run with:
 *   npx tsx db/seed-catalog.ts
 * (ts-node exits silently without running the script in this repo — use tsx.)
 */

import { config } from 'dotenv';
import * as path from 'path';
config({ path: path.resolve(process.cwd(), '.env') });

import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { masterAssistants, integrationProviders, integrationScenarios, featureRequests } from './schema';
import { seedConnection } from './seed-connection';
import { sql, eq } from 'drizzle-orm';

// ⚠️ NO `|| process.env.DATABASE_URL` FALLBACK. In this repo NETLIFY_DATABASE_URL is staging
// and bare DATABASE_URL is PRODUCTION, so that fallback's only effect was to silently seed
// prod whenever .env failed to load. Pass --url-var <NAME> to target another database.
const connectionString = seedConnection('db:seed-catalog');

const client = postgres(connectionString, { max: 1 });
const db = drizzle({ client });

// ── Catalog data ──────────────────────────────────────────────────────────────
const CATALOG = [

    // ── 1. Administration ────────────────────────────────────────────────────
    {
        roleKey: 'inbox_manager',
        name: 'Inbox Assistant',
        description: 'Drafts replies to standard emails, categorises incoming messages, and highlights urgent issues — eliminating email fatigue before your day begins.',
        category: 'Administration',
        iconKey: 'mail',
        iconColor: 'blue',
        // Retired (columnsFor('retired') in src/utils/assistant-go-live.ts): the Email Assistant (email_assistant) does this job
        // (Fix pipeline #60, owner 2026-11-15). The live row is retired in Admin ▸ Assistants (the one status path); this
        // seed inserts only missing rows, so it only decides what a FRESH database gets.
        comingSoon: false,
        isActive: false,
        lifecycleState: 'archived',
    },
    {
        roleKey: 'calendar_coordinator',
        name: 'Diary Assistant',
        description: 'Negotiates meeting times across different time zones and prepares daily schedule briefings so you never start the day lost.',
        category: 'Administration',
        iconKey: 'cog',
        iconColor: 'purple',
        comingSoon: true,
        isActive: true,
    },
    {
        roleKey: 'travel_logistics_booker',
        name: 'Travel Assistant',
        description: 'Sources flights, hotels, and creates itineraries based on your budget and preference guardrails — travel sorted without lifting a finger.',
        category: 'Administration',
        iconKey: 'globe',
        iconColor: 'teal',
        comingSoon: true,
        isActive: false,   // killed — booking liability (AI hallucinating a non-refundable flight) too high for v1
    },
    {
        roleKey: 'document_organizer',
        name: 'Document Filing Assistant',
        description: 'Automatically renames, tags, and files loose documents, PDFs, and assets into the correct cloud folders — your digital filing cabinet, always tidy.',
        category: 'Administration',
        iconKey: 'document',
        iconColor: 'orange',
        comingSoon: true,
        isActive: true,
    },

    // ── 2. Marketing & Sales ─────────────────────────────────────────────────
    {
        // The only assistant whose output is other assistants' work. It writes nothing itself —
        // it turns one objective into orders for the Social Media, Blog Writing and Lead
        // Generation assistants, and allocates a budget across them.
        //
        // Phase 1 is ORGANIC ONLY and the budget it allocates is CAPACITY (the plan's monthly
        // task allowance, usage_counters.task_count), not money. Paid ad channels are Phase 3 and
        // are blocked on platform approvals we do not control — see docs/campaign-orchestrator-plan.md
        // §1.1. The description below must not promise ad buying.
        roleKey: 'campaign_orchestrator',
        name: 'Campaign Assistant',
        description: 'Turns one business objective into a campaign — then briefs your other assistants, allocates their time across the work, and reallocates it when something is not landing. You approve the plan; it runs the campaign.',
        category: 'Marketing & Sales',
        iconKey: 'megaphone',
        iconColor: 'purple',
        // ⚠️ Go-live is an ADMIN action, not a code change. This seed is INSERT-ONLY
        // (onConflictDoNothing on role_key), so once the row exists, editing this line and
        // re-running the seed does absolutely nothing — the value below only ever applies to the
        // role's FIRST insert. Flip it in Admin → Master Data → Assistants instead.
        comingSoon: true,
        isActive: true,
    },
    {
        // docs/brand-designer-plan.md. Turns a brief into options from stock, AI and branded cards,
        // and the user approves one into the library. It owns no generation of its own.
        //
        // ⚠️ db/z-brand-designer.sql inserts this row on existing databases (and grants it AI
        // images) — this entry is for a FRESH database. Both are insert-only; go-live is the admin
        // flip in Master Data → Assistants, never an edit here.
        roleKey: 'brand_designer',
        name: 'Brand Designer',
        description: 'Turns a brief into on-brand pictures — stock photos, AI images and branded cards made from your colours, font and logo — and puts the options in front of you to approve. Nothing you approve needs Canva; anything you approve lands in your library for every assistant to use.',
        category: 'Marketing & Sales',
        iconKey: 'lightning',
        iconColor: 'pink',
        comingSoon: true,
        isActive: true,
    },
    {
        // docs/video-producer-plan.md. Brief → storyboard → a finished short vertical video (a post).
        // ⚠️ db/z-video-producer-role.sql inserts this row on existing databases, HIDDEN — this entry
        // is for a FRESH database. Go-live is the admin status change, never an edit here.
        roleKey: 'video_producer',
        name: 'Video Producer',
        description: 'Makes short videos from what you want to say, or from your own footage — it writes the script from your business details, picks the footage and pictures, adds a voiceover (an AI voice or your own) and captions, and cuts out pauses and ums. You check the storyboard before anything is made. The finished video is saved to My Content, to download or hand to your Social Media Assistant to post on YouTube and your other channels.',
        category: 'Marketing & Sales',
        iconKey: 'megaphone',
        iconColor: 'orange',
        comingSoon: false,
        isActive: false,
    },
    {
        // docs/website-assistant-plan.md. Builds and keeps up to date the business's website from a
        // conversation. ⚠️ db/z-website-assistant.sql inserts this row on existing databases, HIDDEN —
        // this entry is for a FRESH database. Go-live is the admin status change, never an edit here.
        roleKey: 'website_assistant',
        name: 'Website Assistant',
        description: 'Builds your website from a conversation — pages, wording, pictures and layout — shows you a live preview, and makes the changes you ask for. No drag-and-drop, no templates to wrestle with: you describe it, approve it, and it keeps it up to date.',
        category: 'Marketing & Sales',
        iconKey: 'globe',
        iconColor: 'purple',
        comingSoon: false,
        isActive: false,
    },
    {
        // docs/mystery-shopper-plan.md. Reads the business's website as a buyer would, scores it in
        // code, suggests rewrites and re-checks weekly. ⚠️ db/z-mystery-shopper-role.sql inserts this
        // row on existing databases, HIDDEN — this entry is for a FRESH database. Go-live is the admin
        // status change on Admin ▸ Configuration ▸ Assistants, never an edit here.
        roleKey: 'mystery_shopper',
        name: 'Mystery Shopper',
        description: 'Reads your website the way a real buyer would — a sceptical first-time visitor, a buyer comparing you with your competitors, and an AI assistant deciding whether it could recommend you — then scores it, writes the replacement wording, and checks again every week to prove each fix landed.',
        category: 'Marketing & Sales',
        iconKey: 'globe',
        iconColor: 'pink',
        comingSoon: false,
        isActive: false,
    },
    {
        // db/z-business-mentor.sql inserts this row on existing databases, HIDDEN — this entry is for
        // a FRESH database. Included on every plan; never takes a seat (assistant-capacity.ts
        // WORKSPACE_ROLE_KEYS). Plan: docs/business-mentor-plan.md.
        roleKey: 'business_mentor',
        name: 'Business Mentor',
        description: 'Your guide to Be More Swan and a business coach who knows your workspace. It reads your business details and how your assistants are doing, points out what to fix first, and suggests changes you approve with one click. Included on every plan, and it never takes one of your assistant slots.',
        category: 'Operations',
        iconKey: 'chart',
        iconColor: 'pink',
        comingSoon: false,
        isActive: false,
    },
    {
        roleKey: 'social_media_manager',
        name: 'Social Media Assistant',
        description: 'Plans, writes, and schedules branded content across all your social channels — consistent pipeline generation without the daily grind.',
        category: 'Marketing & Sales',
        iconKey: 'megaphone',
        iconColor: 'pink',
        comingSoon: false,   // ← Currently Live
        isActive: true,
    },
    {
        roleKey: 'lead_qualifier',
        name: 'Lead Generation Assistant',
        description: 'Researches inbound leads, scores them based on your company criteria, and drafts personalised outreach emails — so your sales team only calls the right people.',
        category: 'Marketing & Sales',
        iconKey: 'chart',
        iconColor: 'blue',
        comingSoon: false,   // ← Currently Live
        isActive: true,
    },
    {
        roleKey: 'seo_content_strategist',
        name: 'SEO Assistant',
        description: 'Takes a rough topic, researches keywords, and drafts fully formatted, SEO-optimised blog posts — brand consistency at scale.',
        category: 'Marketing & Sales',
        iconKey: 'document',
        iconColor: 'green',
        comingSoon: true,
        isActive: true,
    },
    {
        roleKey: 'blog_writer',
        name: 'Blog Writing Assistant',
        description: 'Researches, drafts, and schedules long-form blog posts in your brand voice — then publishes them to your site via the native widget on a cadence you set. Review and approve; it handles the rest.',
        category: 'Marketing & Sales',
        iconKey: 'document',
        iconColor: 'pink',
        comingSoon: false,   // ← Live: powers the Blog Studio (Content Engine)
        isActive: true,
    },
    {
        roleKey: 'crm_enricher',
        name: 'CRM Data Assistant',
        description: 'Scours the web to fill in missing contact details — LinkedIn profiles, company size, funding stage — for every new lead in your database.',
        category: 'Marketing & Sales',
        iconKey: 'cog',
        iconColor: 'purple',
        comingSoon: true,    // ← gated for launch: enrichment currently fabricates (no live web/CRM data connection).
        isActive: true,      //   Un-hireable teaser (Vote, not Hire) until the CRM integration is wired. Flip back to false then.
    },
    {
        roleKey: 'newsletter_editor',
        name: 'Email Marketing Assistant',
        description: 'Writes your regular emails and short email campaigns — from a welcome series for new subscribers to renewal reminders and win-backs — in your brand voice, personalised for each subscriber. A sign-up form for your website, or a shareable sign-up page if you don\'t have one, grows your list. You review and approve every email before it sends.',
        category: 'Marketing & Sales',
        iconKey: 'mail',
        iconColor: 'teal',
        // ⚠️ This file is INSERT-ONLY (onConflictDoNothing on role_key), so flipping this flag does
        // NOTHING to a database where the row already exists. db/newsletter-role-live.sql carries
        // the UPDATE. Both are needed: this one for a fresh database, that one for the live ones.
        comingSoon: false,   // ← Live: powers the Email Studio + the shared Audience
        isActive: true,
    },
    {
        roleKey: 'rfp_proposal_responder',
        name: 'Proposal Writing Assistant',
        description: 'Uses RAG to search your past successful proposals and auto-drafts responses to new RFPs and security questionnaires — turns weeks of enterprise paperwork into a same-day turnaround.',
        category: 'Marketing & Sales',
        iconKey: 'document',
        iconColor: 'purple',
        comingSoon: true,
        isActive: true,
    },
    {
        roleKey: 'competitor_intel_analyst',
        name: 'Competitor Research Assistant',
        description: 'Scrapes competitor websites, pricing pages, and G2 reviews every week and compiles updated battle cards for your sales team — know exactly how you stack up, always.',
        category: 'Marketing & Sales',
        iconKey: 'globe',
        iconColor: 'pink',
        comingSoon: true,
        isActive: true,
    },

    // ── 3. Operations ────────────────────────────────────────────────────────
    {
        roleKey: 'vendor_communications_rep',
        name: 'Vendor Liaison Assistant',
        description: 'Chases suppliers for updates, requests quotes, and compares pricing tables — the engine room kept running without your involvement.',
        category: 'Operations',
        iconKey: 'globe',
        iconColor: 'orange',
        comingSoon: true,
        isActive: false,   // delayed — deep Shopify/ERP integration needed before this can automate reorders confidently
    },
    {
        roleKey: 'inventory_tracker',
        name: 'Stock Control Assistant',
        description: 'Monitors stock levels across platforms and drafts reorder requests when supplies dip below a threshold — stockouts become a thing of the past.',
        category: 'Operations',
        iconKey: 'chart',
        iconColor: 'blue',
        comingSoon: true,
        isActive: false,   // delayed — parked until there's a dedicated e-commerce user base demanding it
    },
    {
        roleKey: 'sop_writer',
        name: 'SOP Drafting Assistant',
        description: 'Takes messy voice notes or screen recordings and turns them into formatted, step-by-step training manuals — your processes documented while you work.',
        category: 'Operations',
        iconKey: 'document',
        iconColor: 'green',
        comingSoon: true,
        isActive: true,
    },

    // ── 4. Customer Success & Support ────────────────────────────────────────
    {
        roleKey: 'tier1_support_agent',
        name: 'First-Line Support Assistant',
        description: 'Drafts replies to the customer questions you paste or forward, answering from your Knowledge Base, and hands the tricky ones (angry customers, refund demands, requests for a manager) to your team with a summary.',
        category: 'Customer Success & Support',
        iconKey: 'smile',
        iconColor: 'teal',
        comingSoon: false,   // ← Currently Live (Tier 1, Batch 2)
        isActive: true,
    },
    {
        roleKey: 'client_onboarding_guide',
        name: 'Client Onboarding Assistant',
        description: 'Sends welcome packets, chases missing onboarding forms, and schedules kick-off calls — every client starts their journey feeling looked after.',
        category: 'Customer Success & Support',
        iconKey: 'lightning',
        iconColor: 'blue',
        comingSoon: true,
        isActive: true,
    },
    {
        roleKey: 'review_reputation_manager',
        name: 'Reputation Management Assistant',
        description: 'Monitors Trustpilot, Google, and more — drafts polite responses to negative reviews and thanks positive reviewers — your reputation protected 24/7.',
        category: 'Customer Success & Support',
        iconKey: 'megaphone',
        iconColor: 'pink',
        comingSoon: true,
        isActive: true,
    },

    // ── 5. Project Management ────────────────────────────────────────────────
    {
        roleKey: 'standup_summarizer',
        name: 'Stand-up Support Assistant',
        description: 'Chases team members for their daily updates and compiles them into one clean Slack or Teams message — no more status meetings.',
        category: 'Project Management',
        iconKey: 'lightning',
        iconColor: 'purple',
        comingSoon: true,
        isActive: false,   // killed — Slack/Teams native workflow builders and Geekbot already own this cheaply
    },
    {
        roleKey: 'meeting_note_taker',
        name: 'Note Taker',
        description: 'Turns the meeting transcripts and notes you paste in into clear minutes: a summary, the decisions made, and every action item with its owner, ready to send to Slack, Notion or Jira.',
        category: 'Project Management',
        iconKey: 'document',
        iconColor: 'blue',
        comingSoon: false,   // ← Currently Live (Tier 1, Batch 3)
        isActive: true,
    },
    {
        // docs/email-assistant-plan.md — Phase 1 built 2026-11-12 (Outlook, read-only), behind the
        // email_assistant flag. Same row as db/z-mailboxes.sql: HIDDEN until launch (a Coming-soon card is public).
        roleKey: 'email_assistant',
        name: 'Email Assistant',
        description: 'Looks after your mailbox: sorts every new email into a category, says what needs you today, and sums each one up in a line. Works with Outlook; Gmail is coming soon. Nothing is sent or deleted unless you approve it.',
        category: 'Administration',
        iconKey: 'document',
        iconColor: 'blue',
        comingSoon: false,
        isActive: false,
    },
    {
        // docs/online-shop-review-plan.md §10 — the Shopkeeper shell (Shop tab + chat). Same row as
        // db/z-shopkeeper.sql: HIDDEN until launch (a Coming-soon card is public).
        roleKey: 'shopkeeper',
        name: 'Shopkeeper Assistant',
        description: 'Runs your online shop with you: connects your own Stripe account so buyers pay you directly (Be More Swan takes no fee on your sales), asks for the Delivery & returns details UK law says buyers must see, and keeps your orders in one place. Buyers buy through Buy buttons on a website made with the Website Assistant.',
        category: 'Marketing & Sales',
        iconKey: 'chart',
        iconColor: 'green',
        comingSoon: false,
        isActive: false,
    },
    {
        roleKey: 'status_report_generator',
        name: 'Project Reporting Assistant',
        description: 'Pulls data from Jira, Asana, or Monday.com to create weekly executive summaries on project health — leadership always in the loop.',
        category: 'Project Management',
        iconKey: 'chart',
        iconColor: 'green',
        comingSoon: true,
        isActive: true,
    },

    // ── 6. Finance & Bookkeeping ─────────────────────────────────────────────
    {
        roleKey: 'accounts_receivable_clerk',
        name: 'Accounts Receivable Clerk',
        description: 'Works through the overdue invoices you paste or upload and drafts a chasing email for each one, friendly at first and firmer as the debt ages, while leaving small balances alone.',
        category: 'Finance & Bookkeeping',
        iconKey: 'chart',
        iconColor: 'orange',
        comingSoon: false,   // ← Currently Live
        isActive: true,
    },
    {
        roleKey: 'expense_categorizer',
        name: 'Expenses Assistant',
        description: 'Reads scanned receipts, extracts the vendor and amount, and matches them to the correct tax category — bookkeeping done before your accountant asks.',
        category: 'Finance & Bookkeeping',
        iconKey: 'document',
        iconColor: 'teal',
        comingSoon: true,
        isActive: false,   // delayed — Xero/QuickBooks already bundle strong native OCR categorization
    },
    {
        roleKey: 'sql_data_analyst',
        name: 'Data Analysis Assistant',
        description: 'Connects securely to Stripe or your database so you can ask plain-English questions like "What was our net revenue retention last month?" and get instant answers and charts.',
        category: 'Finance & Bookkeeping',
        iconKey: 'chart',
        iconColor: 'teal',
        comingSoon: true,
        isActive: true,
    },
];

// ── Integration Scenario Library ────────────────────────────────────────────────
// Providers users can connect + the browsable recipe library. See
// docs/integration-scenario-library-plan.md. providerKey mirrors the IntegrationProvider
// union in src/utils/workspace-integrations.ts (+ 'custom_webhook' for the Tier-2 recipe).
const PROVIDERS = [
    { providerKey: 'hubspot', displayName: 'HubSpot', category: 'crm', authType: 'oauth2', logoKey: 'hubspot' },
    { providerKey: 'salesforce', displayName: 'Salesforce', category: 'crm', authType: 'oauth2', logoKey: 'salesforce' },
    { providerKey: 'custom_webhook', displayName: 'Custom Webhook (Zapier / Make)', category: 'generic', authType: 'webhook_url', logoKey: 'webhook' },
    { providerKey: 'slack', displayName: 'Slack', category: 'comms', authType: 'oauth2', logoKey: 'slack' },
    { providerKey: 'notion', displayName: 'Notion', category: 'productivity', authType: 'oauth2', logoKey: 'notion' },
    { providerKey: 'pipedrive', displayName: 'Pipedrive', category: 'crm', authType: 'oauth2', logoKey: 'pipedrive' },
    { providerKey: 'zoho', displayName: 'Zoho CRM', category: 'crm', authType: 'oauth2', logoKey: 'zoho' },
    // Connection-optional: sends from a connected Gmail if present, else from the Be More Swan
    // outbound domain — so its recipes activate with no setup (see integration-scenarios.ts).
    { providerKey: 'email', displayName: 'Email Follow-Up', category: 'comms', authType: 'builtin', logoKey: 'email' },
    // Project management — meeting action items → tickets.
    { providerKey: 'jira', displayName: 'Jira', category: 'pm', authType: 'oauth2', logoKey: 'jira' },
    { providerKey: 'asana', displayName: 'Asana', category: 'pm', authType: 'oauth2', logoKey: 'asana' },
];

// Field maps the FieldMapper renders. bmsField = the canonical BMS lead field the engine
// exposes in the trigger subject; label = UI copy; defaultTarget = suggested external key.
const LEAD_HANDOFF_FIELDS = [
    { bmsField: 'company', label: 'Company name', required: true, defaultTarget: 'company' },
    { bmsField: 'contactName', label: 'Contact name', required: false, defaultTarget: 'firstname' },
    { bmsField: 'contactEmail', label: 'Contact email', required: false, defaultTarget: 'email' },
    { bmsField: 'aiSummary', label: 'AI interaction summary', required: false, defaultTarget: 'ai_summary' },
    { bmsField: 'attribution', label: 'Attribution / source', required: false, defaultTarget: 'lead_source' },
    { bmsField: 'score', label: 'Lead score', required: false, defaultTarget: 'lead_score' },
];

// Meeting handoff (MEETING_BOOKED) → CRM contact/company property update.
const MEETING_CRM_FIELDS = [
    { bmsField: 'company', label: 'Company name', required: true, defaultTarget: 'company' },
    { bmsField: 'contactEmail', label: 'Contact email', required: false, defaultTarget: 'email' },
    { bmsField: 'meetingTime', label: 'Meeting time', required: false, defaultTarget: 'last_meeting_booked' },
    { bmsField: 'meetingSummary', label: 'Meeting summary', required: false, defaultTarget: 'notes_last_meeting' },
    { bmsField: 'meetingLink', label: 'Meeting link', required: false, defaultTarget: 'meeting_link' },
];

// Meeting handoff → Slack / Notion summary post. The summary payload reads these canonical
// meeting fields directly; the map is informational (which fields to include).
const MEETING_SUMMARY_FIELDS = [
    { bmsField: 'meetingSummary', label: 'Meeting summary', required: true, defaultTarget: 'summary' },
    { bmsField: 'meetingTime', label: 'Meeting time', required: false, defaultTarget: 'time' },
    { bmsField: 'tasks', label: 'Action items', required: false, defaultTarget: 'tasks' },
];


// Meeting handoff → PM tickets (Jira/Asana). The create_tasks handler reads the approved
// action_items ledger; these two config values are stored in the recipe's field map and tell it
// which project (+ Jira issue type) to file into.
const MEETING_TASKS_FIELDS = [
    { bmsField: 'projectKey', label: 'Jira project key', required: true, defaultTarget: '' },
    { bmsField: 'issueType', label: 'Issue type', required: false, defaultTarget: 'Task' },
];
const MEETING_ASANA_FIELDS = [
    { bmsField: 'asanaProjectGid', label: 'Asana project ID', required: true, defaultTarget: '' },
];

// tier 1 native | 2 universal webhook | 3 roadmap (greyed + upvotable).
const SCENARIOS = [
    // ── Tier 1: HubSpot (2-way) ──
    // HubSpot + Salesforce recipes: 'coming_soon' since 2026-10-20 (owner's call — not offered yet, though
    // the handlers are built). integration-scenarios.ts refuses to enable a non-available recipe; existing
    // activations keep firing. db/z-crm-recipes-coming-soon.sql applies it to existing databases.
    {
        scenarioKey: 'hubspot_handoff_push', providerKey: 'hubspot', tier: 1,
        direction: 'outbound', scenarioType: 'handoff_push',
        title: 'Push Qualified Lead to HubSpot',
        description: 'When a lead is qualified or books a meeting, create/update the HubSpot contact with the AI summary and attribution.',
        triggerConfig: { on: 'lead.status_changed', when: ['QUALIFIED'] },
        actionType: 'hubspot_update_record', fieldSchema: LEAD_HANDOFF_FIELDS, status: 'coming_soon', sortOrder: 10,
    },
    {
        scenarioKey: 'hubspot_feedback_loop', providerKey: 'hubspot', tier: 1,
        direction: 'inbound', scenarioType: 'feedback_loop',
        title: 'Sync Closed-Won/Lost from HubSpot',
        description: 'When a HubSpot deal reaches Closed Won or Closed Lost, record the outcome on the matching BMS lead to train discovery.',
        triggerConfig: { on: 'crm.deal_stage_changed', stagePath: 'properties.dealstage', identifierPath: 'properties.email', stageMap: { closedwon: 'CLOSED_WON', closedlost: 'CLOSED_LOST' } },
        actionType: null, fieldSchema: [], status: 'coming_soon', sortOrder: 11,
    },
    {
        scenarioKey: 'hubspot_suppression_sync', providerKey: 'hubspot', tier: 1,
        direction: 'inbound', scenarioType: 'suppression_sync',
        title: 'Suppress Existing HubSpot Customers',
        description: 'Daily, pull your existing-customer domains from HubSpot so the discovery AI never prospects a current client.',
        triggerConfig: { on: 'schedule.daily' },
        actionType: null, fieldSchema: [], status: 'coming_soon', sortOrder: 12,
    },
    // ── Tier 1: Salesforce ──
    {
        scenarioKey: 'salesforce_handoff_push', providerKey: 'salesforce', tier: 1,
        direction: 'outbound', scenarioType: 'handoff_push',
        title: 'Push Qualified Lead to Salesforce',
        description: 'Create/update the Salesforce Contact or Account with the enriched lead fields on qualification.',
        triggerConfig: { on: 'lead.status_changed', when: ['QUALIFIED'] },
        actionType: 'salesforce_update_record', fieldSchema: LEAD_HANDOFF_FIELDS, status: 'coming_soon', sortOrder: 20,
    },
    // ── Tier 2: Universal webhook ──
    {
        scenarioKey: 'universal_webhook_handoff', providerKey: 'custom_webhook', tier: 2,
        direction: 'outbound', scenarioType: 'handoff_push',
        title: 'Send Qualified Lead to a Webhook',
        description: 'POST the qualified-lead payload to any URL (Zapier / Make / your own endpoint) for unsupported tools.',
        triggerConfig: { on: 'lead.status_changed', when: ['QUALIFIED'] },
        actionType: null, fieldSchema: LEAD_HANDOFF_FIELDS, status: 'available', sortOrder: 30,
    },
    // ── Meeting handoff (MEETING_BOOKED) — distinct scenario type + field schema ──
    {
        scenarioKey: 'hubspot_meeting_handoff', providerKey: 'hubspot', tier: 1,
        direction: 'outbound', scenarioType: 'meeting_handoff',
        title: 'Log Booked Meeting to HubSpot',
        description: 'When a meeting is booked, stamp the meeting time and summary onto the HubSpot contact.',
        triggerConfig: { on: 'lead.status_changed', when: ['MEETING_BOOKED'] },
        actionType: 'hubspot_update_record', fieldSchema: MEETING_CRM_FIELDS, status: 'coming_soon', sortOrder: 40,
    },
    {
        scenarioKey: 'slack_meeting_summary', providerKey: 'slack', tier: 1,
        direction: 'outbound', scenarioType: 'meeting_handoff',
        title: 'Post Booked Meeting to Slack',
        description: 'When a meeting is booked, post the summary and action items to your Slack channel.',
        triggerConfig: { on: 'lead.status_changed', when: ['MEETING_BOOKED'] },
        actionType: 'slack_post_summary', fieldSchema: MEETING_SUMMARY_FIELDS, status: 'available', sortOrder: 41,
    },
    {
        scenarioKey: 'universal_webhook_meeting', providerKey: 'custom_webhook', tier: 2,
        direction: 'outbound', scenarioType: 'meeting_handoff',
        title: 'Send Approved Meetings to a Webhook',
        description: 'When you approve a meeting, POST it to any URL as one meeting.approved event — title, summary, decisions, risks, action items and attendees (Zapier / Make / your own endpoint).',
        triggerConfig: { on: 'lead.status_changed', when: ['MEETING_BOOKED'] },
        // No field map: the runner sends a fixed meeting event (scenario-engine buildMeetingWebhookPayload).
        actionType: null, fieldSchema: [], status: 'available', sortOrder: 42,
    },
    {
        scenarioKey: 'email_meeting_followup', providerKey: 'email', tier: 1,
        direction: 'outbound', scenarioType: 'meeting_handoff',
        title: 'Email a Follow-Up to Attendees',
        description: 'When you approve a meeting, email the reviewed summary and action items to every attendee — from your own connected Gmail or Outlook, never from anyone else’s address.',
        triggerConfig: { on: 'lead.status_changed', when: ['MEETING_BOOKED'] },
        actionType: 'email_meeting_followup', fieldSchema: [], status: 'available', sortOrder: 43,
    },
    {
        scenarioKey: 'jira_create_tasks', providerKey: 'jira', tier: 1,
        direction: 'outbound', scenarioType: 'meeting_handoff',
        title: 'Create Jira Tickets from Action Items',
        description: 'When you approve a meeting, create one Jira ticket per action item in your chosen project, with the owner and due date captured from the notes.',
        triggerConfig: { on: 'lead.status_changed', when: ['MEETING_BOOKED'] },
        actionType: 'jira_create_tasks', fieldSchema: MEETING_TASKS_FIELDS, status: 'available', sortOrder: 44,
    },
    {
        scenarioKey: 'asana_create_tasks', providerKey: 'asana', tier: 1,
        direction: 'outbound', scenarioType: 'meeting_handoff',
        title: 'Create Asana Tasks from Action Items',
        description: 'When you approve a meeting, create one Asana task per action item in your chosen project, with the owner and due date captured from the notes.',
        triggerConfig: { on: 'lead.status_changed', when: ['MEETING_BOOKED'] },
        actionType: 'asana_create_tasks', fieldSchema: MEETING_ASANA_FIELDS, status: 'available', sortOrder: 45,
    },
    {
        // Zero-config (fieldSchema: []) like email_meeting_followup — the handler files the page
        // under the most-recently-edited page you've shared with the Be More Swan connection, so
        // there's no target to configure. handleNotionCreatePage builds summary + to_do blocks.
        scenarioKey: 'notion_create_page', providerKey: 'notion', tier: 1,
        direction: 'outbound', scenarioType: 'meeting_handoff',
        title: 'Create a Notion Page from Meeting Notes',
        description: 'When you approve a meeting, create a Notion page with the summary and each action item as a to-do — filed under a page you\'ve shared with Be More Swan.',
        triggerConfig: { on: 'lead.status_changed', when: ['MEETING_BOOKED'] },
        actionType: 'notion_create_page', fieldSchema: [], status: 'available', sortOrder: 46,
    },
    // ── Tier 3: Roadmap (greyed, upvotable) ──
    {
        scenarioKey: 'pipedrive_handoff_push', providerKey: 'pipedrive', tier: 3,
        direction: 'two_way', scenarioType: 'handoff_push',
        title: 'Pipedrive 2-Way Sync', description: 'Push qualified leads to Pipedrive and sync deal outcomes back.',
        triggerConfig: {}, actionType: null, fieldSchema: [], status: 'coming_soon', sortOrder: 90,
        roadmapTitle: 'Pipedrive integration',
    },
    {
        scenarioKey: 'zoho_handoff_push', providerKey: 'zoho', tier: 3,
        direction: 'two_way', scenarioType: 'handoff_push',
        title: 'Zoho CRM 2-Way Sync', description: 'Push qualified leads to Zoho CRM and sync deal outcomes back.',
        triggerConfig: {}, actionType: null, fieldSchema: [], status: 'coming_soon', sortOrder: 91,
        roadmapTitle: 'Zoho CRM integration',
    },
];

/** Find-or-create a roadmap feature_request for a Tier-3 scenario so its "Upvote" button
 *  writes into the existing voting system. Idempotent on title. */
async function findOrCreateRoadmapFeature(title: string): Promise<number> {
    const [existing] = await db.select({ id: featureRequests.id }).from(featureRequests).where(eq(featureRequests.title, title)).limit(1);
    if (existing) return existing.id;
    const [created] = await db.insert(featureRequests).values({
        title, description: `Integration Scenario Library roadmap item: ${title}.`,
        category: 'app_core', status: 'planned', source: 'manual',
    }).returning({ id: featureRequests.id });
    return created.id;
}

async function seedIntegrationLibrary() {
    console.log(`\n🔌 Seeding ${PROVIDERS.length} integration providers…`);
    for (const p of PROVIDERS) {
        await db.insert(integrationProviders).values(p).onConflictDoUpdate({
            target: integrationProviders.providerKey,
            set: { displayName: sql`excluded.display_name`, category: sql`excluded.category`, authType: sql`excluded.auth_type`, logoKey: sql`excluded.logo_key` },
        });
    }

    console.log(`🔌 Seeding ${SCENARIOS.length} integration scenarios…`);
    for (const s of SCENARIOS) {
        const { roadmapTitle, ...scenario } = s as typeof s & { roadmapTitle?: string };
        const roadmapFeatureId = roadmapTitle ? await findOrCreateRoadmapFeature(roadmapTitle) : null;
        await db.insert(integrationScenarios).values({ ...scenario, roadmapFeatureId }).onConflictDoUpdate({
            target: integrationScenarios.scenarioKey,
            set: {
                providerKey: sql`excluded.provider_key`, tier: sql`excluded.tier`, direction: sql`excluded.direction`,
                scenarioType: sql`excluded.scenario_type`, title: sql`excluded.title`, description: sql`excluded.description`,
                triggerConfig: sql`excluded.trigger_config`, actionType: sql`excluded.action_type`,
                fieldSchema: sql`excluded.field_schema`, roadmapFeatureId: sql`excluded.roadmap_feature_id`,
                status: sql`excluded.status`, sortOrder: sql`excluded.sort_order`,
            },
        });
        console.log(`  ✓ ${scenario.title}`);
    }
}

// ── Upsert ────────────────────────────────────────────────────────────────────
async function seedCatalog() {
    console.log(`\n🌱 Seeding ${CATALOG.length} master assistant roles…\n`);

    for (const role of CATALOG) {
        await db
            .insert(masterAssistants)
            .values(role)
            // Insert-only: an existing role is left exactly as the admin left it. Every field this
            // seed sets is admin-editable (name/description/icons/category via Master Data →
            // Assistants, comingSoon via the Assistant Catalog, and isActive IS the soft-delete
            // field — see src/utils/delete-tiers.ts), so a DO UPDATE reverted renames and copy edits
            // and resurrected soft-deleted roles on every run.
            .onConflictDoNothing({ target: masterAssistants.roleKey });
        console.log(`  ✓ ${role.name}`);
    }

    // Free trial removed (product decision): no 'trial' master plan is seeded. New users must
    // pick and pay for one of the paid tiers (buster / saver / employee). The paywall is a hard
    // block — see hire-assistant.ts / chat-orchestrator.ts / check-capacity.ts (noPlan).

    await seedIntegrationLibrary();

    console.log('\n✅ Catalog seeded successfully.\n');
    await client.end();
}

seedCatalog().catch(e => {
    console.error('❌ Seed failed:', e);
    client.end();
    process.exit(1);
});
