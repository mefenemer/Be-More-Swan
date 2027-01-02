import {
  pgTable,
  serial,
  text,
  timestamp,
  integer,
  smallint,
  bigint,
  boolean,
  // `real`, not `numeric`: numeric comes back from postgres-js as a STRING, and every reader of a
  // duration wants to compare it against a limit. A seconds value is a number.
  real,
  numeric,
  decimal,
  jsonb,
  unique,
  uniqueIndex,
  primaryKey,
  varchar,
  index,
  check,
  uuid,
  date,
  vector,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// Organisations table — companies or groups users belong to
export const organisations = pgTable('organisations', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  // US-AUD-5.3.1 SC1: opt-in agency attribution badge on exported deliverables
  agencyAttributionEnabled: boolean('agency_attribution_enabled').notNull().default(false),
  // US-LEGAL-1.6: explicit opt-in required before any inputs/outputs are used for model improvement.
  // Enterprise (Tier 4) accounts are locked to false and cannot opt in.
  dataTrainingOptIn: boolean('data_training_opt_in').notNull().default(false),
  // US-LEGAL-3.1: EU AI Act Art.50 — outbound AI content footer
  aiDisclosureFooterEnabled: boolean('ai_disclosure_footer_enabled').notNull().default(false),
  aiDisclosureFooterText: text('ai_disclosure_footer_text'),
  // db/z-ai-video-label.sql — add "Made with AI" to the caption of posts with realistic AI video when
  // they publish (src/utils/ai-disclosure.ts; owner 2026-11-11). On by default; the workspace can turn it off.
  aiVideoLabelEnabled: boolean('ai_video_label_enabled').notNull().default(true),
  // US3 AC3.3: opt-in "Photo by … on Pexels" attribution line appended to drafts sourced from Pexels.
  pexelsAttributionEnabled: boolean('pexels_attribution_enabled').notNull().default(false),
  // Epic 3 US8: AI approvals email digest cadence — 'off' | 'daily' | 'weekly'. db/ai-digest.sql.
  aiDigestFrequency: text('ai_digest_frequency').notNull().default('off'),
  // Referral Program Expansion: extra assistant slots unlocked by redeeming referral tokens.
  // Stacks ON TOP of the Stripe tier's assistantLimit, so plan syncing is never touched (AC2.2/AC4.2).
  bonusAssistants: integer('bonus_assistants').notNull().default(0),
  // Business profile — assistant-facing context captured on the Business Information page.
  // (Legal/tax/registered-address details live in `billingInformation`, not here.)
  industry: text('industry'),
  businessDescription: text('business_description'),
  // The sender's physical postal address, rendered in the compliance footer of every cold outreach
  // email (CAN-SPAM and CASL both require one). Per-ORG and separate from billingInformation on
  // purpose: that is per-USER and typically the card-holder's home address, which must never be
  // published to prospects. Requires db/lead-outreach-unsubscribe.sql. See
  // src/config/outreach-footer.ts.
  outreachPostalAddress: text('outreach_postal_address'),
  // Business-domain org grouping (#2). business_domain = the org owner's non-public email
  // host (null for public providers). allow_domain_join = owner opt-in: new signups with a
  // matching domain join this org instead of creating their own. domain_verified is reserved
  // for future DNS/email domain-ownership verification (owner opt-in is the gate for now).
  businessDomain: text('business_domain'),
  domainVerified: boolean('domain_verified').notNull().default(false),
  allowDomainJoin: boolean('allow_domain_join').notNull().default(false),
  websiteUrl: text('website_url'),
  // Visual brand identity — colours, wordmark, logo — used to render branded text cards
  // (src/lib/brand-card.ts). Prose brand context lives in businessDescription/targetAudience and
  // the assistant's onboardingContext; this is the half a renderer needs. Shape + defaults in
  // src/utils/brand-kit.ts, never read raw. db/brand-kit.sql.
  brandKit: jsonb('brand_kit'),
  // Picture guidelines — photo style, include / never show, extra colours (src/utils/brand-guidelines.ts,
  // db/z-brand-guidelines.sql). NOT inside brand_kit: website extraction replaces that wholesale.
  brandGuidelines: jsonb('brand_guidelines'),
  socialLinks: text('social_links'),
  // Per-platform social handles/URLs captured on Business Information, keyed by
  // lowercase platform slug ({ instagram, facebook, linkedin, x, tiktok, ... }).
  // Single source of truth for handles; gates which Connections can be enabled.
  socialHandles: jsonb('social_handles').$type<Record<string, string>>(),
  targetAudience: text('target_audience'),
  // Gamification & Engagement:
  onboardingCompleted: boolean('onboarding_completed').notNull().default(false), // AC1.1.3 — 3-step widget done
  // Onboarding Wizard Step 5 (Compliance) — stamped when the AI-usage / data-processing
  // agreement is accepted (US6 AC2). NULL = not yet accepted. See get-wizard-state.ts.
  complianceAcceptedAt: timestamp('compliance_accepted_at'),
  betaAccess: boolean('beta_access').notNull().default(false),                    // AC3.1.2 — 50h-saved milestone
  bonusReferralTokens: integer('bonus_referral_tokens').notNull().default(0),     // AC3.1.3 — milestone token drops into the vault
  // Abuse Prevention US3: Stripe card fingerprint (hash of the physical card) for this workspace's
  // payment method, + the flag raised when the same fingerprint is seen on ≥2 workspaces.
  cardFingerprint: text('card_fingerprint'),
  billingReviewRequired: boolean('billing_review_required').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

// Core users table — the central entity all other tables reference
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  firstName: text('first_name'),
  lastName: text('last_name'),
  // DEPRECATED (US-DB-1.3.1): use userOrganisations junction table for all new queries.
  // Retained for zero-downtime migration; scheduled for removal in following sprint.
  organisationId: integer('organisation_id').references(() => organisations.id),
  email: text('email').notNull().unique(),

  // Authentication & Verification State
  status: text('status').notNull().default('pending_verification'),
  verificationToken: text('verification_token'),
  tokenExpiresAt: timestamp('token_expires_at'),
  // Rate-limit fence: set to NOW() each time a magic link is sent.
  // Concurrent requests check this with a DB-level conditional update to prevent race conditions.
  lastMagicLinkSentAt: timestamp('last_magic_link_sent_at'),

  // Platform role — 'user' (default) | 'admin' | 'super_admin'
  role: text('role').notNull().default('user'),

  // US-GAP-8.2: Referral programme — unique share code
  referralCode: text('referral_code').unique(),

  // US-GAP-2.1.1: Account deletion cooling-off period (24h)
  pendingDeletion: boolean('pending_deletion').default(false),
  pendingDeletionAt: timestamp('pending_deletion_at'),          // when deletion was requested
  deletionToken: text('deletion_token'),                         // hashed cancellation token

  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

// Junction table linking users to organisations with a role
export const userOrganisations = pgTable("user_organisations", {
  id: serial().primaryKey(),
  userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("member"),
  // Which assistants this person can use. NULL = all of them (owners and admins always). A list =
  // only those ai_assistants ids. src/utils/assistant-access.ts; db/z-member-assistant-access.sql.
  assistantIds: integer("assistant_ids").array(),
  joinedAt: timestamp("joined_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.3.1: unique membership — prevents duplicate invite rows
  unique("user_organisations_user_org_unique").on(t.userId, t.organisationId),
]);

// Leads table — Interest capture for pending AI roles
export const leads = pgTable('leads', {
  id: serial('id').primaryKey(),
  email: text('email').notNull(),
  opportunityReason: text('opportunity_reason').notNull(),
  action: text('action').notNull().default('notify user of AI Assistant readiness'),
  // Notification lifecycle: 'notification_pending' | 'notification_sent' | 'contacted' | 'converted' | 'lost'
  status: text('status').notNull().default('notification_pending'),
  // Lead enrichment fields (US-SALES-1.1 / US-SALES-1.2)
  leadType: text('lead_type'),            // 'role_request' | 'enterprise_inquiry' | 'waitlist' | 'referral'
  source: text('source'),                 // 'assistants_page' | 'website' | 'workspace' | 'api'
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  organisationId: integer('organisation_id').references(() => organisations.id, { onDelete: 'set null' }),
  name: text('name'),
  company: text('company'),
  teamSize: text('team_size'),
  useCase: text('use_case'),
  priority: text('priority'),             // 'high' | 'medium' | 'low'
  assignedTo: integer('assigned_to').references(() => users.id, { onDelete: 'set null' }),
  salesNotes: text('sales_notes'),
  lastContactedAt: timestamp('last_contacted_at'),
  resolvedAt: timestamp('resolved_at'),
  // CRM Contacts view fields (db/crm-contacts.sql)
  phone: text('phone'),
  contactType: text('contact_type').notNull().default('lead'), // 'lead' | 'registered' | 'client' | 'other'
  tags: jsonb('tags').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (t) => ({
  emailRoleUnique: unique('email_role_unique').on(t.email, t.opportunityReason)
}));

// Contact Tasks — per-contact to-do items shown in the Contacts activity timeline (db/crm-contacts.sql).
export const contactTasks = pgTable('contact_tasks', {
  id: serial('id').primaryKey(),
  leadId: integer('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  done: boolean('done').notNull().default(false),
  dueDate: text('due_date'),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
});

// Plans table — subscription or service plans associated with a user
export const plans = pgTable("plans", {
  id: serial().primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  masterPlanId: integer("master_plan_id").references(() => masterPlans.id),
  planName: text("plan_name").notNull(),
  planType: text("plan_type").notNull().default("subscription"),
  // status: 'active' | 'past_due' | 'cancelling' | 'cancelled' | 'downgrading' | 'expired'
  // past_due = payment failed; assistants still run during gracePeriodEndsAt window
  status: text("status").notNull().default("active"),
  maxSeats: integer("max_seats"),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  expiresAt: timestamp("expires_at"),
  // Grace period end: set to NOW()+7d on first payment failure; assistants pause after this date
  gracePeriodEndsAt: timestamp("grace_period_ends_at"),
  // Stripe references — stored at subscription creation; used for upgrade/downgrade/cancel
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  cancelledAt: timestamp("cancelled_at"),               // set when status transitions to 'cancelled' (US-GAP-4.2.1)
  // Plan Features: frozen limits/features snapshot for the "new subscribers only" cohort. When set,
  // enforcement prefers this over the live master_plans values, so an admin can change a plan for
  // NEW subscribers without moving existing ones. null (default) = read live from master_plans.
  // Shape: { assistantLimit, monthlyTaskLimit, monthlyTokenLimit, appConnectionLimit, seatLimit,
  //          storageLimitBytes, features: { ... } }
  featureOverrides: jsonb("feature_overrides"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.4.1: Enforces exactly one active/past_due plan per organisation at the DB level.
  // BUG-P0-4: Was plain index() — changed to uniqueIndex() so the DB actually enforces the constraint.
  uniqueIndex("plans_one_active_per_org_unique").on(t.organisationId).where(sql`status IN ('active', 'past_due')`),
  // US-DB-1.1.1: Hot-path indexes for plan lookups
  index("plans_user_status_idx").on(t.userId, t.status),
  index("plans_org_idx").on(t.organisationId),
  index("plans_stripe_sub_idx").on(t.stripeSubscriptionId),
]);

// US-DB-1.4.1: Atomic usage counters — one row per org per billing period.
// Cap checks are done as a single atomic UPDATE (not SELECT then INSERT) to eliminate
// the check-then-insert race condition where two concurrent requests both pass the cap check.
export const usageCounters = pgTable("usage_counters", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  // First day of the calendar month in UTC — e.g. 2026-06-01 00:00:00 UTC
  periodStart: timestamp("period_start").notNull(),
  taskCount:       integer("task_count").notNull().default(0),
  tokenCount:      integer("token_count").notNull().default(0),
  assistantCount:  integer("assistant_count").notNull().default(0),
  connectionCount: integer("connection_count").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  orgPeriodUnique: unique("usage_counters_org_period_unique").on(t.organisationId, t.periodStart),
}));

// Billing information table — stored billing address and contact details per user
export const billingInformation = pgTable("billing_information", {
  id: serial().primaryKey(),
  userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  fullName: text("full_name").notNull(),
  email: text("email"),
  addressLine1: text("address_line1"),
  addressLine2: text("address_line2"),
  city: text("city"),
  state: text("state"),
  country: text("country"),
  postalCode: text("postal_code"),
  vatNumber: text("vat_number"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Payments table — individual payment transactions made by a user
export const payments = pgTable("payments", {
  id: serial().primaryKey(),
  userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id")
      .references(() => organisations.id, { onDelete: "cascade" }),
  planId: integer("plan_id")
      .references(() => plans.id, { onDelete: "cascade" }),
  masterPlanId: integer("master_plan_id").references(() => masterPlans.id),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  // US-DB-1.2.1: default corrected from 'USD' to 'GBP' (platform bills in GBP)
  currency: text("currency").notNull().default("GBP"),
  status: text("status").notNull().default("pending"),
  paymentMethod: text("payment_method"),
  externalPaymentId: text("external_payment_id"),
  description: text("description"),
  // Card details — brand/last4/expiry/postcode stored at payment time; PAN and CVC never stored
  cardBrand: text("card_brand"),
  cardLast4: text("card_last4"),
  cardExpMonth: integer("card_exp_month"),
  cardExpYear: integer("card_exp_year"),
  cardPostalCode: text("card_postal_code"),
  metadata: jsonb("metadata"),
  paidAt: timestamp("paid_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  check("payments_currency_check", sql`${t.currency} IN ('GBP', 'EUR', 'USD')`),
  // US-DB-1.1.1: Org-level and user-level payment lookups
  index("payments_org_idx").on(t.organisationId),
  index("payments_user_idx").on(t.userId),
]);

// AI assistants table — AI agents configured by or assigned to a user
export const aiAssistants = pgTable("ai_assistants", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  masterAssistantId: integer("master_assistant_id").references(() => masterAssistants.id),
  name: text("name").notNull(),
  aiAssistantJobRole: text("ai_assistant_job_role"),
  model: text("model").notNull(),
  systemPrompt: text("system_prompt"),
  // US-GOV-3.1.1: EU AI Act Art. 52 disclosure — required before activation
  disclosureText: text("disclosure_text"),
  // US-GOV-1.2.1: Deployer acknowledgment that the system prompt has been reviewed against prohibited-use categories
  prohibitedUseAcknowledged: boolean("prohibited_use_acknowledged").notNull().default(false),
  // US-SMM-2.4.1: How many days ahead the assistant keeps the post queue filled (1–30, default 7)
  draftHorizonDays: integer("draft_horizon_days").notNull().default(7),
  // US-SMM-2.4.2: Review queue cut-off — hours before scheduled publish time; unapproved posts become 'missed' (1–24, default 2)
  reviewCutoffHours: integer("review_cutoff_hours").notNull().default(2),
  // US-SMM-2.4.2: Notification preference — 'immediate' | 'daily_digest' | 'red_urgency_only'
  reviewNotifPreference: text("review_notif_preference").notNull().default('immediate'),
  // US-SMM-2.4.2: Time for daily digest notifications in HH:MM UTC (only used when reviewNotifPreference='daily_digest')
  reviewDigestTime: text("review_digest_time").notNull().default('09:00'),
  isActive: boolean("is_active").notNull().default(true),
  configuration: jsonb("configuration"),

  // Flexible schema expansion for role-specific answers
  onboardingContext: jsonb("onboarding_context"),

  // US-GDPR-2.2.3: set when an org member leaves and their assets are tombstoned;
  // non-null signals that this assistant's knowledge base may be incomplete.
  knowledgeStaleAt: timestamp("knowledge_stale_at"),

  // Issue #191 — Safe Archiving grace period: when the assistant was archived, and the
  // deadline after which purge-archived-assistants hard-deletes it (archivedAt + 14 days).
  // Both null while not archived; cleared again on reinstate. db/assistant-archive-grace-period.sql.
  archivedAt: timestamp("archived_at"),
  scheduledDeletionAt: timestamp("scheduled_deletion_at"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  // provisioningStatus: 'pending' | 'complete' | 'failed' | 'cancelled' | 'paused_limit'
  //                   | 'paused_payment' | 'paused_quota' | 'blocked'
  // 'paused_limit'  = plan downgrade left more assistants than the tier allows (stripe-webhook.ts).
  // 'paused_quota'  = the org exhausted its monthly TASK allowance (task-volume-check.ts). Distinct
  // from paused_limit on purpose: it is self-clearing, and resume-quota-paused.ts reverses exactly
  // these rows. Do NOT record a system pause with is_active alone — that is the user's own on/off
  // switch, so a pause written only there can never be safely un-paused in bulk.
  // db/assistant-quota-pause.sql teaches assistant_lifecycle_from_legacy() about it.
  // 'blocked' = a compliance/readiness gate stopped provisioning (see provisioningBlockedReason).
  // It still derives lifecycle_status='provisioning', but is distinguishable + user-actionable +
  // re-triggerable (retry-provision-assistant / retryBlockedAssistants). db/assistant-provisioning-blocked.sql.
  provisioningStatus: text("provisioning_status").default("pending"),
  // When provisioningStatus='blocked', the machine reason code (ProvisioningBlockReason in
  // src/utils/assistant-lifecycle.ts): disclosure_missing | tos_required | prohibited_use_ack
  // | dpa_required | high_risk_eu. Cleared (null) once provisioning succeeds or is retried.
  provisioningBlockedReason: text("provisioning_blocked_reason"),
  // Canonical lifecycle state machine (assistant-lifecycle-epic):
  //   provisioning | ready_for_work | working | paused | system_paused | archived
  // Kept in sync with the legacy (provisioningStatus, isActive) pair by a DB trigger; the
  // transitionAssistantStatus() helper writes forward-only states (e.g. ready_for_work).
  // Schema + trigger live in db/assistant-lifecycle-status.sql (apply manually).
  lifecycleStatus: text("lifecycle_status").notNull().default("provisioning"),
  // SMART Goals US3.3 — Autonomous Goal Seeking: when on, the optimizer cron may rewrite allowed
  // brief params (tone/frequency) if a goal goes off_track. Premium-tier gated. db/goal-autonomous.sql.
  autonomousGoalSeeking: boolean("autonomous_goal_seeking").notNull().default(false),

  // Epic 2 US5 — Autonomous AI media suggestions: when on, a daily cron drafts posts (copy +
  // AI-generated media) into the AI review queue, never auto-published. The monthly cap limits
  // autonomous credit spend. db/autonomous-media.sql.
  autonomousMediaEnabled: boolean("autonomous_media_enabled").notNull().default(false),
  autonomousMediaMonthlyCap: integer("autonomous_media_monthly_cap").notNull().default(20),

  // Media Source Selection — an ORDERED array of the media sources this assistant may use,
  // where position encodes priority and membership encodes enabled. Values: 'manual' | 'stock' | 'ai'
  // (see src/utils/media-sources.ts). null/empty ⇒ default matrix ['manual','stock','ai']
  // (Manual Library → AI Stock Search (Pexels) → AI Generation). The resolver (media-resolver.ts)
  // walks this list with fallback. db/media-source-preferences.sql.
  mediaSources: jsonb("media_sources"),
}, (t) => [
  // US-DB-1.3.1: assistants are org-owned & member-shared — names are unique per organisation.
  // (userId is retained as creator/attribution only.)
  unique("ai_assistants_org_name_unique").on(t.organisationId, t.name),
  // US-DB-1.1.1: Hot-path indexes for assistant lookups
  index("ai_assistants_org_active_idx").on(t.organisationId, t.isActive),
  index("ai_assistants_user_active_idx").on(t.userId, t.isActive),
  check("ai_assistants_review_notif_pref_check", sql`${t.reviewNotifPreference} IN ('immediate', 'daily_digest', 'red_urgency_only')`),
]);

// User profiles table — extended profile details for a user
export const userProfiles = pgTable("user_profiles", {
  id: serial().primaryKey(),
  userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" })
      .unique(),
  displayName: text("display_name"),
  avatarUrl: text("avatar_url"),
  bio: text("bio"),
  timezone: text("timezone"),
  notifyWins: boolean('notify_wins').default(true).notNull(),
  notifyBilling: boolean('notify_billing').default(true).notNull(),
  notifyAvailability: boolean('notify_availability').default(false).notNull(),
  // Email delivery preferences — one key per notification category.
  // Shape: Record<string, boolean>. Missing key = use category default.
  // Transactional keys (payment_confirmation, account_creation,
  // account_cancellation) are always true in the application layer
  // and cannot be opted out by the user.
  emailPreferences: jsonb("email_preferences"),
  // In-app (notification bell) delivery preferences — one key per preference
  // category (see src/utils/notification-prefs.ts). Shape: Record<string, boolean>.
  // Missing key = category default. Locked categories (account_security,
  // payment_confirmation) are forced true in the application layer regardless of
  // stored value. Supersedes the legacy notify_wins/billing/availability columns.
  inAppPreferences: jsonb("in_app_preferences"),
  // Web Push (PWA lock-screen alerts) delivery preferences — same category keys and same
  // Record<string, boolean> shape as the two above, so the three channels stay symmetrical.
  // Missing key = category default. Unlike inApp/email, NO push category is locked: an OS-level
  // alert the user cannot turn off is hostile, and they can revoke the browser permission anyway.
  // Requires db/push-notifications.sql. See src/utils/notification-prefs.ts.
  pushPreferences: jsonb("push_preferences"),
  // Per-assistant overrides of the notification matrix (assistant-scoped categories only).
  // Shape: { [assistantId]: { [categoryKey]: { inApp?: bool, email?: bool } } }. Missing key
  // at any level = use the workspace-wide preference above. Resolution in
  // src/utils/notification-prefs.ts. Requires db/notifications-assistant-scope.sql.
  assistantNotifPrefs: jsonb("assistant_notif_prefs"),
  language: text("language").default("en"),
  // Onboarding Wizard Step 3 (User Profile). Shape: { preset?, start?, end?, days?[] }.
  // A non-null value marks the working-hours step complete (see get-wizard-state.ts).
  workingHours: jsonb("working_hours"),
  preferences: jsonb("preferences"),
  legalConsents: jsonb("legal_consents"),
  // US-ONB-2.2.1: tracks whether the first-login welcome modal has been shown
  firstLoginWelcomeSeen: boolean("first_login_welcome_seen").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Notifications table — in-app notifications delivered to a user
// ADR-001 (US-DB-1.2.1): This is the CANONICAL notifications table. Use this for all new code.
// See userNotifications below — that table is deprecated and retained only for legacy reads.
export const notifications = pgTable("notifications", {
  id: serial().primaryKey(),
  userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  title: text("title").notNull(),
  message: text("message"),
  isRead: boolean("is_read").notNull().default(false),
  readAt: timestamp("read_at"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  // Dynamic Communications Engine — Intelligent Notification Routing & Categorization.
  // category/priority/is_dismissible are derived from `type` and stamped by a DB trigger
  // (db/notifications-categorization.sql); the code map in src/utils/notification-actions.ts
  // is the canonical reference. resolvedAt is the true "closed" signal — set only when an
  // action item's completion criteria are met (distinct from isRead = "seen"). NOTE: these
  // columns require db/notifications-categorization.sql applied to the DB before deploy.
  category: text("category"),
  priority: integer("priority"),
  isDismissible: boolean("is_dismissible"),
  resolvedAt: timestamp("resolved_at"),
  // US3: user manually dismissed (swiped/closed) the notification. Distinct from resolvedAt
  // (criteria met) and isRead (seen). Dismissed rows are hidden from the feed. The server
  // refuses to dismiss non-dismissible (critical_action) items. Requires db/notifications-dismissal.sql.
  dismissedAt: timestamp("dismissed_at"),
  // US4 — Omni-channel routing. deliveredAt: when the notification was generated (AC4.1, set by
  // DB default). fallbackEmailSentAt: guard so the email-fallback worker sends at most one email
  // per notification. Requires db/notifications-email-fallback.sql.
  deliveredAt: timestamp("delivered_at"),
  fallbackEmailSentAt: timestamp("fallback_email_sent_at"),
  // Which assistant produced this notification (NULL = account-level). Stamped by a
  // BEFORE INSERT trigger from metadata->>'assistantId' — insert sites carry the id in
  // metadata rather than setting this column. Drives per-assistant preference gating
  // (user_profiles.assistant_notif_prefs). Requires db/notifications-assistant-scope.sql.
  assistantId: integer("assistant_id"),
}, (t) => [
  // US-DB-1.1.1: Notification inbox query — userId + isRead + createdAt
  index("notifications_user_read_idx").on(t.userId, t.isRead, t.createdAt),
]);

// Web Push subscriptions — one row per BROWSER/DEVICE, not per user: the same person subscribes
// from a phone, a laptop and a tablet, each with its own endpoint and keys. `endpoint` is the
// natural key (re-subscribing on a device returns the same URL), so the subscribe path upserts on
// it rather than growing a row per page load. Requires db/push-notifications.sql.
// Send path + pruning: src/utils/web-push.ts.
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  // RFC 8291 encryption material — a payload cannot be encrypted for this subscriber without both.
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  // Set when the push service reports the subscription dead (404/410). Rows are retired, not
  // deleted, so "why did this user stop getting alerts" stays answerable; the send path skips
  // any row with a non-null value here.
  expiredAt: timestamp("expired_at"),
  lastSuccessAt: timestamp("last_success_at"),
  failureCount: integer("failure_count").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  unique("push_subscriptions_endpoint_unique").on(t.endpoint),
  index("push_subscriptions_user_idx").on(t.userId),
]);

// US-ONB-2.1.2: Notification log — deduplicates timed onboarding emails
// Prevents sending the same email type (e.g. '24h_reminder') more than once per user.
export const notificationLog = pgTable("notification_log", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  sentAt: timestamp("sent_at").defaultNow().notNull(),
}, (t) => [
  index("notification_log_user_type_idx").on(t.userId, t.type),
]);

// US-COMMS-1: Admin-editable transactional email templates.
// Platform-global (NOT org-scoped) — one row per system trigger. The inner bodyHtml is
// admin-edited via the WYSIWYG editor; the immutable brand shell lives in code
// (renderMasterTemplate). triggerKey is hardcoded to a system event and never created or
// deleted by admins (AC3.2.1) — they edit the payload only. Defaults & the in-code
// fallback live in src/utils/email-templates-catalog.ts (TEMPLATE_DEFAULTS).
export const emailTemplates = pgTable("email_templates", {
  id: serial().primaryKey(),
  triggerKey: text("trigger_key").notNull().unique(), // e.g. 'welcome' | 'payment_failed' | 'assistant_ready'
  name: text("name").notNull(),                       // display name in the admin list
  category: text("category").notNull().default("General"), // Onboarding | Billing | Security | …
  subject: text("subject").notNull(),                 // supports {{merge}} tags
  bodyHtml: text("body_html").notNull(),              // inner body only — wrapped at send time
  // Plain-text alternative part. NULL = derive from bodyHtml at send time (htmlToPlainText);
  // a non-NULL value is an admin-authored override. Requires db/notification-templates.sql.
  bodyText: text("body_text"),
  preheader: text("preheader"),                       // inbox preview text
  // Governance (full UI is Feature 3; columns ship now so the send path can respect them).
  isActive: boolean("is_active").notNull().default(true),
  locked: boolean("locked").notNull().default(false), // critical triggers can't be deactivated
  transactional: boolean("transactional").notNull().default(false), // omit unsubscribe link
  updatedByAdminId: integer("updated_by_admin_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ── US-COMMS-2: Admin-editable in-app notification templates ────────────────
// One row per piece of in-app copy, created lazily on first admin edit. Defaults & the
// render-time fallback live in src/utils/notification-templates-catalog.ts.
//
// Keyed on templateKey, NOT on notifications.type: `type` is reused across call sites
// ('system' backs 10 distinct notifications) and drives category/priority routing, so it
// can't identify one piece of copy. The type a template stamps stays code-owned in the
// catalog. Requires db/notification-templates.sql applied before deploy.
export const notificationTemplates = pgTable("notification_templates", {
  id: serial().primaryKey(),
  templateKey: text("template_key").notNull().unique(), // e.g. 'assistant_hired' | 'org_invite_accepted'
  title: text("title").notNull(),                       // supports {{merge}} tags
  message: text("message"),                             // supports {{merge}} tags + inline HTML
  isActive: boolean("is_active").notNull().default(true),
  updatedByAdminId: integer("updated_by_admin_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ── UI translation cache (#1 runtime auto-translation) ──────────────────────
// Shared, source-of-truth cache for machine-translated UI microcopy. Each unique
// (lang, source_hash) is translated once via the AI gateway and reused for every user,
// keeping cost + latency bounded. source_hash = sha256(source_text). Applied via
// db/ui-translations.sql (no drizzle-kit push).
export const uiTranslations = pgTable("ui_translations", {
  id: serial().primaryKey(),
  lang: text("lang").notNull(),                 // target language code, e.g. 'fr'
  sourceHash: text("source_hash").notNull(),    // sha256 hex of source_text
  sourceText: text("source_text").notNull(),    // original English string
  translatedText: text("translated_text").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("ui_translations_lang_hash_unique").on(t.lang, t.sourceHash),
]);

// ── Vault Secrets — US-AUD-4.2.1 SC1/SC2 ────────────────────────────────────
// Stores AES-256-GCM encrypted credential payloads. DB never holds plaintext.
// refKey format: 'aura/user-<id>/<service>-<type>' e.g. 'aura/user-42/google-oauth-access'
export const vaultSecrets = pgTable("vault_secrets", {
  id: serial().primaryKey(),
  refKey: text("ref_key").notNull().unique(), // logical path — stored in systemConnections.vaultRefKey
  encryptedPayload: text("encrypted_payload").notNull(), // AES-256-GCM ciphertext (base64)
  iv: text("iv").notNull(),                              // GCM nonce (base64, 12 bytes)
  authTag: text("auth_tag").notNull(),                   // GCM auth tag (base64, 16 bytes)
  // US-GDPR-3.1.1: KEK/DEK hierarchy — per-user DEK encrypted with master KEK
  // Null on legacy rows (pre-migration); vault.ts handles both cases during migration window.
  encryptedDek: text("encrypted_dek"),                  // DEK wrapped by KEK (format: iv:authTag:ciphertext, all base64)
  // US-DB-1.3.1: relational ownership for GDPR erasure and breach response enumeration.
  // Backfilled by parsing refKey convention 'aura/user-{id}/...' on existing rows.
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  keyVersion: integer("key_version").notNull().default(1),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// System connections table — OAuth tokens and credentials for third-party service integrations
export const systemConnections = pgTable("system_connections", {
  id: serial().primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  // US-DB-1.3.1: org tenancy — mandatory for multi-tenant isolation.
  // NOT NULL; backfilled from users.organisationId on existing rows before constraint applied.
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  // US-DB-1.3.1: per-assistant connection scoping — enables appConnectionLimit cap by assistantId.
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),
  serviceName: text("service_name").notNull(),
  connectionType: text("connection_type").notNull().default("oauth"), // 'oauth', 'api_key', 'legacy'

  // US-AUD-4.2.1 SC1: vault reference key replaces plaintext tokens
  // Format: 'aura/user-<id>/<serviceName>-<connectionType>'
  vaultRefKey: text("vault_ref_key"),

  // US-DB-1.6.1: plaintext accessToken and refreshToken columns dropped.
  // All credentials are now stored exclusively in vault_secrets (KEK/DEK encrypted).
  // Pre-migration assertion: ensure zero non-null rows exist before applying db:push.
  tokenExpiresAt: timestamp("token_expires_at"),

  // SC3: documented minimum scopes per integration (comma-separated)
  scopes: text("scopes"),

  // Public identifier (e.g., Legacy Username or connected email)
  externalUserId: text("external_user_id"),

  // Connection Health Status
  status: text("status").notNull().default("active"), // 'active', 'expired', 'failed', 'revoked'
  isActive: boolean("is_active").notNull().default(true),

  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.3.1: indexes for org-scoped and assistant-scoped connection queries
  index("system_connections_org_active_idx").on(t.organisationId, t.isActive),
  index("system_connections_assistant_active_idx").on(t.assistantId, t.isActive),
  // US-DB-1.1.1: User-level connection lookups
  index("system_connections_user_active_idx").on(t.userId, t.isActive),
]);

// ── Workspace Integrations — Phase 1 external integrations (HubSpot, Xero, Slack) ──
// One row per (organisation, provider) OAuth grant, powering integrations.html and the
// /api/actions/sync endpoint. Access/refresh tokens are NOT stored here in plaintext —
// US-DB-1.6.1 dropped plaintext token columns platform-wide; token material lives
// AES-256-GCM encrypted in vault_secrets under vaultRefKey
// ('aura/org-<orgId>/integration-<provider>'). Read/write only via
// src/utils/workspace-integrations.ts (which also handles expiry-driven refresh).
// DDL: db/workspace-integrations.sql (apply manually — no db:push).
export const workspaceIntegrations = pgTable("workspace_integrations", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),                 // 'hubspot' | 'xero' | 'slack'
  vaultRefKey: text("vault_ref_key").notNull(),         // vault_secrets.ref_key holding { accessToken, refreshToken }
  tenantId: text("tenant_id"),                          // Xero tenant id; Slack team id; HubSpot hub id
  externalAccountName: text("external_account_name"),   // human label: Xero org name, Slack workspace, HubSpot domain
  scopes: text("scopes"),                               // granted scopes (comma/space separated, provider format)
  status: text("status").notNull().default("active"),   // 'active' | 'expired' | 'revoked' | 'error'
  connectedBy: integer("connected_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at"),                   // access-token expiry; null = non-expiring (Slack bot tokens)
  metadata: jsonb("metadata"),                          // provider-specific cache, e.g. followerCount/followerCountAt (get-follower-counts.ts)
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  unique("workspace_integrations_org_provider_unique").on(t.organisationId, t.provider),
  index("workspace_integrations_org_idx").on(t.organisationId),
]);

// "Searches that found you" (db/z-search-console-queries.sql, docs/google-trends-plan.md Phase 1b). A
// snapshot of the latest 28-day window from the workspace's own Search Console property, replaced daily
// by ingest-gsc-metrics.ts. Only properties that match the workspace's own site are kept.
export const searchConsoleQueries = pgTable("search_console_queries", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  property: text("property").notNull(),
  query: text("query").notNull(),
  clicks: integer("clicks").notNull().default(0),
  impressions: integer("impressions").notNull().default(0),
  ctr: real("ctr"),
  position: real("position"),
  windowStart: date("window_start", { mode: "string" }).notNull(),
  windowEnd: date("window_end", { mode: "string" }).notNull(),
  fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
}, (t) => [
  unique("search_console_queries_organisation_id_property_query_key").on(t.organisationId, t.property, t.query),
  index("search_console_queries_org_idx").on(t.organisationId, t.impressions),
]);

// The Google Trends engine (db/z-search-trends.sql, docs/google-trends-plan.md Phase 1). SHARED across
// workspaces — one row per term + Google Trends location, refreshed weekly by search-trends-background.ts.
// Relative interest only (100 = the period's peak), never search counts.
export const searchTrendTerms = pgTable("search_trend_terms", {
  id: serial().primaryKey(),
  term: text("term").notNull(),
  locationCode: integer("location_code").notNull(),
  locationName: text("location_name").notNull(),
  status: text("status").notNull().default('pending'),
  series: jsonb("series").$type<Array<{ d: string; v: number | null }>>().notNull().default([]),
  peakMonths: jsonb("peak_months").$type<number[]>().notNull().default([]),
  topQueries: jsonb("top_queries").$type<string[]>().notNull().default([]),
  risingQueries: jsonb("rising_queries").$type<Array<{ query: string; value: string }>>().notNull().default([]),
  nonZeroShare: real("non_zero_share"),
  taskId: text("task_id"),
  taskPostedAt: timestamp("task_posted_at"),
  fetchedAt: timestamp("fetched_at"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  costUsdTotal: numeric("cost_usd_total", { precision: 10, scale: 4 }).notNull().default('0'),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  unique("search_trend_terms_term_location_code_key").on(t.term, t.locationCode),
  index("search_trend_terms_task_idx").on(t.taskId),
]);

// Which workspace tracks which shared trend term. approvedAt null = suggested, awaiting the owner's
// approval (plan §10 Q4); only approved rows are fetched.
export const orgTrendTerms = pgTable("org_trend_terms", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  termId: integer("term_id").notNull().references(() => searchTrendTerms.id, { onDelete: "cascade" }),
  source: text("source").notNull().default('user'),
  approvedAt: timestamp("approved_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  unique("org_trend_terms_organisation_id_term_id_key").on(t.organisationId, t.termId),
  index("org_trend_terms_term_idx").on(t.termId),
]);

// The Email Assistant's mailboxes (db/z-mailboxes.sql, docs/email-assistant-plan.md §3.3). One row per
// PERSON's mailbox, not per workspace: only `userId` ever sees it. Its token lives in the vault under
// its own `vaultRefKey`. Disconnecting deletes the row and, by cascade, every mailboxMessages row.
export const mailboxes = pgTable("mailboxes", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),                       // 'outlook' | 'gmail'
  address: text("address").notNull(),
  displayName: text("display_name"),
  kind: text("kind").notNull().default("business"),          // 'business' | 'personal'
  grantLevel: text("grant_level").notNull().default("inbox"), // 'replies' | 'inbox'
  vaultRefKey: text("vault_ref_key").notNull().unique(),
  scopes: text("scopes"),
  status: text("status").notNull().default("active"),        // 'active' | 'needs_reconnect' | 'admin_blocked' | 'disconnected'
  syncCursor: text("sync_cursor"),
  lastSyncAt: timestamp("last_sync_at"),
  lastError: text("last_error"),
  syncLockUntil: timestamp("sync_lock_until"),
  // Push (db/z-mailbox-push.sql): NULL watch_expires_at = no push, polled every 10 minutes.
  watchExpiresAt: timestamp("watch_expires_at"),
  watchId: text("watch_id"),                                  // Graph subscription id
  lastPushAt: timestamp("last_push_at"),
  settings: jsonb("settings").notNull().default({}),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("mailboxes_owner_address_unique").on(t.organisationId, t.userId, t.provider, sql`lower(${t.address})`),
  index("mailboxes_org_user_idx").on(t.organisationId, t.userId),
  index("mailboxes_status_idx").on(t.status),
]);

// What the Email Assistant knows about each email: headers and what it derived. ⚠️ NO BODY and no
// attachments, ever — the body is fetched from the mailbox when the user opens the email.
export const mailboxMessages = pgTable("mailbox_messages", {
  id: serial().primaryKey(),
  mailboxId: integer("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  providerMessageId: text("provider_message_id").notNull(),
  threadId: text("thread_id"),
  fromName: text("from_name"),
  fromAddress: text("from_address"),
  subject: text("subject"),
  receivedAt: timestamp("received_at"),
  isRead: boolean("is_read").notNull().default(false),
  webLink: text("web_link"),
  category: text("category"),
  priority: text("priority"),                                 // 'now' | 'today' | 'week' | 'whenever'
  summary: text("summary"),
  reason: text("reason"),
  sortedBy: text("sorted_by").notNull().default("pending"),   // 'pending' | 'headers' | 'sender_rule' | 'ai' | 'user' | 'private'
  removedAt: timestamp("removed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  unique("mailbox_messages_mailbox_id_provider_message_id_key").on(t.mailboxId, t.providerMessageId),
  index("mailbox_messages_mailbox_received_idx").on(t.mailboxId, t.receivedAt),
]);

// What the Email Assistant proposes and the user approves (db/z-mailbox-actions.sql): drafted replies and
// clean-up batches, with what Undo needs. Owner-only (userId) — never assistant_records, which every member
// with access to the assistant can read.
export const mailboxActions = pgTable("mailbox_actions", {
  id: serial().primaryKey(),
  mailboxId: integer("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),                       // 'reply' | 'cleanup'
  status: text("status").notNull().default("waiting"), // waiting | sent | drafted | applied | undone | dismissed | failed
  messageId: integer("message_id").references(() => mailboxMessages.id, { onDelete: "set null" }),
  payload: jsonb("payload").notNull().default({}),
  result: jsonb("result"),
  actedAt: timestamp("acted_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("mailbox_actions_mailbox_status_idx").on(t.mailboxId, t.status),
  index("mailbox_actions_user_idx").on(t.organisationId, t.userId),
  uniqueIndex("mailbox_actions_one_waiting_reply").on(t.messageId).where(sql`kind = 'reply' AND status = 'waiting'`),
]);

// Manually-entered, date-stamped follower counts. LinkedIn's member API does not expose a
// personal-profile follower count, so the user types it in periodically; each entry is a new dated
// row (history preserved), the latest is the current count. See save-follower-count.ts /
// get-follower-counts.ts. LinkedIn is the only manual platform today.
export const manualFollowerCounts = pgTable("manual_follower_counts", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  platform: text("platform").notNull(),
  count: integer("count").notNull(),
  recordedAt: timestamp("recorded_at").defaultNow().notNull(),
  enteredBy: integer("entered_by").references(() => users.id, { onDelete: "set null" }),
}, (t) => [
  index("manual_follower_counts_org_platform_idx").on(t.organisationId, t.platform, t.recordedAt),
]);

// Abuse Prevention (US1/US2): a record of a rejected OAuth connection because the third-party
// tenant was already live in another workspace. Lets the requester ask to join the existing
// workspace WITHOUT us ever revealing that workspace's owner. Owner-db accessed (oauth callbacks
// + request-workspace-access). Schema in db/connection-collision-attempts.sql (apply manually).
export const connectionCollisionAttempts = pgTable("connection_collision_attempts", {
  id: serial().primaryKey(),
  requestingOrgId: integer("requesting_org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  existingOrgId: integer("existing_org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  serviceName: text("service_name").notNull(),
  externalUserId: text("external_user_id").notNull(),
  // pending → (request access) → requested → (admin invites) → resolved
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("cca_requesting_service_idx").on(t.requestingOrgId, t.serviceName, t.status),
]);

// ── Webhook intake — trigger-style connectors (Slack, Zendesk, …) ────────────
// Inbound events land here verified + deduped (webhook-intake.ts), then a downstream
// processor consumes status='received' rows. Org/connection are best-effort at intake;
// dedupKey enforces idempotency against provider retries.
export const webhookEvents = pgTable("webhook_events", {
  id: serial().primaryKey(),
  provider: text("provider").notNull(),                       // 'slack' | 'zendesk' | …
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  connectionId: integer("connection_id").references(() => systemConnections.id, { onDelete: "set null" }),
  eventType: text("event_type"),
  dedupKey: text("dedup_key").notNull().unique(),             // provider + external event id
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("received"),       // received|processing|processed|failed|ignored
  error: text("error"),
  receivedAt: timestamp("received_at").defaultNow().notNull(),
  processedAt: timestamp("processed_at"),
}, (t) => [
  index("webhook_events_status_idx").on(t.status, t.receivedAt),
  index("webhook_events_org_idx").on(t.organisationId),
]);

// ── Integration API Call Audit Log — US-AUD-4.2.1 SC6 ───────────────────────
// Records every API call made on behalf of a user using a stored credential.
// Retained 90 days (enforced by a scheduled cleanup job).
export const integrationApiCalls = pgTable("integration_api_calls", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  integrationId: integer("integration_id").references(() => systemConnections.id, { onDelete: "set null" }),
  endpoint: text("endpoint").notNull(), // redacted URL — path only, no query params (SC6)
  httpStatus: integer("http_status"),
  // Integration Scenario Library: correlates a log line to the recipe that produced it
  // (null for legacy disruptive-ui action calls). Powers the per-scenario log filter.
  activeScenarioId: integer("active_scenario_id").references((): any => activeScenarios.id, { onDelete: "set null" }),
  calledAt: timestamp("called_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.1.1: 90-day pruning job and per-user API call history
  index("integration_api_calls_user_called_idx").on(t.userId, t.calledAt),
  index("integration_api_calls_scenario_idx").on(t.activeScenarioId, t.calledAt),
]);

// ── Webhook idempotency log — prevents double-processing Stripe events ────────
// One row per Stripe event ID; inserted before handling, acts as a distributed lock.
export const processedWebhookEvents = pgTable("processed_webhook_events", {
  id: serial().primaryKey(),
  stripeEventId: text("stripe_event_id").notNull().unique(),
  eventType: text("event_type").notNull(),
  processedAt: timestamp("processed_at").defaultNow().notNull(),
});

// ══════════════════════════════════════════════════════════════════════════════
// Integration Scenario Library — the Zapier-style recipe layer over the Phase-1
// integration primitives: workspaceIntegrations (the OAuth grant), webhookEvents
// (inbound intake) and the sync-action ACTION_HANDLERS registry (outbound execution).
// Design: docs/integration-scenario-library-plan.md.
// DDL: db/integration-scenarios.sql + db/scenario-jobs.sql (apply manually — no db:push).
// ══════════════════════════════════════════════════════════════════════════════

// Catalog of connectable providers. SEED table (db/seed-catalog.ts), not tenant data —
// providerKey mirrors the IntegrationProvider union in src/utils/workspace-integrations.ts
// (+ 'custom_webhook' for the Tier-2 universal recipe).
export const integrationProviders = pgTable("integration_providers", {
  id: serial().primaryKey(),
  providerKey: text("provider_key").notNull().unique(),   // 'hubspot' | 'salesforce' | 'custom_webhook'
  displayName: text("display_name").notNull(),
  category: text("category").notNull(),                    // 'crm' | 'accounting' | 'comms' | 'generic'
  authType: text("auth_type").notNull(),                   // 'oauth2' | 'api_key' | 'webhook_url'
  logoKey: text("logo_key"),                               // icon key reused by the UI scenario card
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// The library of recipe definitions users browse in the Integrations Hub. SEED table.
// tier: 1 native (deep prebuilt) | 2 universal webhook | 3 roadmap (greyed + upvotable).
export const integrationScenarios = pgTable("integration_scenarios", {
  id: serial().primaryKey(),
  scenarioKey: text("scenario_key").notNull().unique(),     // 'hubspot_handoff_push'
  providerKey: text("provider_key").notNull(),              // → integration_providers.provider_key
  tier: integer("tier").notNull().default(1),
  direction: text("direction").notNull(),                   // 'outbound' | 'inbound' | 'two_way'
  scenarioType: text("scenario_type").notNull(),            // 'handoff_push' | 'meeting_handoff' | 'feedback_loop' | 'suppression_sync'
  title: text("title").notNull(),
  description: text("description"),
  // Recipe trigger contract, e.g. { on: 'lead.status_changed', when: ['QUALIFIED','MEETING_BOOKED'] }.
  triggerConfig: jsonb("trigger_config").notNull().default({}),
  // Outbound path only: the ACTION_HANDLERS key invoked in sync-action.ts
  // (null for inbound feedback-loop / suppression-sync scenarios).
  actionType: text("action_type"),
  // Field-mapping schema the UI FieldMapper renders:
  // [{ bmsField, label, required, defaultTarget }]
  fieldSchema: jsonb("field_schema").notNull().default([]),
  // Tier 3 only — link a greyed scenario to the existing upvote system (featureRequests).
  roadmapFeatureId: integer("roadmap_feature_id").references((): any => featureRequests.id, { onDelete: "set null" }),
  status: text("status").notNull().default("available"),    // 'available' | 'coming_soon' | 'deprecated'
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("integration_scenarios_provider_idx").on(t.providerKey, t.status),
]);

// A recipe a tenant has turned on — scoped PER ASSISTANT (product decision).
// fieldMappings is the user's custom map; connection = the workspace OAuth grant.
export const activeScenarios = pgTable("active_scenarios", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  scenarioId: integer("scenario_id").notNull().references(() => integrationScenarios.id, { onDelete: "cascade" }),
  // The workspace OAuth grant powering it. Null for Tier-2 pure webhook-URL recipes.
  integrationId: integer("integration_id").references(() => workspaceIntegrations.id, { onDelete: "cascade" }),
  // User's custom field map: { bmsField: 'externalPropertyName', ... }.
  fieldMappings: jsonb("field_mappings").notNull().default({}),
  // Tier-2 universal webhook target (Zapier/Make catch URL).
  webhookUrl: text("webhook_url"),
  isEnabled: boolean("is_enabled").notNull().default(true),
  lastFiredAt: timestamp("last_fired_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // One activation of a given recipe per assistant.
  unique("active_scenarios_assistant_scenario_unique").on(t.assistantId, t.scenarioId),
  index("active_scenarios_org_enabled_idx").on(t.organisationId, t.isEnabled),
  // Hot dispatcher lookup: "which enabled recipes fire on this scenario?"
  index("active_scenarios_scenario_enabled_idx").on(t.scenarioId, t.isEnabled),
]);

// Suppression list — Scenario Type C target. Domains the autonomous discovery AI must
// never prospect (existing customers pulled from the CRM, or manual entries). Domain is
// normalised the same way as discovered_leads (lowercase, no www) so the guard is a join.
export const suppressionList = pgTable("suppression_list", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  domain: text("domain").notNull(),
  reason: text("reason").notNull().default("existing_customer"),
  source: text("source").notNull().default("crm_sync"),     // 'crm_sync' | 'manual'
  sourceScenarioId: integer("source_scenario_id").references((): any => activeScenarios.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  unique("suppression_list_org_domain_unique").on(t.organisationId, t.domain),
  index("suppression_list_org_idx").on(t.organisationId),
]);

// Per-ADDRESS opt-out from tenant outreach — "stop emailing me", from a prospect's reply.
// Deliberately NOT suppression_list above: that is domain-grained and means "this company is
// already a customer", so putting an individual's opt-out there would suppress their whole
// employer. See db/lead-opt-outs.sql. Not the win-back opt-out table either — these are the
// TENANT's prospects, not Be More Swan's own users.
export const leadOptOuts = pgTable("lead_opt_outs", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  email: text("email").notNull(),                            // normalised lowercase, address grain
  reason: text("reason").notNull().default("reply_opt_out"),
  // 'reply' (opt_out.ts matched their words) | 'manual' | 'bounce' | 'link' (they clicked the
  // unsubscribe link or their mail client fired the RFC 8058 one-click POST).
  source: text("source").notNull().default("reply"),
  // SET NULL, not CASCADE: deleting a thread must not delete the evidence someone asked us to stop.
  leadThreadId: integer("lead_thread_id").references((): any => leadThreads.id, { onDelete: "set null" }),
  matchedRule: text("matched_rule"),
  evidence: text("evidence"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  unique("lead_opt_outs_org_email_unique").on(t.organisationId, t.email),
  index("lead_opt_outs_org_email_idx").on(t.organisationId, t.email),
  // ⚠️ Mirror of the live constraint. db/lead-outreach-unsubscribe.sql widens it to include
  // 'link' via DROP + ADD (a guarded ADD is a no-op against the existing narrower one). If this
  // line and the DDL ever disagree, `drizzle-kit push` silently reverts the DB to whichever this
  // says — and an unrecorded opt-out means the prospect keeps being emailed.
  check("lead_opt_outs_source_check", sql`${t.source} IN ('reply','manual','bounce','link')`),
]);

// Outbound scenario job queue — mirrors discovery_jobs. A BMS trigger fires, one row is
// enqueued, and process-scenario-jobs drains it (FOR UPDATE SKIP LOCKED), expanding it
// into one execution per matching active_scenarios row. Retries with backoff.
export const scenarioJobs = pgTable("scenario_jobs", {
  id: serial().primaryKey(),
  jobId: text("job_id").notNull().unique(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),
  triggerEvent: text("trigger_event").notNull(),           // 'lead.status_changed'
  // Trigger subject — the BMS record + values recipes map from, e.g.
  // { recordType:'lead', recordId:123, newStatus:'QUALIFIED', fields:{ aiSummary, company, ... } }
  subject: jsonb("subject").notNull(),
  status: text("status").notNull().default("queued"),      // queued | processing | completed | failed
  attempt: integer("attempt").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  nextRetryAt: timestamp("next_retry_at"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("scenario_jobs_status_idx").on(t.status, t.nextRetryAt),
  index("scenario_jobs_org_idx").on(t.organisationId, t.status),
]);

// MASTER CATALOG TABLES
export const masterPlans = pgTable("master_plans", {
  id: serial().primaryKey(),
  tierKey: text("tier_key").notNull().unique(),
  name: text("name").notNull(),
  // Pricing-card marketing copy — DB-driven so the Super Admin (Money → Plans) controls
  // every visible plan-card field, and pricing.html / the comparison table render from here.
  // tierDescription = the eyebrow line ("Tier 2 · Best for Scaling Founders").
  // description = the italic sub-heading blurb. isMostPopular = the "Most Popular" pill (at most
  // one plan; the admin API clears the flag on every other plan when one is set true).
  tierDescription: text("tier_description"),
  description: text("description"),
  isMostPopular: boolean("is_most_popular").notNull().default(false),
  // Contact-sales tier (Enterprise): displayed on pricing.html but NOT purchasable — excluded from
  // get-plans' plan picker (like 'trial') so it never fires a self-serve Stripe checkout.
  isContactSales: boolean("is_contact_sales").notNull().default(false),
  monthlyPriceGbp: numeric("monthly_price_gbp", { precision: 10, scale: 2 }).notNull(),
  // Capacity limits — enforced at runtime; null = unlimited
  assistantLimit: integer("assistant_limit"),           // max active AI assistants (total per account)
  monthlyTaskLimit: integer("monthly_task_limit"),      // max task runs per calendar month
  monthlyTokenLimit: integer("monthly_token_limit"),    // max LLM tokens per calendar month; null = unlimited
  appConnectionLimit: integer("app_connection_limit"),  // max OAuth/API integrations per assistant; null = unlimited
  seatLimit: integer("seat_limit"),                     // max workspace members (users in the same org); null = solo only (1 seat)
  storageLimitBytes: integer("storage_limit_bytes"),    // US-STOR-1.1.2: max object storage per org; null = unlimited
  // Dynamic Product Catalog: Stripe Product id (created when the admin saves a plan) +
  // freeform feature flags beyond the numeric limits, e.g. { unlock_trending_audio: true }.
  stripeProductId: text("stripe_product_id"),
  features: jsonb("features").notNull().default({}),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Plan prices — per-currency pricing for each master plan (US-I18N-2.1 SC1)
// Source of truth for multi-currency checkout; GBP row mirrors masterPlans.monthlyPriceGbp.
export const planPrices = pgTable("plan_prices", {
  id: serial("id").primaryKey(),
  masterPlanId: integer("master_plan_id").notNull().references(() => masterPlans.id, { onDelete: "cascade" }),
  currency: text("currency").notNull(),                     // ISO 4217: 'GBP' | 'USD' | 'EUR' | 'AUD' | 'CAD'
  monthlyPriceMajorUnit: numeric("monthly_price_major_unit", { precision: 10, scale: 2 }).notNull(),
  stripePriceId: text("stripe_price_id"),                  // Stripe Price object ID for this plan+currency combo
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  planCurrencyUnique: unique("plan_currency_unique").on(t.masterPlanId, t.currency),
}));

// Plan feature catalog — the DB-driven definition of every row in the pricing.html comparison table.
// (SQL: db/plan-features.sql; seed: db/seed-plan-features.ts). This is a metadata + rendering layer:
// the VALUES live in master_plans (capacity as typed columns, everything else in the features jsonb);
// each row here records WHERE a feature's value is stored (storageTarget/columnName) and HOW to render it
// (valueType, unlimitedLabel). Admins edit these via Admin → Money → Plan features, and pricing.html
// renders the comparison table dynamically from this catalog.
export const planFeatures = pgTable("plan_features", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),                    // e.g. 'assistant_limit', 'monthly_ai_credits', 'ai_video_generation'
  label: text("label").notNull(),                         // pricing-table row title
  description: text("description"),                        // pricing-table row sub-caption
  category: text("category").notNull(),                   // section header: 'Capacity' | 'AI Media Generation' | ...
  valueType: text("value_type").notNull().default("boolean"), // 'number' | 'boolean' | 'text'
  storageTarget: text("storage_target").notNull().default("feature"), // 'column' | 'feature'
  columnName: text("column_name"),                        // master_plans column (camelCase key) when storageTarget='column'
  unlimitedLabel: text("unlimited_label"),                // how to render a null value, e.g. 'Custom' | 'Unlimited'
  // The pricing table's 4th column ("Custom Enterprise") is contact-sales — not a purchasable
  // master_plan (excluded from get-plans so it never appears in the plan picker). Its per-feature
  // display value is stored here so the whole comparison table stays DB-driven + admin-editable.
  // Rendering: boolean → truthy ('true'/'✓'/'yes') = check, else dash; number/text → the text.
  enterpriseValue: text("enterprise_value"),
  displayOrder: integer("display_order").notNull().default(0),
  isEnabled: boolean("is_enabled").notNull().default(true), // false = globally disabled (hidden from pricing, treated as off)
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Plan price history — dated audit trail of every subscription price change (SQL: db/plan-price-history.sql).
// master_plans.monthlyPriceGbp + the GBP planPrices row hold the CURRENT live price; this table records
// how it changed over time (start/end dates) and holds scheduled future prices until the activation worker
// (activate-scheduled-prices.ts) flips them live. One 'active' row per plan+currency at a time.
export const planPriceHistory = pgTable("plan_price_history", {
  id: serial("id").primaryKey(),
  masterPlanId: integer("master_plan_id").notNull().references(() => masterPlans.id, { onDelete: "cascade" }),
  currency: text("currency").notNull().default("GBP"),               // ISO 4217; GBP is canonical
  monthlyPriceMajorUnit: numeric("monthly_price_major_unit", { precision: 10, scale: 2 }).notNull(),
  stripePriceId: text("stripe_price_id"),                            // Stripe price minted for this point; null until active
  effectiveFrom: timestamp("effective_from").notNull(),             // when this price becomes / became live
  effectiveTo: timestamp("effective_to"),                           // null = live or still pending; set when superseded
  status: text("status").notNull().default("active"),               // 'scheduled' | 'active' | 'superseded'
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("plan_price_history_plan_idx").on(t.masterPlanId, t.currency),
  index("plan_price_history_due_idx").on(t.status, t.effectiveFrom),
]);

// Task runs — one row per automated task execution; used for monthly volume tracking (SC3)
export const taskRuns = pgTable("task_runs", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "set null" }),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  taskType: text("task_type").notNull().default("automated"),  // 'automated' | 'manual' | 'scheduled'
  // US-DB-1.5.1: Full state machine — pending|running|reviewing|suspended|completed|failed|skipped|terminated
  status: text("status").notNull().default("pending"),
  anomalyCount: integer("anomaly_count").notNull().default(0), // US-GOV-4.2.1: incremented on each kill-switch trigger; ≥2 → permanent termination
  tokensUsed: integer("tokens_used").default(0),               // LLM tokens consumed by this run
  // US-GOV-4.1.1: Hard execution budget tracking
  llmCallCount: integer("llm_call_count").notNull().default(0),
  toolCallCount: integer("tool_call_count").notNull().default(0),
  costGbp: numeric("cost_gbp", { precision: 10, scale: 6 }).notNull().default('0'),
  wallClockStartedAt: timestamp("wall_clock_started_at"),
  suspendReason: text("suspend_reason"),
  budgetSnapshot: jsonb("budget_snapshot"),
  // US-DB-1.5.1: Worker lease columns — FOR UPDATE SKIP LOCKED queue
  startedAt: timestamp("started_at"),
  completedAt: timestamp("completed_at"),
  attemptCount: integer("attempt_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  lockedBy: text("locked_by"),           // worker/function instance identifier
  lockedAt: timestamp("locked_at"),
  leaseExpiresAt: timestamp("lease_expires_at"),
  // US-DB-1.5.1: Quality-reviewer loop columns
  reviewerAssistantId: integer("reviewer_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  reviewVerdict: text("review_verdict"),  // 'approved' | 'revise' | 'escalated'
  reviewCycleCount: integer("review_cycle_count").notNull().default(0),
  // metadata JSONB shape (US-AUD-2.1.1):
  //   { confidenceLevel: 'green' | 'amber' | 'red',
  //     verifyHint: string | null,
  //     model: string,
  //     promptTokens: number, completionTokens: number }
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.5.1: Partial index for O(claimable) queue polling — scans only pending/expired-lease rows
  index("task_runs_claimable_idx").on(t.createdAt).where(sql`status = 'pending' OR status = 'running'`),
  // US-DB-1.1.1: Monthly usage aggregation and per-assistant run history
  index("task_runs_user_created_idx").on(t.userId, t.createdAt),
  index("task_runs_org_created_idx").on(t.organisationId, t.createdAt),
  index("task_runs_assistant_idx").on(t.assistantId),
  check("task_runs_status_check", sql`${t.status} IN ('pending', 'running', 'reviewing', 'suspended', 'completed', 'failed', 'skipped', 'terminated')`),
]);

export const masterAssistants = pgTable("master_assistants", {
  id: serial().primaryKey(),
  roleKey: text("role_key").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  category: text("category").notNull().default("Administration"),
  iconKey: text("icon_key").notNull().default("document"),
  iconColor: text("icon_color").notNull().default("blue"),
  // Detail-page marketing copy (SQL: db/assistant-content.sql; seed: db/seed-assistant-content.ts).
  // These replaced src/config/assistant-role-content.js, which used to re-declare name/description/
  // icons here AND own these four — two sources of truth that had already drifted apart. Admin-edited
  // via Assistants → Assistants; served publicly by netlify/functions/master-assistants.ts.
  tagline: text("tagline"),                                        // one-line hook under the name
  keyFeatures: jsonb("key_features").notNull().default([]),        // string[] — the bullet list
  integrations: jsonb("integrations").notNull().default([]),       // string[] — the external tools this role connects to ("Connects with")
  // string[] — assistant-to-assistant fit ("Works with"). Elements are the reserved key 'standalone'
  // or another master_assistants.role_key, which renders as that assistant's current name. Editorial
  // and admin-owned, not derived from code. SQL: db/assistant-works-with.sql.
  worksWith: jsonb("works_with").notNull().default([]),
  video: jsonb("video"),                                           // {url, title, poster} | null; null url = placeholder slot
  comingSoon: boolean("coming_soon").notNull().default(false),
  // US-AUD-2.3.1 SC2: task completions required to unlock early access (null = no milestone gate)
  milestoneTasksRequired: integer("milestone_tasks_required").default(25),
  isActive: boolean("is_active").notNull().default(true),
  // US-ADM-4.1.1: Lifecycle state machine — draft|review|beta|live|deprecated|archived
  lifecycleState: text("lifecycle_state").notNull().default("draft"),
  // Points to the current active assistant_versions row
  // US-DB-1.2.1: AnyPgColumn callback required — assistantVersions is defined after masterAssistants (circular reference)
  currentVersionId: integer("current_version_id").references((): AnyPgColumn => assistantVersions.id, { onDelete: "set null" }),
  // For deprecated assistants — ID of the recommended replacement (self-reference)
  replacementAssistantId: integer("replacement_assistant_id").references((): AnyPgColumn => masterAssistants.id, { onDelete: "set null" }),
  // US-GDPR-1.2.1: Confirms the Article 52 special-category refusal clause is present
  // in this assistant's current system prompt version. Set true by admin on version create.
  specialCategoryClauseEnabled: boolean("special_category_clause_enabled").notNull().default(false),
  // US-GOV-1.1.1: EU AI Act risk classification — minimal | limited | high_risk_borderline | high_risk
  riskClassification: text("risk_classification").notNull().default("limited"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  check("master_assistants_lifecycle_check", sql`${t.lifecycleState} IN ('draft', 'review', 'beta', 'live', 'deprecated', 'archived')`),
]);

// Assistant capability catalog — which capability keys exist, how they're labelled and grouped.
// (SQL: db/assistant-content.sql; seed: db/seed-assistant-content.ts). Metadata only: the VALUES live
// in assistant_features (one row per master_assistant × key). Mirrors the plan_features pattern, and
// replaces the hardcoded ASSISTANT_FEATURES list that used to live in src/config/assistant-features.ts,
// so adding a capability no longer needs a deploy. Admins edit these via Master Data → Assistant
// Features. No analogue of plans.feature_overrides: capability changes have no subscriber cohort.
export const assistantFeatureDefs = pgTable("assistant_feature_defs", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),                    // e.g. 'ai_image_generation'
  label: text("label").notNull(),                         // matrix column header
  description: text("description"),                       // column tooltip / admin help text
  category: text("category").notNull(),                   // matrix section header: 'Media' | 'Engagement' | ...
  displayOrder: integer("display_order").notNull().default(0),
  isEnabled: boolean("is_enabled").notNull().default(true), // false = globally disabled (hidden, treated as off)
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Per-assistant feature capabilities — admin-managed, keyed by assistant TYPE.
// One row per (master_assistant, feature_key); absent row = disabled. Feature keys are the
// enabled rows of assistant_feature_defs. Gates user-facing capabilities
// (e.g. AI image/video generation) via src/utils/assistant-capabilities.ts.
// DDL + SMM seed: db/assistant-features.sql (apply manually — no db:push).
export const assistantFeatures = pgTable("assistant_features", {
  id: serial().primaryKey(),
  masterAssistantId: integer("master_assistant_id").notNull().references(() => masterAssistants.id, { onDelete: "cascade" }),
  featureKey: text("feature_key").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  unique("assistant_features_master_feature_key").on(t.masterAssistantId, t.featureKey),
]);

// US-ADM-4.1.1: Immutable version history for master assistant prompts/config
export const assistantVersions = pgTable("assistant_versions", {
  id: serial().primaryKey(),
  assistantId: integer("assistant_id").notNull().references(() => masterAssistants.id, { onDelete: "cascade" }),
  versionNumber: integer("version_number").notNull(),
  systemPrompt: text("system_prompt"),
  config: jsonb("config"),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  changeNote: text("change_note").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  unique("assistant_versions_assistant_id_version_number_key").on(t.assistantId, t.versionNumber),
]);

// US-GOV-1.1.1: Risk assessments for high-risk EU AI Act assistants
export const riskAssessments = pgTable("risk_assessments", {
  id: serial().primaryKey(),
  masterAssistantId: integer("master_assistant_id").notNull().references(() => masterAssistants.id, { onDelete: "cascade" }),
  // Workspace org that submitted the assessment (null = global/platform-level)
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  assessmentVersion: text("assessment_version").notNull().default("1.0"),
  assessorId: integer("assessor_id").references(() => users.id, { onDelete: "set null" }),
  assessedAt: timestamp("assessed_at").defaultNow().notNull(),
  findings: text("findings"),
  approvalStatus: text("approval_status").notNull().default("pending"), // pending | approved | rejected
  approvedById: integer("approved_by_id").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Waitlist table — interest signups for coming-soon assistant roles
export const waitlist = pgTable("waitlist", {
  id: serial().primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  masterAssistantId: integer("master_assistant_id").notNull().references(() => masterAssistants.id, { onDelete: "cascade" }),
  source: text("source").notNull().default("public"), // 'public' | 'registered'
  notified: boolean("notified").notNull().default(false),
  // US-AUD-5.1.1 SC1/SC2: referral programme fields
  referralCode: text("referral_code").unique(),           // 8-char alphanumeric, generated on signup
  queuePositionBonus: integer("queue_position_bonus").notNull().default(0), // negative = moves forward; deducted from raw position
  day1AccessGranted: boolean("day1_access_granted").notNull().default(false), // SC3: 3 referrals
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  emailRoleUnique: unique("waitlist_email_role_unique").on(t.email, t.masterAssistantId),
}));

// ── Waitlist Referrals — US-AUD-5.1.1 SC2/SC5 ────────────────────────────────
// Tracks each referral event: who referred whom for which assistant.
export const waitlistReferrals = pgTable("waitlist_referrals", {
  id: serial().primaryKey(),
  referralCode: text("referral_code").notNull(),           // code that was used
  referrerId: integer("referrer_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  referredEmail: text("referred_email").notNull(),          // email of the person who used the link
  masterAssistantId: integer("master_assistant_id").notNull().references(() => masterAssistants.id, { onDelete: "cascade" }),
  convertedAt: timestamp("converted_at"),                   // null = pending; set when referred user joins
  referrerIpHash: text("referrer_ip_hash"),                 // SC5: hashed IP for self-referral detection
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── User Referrals — US-GAP-8.2 ──────────────────────────────────────────────
// Tracks referral relationships: who referred whom, status, and reward.
export const userReferrals = pgTable("user_referrals", {
  id: serial().primaryKey(),
  referrerId: integer("referrer_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  referredUserId: integer("referred_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  referralCode: text("referral_code").notNull(),          // the code that was used
  status: text("status").notNull().default("pending"),    // 'pending' | 'qualified' | 'rewarded' | 'spent' | 'partner' (partner track — cash, no token; partner-ledger.ts)
  qualifiedAt: timestamp("qualified_at"),                 // when referred user made first paid invoice
  rewardedAt: timestamp("rewarded_at"),                   // when £10 credit was applied
  stripeBalanceTxId: text("stripe_balance_tx_id"),        // Stripe customer balance transaction id
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  uniqueReferred: unique("user_referrals_referred_unique").on(t.referredUserId),
}));

// ── Referral Invites — sent-invite lifecycle tracking ────────────────────────
// Records each referral link emailed to a friend so the sender can see "invited —
// awaiting sign-up" in their Referral Activity BEFORE the friend registers (a
// user_referrals row, which requires referred_user_id, can only exist post-signup).
// On registration via the link, the matching invite is marked 'accepted' and linked.
export const referralInvites = pgTable("referral_invites", {
  id: serial().primaryKey(),
  referrerId: integer("referrer_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  email: text("email").notNull(),                          // invited friend's email (stored lowercased)
  referralCode: text("referral_code").notNull(),           // the code that was shared
  status: text("status").notNull().default("invited"),     // 'invited' | 'accepted'
  acceptedUserId: integer("accepted_user_id").references(() => users.id, { onDelete: "set null" }),
  sentAt: timestamp("sent_at").defaultNow().notNull(),
  acceptedAt: timestamp("accepted_at"),
}, (t) => [
  unique("referral_invites_referrer_email_unique").on(t.referrerId, t.email),
  index("referral_invites_referrer_idx").on(t.referrerId),
]);

// ── Relationship-Building Checklist (AC6, SMM) ───────────────────────────────
// Per-assistant daily engagement actions, generated from the blueprint and ticked
// off by the user. Lazily generated on first view of a new day. See
// db/relationship-building-tasks.sql and netlify/functions/relationship-checklist.ts.
export const relationshipBuildingTasks = pgTable("relationship_building_tasks", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  taskDate: date("task_date").notNull(),                 // the day this item belongs to (UTC)
  title: text("title").notNull(),                        // short imperative action
  description: text("description"),                      // one-line guidance / why it matters
  category: text("category"),                            // 'engagement' | 'outreach' | 'community' | 'follow_up'
  sortOrder: integer("sort_order").notNull().default(0),
  completed: boolean("completed").notNull().default(false),
  completedAt: timestamp("completed_at"),
  completedBy: integer("completed_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("relationship_building_tasks_assistant_date_idx").on(t.assistantId, t.taskDate),
  index("relationship_building_tasks_org_idx").on(t.organisationId),
  uniqueIndex("relationship_building_tasks_unique").on(t.assistantId, t.taskDate, t.title),
]);

// ── Multi-Agent Orchestration (Epic 4) — cross-assistant workflow links ──
// One directed hand-off rule: when source_assistant fires source_event, hand off to
// target_assistant to do target_action. Definition + visualisation only for now (no runtime
// consumer yet). Owner-path + manual org filter (no RLS) — same as content_rules. See db/orchestrations.sql.
export const orchestrationLinks = pgTable("orchestration_links", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sourceAssistantId: integer("source_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  sourceEvent: text("source_event").notNull(),           // 'drafts_a_post' | 'publishes_a_post' | 'completes_a_task'
  targetAssistantId: integer("target_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  targetAction: text("target_action").notNull(),         // freeform, e.g. "design the visual"
  isActive: boolean("is_active").notNull().default(true),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("orchestration_links_org_idx").on(t.organisationId),
  index("orchestration_links_source_idx").on(t.sourceAssistantId),
  index("orchestration_links_target_idx").on(t.targetAssistantId),
  uniqueIndex("orchestration_links_unique").on(t.sourceAssistantId, t.sourceEvent, t.targetAssistantId, t.targetAction),
]);

// ── Orchestration runtime (Phase 5) — audit log of fired hand-offs ──
// One row per firing. UNIQUE(link_id, source_post_id) makes hand-off firing idempotent.
// See db/orchestration-runs.sql.
export const orchestrationRuns = pgTable("orchestration_runs", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  linkId: integer("link_id").references(() => orchestrationLinks.id, { onDelete: "set null" }),
  sourceAssistantId: integer("source_assistant_id"),
  targetAssistantId: integer("target_assistant_id"),
  sourceEvent: text("source_event").notNull(),
  sourcePostId: integer("source_post_id"),               // the post whose draft/publish triggered the hand-off
  targetJobId: text("target_job_id"),                    // content_generation_jobs.job_id enqueued for the target
  status: text("status").notNull().default("handed_off"), // 'handed_off' | 'skipped'
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("orchestration_runs_org_idx").on(t.organisationId),
  index("orchestration_runs_link_idx").on(t.linkId, t.createdAt),
  uniqueIndex("orchestration_runs_unique").on(t.linkId, t.sourcePostId),
]);

// ── Reward Redemptions — Referral Program Expansion ──────────────────────────
// Audit trail + double-spend guard for the referral token vault. Each row records
// a redemption: 'free_month' (1 token → one month of the plan as Stripe credit, since
// 2026-10-20); legacy rows 'credit_10' (1 token → £10 Stripe credit) or 'free_assistant'
// (5 tokens → +1 bonus_assistants). availableTokens = matured qualified referrals
// minus SUM(tokensSpent) here. Written only by owner-role backend functions, so it
// stays out of the RLS crown-jewels set (like user_referrals).
export const rewardRedemptions = pgTable("reward_redemptions", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  type: text("type").notNull(),                  // 'free_month' | legacy 'credit_10' | 'free_assistant'
  tokensSpent: integer("tokens_spent").notNull(),
  stripeBalanceTxId: text("stripe_balance_tx_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("reward_redemptions_user_idx").on(t.userId),
]);

// ── Reward Audits — Gamification & Engagement (AC4.2.1) ──────────────────────
// Every milestone reward grant is logged here. The unique (organisation_id,
// trigger_event) constraint doubles as the milestone dedup: a milestone fires
// once per workspace, which also prevents double token/beta grants.
export const rewardAudits = pgTable("reward_audits", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  rewardType: text("reward_type").notNull(),       // 'referral_token' | 'beta_access'
  triggerEvent: text("trigger_event").notNull(),   // e.g. 'milestone:100_leads' | 'milestone:50_hours'
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  unique("reward_audits_org_trigger_unique").on(t.organisationId, t.triggerEvent),
  index("reward_audits_created_idx").on(t.createdAt),
]);

// ── Security Audits — Explicit AI Refusal & Moderation (US2 AC2.3) ───────────
// Records prompts hard-blocked by the OpenAI Moderation pre-check, so admins can
// review accounts repeatedly attempting severe-violation content. Owner-role access
// only (written by backend functions) → not in the RLS crown-jewels set.
export const securityAudits = pgTable("security_audits", {
  id: serial().primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "set null" }),
  source: text("source").notNull(),                      // entry point, e.g. 'quality-review' | 'generate-post'
  flaggedCategories: jsonb("flagged_categories").notNull(), // string[] of moderation categories
  promptExcerpt: text("prompt_excerpt"),                 // first ~200 chars for review context
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("security_audits_user_idx").on(t.userId),
  index("security_audits_created_idx").on(t.createdAt),
]);

// US-HELP-1.3.1: Help articles for the public Help Center
export const helpArticles = pgTable('help_articles', {
  id: uuid('id').defaultRandom().primaryKey(),
  category: text('category').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  title: text('title').notNull().unique(),
  contentMd: text('content_md').notNull(),
  isPublished: boolean('is_published').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index('idx_help_articles_category').on(t.category, t.sortOrder),
]);
// Audit logs table — immutable ledger for system compliance and tracking
export const auditLogs = pgTable("audit_logs", {
  id: serial().primaryKey(),
  userId: integer("user_id").references(() => users.id), // Can be null for system-level events
  actionType: text("action_type").notNull(), // e.g., 'CREATE', 'UPDATE', 'DELETE'
  resourceType: text("resource_type").notNull(), // e.g., 'users', 'user_profiles'
  resourceId: text("resource_id").notNull(), // The ID of the affected row (stored as text for flexibility)
  previousState: jsonb("previous_state"),
  newState: jsonb("new_state"),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  // The goal optimizer's once-a-night guard reads its own rows by assistant and time (autonomous-goal-optimizer.ts).
  // db/z-audit-logs-goal-optimizer-index.sql — built CONCURRENTLY, both DBs.
  index("audit_logs_autonomous_optimize_idx").on(t.resourceId, t.createdAt).where(sql`action_type = 'AUTONOMOUS_OPTIMIZE'`),
]);
// Brandassets

// Workspace Assets table — Centralized knowledge base for AI Assistant RAG pipeline
export const workspaceAssets = pgTable("workspace_assets", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
  uploaderId: integer("uploader_id")
      .references(() => users.id, { onDelete: "set null" }),

  name: text("name").notNull(),
  // Written verbatim from the client's `assetType` in storage-request-upload.ts, validated only
  // against that file's MIME_ALLOWLIST keys: brand_logo | brand_document | social_image |
  // voice_recording | generated_content | other. (Some older rows hold 'file' | 'url' | 'text'.)
  // No CHECK constraint, so this list lives in code — do not assume a value cannot occur here.
  // ⚠️ These ids are NOT content_assets ids; see src/utils/release-post-media.ts.
  assetType: text("asset_type").notNull(),
  category: text("category").notNull(),

  // NEW COLUMNS FOR TEXT RULES ENGINE
  isActive: boolean("is_active").default(true).notNull(),
  priority: integer("priority").default(0).notNull(),

  storageUrl: text("storage_url"),
  externalUrl: text("external_url"),
  extractedText: text("extracted_text"),
  // US-STOR-1.1.1 AC14: R2 object-storage lifecycle is `pending` → `confirmed` → `deleted`
  // (default `pending`). This table is dual-purpose: the RAG knowledge-base pipeline also uses
  // `processing` → `ready` for text/URL assets that never touch R2. The CHECK constraint below
  // enforces the full set of valid states for both lifecycles.
  status: text("status").notNull().default("pending"),

  // US-STOR-1.1.1 AC14: R2 object storage fields
  r2Key: text("r2_key"),                               // full R2 object key — never returned in API responses (AC15)
  mimeType: text("mime_type"),
  fileSizeBytes: integer("file_size_bytes"),
  originalFilename: text("original_filename"),
  deletedAt: timestamp("deleted_at"),                  // soft-delete timestamp; null = not deleted

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.1.1: Org-level and uploader-level asset lookups
  index("workspace_assets_org_idx").on(t.organisationId),
  index("workspace_assets_uploader_idx").on(t.uploaderId),
  // US-STOR-1.1.1 AC14: enforce valid status values. R2 object lifecycle: pending|confirmed|deleted;
  // RAG knowledge-base lifecycle (text/URL assets): processing|ready|failed (set in process-asset-background.ts).
  check("workspace_assets_status_check", sql`${t.status} IN ('pending', 'confirmed', 'deleted', 'processing', 'ready', 'failed')`),
]);

// US-STOR-1.1.2 AC1: Storage usage tracker — one row per org, updated atomically on upload/delete
export const storageUsage = pgTable("storage_usage", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().unique()
      .references(() => organisations.id, { onDelete: "cascade" }),
  usedBytes: bigint("used_bytes", { mode: "number" }).notNull().default(0),  // db/z-client-files.sql: 32-bit stopped at 2 GB
  // AC4: tracks last time an 80% quota warning email was sent (one per 7-day window)
  quotaWarningLastSentAt: timestamp("quota_warning_last_sent_at"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
// Support Tickets Table — For user help requests and issue tracking
export const supportTickets = pgTable("support_tickets", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id")
      .references(() => organisations.id, { onDelete: "cascade" }),

  subject: text("subject").notNull(),
  category: text("category").notNull(),
  description: text("description").notNull(),

  // Status lifecycle: 'new' | 'open' | 'pending_customer' | 'resolved' | 'closed'
  status: text("status").notNull().default("open"),

  // Helpdesk fields (US7)
  priority: text("priority").notNull().default("normal"), // 'low' | 'normal' | 'high' | 'urgent'
  assignedTo: integer("assigned_to").references(() => users.id, { onDelete: "set null" }),
  firstResponseAt: timestamp("first_response_at"),
  resolvedAt: timestamp("resolved_at"),
  closedAt: timestamp("closed_at"),
  slaBreachedAt: timestamp("sla_breached_at"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Ticket Replies Table — threaded conversation history for each support ticket (US7)
export const ticketReplies = pgTable("ticket_replies", {
  id: serial("id").primaryKey(),
  ticketId: integer("ticket_id")
      .notNull()
      .references(() => supportTickets.id, { onDelete: "cascade" }),
  authorId: integer("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  body: text("body").notNull(),
  // isInternal: true = private note (yellow, not emailed to customer)
  isInternal: boolean("is_internal").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Lead Replies Table — threaded correspondence for a CRM lead / contact request (db/lead-replies.sql).
// Mirrors ticketReplies but for the leads pipeline, where the "customer" may be an anonymous
// prospect (contact form / inbound email) with no users row — so authorId is nullable and
// direction records who sent it. Inbound emails land here via the inbound-email webhook;
// admin replies are emailed out (Sales Pipeline reply box). Internal notes never leave the CRM.
export const leadReplies = pgTable("lead_replies", {
  id: serial("id").primaryKey(),
  leadId: integer("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
  // 'inbound'  = from the prospect (contact form / received email)
  // 'outbound' = admin reply emailed to the prospect
  // 'internal' = private admin note (never emailed)
  direction: text("direction").notNull().default("inbound"),
  // Admin author for outbound/internal; null for inbound (anonymous prospect).
  authorId: integer("author_id").references(() => users.id, { onDelete: "set null" }),
  body: text("body").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Issue Reports Table — testing-phase "Report an Issue" submissions (db/issue-reports.sql).
// Captures the user's description, WHERE they were when they reported (sourceLocation/
// sourceUrl) and an optional screenshot stored inline as a base64 data URL. Stored against
// the user so they can track progress; the admin owner is emailed on every new report.
export const issueReports = pgTable("issue_reports", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id")
      .references(() => organisations.id, { onDelete: "cascade" }),
  // NULL for an automatic incident (source 'system' | 'suspected', db/z-platform-incidents.sql): no
  // reporter, so it never reaches a user's own list or a status-change notification.
  userId: integer("user_id")
      .references(() => users.id, { onDelete: "cascade" }),

  description: text("description").notNull(),
  sourceLocation: text("source_location"),   // in-app view/route the user came from
  sourceUrl: text("source_url"),             // full URL at time of report
  userAgent: text("user_agent"),

  // Optional screenshot — data URL (data:image/png;base64,…), no object-storage dependency.
  imageData: text("image_data"),
  imageMime: text("image_mime"),

  // 'reported' | 'backlog' | 'on_hold' | 'fix_in_progress' | 'merge' | 'fixed_ready_to_test' | 'more_info_required' | 'closed' | 'roadmap'
  status: text("status").notNull().default("reported"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  resolvedAt: timestamp("resolved_at"),      // set when the user confirms the fix (status=closed)

  // "Pass to Developer" AI auto-fix handoff (see db/issue-reports.sql).
  // null | 'queued' | 'in_progress' | 'completed' | 'failed'
  devHandoffStatus: text("dev_handoff_status"),
  devHandoffAt: timestamp("dev_handoff_at"),
  devBranch: text("dev_branch"),             // branch the runner pushed the fix to
  devPrUrl: text("dev_pr_url"),              // PR opened by the runner
  devResult: text("dev_result"),             // AI summary of the fix (or failure reason)

  // Which runner currently holds this issue (fix or merge claim), and when it claimed it.
  // Multiple runners drain the queue concurrently; these let the admin portal show who is
  // working what, and flag a claim that's outlived a normal fix as a possibly-dead runner.
  devRunnerId: text("dev_runner_id"),
  devRunnerHeartbeat: timestamp("dev_runner_heartbeat"),

  // DB migration the fix needs, run from the ticket against staging Neon (see SQL file).
  devSql: text("dev_sql"),                   // idempotent SQL the AI proposed
  devSqlStatus: text("dev_sql_status"),      // null | 'pending' | 'applied' | 'failed'
  devSqlResult: text("dev_sql_result"),      // DB feedback from the run
  devSqlRanAt: timestamp("dev_sql_ran_at"),

  // Merge of the fix PR to staging — requested from the ticket (super-admin) and performed
  // in GitHub Actions (merge-to-staging.yml, src/utils/issue-cloud-merge.ts). The issue only
  // moves on once merged (and any migration applied). null | 'ready' | 'merging' | 'merged' | 'failed'.
  // 'queued' | 'conflict_queued' | 'conflict_resolving' belonged to the retired laptop runner and are
  // no longer set (db/z-retire-laptop-runner.sql releases any left over).
  devMergeStatus: text("dev_merge_status"),
  devMergedAt: timestamp("dev_merged_at"),
  devMergeResult: text("dev_merge_result"),  // gh output / error from the merge attempt

  // Promotion of the staging-verified fix to production — requested from the ticket
  // (super-admin "Push to prod") and performed by the local watcher, which pushes
  // staging → main (prod deploys from main). null | 'queued' | 'promoting' | 'promoted' | 'failed'
  devProdStatus: text("dev_prod_status"),
  devProdAt: timestamp("dev_prod_at"),
  devProdResult: text("dev_prod_result"),    // git/gh output or error from the promotion
  // ⚠️ db/z-platform-incidents.sql adds source / fingerprint / fingerprint_day / occurrences /
  // last_seen_at / incident_context. Deliberately NOT declared here: Drizzle names every declared
  // column in an INSERT, so declaring them would break "Report an Issue" on any database the SQL
  // hasn't reached. Read and written raw, behind incidentColumnsReady() (src/utils/platform-incident.ts).
}, (t) => [
  index("issue_reports_user_idx").on(t.userId, t.createdAt),
  index("issue_reports_org_idx").on(t.organisationId),
  index("issue_reports_status_idx").on(t.status, t.createdAt),
  index("issue_reports_handoff_idx").on(t.devHandoffStatus, t.devHandoffAt),
  index("issue_reports_merge_idx").on(t.devMergeStatus, t.devHandoffAt),
  index("issue_reports_prod_idx").on(t.devProdStatus, t.devHandoffAt),
]);

// Issue Report Messages Table — threaded admin status updates + user replies.
export const issueReportMessages = pgTable("issue_report_messages", {
  id: serial("id").primaryKey(),
  issueId: integer("issue_id")
      .notNull()
      .references(() => issueReports.id, { onDelete: "cascade" }),
  authorType: text("author_type").notNull(),   // 'admin' | 'user'
  authorId: integer("author_id").references(() => users.id, { onDelete: "set null" }),
  body: text("body").notNull(),
  // The status the issue was moved to alongside this message (null = plain message/reply).
  status: text("status"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("issue_report_messages_issue_idx").on(t.issueId, t.createdAt),
]);

// Feature Roadmap Table — admin-only delivery backlog (see db/feature-roadmap.sql).
// Items are created when a feature-request issue is promoted (source='issue', issue_id set)
// or added directly by an admin (source='manual'). Prioritised by `priority` + manual drag
// `sortOrder` (lower = higher on the board).
export const featureRoadmap = pgTable("feature_roadmap", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  // 'critical' | 'high' | 'medium' | 'low'
  priority: text("priority").notNull().default("medium"),
  // 'planned' | 'in_progress' | 'shipped' | 'declined'
  status: text("status").notNull().default("planned"),
  // Manual drag-rank within the board; lower sorts higher.
  sortOrder: integer("sort_order").notNull().default(0),
  // 'manual' | 'issue'
  source: text("source").notNull().default("manual"),
  issueId: integer("issue_id").references(() => issueReports.id, { onDelete: "set null" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("feature_roadmap_order_idx").on(t.status, t.sortOrder),
  index("feature_roadmap_issue_idx").on(t.issueId),
]);

// Feature Requests & Roadmap — unified, user-facing feature voting + admin roadmap.
// See db/feature-requests.sql. Supersedes feature_roadmap (which it migrates in): adds
// public submission, a moderation queue, voting, LLM-enhanced admin workflow and a
// Year/Quarter Gantt. Status/category/priority/source are mirrored by SQL CHECK constraints
// and the SoT in src/utils/feature-requests.ts.
export const featureRequests = pgTable("feature_requests", {
  id: serial("id").primaryKey(),
  // Who raised it. The original reporter for issue-promoted items (so status-change
  // notifications reach them); NULL only for purely admin/manual-originated items.
  submittedBy: integer("submitted_by").references(() => users.id, { onDelete: "set null" }),
  // Submitter's org for context (the board is global/cross-tenant).
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "set null" }),
  // Live (admin-editable) text shown on the public board.
  title: text("title").notNull(),
  description: text("description"),
  // The submitter's raw original text, preserved so "Enhance with AI" works from their words.
  submitterDescription: text("submitter_description"),
  // 'app_core' | 'existing_assistant' | 'new_assistant'
  category: text("category").notNull().default("app_core"),
  // CATALOGUE ROLE slug when category='existing_assistant' (not a tenant instance).
  assistantRef: text("assistant_ref"),
  // Work-item breakdown: 'epic' | 'feature' | 'user_story' | 'acceptance_criteria'.
  itemType: text("item_type").notNull().default("feature"),
  // Optional parent for the Epic → Feature → User Story → Acceptance Criteria hierarchy.
  parentId: integer("parent_id").references((): AnyPgColumn => featureRequests.id, { onDelete: "set null" }),
  // pending_review | under_review | open | planned | brief_ready | in_progress | released | declined | duplicate
  status: text("status").notNull().default("pending_review"),
  // 'critical' | 'high' | 'medium' | 'low'
  priority: text("priority").notNull().default("medium"),
  // Gantt placement, e.g. '2026-Q3'.
  targetQuarter: text("target_quarter"),
  // The execution brief for Claude to build from (status='brief_ready' and later). Optionally
  // AI-drafted from title/description via ?action=draft-brief.
  brief: text("brief"),
  // Manual drag-rank within the admin board; lower sorts higher.
  sortOrder: integer("sort_order").notNull().default(0),
  // Denormalised vote tally (feature_request_votes is the source of truth).
  voteCount: integer("vote_count").notNull().default(0),
  // 'user' (moderated) | 'manual' (admin) | 'issue' (promoted bug report)
  source: text("source").notNull().default("user"),
  issueId: integer("issue_id").references(() => issueReports.id, { onDelete: "set null" }),
  // Duplicate handling: the request this one was merged into (status='duplicate').
  mergedIntoId: integer("merged_into_id").references((): AnyPgColumn => featureRequests.id, { onDelete: "set null" }),
  reviewedBy: integer("reviewed_by").references(() => users.id, { onDelete: "set null" }),
  reviewedAt: timestamp("reviewed_at"),
  // Set when status first becomes 'released'; powers the avg-wait metric.
  releasedAt: timestamp("released_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("feature_requests_status_idx").on(t.status, t.voteCount),
  index("feature_requests_board_idx").on(t.status, t.sortOrder),
  index("feature_requests_submitter_idx").on(t.submittedBy, t.createdAt),
  index("feature_requests_quarter_idx").on(t.targetQuarter),
  index("feature_requests_issue_idx").on(t.issueId),
  index("feature_requests_parent_idx").on(t.parentId),
]);

// One row per (feature, user). UNIQUE enforces "one upvote per user"; toggling deletes the row.
export const featureRequestVotes = pgTable("feature_request_votes", {
  id: serial("id").primaryKey(),
  featureId: integer("feature_id").notNull().references(() => featureRequests.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  unique("feature_request_votes_unique").on(t.featureId, t.userId),
  index("feature_request_votes_user_idx").on(t.userId),
  index("feature_request_votes_feature_idx").on(t.featureId),
]);

// AI Model Config Table — runtime routing rules; admin-editable without deploys (US13)
export const aiModelConfig = pgTable("ai_model_config", {
  id: serial("id").primaryKey(),
  // Logical slot: 'primary' | 'fallback' | 'moderation'
  slot: text("slot").notNull().unique(),
  provider: text("provider").notNull().default("openai"), // 'openai' | 'anthropic' | 'google'
  model: text("model").notNull(),                         // e.g. 'gpt-4o' | 'claude-3-5-sonnet-20241022'
  isActive: boolean("is_active").notNull().default(true),
  // Optional per-slot spend cap (USD cents per month); null = unlimited
  monthlyBudgetCents: integer("monthly_budget_cents"),
  updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  check("ai_model_config_provider_check", sql`${t.provider} IN ('openai', 'anthropic', 'google')`),
]);
// User Notifications Table — Global feed for alerts, tickets, and billing
// DEPRECATED (US-DB-1.2.1 ADR-001): userNotifications duplicates the notifications table.
// Canonical table is notifications (above). All new writes/reads must use notifications.
// Remove this table after all legacy callers are migrated.
export const userNotifications = pgTable("user_notifications", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),

  title: text("title").notNull(),
  message: text("message").notNull(),
  type: text("type").notNull(), // e.g., 'ticket_created', 'billing_alert'
  referenceId: text("reference_id"), // e.g., The specific Ticket ID

  isRead: boolean("is_read").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.1.1: Notification inbox query — userId + isRead + createdAt
  index("user_notifications_user_read_idx").on(t.userId, t.isRead, t.createdAt),
]);
// Onboarding Drafts Table — Stores auto-save progress for incomplete setups.
// Multi-row: a user (and org) may have several in-progress assistant drafts at once,
// each rendered as an "Onboarding" card. (Previously keyed by user_id = one draft/user.)
export const onboardingDrafts = pgTable("onboarding_drafts", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // Org that owns the draft — lets the My Team view list drafts org-wide. Nullable so legacy
  // rows survive the migration; populated on create going forward.
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  currentStep: integer("current_step").default(2).notNull(),
  onboardingPath: text("onboarding_path").notNull(),
  // Card metadata: role icon key + chosen name (null → "Unnamed {Role}").
  roleKey: text("role_key"),
  displayName: text("display_name"),
  draftData: jsonb("draft_data").default({}).notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  // Tracks when the last abandoned-onboarding reminder was sent to avoid duplicate emails
  reminderSentAt: timestamp("reminder_sent_at"),
}, (t) => [
  index("onboarding_drafts_user_idx").on(t.userId),
  index("onboarding_drafts_org_idx").on(t.organisationId),
]);

// Content Assets Table — Media Hub (My Content)
// Stores user-uploaded images, videos, and external links for assistant use
export const contentAssets = pgTable("content_assets", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id")
      .references(() => organisations.id, { onDelete: "cascade" }),

  // Asset identity
  name: text("name").notNull(),
  // 'audio' is blog-body only and upload-only (plan §4 Phase 2). Text column by design — adding a
  // type is a validation change in content-assets.ts, never a migration.
  assetType: text("asset_type").notNull(), // 'image' | 'video' | 'audio' | 'link'
  mimeType: text("mime_type"),
  fileSize: integer("file_size"),
  // Pixel dimensions. Nullable — legacy rows and links have none. Without these the platform
  // preview's aspect-ratio check could NEVER compare anything, so it always fell through to the
  // generic "Recommended aspect ratio for this slot… verify your asset" nag, on every post with
  // media, forever. Populated on upload, on AI generation, and from the stock provider.
  // db/content-asset-dimensions.sql.
  width: integer("width"),
  height: integer("height"),
  // Playable length in seconds. NULL for images, links and legacy rows — and NULL must be read as
  // "unknown", never as zero: a router treating it as 0 would call a 40-minute film a YouTube
  // Short. Together with width/height this is what lets a format be DERIVED from the asset instead
  // of chosen by hand, including on the server, where the autonomous drafters run with no <video>
  // element to measure. db/content-asset-duration.sql.
  durationS: real("duration_s"),

  // Storage — one of these will be populated
  storageKey: text("storage_key"),
  storageUrl: text("storage_url"),
  externalUrl: text("external_url"),

  // Stock-provider sourcing (US3 AC3.2). null provider = user-uploaded asset.
  // For Pexels: externalUrl holds the CDN URL (hotlinked, never permanently hosted — AC3.1).
  provider: text("provider"),                 // 'pexels' | null
  providerAssetId: text("provider_asset_id"), // unique stock-provider asset ID (string)
  attributionName: text("attribution_name"),  // photographer name
  attributionUrl: text("attribution_url"),    // photographer profile URL

  // Lifecycle status: pending → scheduled | rejected; scheduled → posted
  status: text("status").notNull().default("pending"), // pending|scheduled|posted|rejected
  rejectionReason: text("rejection_reason"),

  // Scheduling / publication
  // DEPRECATED (US-DB-1.2.1): use scheduledPostAssets junction table. Retained for migration window.
  scheduledPostId: integer("scheduled_post_id"),
  postedAt: timestamp("posted_at"),
  rejectedAt: timestamp("rejected_at"),

  // Data retention — populated when status changes to posted/rejected
  retentionDeleteAfter: timestamp("retention_delete_after"),
  purgedAt: timestamp("purged_at"),
  // "A human touched this, so it lives in the library for good." Stamped when the user saves a
  // brand card in the review-time editor (edit-brand-card.ts) or presses Keep in My Content, and
  // read ONLY as an exemption from the unused-brand-card expiry — see
  // src/utils/brand-card-lifecycle.ts for the rule and why the exemption has to exist. NULL means
  // "never touched", which for a generated card is what puts it on the 30-day clock; for every
  // other kind of asset NULL means nothing at all, because nothing else expires this way.
  // Apply db/brand-card-lifecycle.sql by hand BEFORE deploying the code that reads this.
  libraryKeptAt: timestamp("library_kept_at"),
  // When its owner was told it is due to be deleted (src/utils/library-retention.ts). The purge
  // only takes a file told about at least 7 days earlier, and kept files never. NULL = not told.
  // Apply db/z-content-deletion-warning.sql by hand BEFORE deploying the code that reads this.
  deletionWarnedAt: timestamp("deletion_warned_at"),

  // Epic 1 (AI Media Generation): provider 'fal' rows are AI-generated. These columns power
  // the "My AI Uploads" library (US3) — prompt memory + the originating generation job.
  prompt: text("prompt"),                                   // original generation prompt (US3 AC: prompt memory)
  aspectRatio: text("aspect_ratio"),                        // '1:1' | '16:9' | '9:16' | '4:5'
  // Everything needed to re-render this asset from scratch. Only branded text cards use it today:
  // { kind:'brand_card', headline, variant, kit } — the flattened PNG records none of that, so
  // without it the review-time card editor could not reopen a user's own edits. db/brand-card-render-params.sql.
  renderParams: jsonb("render_params"),
  generationJobId: integer("generation_job_id"),            // FK to media_generation_jobs.id (nullable)

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.1.1: Org-level and user-level content asset lookups
  index("content_assets_org_idx").on(t.organisationId),
  index("content_assets_user_idx").on(t.userId),
]);

// US2 (Image Deduplication): append-only ledger of every stock-provider asset ID that has
// been committed (scheduled or published) to a post, scoped per workspace/organisation.
// The unique (organisation, provider, providerAssetId) constraint enforces the HARD "never
// reuse" rule and makes recordPostedAssets() idempotent across the schedule + publish hooks.
export const postedAssets = pgTable("posted_assets", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id")
      .references(() => users.id, { onDelete: "set null" }),   // audit: who used it
  provider: text("provider").notNull().default("pexels"),
  providerAssetId: text("provider_asset_id").notNull(),
  scheduledPostId: integer("scheduled_post_id"),               // FK to scheduledPosts.id (set null on delete)
  contentAssetId: integer("content_asset_id"),                 // FK to contentAssets.id (set null on delete)
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  unique("posted_assets_org_provider_asset_unique").on(t.organisationId, t.provider, t.providerAssetId),
  index("posted_assets_org_idx").on(t.organisationId),
]);

// Transient cache of raw Pexels search responses, keyed by normalized "query|type|page".
// Caching runs BEFORE per-org dedup (filterUnique), so it never breaks the never-reuse rule.
// Short TTL (PEXELS_CACHE_TTL_MS in src/utils/pexels.ts). db/pexels-search-cache.sql.
export const pexelsSearchCache = pgTable("pexels_search_cache", {
  queryKey: text("query_key").primaryKey(),
  candidates: jsonb("candidates").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("pexels_search_cache_created_idx").on(t.createdAt),
]);

// Guided tour voice narration cache (issue #161) — static TOUR_STEPS copy synthesized once via
// OpenAI TTS and reused for every user, keyed by a hash of text + voice. db/tour-narration-cache.sql.
export const tourNarrationCache = pgTable("tour_narration_cache", {
  textHash: text("text_hash").primaryKey(),
  voice: text("voice").notNull(),
  audioBase64: text("audio_base64").notNull(),
  mimeType: text("mime_type").notNull().default("audio/mpeg"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// Invoices table — one row per generated invoice, created on every successful payment
export const invoices = pgTable("invoices", {
  id: serial().primaryKey(),
  userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id")
      .references(() => organisations.id, { onDelete: "cascade" }),
  planId: integer("plan_id")
      .references(() => plans.id, { onDelete: "set null" }),
  invoiceNumber: text("invoice_number").notNull().unique(),
  issueDate: timestamp("issue_date").notNull().defaultNow(),
  billingPeriodStart: timestamp("billing_period_start"),
  billingPeriodEnd: timestamp("billing_period_end"),
  planName: text("plan_name").notNull(),
  subtotal: numeric("subtotal", { precision: 12, scale: 2 }).notNull(),
  taxRate: numeric("tax_rate", { precision: 5, scale: 4 }).notNull().default('0'),
  taxAmount: numeric("tax_amount", { precision: 12, scale: 2 }).notNull().default('0'),
  total: numeric("total", { precision: 12, scale: 2 }).notNull(),
  currency: text("currency").notNull().default("GBP"),
  status: text("status").notNull().default("paid"),   // 'paid' | 'void' | 'refunded'
  stripeInvoiceId: text("stripe_invoice_id"),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  check("invoices_currency_check", sql`${t.currency} IN ('GBP', 'EUR', 'USD')`),
  // US-DB-1.1.1: Org-level and user-level invoice lookups
  index("invoices_org_idx").on(t.organisationId),
  index("invoices_user_idx").on(t.userId),
]);

// Scheduled Posts Table — Content Calendar & Post Governance
export const scheduledPosts = pgTable("scheduled_posts", {
  id: serial("id").primaryKey(),
  assistantId: integer("assistant_id")
      .references(() => aiAssistants.id, { onDelete: "set null" }),
  userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id")
      .references(() => organisations.id, { onDelete: "cascade" }),

  // Publishing logistics
  platform: text("platform").notNull(),         // facebook|instagram|linkedin|x
  postFormat: text("post_format").notNull(),     // text|image|carousel|reel|story|thread|video
  // The chosen POST FORMAT from src/config/post-formats.ts — 'ig_reel', 'li_document', 'x_poll'…
  // Deliberately a NEW column rather than reusing post_format above: that one is a loose media
  // descriptor several publishers already branch on (publish-instagram tests it for 'reel'|'video'),
  // so overloading it with 29 new values would change behaviour everywhere it is read. NULL means a
  // legacy post from before the catalogue — those stay schedulable and publish exactly as they did.
  // See db/post-format-key.sql.
  formatKey: text("format_key"),
  publishDate: timestamp("publish_date").notNull(),
  publishedAt: timestamp("published_at"),
  platformPostId: text("platform_post_id"),      // external ID after publish
  platformPostUrl: text("platform_post_url"),    // live URL after publish
  // The account that actually published it (LinkedIn: urn:li:organization:<id> for a Page). Set by
  // publish-social-posts.ts; connection_id can't say, since reconnect updates the row in place.
  // db/z-scheduled-posts-author.sql — ⚠️ must be on a database BEFORE this code: every select on
  // scheduledPosts names this column.
  platformAuthorUrn: text("platform_author_urn"),

  // Content & creative
  caption: text("caption"),
  // DEPRECATED (US-DB-1.2.1): use scheduledPostAssets junction table for all new queries.
  // Retained until one-time migration script populates scheduledPostAssets from existing rows; drop after migration.
  contentAssetIds: jsonb("content_asset_ids").default([]),
  // User-authored text overlays composited onto the post image (see db/post-image-overlays.sql).
  // image_overlays is the editable design; overlay_base_asset_id is the clean pre-bake image so a
  // re-edit composites onto the original, not an already-flattened one.
  imageOverlays: jsonb("image_overlays"),
  overlayBaseAssetId: integer("overlay_base_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
  // The picture the drafter attached (db/z-campaign-picture-counts.sql). A campaign picture may replace the
  // post's media only while it still carries exactly this asset — a picture the user chose is never replaced.
  autoMediaAssetId: integer("auto_media_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
  // Timed audio on the post — voice notes and sound, modelled exactly like imageOverlays above:
  // [{ id, assetId, startS?, endS?, volume, fadeInS, fadeOutS }], absent bounds meaning the whole
  // post. Any audio at all forces a server-side render (a still with sound is not a post any
  // platform accepts, so an image + audio has to become an mp4). See src/lib/audio-overlays.ts and
  // db/post-audio-overlays.sql.
  audioOverlays: jsonb("audio_overlays"),
  // The edit list — what the user did to their footage before any platform was involved:
  // { clips: [{ id, assetId, inS?, outS?, gain? }], targetRatio?, frames? }. Deliberately NOT
  // scheduled_post_assets: attachRenderedVideo() deletes every junction row for the post, so the
  // junction table means "what publishes" and this means "what the user assembled". Phase 1 honours
  // clips[0] and its trim; the rest is stored and ignored until later phases. See
  // src/lib/video-edit.ts, db/post-video-edit.sql and docs/video-editing-plan.md.
  videoEdit: jsonb("video_edit"),
  // Phase 4 video overlays: gates publishing while a video's timed text is being rendered by Remotion
  // Lambda. null = nothing to render (photo, or video with no overlays); 'pending'|'rendering' = a
  // render is in flight (publish must wait); 'done' = the overlaid video is attached; 'failed' = the
  // render errored (surfaced to the reviewer). See db/post-render-jobs.sql.
  renderStatus: text("render_status"),
  // Per-post opt-out for the EU AI Act Art. 50 disclosure footer. The footer is on by default (org
  // setting); a reviewer can strip it from this single post. See db/post-disclosure-footer-optout.sql
  // + toggle-post-disclosure.ts.
  disclosureFooterDisabled: boolean("disclosure_footer_disabled").notNull().default(false),
  linkUrl: text("link_url"),
  ctaText: text("cta_text"),
  hashtags: text("hashtags"),                    // space-separated or newline-separated
  mentions: text("mentions"),
  utmParams: text("utm_params"),

  // Workflow & governance
  // Status: draft | pending_approval | in_review | approved | scheduled | publishing | published | paused | failed | rejected | cancelled | missed | admin_test
  // (see scheduled_posts_status_check below / db/scheduled-posts-status-check.sql)
  status: text("status").notNull().default("draft"),
  ownerId: integer("owner_id")
      .references(() => users.id, { onDelete: "set null" }),
  ownerLabel: text("owner_label"),               // e.g. "AI: Marketing Mike" or "Jane Smith"
  isAutonomous: boolean("is_autonomous").default(false).notNull(),
  campaign: text("campaign"),
  pillar: text("pillar"),
  // The pillar record this post was drafted under (db/z-content-pillars.sql). `pillar` keeps the name.
  pillarId: integer("pillar_id").references(() => contentPillars.id, { onDelete: "set null" }),

  rejectedAt: timestamp("rejected_at"),
  rejectionReason: text("rejection_reason"),
  cancelledAt: timestamp("cancelled_at"),
  // US-SMM-2.4.2: Timestamp when post transitioned to 'missed' status
  missedAt: timestamp("missed_at"),
  // US-SMM-2.4.2: Whether a red-urgency push notification has already been sent (prevents duplicate alerts)
  redAlertSentAt: timestamp("red_alert_sent_at"),

  // US-SMM-2.2.2: structured rejection — revised post chain
  revisedFromPostId: integer("revised_from_post_id"),    // FK to scheduledPosts.id (self-ref)
  // The PUBLISHED post this draft was copied from, when the user sent an already-live post out to a
  // second platform. Distinct from both crosspost_group_id (same post, several places, at once) and
  // revised_from_post_id (this post REPLACES that one). See db/post-copied-from.sql.
  copiedFromPostId: integer("copied_from_post_id"),      // FK to scheduledPosts.id (self-ref)
  isRevised: boolean("is_revised").notNull().default(false),

  // Cross-post fan-out identity (db/crosspost-group-id.sql). A post the user asks to cross-post is
  // fanned out into one row per platform; every sibling of the SAME logical post carries the SAME
  // uuid here, stamped at fan-out time (create-manual-post / chat-orchestrator / schedule-gap-fill →
  // process-content-jobs). The Review Queue groups siblings by this id. NULL for legacy rows and any
  // standalone post — those never collapse together (each shows as its own card).
  crosspostGroupId: text("crosspost_group_id"),

  // US-GOV-2.2.1: Confidence scoring & factual claim detection
  confidenceScore: text("confidence_score"),             // 'green' | 'amber' | 'red' | null (not yet scored)
  factualClaimsCount: integer("factual_claims_count"),   // number of factual claims detected
  factualClaims: jsonb("factual_claims"),                // array of { claim, claimType, sourceAvailable }
  confidenceAssessedAt: timestamp("confidence_assessed_at"),
  confidenceAssessmentMs: integer("confidence_assessment_ms"), // duration of scoring call

  // Autopilot "publish" mode: set when a draft skipped human review (src/utils/publish-policy.ts).
  // Null for every post a human approved, and for every draft still awaiting review. Doubles as the
  // counter for the rolling-7-day unattended-publish ceiling and as the audit marker for "this went
  // out without anyone looking at it".
  autoPublishedAt: timestamp("auto_published_at"),

  // In-flight YouTube resumable-upload session { uploadUrl, total, offset } (db/youtube-upload-resume.sql).
  // A long video does not fit in one function invocation, so publish-youtube-background parks the
  // session here and the next invocation resumes from it rather than re-uploading from zero.
  // NULL = nothing in flight; cleared on success AND on terminal failure.
  youtubeUploadState: jsonb("youtube_upload_state"),

  // US-GOV-3.2.1: C2PA provenance — FK set at publish time
  provenanceContentId: text("provenance_content_id"),      // references contentProvenance.contentId

  // US-SMM-3.1.1: LLM generation job linkage
  jobId: text("job_id"),                                   // FK to contentGenerationJobs.jobId
  blueprintId: integer("blueprint_id").references(() => aiBlueprints.id, { onDelete: "set null" }),
  suggestedMediaDescription: text("suggested_media_description"),
  // Epic 3 US6: human-readable note explaining why an autonomous draft was created
  // (e.g. "Drafted to fill a 3-day gap in your Instagram schedule").
  generationReason: text("generation_reason"),
  conflictNotice: text("conflict_notice"),              // set when context prompt conflicted with a strict rule
  // Issue #55: set when a content asset attached to this post was deleted from My Content
  // (contentAssetIds is a plain jsonb array with no FK, so deletion can't cascade — this flags
  // the Review Queue instead so the user/assistant can source replacement media).
  mediaMissing: boolean("media_missing").notNull().default(false),
  mediaMissingNote: text("media_missing_note"),
  generatedAt: timestamp("generated_at"),
  // US-SMM-3.4.1: On-demand generation trigger type
  triggerType: text("trigger_type"),                       // 'on_demand' | 'scheduled' | null

  // US-SMM-3.2.1: Instagram connection
  connectionId: integer("connection_id").references(() => systemConnections.id, { onDelete: "set null" }),

  // US-CAL-5.1: AI content quality review result (cached)
  qualityReview: jsonb("quality_review"),

  // US-SMM-3.3.1/3.3.2: Publishing pipeline
  // Status extensions: 'publishing' | 'paused' | 'failed' in addition to existing statuses
  containerId: text("container_id"),                       // Instagram step-1 media container ID
  attemptCount: integer("attempt_count").notNull().default(0),
  retryAt: timestamp("retry_at"),
  failureReason: jsonb("failure_reason"),                  // { errorCode, errorMessage, errorSubcode, isRetryable }

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.1.1: Org-level and user-level scheduled post lookups
  index("scheduled_posts_org_idx").on(t.organisationId),
  index("scheduled_posts_user_idx").on(t.userId),
  // US-SMM-3.3.1: Partial index for publish queue polling
  index("scheduled_posts_publish_queue_idx").on(t.publishDate).where(sql`status = 'scheduled' AND platform = 'instagram'`),
  // 'paused_credits' is NOT a synonym for 'paused': it is the X quota park, written by
  // pauseForXCredits and selected back out by the monthly reset sweep and stripe-webhook's
  // credit-pack top-up. It was missing here and from the live constraint, which made every pause
  // a constraint violation — see db/scheduled-posts-paused-credits-status.sql.
  check("scheduled_posts_status_check", sql`${t.status} IN ('draft', 'pending_approval', 'in_review', 'approved', 'scheduled', 'publishing', 'published', 'paused', 'paused_credits', 'failed', 'rejected', 'cancelled', 'missed', 'admin_test')`),
]);

// US-SMM-PERF: Per-post social performance snapshot.
// One upserted row per published post, refreshed by ingest-instagram-insights.ts.
// Source of truth for the assistant-detail "Performance Metrics" cards
// (engagement rate, organic reach growth, click-through rate), aggregated by
// get-assistant-performance.ts. Platform-agnostic so LinkedIn/X ingesters can reuse it.
export const postInsights = pgTable("post_insights", {
  id: serial().primaryKey(),
  scheduledPostId: integer("scheduled_post_id")
      .notNull()
      .references(() => scheduledPosts.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id")
      .references(() => aiAssistants.id, { onDelete: "set null" }),
  connectionId: integer("connection_id")
      .references(() => systemConnections.id, { onDelete: "set null" }),
  platform: text("platform").notNull(),              // instagram | facebook | linkedin | x
  platformPostId: text("platform_post_id").notNull(), // external media/post id
  publishedAt: timestamp("published_at"),

  // Raw counters as returned by the platform (nulls where unsupported).
  reach: integer("reach"),
  impressions: integer("impressions"),               // deprecated on newer IG media — may be null
  likes: integer("likes"),
  comments: integer("comments"),
  shares: integer("shares"),
  saves: integer("saves"),
  totalInteractions: integer("total_interactions"),  // engagement numerator
  videoViews: integer("video_views"),
  linkClicks: integer("link_clicks"),                // null for IG organic feed — reserved for platforms that expose it

  raw: jsonb("raw"),                                 // full insights payload for debugging / future metrics
  fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // One snapshot per post — ingester upserts on this key.
  uniqueIndex("post_insights_post_uidx").on(t.scheduledPostId),
  // Per-assistant aggregation over a time window (get-assistant-performance.ts).
  index("post_insights_assistant_published_idx").on(t.assistantId, t.publishedAt),
  // Org-scoped + platform reporting.
  index("post_insights_org_platform_idx").on(t.organisationId, t.platform),
]);

// US-DB-1.2.1: Junction table replacing scheduledPosts.contentAssetIds JSONB array.
// Provides referential integrity: GDPR purge of a contentAsset now cascades correctly.
// Migration: one-time script reads scheduledPosts.contentAssetIds[] and inserts rows here;
// scheduledPosts.contentAssetIds is deprecated and will be dropped after migration.
export const scheduledPostAssets = pgTable("scheduled_post_assets", {
  scheduledPostId: integer("scheduled_post_id").notNull().references(() => scheduledPosts.id, { onDelete: "cascade" }),
  contentAssetId: integer("content_asset_id").notNull().references(() => contentAssets.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
}, (t) => [
  unique("scheduled_post_assets_pk").on(t.scheduledPostId, t.contentAssetId),
]);

// "Create Post" → Suggest an idea mode. A user-submitted post idea that the assistant should fold
// into a FUTURE scheduled/conversion draft (it is NOT drafted immediately). Consumed once, FIFO:
// process-content-jobs.ts picks the oldest 'pending' idea for an assistant when a scheduled job
// carries no context_prompt, uses it as the generation context, then marks the row 'used' with the
// resulting post id. Canonical column definitions; apply db/post-idea-suggestions.sql by hand.
export const postIdeaSuggestions = pgTable("post_idea_suggestions", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  idea: text("idea").notNull(),
  platform: text("platform"),                       // target platforms, comma-separated (facebook|instagram|linkedin|x); null === all
  // Idea lifecycle: 'pending' (awaiting use) → 'in_review' (woven into a draft now awaiting human
  // review) → 'delivered' (that draft was approved). 'discarded' = dropped by the user. 'used' is a
  // legacy synonym for 'in_review' kept for older rows.
  status: text("status").notNull().default("pending"),
  usedPostId: integer("used_post_id").references(() => scheduledPosts.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  usedAt: timestamp("used_at"),
  deliveredAt: timestamp("delivered_at"),           // set when usedPostId was approved
}, (t) => [
  index("post_idea_suggestions_assistant_status_idx").on(t.assistantId, t.status),
  index("post_idea_suggestions_used_post_idx").on(t.usedPostId),
  check("post_idea_suggestions_status_check", sql`${t.status} IN ('pending', 'in_review', 'delivered', 'used', 'discarded')`),
]);

// ── DPA Requests — US-AUD-4.1.1 SC3 ──────────────────────────────────────────
// Stores Data Processing Agreement request submissions from the /trust.html page.
// On insert: (a) email sent to platform legal contact, (b) auto-acknowledgement sent to requester.
// ── DPA Acceptances — US-GDPR-1.1.1 ─────────────────────────────────────────
// Append-only evidence of Article 28 DPA consent per organisation.
// Each row is legally admissible proof per Article 28(9).
// No application-level DELETE or UPDATE should ever touch this table.
export const dpaAcceptances = pgTable("dpa_acceptances", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  acceptedAt: timestamp("accepted_at").defaultNow().notNull(),
  version: text("version").notNull(),          // DPA version string, e.g. '1.0'
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  email: text("email").notNull(),              // email of accepting user (captured before any anonymisation)
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const dpaRequests = pgTable("dpa_requests", {
  id: serial().primaryKey(),
  name: text("name").notNull(),
  company: text("company").notNull(),
  email: text("email").notNull(),
  requestedAt: timestamp("requested_at").defaultNow().notNull(),
});

// ── Rate Limit Attempts — US-GAP-7.1.1 ───────────────────────────────────────
// Tracks request attempts per key (IP address or userId) and endpoint.
// Old rows are pruned automatically by the rate-limit utility (keep last 24h).
// key: IP address (for public endpoints) or `user:<userId>` (for auth'd endpoints)
export const rateLimitAttempts = pgTable("rate_limit_attempts", {
  id: serial().primaryKey(),
  key: text("key").notNull(),          // IP or 'user:<id>'
  endpoint: text("endpoint").notNull(), // e.g. 'register', 'login', 'onboarding', 'support'
  attemptedAt: timestamp("attempted_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.1.1: checkRateLimit called on every public endpoint — must use index scan
  index("rate_limit_key_endpoint_idx").on(t.key, t.endpoint, t.attemptedAt),
]);

// ── Referral Attribution — US-AUD-5.3.1 SC5 ──────────────────────────────────
// Records new signups that originated from an agency attribution badge link.
export const referralAttribution = pgTable("referral_attribution", {
  id: serial().primaryKey(),
  referrerOrgId: integer("referrer_org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  newUserId: integer("new_user_id").references(() => users.id, { onDelete: "set null" }),
  sourceType: text("source_type").notNull().default("agency_badge"), // 'agency_badge'
  convertedAt: timestamp("converted_at").defaultNow().notNull(),
});

// ── User Churn Signals — US-AUD-3.1.1 SC1 ────────────────────────────────────
// One row per unique signal event per user. interventionSentAt null = not yet sent.
export const userChurnSignals = pgTable("user_churn_signals", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // SC2–SC6 signal types
  signalType: text("signal_type").notNull(), // 'no_tasks_7d' | 'repeated_task_failure' | 'integration_disconnected_48h' | 'upgrade_intent_not_converted' | 'early_support_ticket'
  detectedAt: timestamp("detected_at").defaultNow().notNull(),
  interventionSentAt: timestamp("intervention_sent_at"),
  metadata: jsonb("metadata"),
});

// ── Page Events — US-AUD-3.1.1 SC5 ──────────────────────────────────────────
// Tracks significant page views for churn signal detection (Signal 4: pricing page view).
export const pageEvents = pgTable("page_events", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  pagePath: text("page_path").notNull(), // e.g. '/pricing.html'
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Win-Back Email Opt-Outs — US-GAP-4.2.1 SC5 ──────────────────────────────
// Records users who have unsubscribed from win-back email sequences.
export const winBackOptOuts = pgTable("win_back_opt_outs", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  optedOutAt: timestamp("opted_out_at").defaultNow().notNull(),
});

// ── GDPR Erasure Log — US-GAP-2.1.2 SC3 / US-GAP-2.1.1 SC5 ─────────────────
// Anonymised record retained after account deletion for compliance audit.
export const gdprErasureLog = pgTable("gdpr_erasure_log", {
  id: serial().primaryKey(),
  emailHash: text("email_hash").notNull(),                      // SHA-256 of the deleted email
  requesterType: text("requester_type").notNull(),              // 'user' | 'admin'
  requestedBy: integer("requested_by"),                         // admin userId if requester='admin'
  erasedAt: timestamp("erased_at").defaultNow().notNull(),
  metadata: jsonb("metadata"),                                  // US-GDPR-2.2.1: asset purge counts, partial failures
});

// ── Vector Embeddings Deletion Map — US-GDPR-2.2.2 ─────────────────────────
// Tracks every chunk embedded into a vector store so erasure can delete them.
// Populated by RAG pipeline work; the erasure paths already query this table.
// Any future RAG work MUST insert a row here before writing to the vector store.
export const vectorEmbeddings = pgTable("vector_embeddings", {
  id: serial().primaryKey(),
  sourceType: text("source_type").notNull(), // 'workspace_asset' | 'conversation'
  sourceId: integer("source_id").notNull(),  // FK to workspace_assets.id or task_runs.id
  vectorStoreId: text("vector_store_id").notNull(), // external record ID (pgvector rowid or Pinecone ID)
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.1.1: Org-level and user-level embedding lookups + GDPR erasure queries
  index("vector_embeddings_org_idx").on(t.organisationId),
  index("vector_embeddings_user_idx").on(t.userId),
]);

// ── Knowledge Base Articles — Tier 1 Support Agent KB phase ─────────────────
// User-managed support knowledge for an assistant (netlify/functions/kb-articles.ts,
// Knowledge Base tab on assistant-detail.html). Articles are chunked + embedded into
// kb_chunks; tier1_support_agent retrieval grounds Resolved answers in these rows.
// Migration: db/kb-articles.sql (manual apply — pgvector column + tsvector fallback).
export const kbArticles = pgTable("kb_articles", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  title: text().notNull(),
  content: text().notNull(),
  source: text().notNull().default("manual"),            // 'manual' | 'file_upload'
  // 'pending' → not yet chunked; 'embedded' → vectors written; 'keyword_only' →
  // no embedding provider configured, full-text fallback only; 'failed' → provider error.
  embeddingStatus: text("embedding_status").notNull().default("pending"),
  chunkCount: integer("chunk_count").notNull().default(0),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("kb_articles_org_idx").on(t.organisationId),
  index("kb_articles_assistant_idx").on(t.aiAssistantId),
]);

// One retrieval unit per article chunk. `embedding` is NULL when no embedding
// provider is configured — retrieval then falls back to Postgres full-text search
// over `content` (content_tsv generated column lives in the SQL migration only).
// GDPR: every embedded chunk gets a vectorEmbeddings map row (sourceType 'kb_article').
export const kbChunks = pgTable("kb_chunks", {
  id: serial().primaryKey(),
  kbArticleId: integer("kb_article_id").notNull().references(() => kbArticles.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  chunkIndex: integer("chunk_index").notNull(),
  content: text().notNull(),
  embedding: vector("embedding", { dimensions: 1024 }),  // voyage-3.5-lite output dim
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("kb_chunks_article_idx").on(t.kbArticleId),
  index("kb_chunks_assistant_idx").on(t.aiAssistantId, t.organisationId),
]);

// ── Inspo Items — Inspo tab (social_media_manager, blog_writer) ─────────────
// The inspiration material a user parks so their assistant keeps applying the
// styles/tones they like. `userNote` (what they like about it) is the strongest
// signal — often stronger than the material itself.
// Migration: db/inspo-items.sql (manual apply). Plan: docs/inspo-tab-plan.md.
//
// Raw inspo is NEVER injected wholesale — prompt cost must not scale with library
// size. It reaches the model only via inspoStyleProfiles (distilled, capped) and
// top-K retrieval over inspoChunks. Both are O(1) in item count.
export const inspoItems = pgTable("inspo_items", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  kind: text().notNull(),                                // 'url' | 'file' | 'text' | 'voice'
  title: text().notNull(),
  sourceUrl: text("source_url"),                         // kind='url'
  workspaceAssetId: integer("workspace_asset_id").references(() => workspaceAssets.id, { onDelete: "set null" }),
  userNote: text("user_note"),                           // "what I like about this" (AC2/AC3)
  body: text(),                                          // extracted/transcribed/typed text
  // AC6: deactivating must stop influence as immediately as deleting.
  isActive: boolean("is_active").notNull().default(true),
  // 'pending' → awaiting extraction; 'ready' → body usable; 'unsupported' → we
  // deliberately don't extract it (video: userNote is the only signal); 'failed'.
  ingestStatus: text("ingest_status").notNull().default("pending"),
  embeddingStatus: text("embedding_status").notNull().default("pending"),
  chunkCount: integer("chunk_count").notNull().default(0),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("inspo_items_org_idx").on(t.organisationId),
  index("inspo_items_assistant_idx").on(t.aiAssistantId),
  index("inspo_items_active_idx").on(t.aiAssistantId, t.organisationId, t.isActive),
]);

// Retrieval units for channel B. Exact mirror of kbChunks (content_tsv generated
// column lives in the SQL migration only).
// GDPR: every embedded chunk gets a vectorEmbeddings map row (sourceType 'inspo_item').
export const inspoChunks = pgTable("inspo_chunks", {
  id: serial().primaryKey(),
  inspoItemId: integer("inspo_item_id").notNull().references(() => inspoItems.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  chunkIndex: integer("chunk_index").notNull(),
  content: text().notNull(),
  embedding: vector("embedding", { dimensions: 1024 }),  // voyage-3.5-lite output dim
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("inspo_chunks_item_idx").on(t.inspoItemId),
  index("inspo_chunks_assistant_idx").on(t.aiAssistantId, t.organisationId),
]);

// Channel A cache — the distilled, token-capped style directive injected on every
// generation. `sourceItemIds` exists for AC6: the profile is a cache, so generation
// must verify a removed item isn't baked into it and fall back to retrieval-only if
// it is. `itemFingerprint` is the cheap staleness check (mirrors the blueprint hash).
export const inspoStyleProfiles = pgTable("inspo_style_profiles", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }).unique(),
  profileText: text("profile_text").notNull(),
  sourceItemIds: integer("source_item_ids").array().notNull().default([]),
  itemFingerprint: text("item_fingerprint").notNull(),
  tokenEstimate: integer("token_estimate").notNull().default(0),
  compiledAt: timestamp("compiled_at").defaultNow().notNull(),
}, (t) => [
  index("inspo_style_profiles_org_idx").on(t.organisationId),
]);

// ── Data Export Requests — US-GAP-2.2.1 SC5 ─────────────────────────────────
// Tracks data export requests to enforce 24-hour rate limit.
export const dataExportRequests = pgTable("data_export_requests", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  requestedAt: timestamp("requested_at").defaultNow().notNull(),
  downloadToken: text("download_token"),            // signed token for the download link
  downloadUrl: text("download_url"),                // signed S3/storage URL (if generated)
  expiresAt: timestamp("expires_at"),               // 24h from generation
  status: text("status").notNull().default("pending"), // 'pending' | 'ready' | 'expired'
});

// ── Cancellation Reasons — US-GAP-4.1.1 SC2 ─────────────────────────────────
// Stores exit survey responses for product analytics.
export const cancellationReasons = pgTable("cancellation_reasons", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(), // 'too_expensive' | 'not_using' | 'missing_feature' | 'competitor' | 'technical' | 'business_closed' | 'other'
  freeText: text("free_text"),      // optional additional context
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── User Milestones — US-AUD-1.1.1 SC4 ───────────────────────────────────────
// Records one-time achievement events per user (e.g. first task complete).
export const userMilestones = pgTable("user_milestones", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  milestone: text("milestone").notNull(), // e.g. 'first_task_complete'
  completedAt: timestamp("completed_at").defaultNow().notNull(),
  metadata: jsonb("metadata"),
}, (t) => ({
  userMilestoneUnique: unique("user_milestone_unique").on(t.userId, t.milestone),
}));

// ── Admin Audit Log — US-ADM-5.1.1 ───────────────────────────────────────────
// Append-only ledger of every privileged admin action.
// Application layer enforces no UPDATE/DELETE on this table.
export const adminAuditLog = pgTable("admin_audit_log", {
  id: serial().primaryKey(),
  adminId: integer("admin_id").references(() => users.id),    // who performed the action
  action: text("action").notNull(),                             // one of the 13 defined action types
  targetType: text("target_type"),                              // e.g. 'user', 'subscription', 'assistant'
  targetId: text("target_id"),                                  // affected record id
  previousState: jsonb("previous_state"),
  newState: jsonb("new_state"),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  reason: text("reason"),                                       // mandatory for destructive actions
  metadata: jsonb("metadata"),                                  // extra context (sessionId, extensionDays, etc.)
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.1.1: Admin audit log viewer filter queries
  index("admin_audit_log_admin_created_idx").on(t.adminId, t.createdAt),
  index("admin_audit_log_target_idx").on(t.targetType, t.targetId),
]);

// ── Platform Config — US-ADM-3.2.1 kill switches ─────────────────────────────
export const platformConfig = pgTable("platform_config", {
  key: varchar("key", { length: 255 }).primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: integer("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  reason: text("reason"),
});

// ── Feature Flags — US-ADM-4.2.1 ─────────────────────────────────────────────
export const featureFlags = pgTable("feature_flags", {
  key: varchar("key", { length: 255 }).primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  rolloutPercentage: integer("rollout_percentage").notNull().default(0),
  allowedWorkspaceIds: integer("allowed_workspace_ids").array(),
  allowedTiers: text("allowed_tiers").array(),
  description: text("description"),
  updatedBy: integer("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ── Supported Languages — US-ADM-1.7.2: platform-level i18n reference data ───
export const supportedLanguages = pgTable("supported_languages", {
  code: varchar("code", { length: 10 }).primaryKey(),  // BCP-47 tag, e.g. 'en-GB', 'fr'
  name: text("name").notNull(),                         // display name, e.g. 'English (UK)'
  nativeName: text("native_name"),                      // e.g. 'Français'
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
});

// ── AI Usage Log — US-ADM-3.1.1 COGS Dashboard ───────────────────────────────
export const aiUsageLog = pgTable("ai_usage_log", {
  id: serial().primaryKey(),
  workspaceId: integer("workspace_id").references(() => organisations.id, { onDelete: "set null" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  // US-DB-1.2.1: added FK references (previously bare integers)
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  model: text("model").notNull(),                              // e.g. 'gpt-4o-mini'
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  costUsd: decimal("cost_usd", { precision: 10, scale: 6 }).notNull().default("0"),
  taskRunId: integer("task_run_id").references(() => taskRuns.id, { onDelete: "set null" }),
  sessionId: text("session_id"),
  // US-GDPR-4.2.2: Article 30 RoPA — data categories present in the prompt.
  // Valid values: 'general' | 'business_context' | 'pii_redacted' | 'special_category_suspected' | 'financial' | 'health'
  dataCategories: text("data_categories").array().notNull().default(sql`'{general}'`),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  // A killed render's "already logged?" check reads by session id (src/utils/render-cost.ts logOrphanedRenderCost).
  // db/z-ai-usage-log-session-id-index.sql — built CONCURRENTLY, both DBs.
  index("ai_usage_log_session_id_idx").on(t.sessionId).where(sql`session_id IS NOT NULL`),
  // Admin → Workspaces → one workspace: 30-day AI cost per workspace (src/utils/admin-workspace-detail.ts).
  // db/z-ai-usage-log-workspace-created-index.sql — built CONCURRENTLY, both DBs.
  index("ai_usage_log_workspace_created_idx").on(t.workspaceId, t.createdAt).where(sql`workspace_id IS NOT NULL`),
]);

// ── AI Model Pricing — per-model token cost rates for COGS calculation (US-ADM-3.1.1) ──
// Distinct from aiModelConfig (routing slots, US13). Uses a different DB table name.
export const aiModelPricing = pgTable("ai_model_pricing", {
  id: serial().primaryKey(),
  modelKey: varchar("model_key", { length: 100 }).unique().notNull(),  // must match the 'model' string logged in aiUsageLog
  displayName: text("display_name").notNull(),
  inputCostPer1kTokens: decimal("input_cost_per_1k_tokens", { precision: 10, scale: 6 }).notNull(),
  outputCostPer1kTokens: decimal("output_cost_per_1k_tokens", { precision: 10, scale: 6 }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ── Billing Reconciliation Log — US-ADM-2.3.1 ────────────────────────────────
export const billingReconciliationLog = pgTable("billing_reconciliation_log", {
  id: serial().primaryKey(),
  runAt: timestamp("run_at").defaultNow().notNull(),
  totalChecked: integer("total_checked").notNull().default(0),
  mismatchCount: integer("mismatch_count").notNull().default(0),
  results: jsonb("results"),
  status: text("status").notNull().default("success"), // 'success' | 'failed'
  errorMessage: text("error_message"),
});

// ── Lead Analysis Runs — US-SALES-1.1 Part 4 ────────────────────────────────
export const leadAnalysisRuns = pgTable("lead_analysis_runs", {
  id: serial("id").primaryKey(),
  runAt: timestamp("run_at").defaultNow().notNull(),
  leadsCreated: integer("leads_created").notNull().default(0),
  leadsUpdated: integer("leads_updated").notNull().default(0),
  patternCounts: jsonb("pattern_counts"),  // { never_onboarded, cancellation_approaching, upgrade_candidates }
  status: text("status").notNull().default("success"), // 'success' | 'failed'
  errorMessage: text("error_message"),
});

// ── Agent Run Events — US-GOV-4.2.2: Per-run full audit trail (6-month retention) ──
export const agentRunEvents = pgTable("agent_run_events", {
  id: serial().primaryKey(),
  taskRunId: integer("task_run_id").notNull().references(() => taskRuns.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(), // 'llm_call' | 'tool_call' | 'human_intervention' | 'suspension' | 'termination'
  eventIndex: integer("event_index").notNull(),
  toolName: text("tool_name"),             // present for tool_call events
  inputPayload: jsonb("input_payload"),    // sanitised — PII pseudonymised before storage
  outputPayload: jsonb("output_payload"),  // sanitised
  durationMs: integer("duration_ms"),
  costGbp: decimal("cost_gbp", { precision: 10, scale: 6 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Agent Run Summaries — retained 2 years for billing/compliance ──────────────
export const agentRunSummaries = pgTable("agent_run_summaries", {
  id: serial().primaryKey(),
  taskRunId: integer("task_run_id").notNull().references(() => taskRuns.id, { onDelete: "cascade" }).unique(),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "set null" }),
  totalLlmCalls: integer("total_llm_calls").notNull().default(0),
  totalToolCalls: integer("total_tool_calls").notNull().default(0),
  totalTokens: integer("total_tokens").notNull().default(0),
  totalCostGbp: decimal("total_cost_gbp", { precision: 10, scale: 6 }).notNull().default("0"),
  wallClockMinutes: decimal("wall_clock_minutes", { precision: 8, scale: 2 }),
  terminationReason: text("termination_reason"), // 'completed' | 'anomaly_suspended' | 'anomaly_terminated' | 'user_cancelled' | 'error'
  humanInterventionCount: integer("human_intervention_count").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Legal Holds — US-GOV-4.2.2: pause retention deletion for a workspace ───────
export const legalHolds = pgTable("legal_holds", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  placedBy: integer("placed_by").references(() => users.id, { onDelete: "set null" }),
  liftedBy: integer("lifted_by").references(() => users.id, { onDelete: "set null" }),
  placedAt: timestamp("placed_at").defaultNow().notNull(),
  liftedAt: timestamp("lifted_at"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Pending Actions — US-GOV-4.1.2: HITL approval queue for Tier 3/4 agent actions ──
export const pendingActions = pgTable("pending_actions", {
  id: serial().primaryKey(),
  taskRunId: integer("task_run_id").references(() => taskRuns.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }), // deployer who must approve
  actionType: text("action_type").notNull(),       // e.g. 'send_email', 'delete_record', 'bulk_charge'
  reversibilityTier: integer("reversibility_tier").notNull(), // 0-4
  actionPayload: jsonb("action_payload").notNull(), // sanitised proposed action details
  affectedRecordCount: integer("affected_record_count"),
  status: text("status").notNull().default("pending"), // 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled'
  approvedBy: integer("approved_by").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at"),
  rejectedAt: timestamp("rejected_at"),
  rejectionReason: text("rejection_reason"),
  expiresAt: timestamp("expires_at").notNull(), // auto-cancelled after 24h
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Action Policies — US-GOV-4.1.2: Per-assistant HITL tier overrides ────────
export const actionPolicies = pgTable("action_policies", {
  id: serial().primaryKey(),
  // null assistantId = platform-wide default; non-null = assistant-level override
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  // Minimum tier that requires HITL — assistants can raise this, never lower below platform min
  hitlMinimumTier: integer("hitl_minimum_tier").notNull().default(3), // default: Tier 3+ requires approval
  // Per-integration type overrides (jsonb map: { send_email: 2, delete_record: 3 })
  integrationTypeMinTiers: jsonb("integration_type_min_tiers"),
  // Tier 2 rate limit: max Tier 2 actions per run before queuing kicks in
  tier2RateLimit: integer("tier2_rate_limit").notNull().default(10),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Agent Anomaly Thresholds — US-GOV-4.2.1: Platform-wide and workspace-level kill-switch config ──
export const agentAnomalyThresholds = pgTable("agent_anomaly_thresholds", {
  id: serial().primaryKey(),
  // null organisationId = platform-wide default; non-null = workspace override
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  loopDetectionLimit: integer("loop_detection_limit").notNull().default(5),   // consecutive identical calls
  toolRateMultiplier: integer("tool_rate_multiplier").notNull().default(2),   // 2x 7-day rolling average
  errorRatePercent: integer("error_rate_percent").notNull().default(20),      // % within 5-min window
  consecutiveRateLimitHits: integer("consecutive_rate_limit_hits").notNull().default(3),
  justification: text("justification"),  // required for workspace overrides
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Agent Anomaly Events — US-GOV-4.2.1: Full audit trail of kill-switch activations ──
export const agentAnomalies = pgTable("agent_anomalies", {
  id: serial().primaryKey(),
  taskRunId: integer("task_run_id").references(() => taskRuns.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "set null" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  // Anomaly type: 'loop' | 'rate_spike' | 'error_rate' | 'consecutive_429'
  anomalyType: text("anomaly_type").notNull(),
  // Snapshot of tool call sequence that triggered the anomaly
  toolCallExcerpt: jsonb("tool_call_excerpt"),
  detectedAt: timestamp("detected_at").defaultNow().notNull(),
  // Manual resume tracking
  resumedAt: timestamp("resumed_at"),
  resumedBy: integer("resumed_by").references(() => users.id, { onDelete: "set null" }),
  resumeAcknowledgement: text("resume_acknowledgement"),
  // If same anomaly fires again in same run → permanently terminated
  terminatedAt: timestamp("terminated_at"),
  status: text("status").notNull().default("suspended"), // 'suspended' | 'resumed' | 'terminated'
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Security Incidents — US-GDPR-3.2.1: Article 33/34 breach response state machine ──
// States: detected → contained → notified_controller → notified_regulator → closed
export const securityIncidents = pgTable("security_incidents", {
  id: serial().primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  severity: text("severity").notNull(), // 'low' | 'medium' | 'high' | 'critical'
  status: text("status").notNull().default("detected"), // 'detected' | 'contained' | 'notified_controller' | 'notified_regulator' | 'closed'
  dataTypesAffected: jsonb("data_types_affected"), // string[] e.g. ['oauth_tokens','email']
  affectedUserCount: integer("affected_user_count"),
  affectedUserIds: jsonb("affected_user_ids"), // number[] — for targeted revocation/notification
  discoveredAt: timestamp("discovered_at").defaultNow().notNull(),
  containedAt: timestamp("contained_at"),
  controllerNotifiedAt: timestamp("controller_notified_at"),
  regulatorNotifiedAt: timestamp("regulator_notified_at"),
  closedAt: timestamp("closed_at"),
  // ICO notification form fields (pre-populated by admin, logged on submission)
  regulatorNotificationBody: jsonb("regulator_notification_body"),
  reportedBy: integer("reported_by").references(() => users.id, { onDelete: "set null" }),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ── JWT Blocklist — US-ADM-1.3.2: immediately invalidate tokens on GDPR erasure ──
// Stores the JTI (or userId+iat pair) of revoked tokens so auth-guard and all
// functions can reject them before natural expiry.
export const jwtBlocklist = pgTable("jwt_blocklist", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull(),
  // 'jti' when JWT has an explicit ID; 'userId' when we block all tokens for a user
  blockType: text("block_type").notNull().default("userId"), // 'userId' | 'jti'
  jti: text("jti"),
  reason: text("reason").notNull(), // 'gdpr_erasure' | 'account_delete' | 'admin_revoke'
  expiresAt: timestamp("expires_at"),  // can be NULL meaning indefinite
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  // US-DB-1.1.1: Blocklist check on every authenticated request — must use index scan
  index("jwt_blocklist_user_type_idx").on(t.userId, t.blockType),
  index("jwt_blocklist_jti_idx").on(t.jti),
]);

// ── Billing Overrides — US-ADM-2.1.1 ─────────────────────────────────────────
// US-LEGAL-1.1: Signed per-integration consent record — user authorises the assistant
// to act on a connected service. Required before the assistant can send outbound actions.
export const integrationAuthorizations = pgTable("integration_authorizations", {
  id: serial().primaryKey(),
  workspaceId: integer("workspace_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  authorizedByUserId: integer("authorized_by_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  integrationType: text("integration_type").notNull(), // 'gmail' | 'google_calendar' | 'twitter' | 'linkedin' | etc.
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  humanApprovalRequired: boolean("human_approval_required").notNull().default(true),
  // US-GOV-3.1.2: Custom AI disclosure footer text for outbound emails. Must contain 'AI'.
  disclosureText: text("disclosure_text"),
  // US-GOV-4.2.3: OAuth scope minimisation — scopes actually granted at consent time
  grantedScopes: text("granted_scopes").array(),
  lastUsedAt: timestamp("last_used_at"),
  lastScopeChangedAt: timestamp("last_scope_changed_at"),
  authorizedAt: timestamp("authorized_at").defaultNow().notNull(),
  revokedAt: timestamp("revoked_at"),
  revokedByUserId: integer("revoked_by_user_id").references(() => users.id, { onDelete: "set null" }),
}, (t) => ({
  workspaceIntegrationUnique: unique("integration_auth_workspace_type_unique").on(t.workspaceId, t.integrationType, t.assistantId),
}));

// US-LEGAL-1.7: IP audit log — tracks every contractor/founder contribution and
// whether a valid present-tense IP assignment deed is on file.
export const ipAuditLog = pgTable("ip_audit_log", {
  id: serial().primaryKey(),
  contributorName: text("contributor_name").notNull(),
  contributorType: text("contributor_type").notNull(), // 'founder' | 'contractor' | 'employee'
  contributionScope: text("contribution_scope").notNull(), // brief description of what was contributed
  engagementStart: timestamp("engagement_start"),
  engagementEnd: timestamp("engagement_end"),
  assignmentLanguage: text("assignment_language").notNull().default("unknown"), // 'hereby_assigns' | 'agrees_to_assign' | 'none' | 'unknown'
  deedOnFile: boolean("deed_on_file").notNull().default(false),
  deedSignedAt: timestamp("deed_signed_at"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ── Content Rules Library — US-SMM-2.2.2 ─────────────────────────────────────
// Per-assistant rules saved when a reviewer rejects a post with "apply as rule".
// Injected into generation instructions for all future drafts by that assistant.
export const contentRules = pgTable("content_rules", {
  id: serial().primaryKey(),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),
  workspaceId: integer("workspace_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  ruleText: text("rule_text").notNull(),
  category: text("category"),                              // null = uncategorised; UI groups: tone_of_voice | response_formatting | core_knowledge | target_audience
  platform: text("platform"),                              // null = all platforms
  createdByUserId: integer("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  isActive: boolean("is_active").notNull().default(true),
  note: text("note"),                                      // optional note explaining the reason
  origin: text("origin").notNull().default('manual'),      // 'manual' | 'rejection_feedback'
  originPostId: integer("origin_post_id"),                 // FK to scheduledPosts.id (set null on delete)
  updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at"),
  previousText: text("previous_text"),                     // text before last edit
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── SMART Goals — Feature 1 (AI-Driven SMART Goals & Performance Optimization) ──
// A measurable business goal tied to one assistant (US1.1). metric_key references the
// catalog in src/config/goal-metrics.ts. Owner-path + manual org filter (no RLS) — same
// pattern as content_rules / post_insights; see db/goals.sql.
export const goals = pgTable("goals", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  metricKey: text("metric_key").notNull(),                 // → goal-metrics.ts catalog (e.g. 'instagram_followers')
  // SMART "Specific" (db/goal-smart-fields.sql). Nullable — legacy goals predate them.
  title: text(),                                           // short user-authored name, e.g. "Reach wholesale buyers"
  rationale: text(),                                       // the "why"; steers generation via blueprint section 12
  targetValue: numeric("target_value").notNull(),          // AC1.1.2 — desired value
  startValue: numeric("start_value"),                      // baseline captured at creation, for run-rate math
  targetDate: timestamp("target_date").notNull(),          // AC1.1.2 — deadline
  // AC1.2.3 status enum (+ pending before first telemetry, data_disconnected on stale data AC4.3.2)
  status: text("status").notNull().default("pending"),     // pending|on_track|at_risk|off_track|data_disconnected
  statusUpdatedAt: timestamp("status_updated_at"),
  latestValue: numeric("latest_value"),                    // most recent telemetry value (denormalised for fast UI)
  isPrimary: boolean("is_primary").notNull().default(false),// AC2.1.2 — drives the detail-page progress bar
  isActive: boolean("is_active").notNull().default(true),  // soft archive
  createdByUserId: integer("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("goals_org_idx").on(t.organisationId),
  index("goals_assistant_idx").on(t.assistantId),
]);

// Time-series telemetry for goal progress (AC4.2.1). One row per data pull; the Phase-2
// poller writes here, get-goal-telemetry reads it for the Review Progress chart (AC4.2.3).
export const goalTelemetry = pgTable("goal_telemetry", {
  id: serial().primaryKey(),
  goalId: integer("goal_id").notNull().references(() => goals.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  metricValue: numeric("metric_value").notNull(),
  source: text("source").notNull().default("poll"),        // poll | webhook | rollup | internal | manual
  // db/goal-manual-entry.sql — who typed a source='manual' figure in. NULL for every polled row.
  enteredByUserId: integer("entered_by_user_id").references(() => users.id, { onDelete: "set null" }),
  recordedAt: timestamp("recorded_at").defaultNow().notNull(),
}, (t) => [
  index("goal_telemetry_goal_idx").on(t.goalId, t.recordedAt),
]);

// ── Stripe Disputes — US-ADM-2.2.1 ──────────────────────────────────────────
export const stripeDisputes = pgTable("stripe_disputes", {
  id: serial().primaryKey(),
  stripeDisputeId: text("stripe_dispute_id").notNull().unique(),
  stripeChargeId: text("stripe_charge_id"),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "set null" }),
  amount: integer("amount"),           // in pence
  currency: text("currency").default("gbp"),
  reason: text("reason"),              // e.g. 'fraudulent', 'product_not_received'
  status: text("status").notNull(),    // 'warning_needs_response' | 'needs_response' | 'under_review' | 'won' | 'lost'
  evidenceDeadline: timestamp("evidence_deadline"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ── ToS Acceptances — US-GOV-1.2.1 ──────────────────────────────────────────
export const tosAcceptances = pgTable("tos_acceptances", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  version: text("version").notNull(),
  acceptedAt: timestamp("accepted_at").defaultNow().notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
});

// ── Prompt Probe Attempts — US-LEGAL-2.3 ────────────────────────────────────
export const promptProbeAttempts = pgTable("prompt_probe_attempts", {
  id: serial().primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  queryContent: text("query_content"),
  responseFragment: text("response_fragment"),
  detectedAt: timestamp("detected_at").defaultNow().notNull(),
});

export const billingOverrides = pgTable("billing_overrides", {
  id: serial().primaryKey(),
  workspaceId: integer("workspace_id").references(() => organisations.id, { onDelete: "cascade" }),
  adminId: integer("admin_id").references(() => users.id),
  action: text("action").notNull(), // 'comp_month' | 'upgrade_tier' | 'downgrade_tier' | 'extend_trial' | 'pause_subscription'
  amount: decimal("amount", { precision: 10, scale: 2 }),
  reason: text("reason").notNull(),
  stripeRef: text("stripe_ref"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Billing coupons — Admin → Money → Coupons, mirrored to Stripe ─────────────
// See db/z-billing-coupons.sql. Discount and duration are immutable in Stripe, so they are written
// once; name / notes / isActive are the editable fields. Deleted rows keep deletedAt, not removed.
export const billingCoupons = pgTable("billing_coupons", {
  id: serial().primaryKey(),
  name: text("name").notNull(),
  code: text("code").notNull(),
  notes: text("notes"),
  percentOff: decimal("percent_off", { precision: 5, scale: 2 }),
  amountOffPence: integer("amount_off_pence"),
  currency: text("currency").notNull().default("gbp"),
  duration: text("duration").notNull(), // 'once' | 'repeating' | 'forever'
  durationInMonths: integer("duration_in_months"),
  maxRedemptions: integer("max_redemptions"),
  redeemBy: timestamp("redeem_by"),
  stripeCouponId: text("stripe_coupon_id").notNull(),
  stripePromotionCodeId: text("stripe_promotion_code_id").notNull(),
  livemode: boolean("livemode").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  deletedAt: timestamp("deleted_at"),
});

// ── Free workspace invites — Admin → Workspaces → "Create a free workspace" ─────────────────
// See db/z-free-workspace-invites.sql. The free part is a single-use 100%-off billing_coupons row;
// this row says who it is for and which plan. One open invite per email per Stripe account.
export const freeWorkspaceInvites = pgTable("free_workspace_invites", {
  id: serial().primaryKey(),
  email: text("email").notNull(),
  companyName: text("company_name").notNull(),
  contactFirstName: text("contact_first_name"),
  tierKey: text("tier_key").notNull(),
  couponId: integer("coupon_id").notNull().references(() => billingCoupons.id),
  livemode: boolean("livemode").notNull(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  lastSentAt: timestamp("last_sent_at"),
  registeredUserId: integer("registered_user_id").references(() => users.id, { onDelete: "set null" }),
  registeredAt: timestamp("registered_at"),
  cancelledAt: timestamp("cancelled_at"),
});

// ── Plan moves — Admin → Customers → Plan moves ──────────────────────────────────────
// See db/z-plan-moves.sql. One row per customer per bulk move; the Stripe subscription schedule does
// the switch at renewal and stripe-webhook.ts marks the row applied. One 'scheduled' row per org.
export const planMoves = pgTable("plan_moves", {
  id: serial().primaryKey(),
  batchId: text("batch_id").notNull(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  planId: integer("plan_id").references(() => plans.id, { onDelete: "set null" }),
  fromMasterPlanId: integer("from_master_plan_id").references(() => masterPlans.id, { onDelete: "set null" }),
  toMasterPlanId: integer("to_master_plan_id").notNull().references(() => masterPlans.id),
  fromAmountPence: integer("from_amount_pence"),
  toAmountPence: integer("to_amount_pence").notNull(),
  billingInterval: text("billing_interval").notNull(), // 'month' | 'year'
  direction: text("direction").notNull(), // 'up' | 'down' | 'same'
  effectiveAt: timestamp("effective_at").notNull(),
  stripeSubscriptionId: text("stripe_subscription_id").notNull(),
  stripeScheduleId: text("stripe_schedule_id"),
  status: text("status").notNull().default("scheduled"), // 'scheduled' | 'applied' | 'cancelled' | 'failed'
  error: text("error"),
  discountLine: text("discount_line"),
  emailSentAt: timestamp("email_sent_at"),
  livemode: boolean("livemode").notNull(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  cancelledBy: integer("cancelled_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  appliedAt: timestamp("applied_at"),
  cancelledAt: timestamp("cancelled_at"),
});

// ── Beta endings — Admin → Customers → Beta testers ──────────────────────────────
// See db/z-beta-endings.sql. One row per beta workspace; end date set per workspace; notices are
// sent by an admin only; end-beta-sweep ends a workspace only after its notice was sent.
export const betaEndings = pgTable("beta_endings", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().unique().references(() => organisations.id, { onDelete: "cascade" }),
  endsOn: date("ends_on", { mode: "string" }).notNull(),
  offeredTierKey: text("offered_tier_key"),
  couponCode: text("coupon_code"),
  noticeSentAt: timestamp("notice_sent_at"),
  noticeSentBy: integer("notice_sent_by").references(() => users.id, { onDelete: "set null" }),
  reminderSentAt: timestamp("reminder_sent_at"),
  reminderSentBy: integer("reminder_sent_by").references(() => users.id, { onDelete: "set null" }),
  endedAt: timestamp("ended_at"),
  convertedAt: timestamp("converted_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ── Bias Audit — US-GOV-3.3.1 ────────────────────────────────────────────────
// Quarterly prompt review records
export const biasAuditReviews = pgTable("bias_audit_reviews", {
  id: serial().primaryKey(),
  reviewerId: integer("reviewer_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  reviewDate: timestamp("review_date").defaultNow().notNull(),
  promptsReviewed: integer("prompts_reviewed").notNull().default(0),
  findingsCount: integer("findings_count").notNull().default(0),
  actionsRequired: text("actions_required"), // free-text summary
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Bias incidents — raised by statistical sampling or manual review
// Retained minimum 3 years (regulatory evidence)
export const biasIncidents = pgTable("bias_incidents", {
  id: serial().primaryKey(),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  detectionMethod: text("detection_method").notNull(), // 'statistical_sampling' | 'manual_review' | 'user_report'
  findingsSummary: text("findings_summary").notNull(),
  investigatorId: integer("investigator_id").references(() => users.id, { onDelete: "set null" }),
  resolution: text("resolution"),
  resolvedAt: timestamp("resolved_at"),
  // Reactivation gate: deployer must acknowledge corrective actions before assistant resumes
  deployerAckAt: timestamp("deployer_ack_at"),
  deployerAckUserId: integer("deployer_ack_user_id").references(() => users.id, { onDelete: "set null" }),
  deployerAckNote: text("deployer_ack_note"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  // Retention: must not be deleted before 3 years
  retainUntil: timestamp("retain_until").notNull(),
});

// Monthly statistical sampling reports (one row per run)
export const biasSamplingReports = pgTable("bias_sampling_reports", {
  id: serial().primaryKey(),
  runAt: timestamp("run_at").defaultNow().notNull(),
  sampledCount: integer("sampled_count").notNull().default(0),
  flaggedAnomalies: integer("flagged_anomalies").notNull().default(0),
  // Full JSON report stored here; downloadable as CSV via admin endpoint
  reportData: jsonb("report_data"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── OAuth Scope Minimisation — US-GOV-4.2.3 ──────────────────────────────────
// Platform-level registry: capability → minimum required scopes per integration type
// ── Content Provenance — US-GOV-3.2.1: C2PA-compatible metadata for AI-generated content ─────
export const contentProvenance = pgTable("content_provenance", {
  id: serial("id").primaryKey(),
  contentId: text("content_id").notNull().unique(),      // stable UUID assigned at generation time
  creatorSystem: text("creator_system").notNull().default("Be More Swan"),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  workspaceIdHash: text("workspace_id_hash").notNull(), // pseudonymised org identifier (HMAC)
  modelUsedHash: text("model_used_hash").notNull(),      // SHA-256 of model name — not exposed directly
  hitlReviewed: boolean("hitl_reviewed").notNull().default(false),
  hitlReviewedAt: timestamp("hitl_reviewed_at"),
  generatedAt: timestamp("generated_at").notNull().defaultNow(),
  publishedAt: timestamp("published_at"),
  c2paSchemaVersion: text("c2pa_schema_version").notNull().default("1.0"),
  // US 6.1 — C2PA image-byte signing (scaffold; NULL until a signing cert is provisioned and
  // C2PA_SIGN_CERT/C2PA_SIGN_KEY are set — see src/utils/c2pa-sign.ts + db/c2pa-image-signing.sql).
  imageManifest: jsonb("image_manifest"),   // ManifestSummary: signer, urn, algorithm, claims
  imageSigner: text("image_signer"),        // signer identity (cert subject / configured label)
  imageSignedAt: timestamp("image_signed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("content_provenance_org_idx").on(t.organisationId),
  index("content_provenance_assistant_idx").on(t.assistantId),
]);

export const oauthScopeRegistry = pgTable("oauth_scope_registry", {
  id: serial().primaryKey(),
  integrationType: text("integration_type").notNull(), // 'gmail' | 'google_calendar' | 'slack' etc.
  capability: text("capability").notNull(),             // 'send_email' | 'read_calendar' etc.
  requiredScopes: text("required_scopes").array().notNull(), // e.g. ['https://www.googleapis.com/auth/gmail.send']
  scopeJustification: text("scope_justification").notNull(), // shown to deployer at consent
  maximumAllowedScopes: text("maximum_allowed_scopes").array(), // SuperAdmin enforced ceiling
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  capabilityUnique: unique("oauth_scope_capability_unique").on(t.integrationType, t.capability),
}));

// US-ADM-4.2.1: Compiled assistant blueprints — one row per compile run.
// blueprintVersion is a hash of all contributing source record IDs + updatedAt values;
// any source change produces a new hash, automatically marking the cached blueprint stale.
export const aiBlueprints = pgTable("ai_blueprints", {
  id: serial().primaryKey(),
  assistantId: integer("assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  blueprintVersion: text("blueprint_version").notNull(),   // SHA-256 hex of contributing record IDs+timestamps
  compiledAt: timestamp("compiled_at").defaultNow().notNull(),
  compiledBy: text("compiled_by").notNull().default("system"), // 'system' | admin userId as string
  triggerType: text("trigger_type").notNull().default("admin-manual"), // 'admin-manual' | 'system-auto' | 'dry-run'
  sections: jsonb("sections").notNull(),      // Record<sectionKey, { content, sources, status }>
  missingFields: jsonb("missing_fields").notNull().default('[]'), // MissingField[]
  completenessPercent: integer("completeness_percent").notNull().default(0),
  sentAt: timestamp("sent_at"),
  sentByAdminId: integer("sent_by_admin_id").references(() => users.id, { onDelete: "set null" }),
}, (t) => [
  index("ai_blueprints_assistant_idx").on(t.assistantId, t.compiledAt),
  index("ai_blueprints_version_idx").on(t.blueprintVersion),
]);

// US-SMM-3.1.1: Async content generation job queue
export const contentGenerationJobs = pgTable("content_generation_jobs", {
  id: serial().primaryKey(),
  jobId: text("job_id").notNull().unique(),                // UUID assigned at request time
  blueprintId: integer("blueprint_id").references(() => aiBlueprints.id, { onDelete: "set null" }),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("queued"),      // queued | processing | completed | failed
  attempt: integer("attempt").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  nextRetryAt: timestamp("next_retry_at"),
  errorMessage: text("error_message"),
  resultPostId: integer("result_post_id"),                 // scheduledPosts.id once created
  // Blog Autopilot (db/blog-autopilot.sql): which engine owns this job. 'social' is the default so
  // every pre-existing row and every enqueuer that doesn't set it keeps its original meaning.
  contentType: text("content_type").notNull().default("social"), // 'social' | 'blog'
  resultBlogPostId: integer("result_blog_post_id"),        // blogPosts.id once created (blog jobs)
  // US-SMM-3.4.1: On-demand generation fields
  contextPrompt: text("context_prompt"),                   // optional user-supplied context (≤500 chars)
  triggerType: text("trigger_type").default("scheduled"),  // 'on_demand' | 'scheduled' | 'admin_test'
  platform: text("platform"),                              // overrides blueprint default platform
  // Posting Schedule: the exact calendar slot this job should fill. When set, process-content-jobs
  // stamps the resulting scheduled_post with this publish_date; null ⇒ legacy "now + 24h".
  // Populated by the draft-horizon scheduler from the assistant's frequency/days/times. db/posting-schedule.sql.
  targetPublishDate: timestamp("target_publish_date"),
  // Cross-post fan-out identity (db/crosspost-group-id.sql). Autopilot enqueues ONE job per slot; the
  // job carries the SAME uuid it will stamp on every sibling post so process-content-jobs marks the
  // resulting scheduled_posts rows as one logical cross-post. NULL ⇒ standalone (single platform).
  crosspostGroupId: text("crosspost_group_id"),
  // Rejection → regeneration (db/reject-regeneration.sql). The rejected scheduled_posts.id this job
  // is a revision of. Set by reject-post.ts; process-content-jobs stamps is_revised /
  // revised_from_post_id on the draft it produces so the Review Queue badges it "Revised".
  // NULL ⇒ an ordinary generation job.
  revisedFromPostId: integer("revised_from_post_id"),
  // One-idea cross-post fan-out (db/crosspost-fanout-platforms.sql). When set, process-content-jobs
  // generates ONE caption/media for this job and creates a scheduled_posts row for EACH platform in
  // this list (sharing crosspost_group_id). NULL/empty ⇒ legacy single-platform job (uses `platform`).
  platforms: jsonb("platforms").$type<string[]>(),
  // Campaign order tracing (db/campaign-order-tracing.sql). The campaign_orders row that
  // commissioned this job, or NULL for ordinary drafting. This is the ONLY link from an order to
  // the work it produced — artefact_id on the order is a single integer and one order fans out to
  // as many as 20 jobs — so src/utils/campaign-reconciler.ts reads it to decide when an order has
  // actually been delivered. Without it every campaign order sat at 'issued' forever.
  campaignOrderId: integer("campaign_order_id"),
  // US-ADM-4.3.3: Admin test generation fields
  adminId: integer("admin_id").references(() => users.id, { onDelete: "set null" }),
  tokensInput: integer("tokens_input"),                    // Anthropic input token count
  tokensOutput: integer("tokens_output"),                  // Anthropic output token count
  savedAsReference: boolean("saved_as_reference").default(false), // admin pinned this run as a reference snapshot
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("content_jobs_status_idx").on(t.status, t.createdAt),
  index("content_jobs_org_idx").on(t.organisationId, t.status),
  index("content_jobs_type_status_idx").on(t.contentType, t.status, t.assistantId),
  check("content_jobs_content_type_check", sql`${t.contentType} IN ('social','blog')`),
]);

// US-SMM-3.3.1: Per-tick cron execution log
export const publishCronLog = pgTable("publish_cron_log", {
  id: serial().primaryKey(),
  tickAt: timestamp("tick_at").defaultNow().notNull(),
  postsProcessed: integer("posts_processed").notNull().default(0),
  postsSucceeded: integer("posts_succeeded").notNull().default(0),
  postsFailed: integer("posts_failed").notNull().default(0),
  durationMs: integer("duration_ms"),
  overrunAlert: boolean("overrun_alert").notNull().default(false),
});

// US-SMM-3.3.2: Per-org/platform rate limit state
export const rateLimitStates = pgTable("rate_limit_states", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  platform: text("platform").notNull(),                    // 'instagram' | 'facebook' etc.
  rateLimitedUntil: timestamp("rate_limited_until").notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  unique("rate_limit_states_org_platform_unique").on(t.organisationId, t.platform),
]);

// ── AI Media Generation (Epic 1 & 2) ─────────────────────────────────────────
// See db/ai-credits.sql and db/media-generation.sql for the canonical DDL (hand-written,
// applied manually as owner). These declarations mirror those tables for type-safe queries.

// Epic 2, US4: per-org AI generation credit balance (spendable + held by in-flight jobs).
export const aiCreditBalance = pgTable("ai_credit_balance", {
  organisationId: integer("organisation_id").primaryKey().references(() => organisations.id, { onDelete: "cascade" }),
  balance: integer("balance").notNull().default(0),                // spendable credits
  held: integer("held").notNull().default(0),                      // reserved by in-flight jobs
  lastGrantedPeriod: date("last_granted_period"),                  // first-of-month (UTC) monthly grant last applied
  autonomousPeriodStart: date("autonomous_period_start"),          // US5 autonomous-cap window
  autonomousUsed: integer("autonomous_used").notNull().default(0),
  // X posting credits (db/x-post-credits.sql, db/x-credit-packs.sql). Retired by the single task
  // allowance (docs/task-metering.md); declared so the cutover conversion is type-checked.
  xUsed: integer("x_used").notNull().default(0),
  xPeriodStart: date("x_period_start"),
  xBonus: integer("x_bonus").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Epic 2, US4: append-only audit of credit economic events (grants +, successful debits -).
export const aiCreditLedger = pgTable("ai_credit_ledger", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  delta: integer("delta").notNull(),                               // +grant/+adjustment, -debit
  reason: text("reason").notNull(),                                // monthly_grant|image_generation|video_generation|x_post_text|x_post_link|admin_adjustment
  jobId: integer("job_id"),                                        // FK to mediaGenerationJobs.id (nullable)
  // Per-assistant attribution (Billing "Usage & Credits"). Set on X-post debits, which carry no
  // job_id; media debits are attributed via job_id → mediaGenerationJobs.assistantId instead.
  // Nullable — genuinely manual (user-initiated) spend has no assistant.
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  balanceAfter: integer("balance_after"),
  isAutonomous: boolean("is_autonomous").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("ai_credit_ledger_org_created_idx").on(t.organisationId, t.createdAt),
  index("ai_credit_ledger_assistant_idx").on(t.organisationId, t.assistantId, t.createdAt),
]);

// Delivered chat replies per month, for 1 task per 10 (db/z-chat-task-tally.sql, src/utils/basic-work.ts).
export const chatTaskTally = pgTable("chat_task_tally", {
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  periodStart: timestamp("period_start").notNull(),
  messages: integer().notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.organisationId, t.periodStart] })]);

// One task allowance (db/task-ledger.sql, docs/task-metering.md): what every task paid for.
// usage_counters.task_count is the fast counter; this is the itemised breakdown behind it.
export const taskLedger = pgTable("task_ledger", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  periodStart: timestamp("period_start").notNull(),
  kind: text("kind").notNull(),                                    // WorkKind | 'bonus_grant'
  units: integer("units").notNull(),
  bonusUnits: integer("bonus_units").notNull().default(0),         // part of a work charge paid from bonus tasks
  source: text("source").notNull().default('work'),                // work | conversion | admin | purchase
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  ref: text("ref"),
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("task_ledger_org_period_idx").on(t.organisationId, t.periodStart),
  index("task_ledger_assistant_idx").on(t.organisationId, t.assistantId, t.periodStart),
  // One conversion row per org — what makes db/ops/task-allowance-cutover.sql safe to re-run.
  uniqueIndex("task_ledger_one_conversion_idx").on(t.organisationId).where(sql`source = 'conversion'`),
]);

// What work costs in tasks, set in Admin → Money → Task costs (db/z-task-costs.sql, src/utils/task-costs.ts).
// System Map (docs/system-map-plan.md): monthly bills no API call shows. db/z-system-fixed-costs.sql.
export const systemFixedCosts = pgTable("system_fixed_costs", {
  id: serial().primaryKey(),
  systemKey: text("system_key").notNull(),
  label: text("label").notNull().default(''),
  amountMonthly: decimal("amount_monthly", { precision: 10, scale: 2 }).notNull(),
  currency: text("currency").notNull().default('GBP'),           // GBP | USD | EUR
  startedOn: date("started_on", { mode: 'string' }).notNull(),
  endedOn: date("ended_on", { mode: 'string' }),
  note: text("note").notNull().default(''),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [index("system_fixed_costs_system_idx").on(t.systemKey)]);

// System Map Phase 3 (docs/system-map-plan.md): monthly "better options" checks and the decisions
// they must respect. db/z-system-reviews.sql.
export const systemReviews = pgTable("system_reviews", {
  id: serial().primaryKey(),
  systemKey: text("system_key").notNull(),
  status: text("status").notNull().default('queued'),             // queued | running | done | failed
  verdict: text("verdict"),                                       // keep | consider | switch
  summary: text("summary").notNull().default(''),
  alternatives: jsonb("alternatives").notNull().default([]),
  sources: jsonb("sources").notNull().default([]),
  model: text("model"),
  searchCount: integer("search_count").notNull().default(0),
  error: text("error"),
  trigger: text("trigger").notNull().default('manual'),           // manual | monthly | chat
  requestedBy: integer("requested_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  finishedAt: timestamp("finished_at"),
}, (t) => [index("system_reviews_system_idx").on(t.systemKey, t.createdAt)]);

export const systemDecisions = pgTable("system_decisions", {
  id: serial().primaryKey(),
  systemKey: text("system_key").notNull(),
  decision: text("decision").notNull(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  retiredAt: timestamp("retired_at"),
}, (t) => [index("system_decisions_system_idx").on(t.systemKey)]);

export const taskCostChanges = pgTable("task_cost_changes", {
  id: serial().primaryKey(),
  status: text("status").notNull(),                                // baseline | draft | announced | cancelled
  effectiveFrom: timestamp("effective_from").notNull(),
  reason: text("reason").notNull().default(''),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  announcedBy: integer("announced_by").references(() => users.id, { onDelete: "set null" }),
  announcedAt: timestamp("announced_at"),
  cancelledBy: integer("cancelled_by").references(() => users.id, { onDelete: "set null" }),
  cancelledAt: timestamp("cancelled_at"),
});

export const taskCostChangeItems = pgTable("task_cost_change_items", {
  changeId: integer("change_id").notNull().references(() => taskCostChanges.id, { onDelete: "cascade" }),
  costKey: text("cost_key").notNull(),                             // CostKey (src/config/task-weights.ts)
  oldUnits: integer("old_units"),
  newUnits: integer("new_units").notNull(),
}, (t) => [primaryKey({ columns: [t.changeId, t.costKey] })]);

// A workspace owner's acceptance of a change, once per workspace.
export const taskCostAcceptances = pgTable("task_cost_acceptances", {
  changeId: integer("change_id").notNull().references(() => taskCostChanges.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  acceptedAt: timestamp("accepted_at").defaultNow().notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
}, (t) => [
  primaryKey({ columns: [t.changeId, t.organisationId] }),
  index("task_cost_acceptances_org_idx").on(t.organisationId),
]);

// The free 14-day trial, one row per workspace (db/z-trial-plan.sql, src/utils/trial.ts).
export const trials = pgTable("trials", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().unique().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  startedAt: timestamp("started_at").notNull(),
  endsAt: timestamp("ends_at").notNull(),
  reminderSentAt: timestamp("reminder_sent_at"),
  endedAt: timestamp("ended_at"),
  convertedAt: timestamp("converted_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("trials_due_idx").on(t.endsAt),
  index("trials_user_idx").on(t.userId),
]);

// Non-expiring bonus tasks, spent only after the monthly allowance (db/task-ledger.sql).
export const taskBonus = pgTable("task_bonus", {
  organisationId: integer("organisation_id").primaryKey().references(() => organisations.id, { onDelete: "cascade" }),
  bonusTasks: integer("bonus_tasks").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Epic 1, US1/US2: one row per media generation request (image or video). Images complete
// quickly (synchronous poll); video is async (submit → background poll → download to R2).
export const mediaGenerationJobs = pgTable("media_generation_jobs", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),  // set for autonomous (US5)

  mediaType: text("media_type").notNull(),                         // 'image' | 'video'
  prompt: text("prompt").notNull(),
  aspectRatio: text("aspect_ratio").notNull(),                     // '1:1' | '16:9' | '9:16' | '4:5'
  durationSeconds: integer("duration_seconds"),                    // video only
  model: text("model").notNull(),                                  // resolved Fal model id
  creditCost: integer("credit_cost").notNull(),                    // credits held/charged for this job
  isAutonomous: boolean("is_autonomous").notNull().default(false),

  // Lifecycle: queued → processing → completed | failed | flagged (content policy)
  status: text("status").notNull().default("queued"),
  falRequestId: text("fal_request_id"),                            // Fal queue request id
  falStatusUrl: text("fal_status_url"),
  falResponseUrl: text("fal_response_url"),
  candidates: jsonb("candidates").default([]),                     // ephemeral Fal result URLs (image grid) pending selection
  resultAssetIds: jsonb("result_asset_ids").default([]),           // content_assets.id[] persisted to R2
  errorMessage: text("error_message"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("media_generation_jobs_org_idx").on(t.organisationId),
  index("media_generation_jobs_status_idx").on(t.status),
]);

// Phase 4: one row per Remotion Lambda render of a video post's timed text overlays.
// Canonical DDL: db/post-render-jobs.sql (apply manually as owner — no db:push).
// Rendering is asynchronous (distributed across Lambda), so it is a job: trigger renderMediaOnLambda
// → poll getRenderProgress → download the S3 output to R2 → attach to the post → publish gate clears.
export const postRenderJobs = pgTable("post_render_jobs", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  postId: integer("post_id").notNull().references(() => scheduledPosts.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  status: text("status").notNull().default("queued"),              // 'queued' | 'rendering' | 'completed' | 'failed'
  // { width, height, fps, durationInFrames } — the frame metadata for the composition. Snapshotted at
  // trigger time because the video's duration isn't stored on content_assets (the client reads it off
  // the <video>); overlays + the presigned videoSrc are re-derived fresh on each render attempt.
  renderInput: jsonb("render_input"),
  renderId: text("render_id"),                                     // Remotion Lambda render id (with bucket, identifies the render)
  bucketName: text("bucket_name"),                                 // Remotion's S3 bucket for this render's output/progress
  region: text("region"),                                          // AWS region the render ran in
  outputAssetId: integer("output_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),  // the rendered video, persisted to R2
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("post_render_jobs_org_idx").on(t.organisationId),
  index("post_render_jobs_post_idx").on(t.postId),
  index("post_render_jobs_status_idx").on(t.status),
]);

// Canva connector, US3: one row per design being imported into the Content Library.
// Canonical DDL: db/canva-import.sql (apply manually as owner — no db:push).
// Canva's export API is asynchronous, so import is a job: export → poll → download → R2.
// A multi-page design exports one image per page, so one job can yield several assets.
export const canvaImportJobs = pgTable("canva_import_jobs", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),

  designId: text("design_id").notNull(),                           // Canva design id being exported
  designTitle: text("design_title"),                               // title at selection time (names the assets)
  designType: text("design_type"),                                 // Canva design_type, decides mp4 vs png export
  exportJobId: text("export_job_id"),                              // Canva export job id, set once created

  // Lifecycle: queued → processing → completed | failed
  status: text("status").notNull().default("queued"),
  resultAssetIds: jsonb("result_asset_ids").default([]),           // content_assets.id[] persisted to R2
  errorMessage: text("error_message"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("canva_import_jobs_org_idx").on(t.organisationId),
  index("canva_import_jobs_status_idx").on(t.status),
]);

// ── Chat Persistence (Digital Assistant Orchestrator) ────────────────────────
// Canonical DDL: db/chat-sessions.sql (apply manually as owner — no db:push).
// One session = one conversation thread between a user and a per-org assistant
// instance, routed through netlify/functions/chat-orchestrator.ts.

export const chatSessions = pgTable("chat_sessions", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // The per-org assistant INSTANCE (not the master template) this conversation belongs to.
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  // 'active' | 'archived'
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // Hot path: "my open conversations in this workspace" (tenant-scoped list).
  index("chat_sessions_org_user_status_idx").on(t.organisationId, t.userId, t.status),
  index("chat_sessions_assistant_idx").on(t.aiAssistantId),
  check("chat_sessions_status_check", sql`${t.status} IN ('active', 'archived')`),
]);

// Individual turns within a chat session. uiElementJson carries the serialised state of
// "Disruptive UI" blocks rendered inline with an assistant reply (e.g. a Lead Scoring
// Card or an Action Item table) so conversations re-hydrate exactly as first rendered.
export const chatMessages = pgTable("chat_messages", {
  id: serial().primaryKey(),
  chatSessionId: integer("chat_session_id").notNull().references(() => chatSessions.id, { onDelete: "cascade" }),
  // 'user' | 'assistant' | 'system'
  role: text("role").notNull(),
  content: text("content").notNull(),
  uiElementJson: jsonb("ui_element_json"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  // Hot path: replaying a session's transcript in order.
  index("chat_messages_session_created_idx").on(t.chatSessionId, t.createdAt),
  check("chat_messages_role_check", sql`${t.role} IN ('user', 'assistant', 'system')`),
]);

// Files attached to a chat turn (db/z-chat-attachments.sql). A picture is uploaded into the media
// library first (assetId); a document keeps only its words (text). Scoped by organisation.
export const chatAttachments = pgTable("chat_attachments", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  chatSessionId: integer("chat_session_id").notNull().references(() => chatSessions.id, { onDelete: "cascade" }),
  chatMessageId: integer("chat_message_id").references(() => chatMessages.id, { onDelete: "set null" }),
  kind: text().notNull(),
  assetId: integer("asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
  name: text().notNull(),
  text: text(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("chat_attachments_session_idx").on(t.chatSessionId, t.createdAt),
  index("chat_attachments_org_idx").on(t.organisationId),
  check("chat_attachments_kind_check", sql`${t.kind} IN ('image','document')`),
]);

// ── Internal Data Hub (Golden Rule 2) ─────────────────────────────────────────
// Tenant work products produced by the Tier 1 assistants — processed leads,
// enrichment diffs, meeting notes, ledger invoices, triaged tickets. One table for
// all five roles: `data` holds the exact uiElement wire shape the chat orchestrator
// emitted (or a CSV-imported row mapped into that shape), so the Data Hub tab on
// assistant-detail.html re-renders records with the same DisruptiveUIRegistry
// renderers the chat transcript uses. NOT Be More Swan's own sales pipeline — that
// is the `leads` table above.
export const assistantRecords = pgTable("assistant_records", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  // The per-org assistant INSTANCE that produced/owns this record.
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  // 'lead' | 'enrichment' | 'meeting' | 'invoice' | 'ticket' | 'lead_idea'
  // | 'campaign_order' | 'campaign_decision'  (Campaign Assistant — db/campaign-records.sql)
  recordType: text("record_type").notNull(),
  // Display name + dedupe key within (assistant, recordType): lead/company name,
  // enriched record name, meeting title, invoice client, ticket subject.
  title: text("title").notNull(),
  // Freeform per-type lifecycle label ('hot', 'open', 'chased', 'Escalated', …) —
  // rendered as a chip and filterable, not enum-constrained so roles can evolve.
  status: text("status"),
  // Human-in-the-loop approval gate (separate from the freeform domain `status` above):
  // every AI-produced record enters 'pending_approval' and surfaces in the assistant's Review
  // Queue; the user approves/rejects, and 'approved' → 'scheduled' (with scheduled_for) puts it
  // on the Calendar. Nothing should execute against a record until it is approved/scheduled.
  // 'pending_approval' | 'approved' | 'scheduled' | 'rejected'. CSV-imported rows (user-supplied,
  // not AI-generated) are created 'approved'.
  approvalStatus: text("approval_status").notNull().default("pending_approval"),
  // When approvalStatus='scheduled', the moment the work is due — read by the assistant Calendar.
  scheduledFor: timestamp("scheduled_for"),
  // 'chat' | 'csv_import' | 'integration' | 'manual' (Data Hub "Add Lead") | 'agent' (AI-proposed)
  source: text("source").notNull().default("chat"),
  // The serialised uiElement payload (see disruptive-ui-registry.js wire shapes).
  data: jsonb("data").notNull(),
  // Leads board (docs/lead-board-plan.md, db/z-lead-board-stage.sql): a CACHED copy of
  // leadBoardStage() (src/config/lead-board-stage.ts) for lead rows, refreshed by
  // src/lib/lead-board-stage.ts when a trigger marks the lead in lead_board_dirty. NULL on other
  // record types and on a lead not yet refreshed. Never write these by hand — the rule decides.
  boardStage: text("board_stage"),
  boardGroup: text("board_group"),
  boardNeedsAttention: boolean("board_needs_attention").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // Hot path: the Data Hub tab listing one assistant's records of one type.
  index("assistant_records_org_assistant_type_idx").on(t.organisationId, t.aiAssistantId, t.recordType),
  // Hot path for the Review Queue tab: one assistant's records of one type filtered by approval gate.
  index("assistant_records_approval_idx").on(t.organisationId, t.aiAssistantId, t.recordType, t.approvalStatus),
  check("assistant_records_type_check", sql`${t.recordType} IN ('lead', 'enrichment', 'meeting', 'invoice', 'ticket', 'lead_idea', 'campaign_order', 'campaign_decision')`),
  check("assistant_records_source_check", sql`${t.source} IN ('chat', 'csv_import', 'integration', 'manual', 'agent')`),
  check("assistant_records_approval_check", sql`${t.approvalStatus} IN ('pending_approval', 'approved', 'scheduled', 'rejected')`),
  check("assistant_records_board_stage_check", sql`${t.boardStage} IS NULL OR ${t.boardStage} IN ('new','to_approve','emailed','replied','won','closed','deleted')`),
  // The Leads board: one assistant's leads in one group (partial: leads only).
  index("assistant_records_board_stage_idx").on(t.organisationId, t.aiAssistantId, t.boardStage).where(sql`${t.recordType} = 'lead'`),
]);

// Leads whose cached board stage may be stale. Written ONLY by the DB triggers in
// db/z-lead-board-stage.sql (on assistant_records, lead_threads, sequence_enrolments); drained by
// src/lib/lead-board-stage.ts, which deletes a mark only if marked_at is unchanged since it read it.
export const leadBoardDirty = pgTable("lead_board_dirty", {
  recordId: integer("record_id").primaryKey().references(() => assistantRecords.id, { onDelete: "cascade" }),
  markedAt: timestamp("marked_at", { withTimezone: true }).defaultNow().notNull(),
});

// Meeting Note Taker Phase 3 — normalized action_items (per-task PM sync ledger).
// SQL: db/action-items.sql (apply manually — no drizzle-kit push).
// Design: docs/meeting-note-taker-phase3-plan.md. One row per approved meeting action item,
// child of the meeting assistant_records row. Materialized at approval time from
// data.tasks; the create_tasks handlers sync each into Jira/Asana and stamp per-row state so
// partial syncs + retries are idempotent ("5 of 8 synced"). The data JSON blob stays the
// render/edit source of truth; this table is the sync ledger only.
export const actionItems = pgTable("action_items", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  meetingRecordId: integer("meeting_record_id").notNull().references(() => assistantRecords.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  assignee: text("assignee"),                              // free-text owner, may be 'Unassigned'
  dueDate: text("due_date"),                               // echoed as the LLM produced it ('by Friday')
  syncStatus: text("sync_status").notNull().default("pending"), // pending | synced | failed | skipped
  provider: text("provider"),                              // 'jira' | 'asana' | null until first sync
  externalTicketId: text("external_ticket_id"),
  externalUrl: text("external_url"),
  errorMessage: text("error_message"),
  syncedAt: timestamp("synced_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("action_items_meeting_idx").on(t.meetingRecordId),
  index("action_items_org_status_idx").on(t.organisationId, t.syncStatus),
  // Idempotent materialization: re-approving/editing a meeting upserts rather than duplicating.
  uniqueIndex("action_items_meeting_desc_uidx").on(t.meetingRecordId, t.description),
  check("action_items_sync_status_check", sql`${t.syncStatus} IN ('pending','synced','failed','skipped')`),
]);

// ────────────────────────────────────────────────────────────────────────────
// Autonomous Content Engine — Phase 0 blog content model.
// SQL: db/blog-posts.sql, db/widget-configs.sql (apply manually — no drizzle-kit push).
// Design: docs/content-engine-epic-plan.md §8–§11.
// blog_posts is the long-form Markdown counterpart to scheduledPosts (which stays social-only);
// it reuses contentAssets, contentProvenance, contentGenerationJobs, aiBlueprints, pendingActions.
// ────────────────────────────────────────────────────────────────────────────
export const blogPosts = pgTable("blog_posts", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }), // set for autonomous drafts
  ownerId: integer("owner_id").references(() => users.id, { onDelete: "set null" }),
  ownerLabel: text("owner_label"),                          // "AI: Marketing Mike" | "Jane Smith"

  // Body
  title: text("title").notNull(),
  bodyMarkdown: text("body_markdown").notNull().default(""), // editable source of truth (US 1.2)
  publishedPayload: jsonb("published_payload"),              // sanitised HTML + meta snapshot served by the widget (US 3.1)

  // SEO metadata (US 1.3)
  slug: text("slug"),                                        // unique per org (partial unique index, slug not null)
  metaTitle: text("meta_title"),
  metaDescription: text("meta_description"),
  tags: jsonb("tags").notNull().default([]),
  canonicalUrl: text("canonical_url"),
  robots: text("robots").notNull().default("index,follow"), // <meta name="robots"> for the hosted page (US 1.3)

  // Hero / feature graphic
  featureAssetId: integer("feature_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),

  // A/B hook testing (US 5.2) — hookVariants: [{ id:'A', h1, intro }, ...]
  hookVariants: jsonb("hook_variants").notNull().default([]),
  winningVariant: text("winning_variant"),                  // null until resolve-ab-tests decides
  abState: text("ab_state").notNull().default("off"),       // off|testing|decided

  // Distribution (per-target status): { widget, substack, medium, rss }
  destinations: jsonb("destinations").notNull().default({}),

  // The list thumbnail, derived at publish time from published_payload by
  // src/utils/blog-card-image.ts: feature image → first body image → nothing. Denormalised so a
  // list of 50 posts costs three small columns rather than 50 full article bodies. A REFERENCE,
  // never a URL to our own storage — presigned R2 URLs expire. See db/blog-card-image.sql.
  cardImageAssetId: integer("card_image_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
  cardImageUrl: text("card_image_url"),
  cardImageAlt: text("card_image_alt"),

  // Workflow & governance
  status: text("status").notNull().default("draft"),
  publishDate: timestamp("publish_date"),
  publishedAt: timestamp("published_at"),
  isAutonomous: boolean("is_autonomous").notNull().default(false),
  generationReason: text("generation_reason"),
  // The topic it was written under (db/z-content-topics.sql): a content_pillars row on this assistant.
  pillarId: integer("pillar_id").references(() => contentPillars.id, { onDelete: "set null" }),
  pillar: text("pillar"),
  // Why the last scheduled publish failed, for the owner (publish-blog-posts.ts); cleared when the
  // article is booked again or published. db/blog-failure-reason.sql — ⚠️ apply before deploying.
  failureReason: text("failure_reason"),

  // Provenance & AI linkage (reused infra)
  provenanceContentId: text("provenance_content_id"),       // → contentProvenance.contentId
  confidenceScore: text("confidence_score"),                // 'green' | 'amber' | 'red' | null
  factualClaims: jsonb("factual_claims"),
  jobId: text("job_id"),                                    // → contentGenerationJobs.jobId
  blueprintId: integer("blueprint_id").references(() => aiBlueprints.id, { onDelete: "set null" }),

  // Content-decay detection (US 5.1)
  trafficBaseline: integer("traffic_baseline"),
  // ⚠️ NOT the same shape as traffic_baseline above. That is a running PEAK of impressions (it
  // never falls, by design, so decay can be measured against it); this is the LATEST windowed
  // click count, overwritten on every daily ingest. Never divide one by the other for a CTR.
  // NULL = never measured, which is a different answer from 0 = nobody clicked. db/blog-search-clicks.sql
  searchClicks: integer("search_clicks"),
  lastMetricsAt: timestamp("last_metrics_at"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("blog_posts_org_status_idx").on(t.organisationId, t.status),
  index("blog_posts_assistant_idx").on(t.assistantId),
  index("blog_posts_publish_date_idx").on(t.publishDate),
  uniqueIndex("blog_posts_org_slug_unique").on(t.organisationId, t.slug).where(sql`${t.slug} IS NOT NULL`),
  check("blog_posts_status_check", sql`${t.status} IN ('draft','pending_approval','in_review','approved','scheduled','publishing','published','paused','failed','rejected','archived')`),
  check("blog_posts_ab_state_check", sql`${t.abState} IN ('off','testing','decided')`),
  check("blog_posts_robots_check", sql`${t.robots} IN ('index,follow','index,nofollow','noindex,follow','noindex,nofollow')`),
]);

// Ordered media junction — mirrors scheduledPostAssets.
export const blogPostAssets = pgTable("blog_post_assets", {
  blogPostId: integer("blog_post_id").notNull().references(() => blogPosts.id, { onDelete: "cascade" }),
  contentAssetId: integer("content_asset_id").notNull().references(() => contentAssets.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
}, (t) => [
  unique("blog_post_assets_pk").on(t.blogPostId, t.contentAssetId),
  index("blog_post_assets_post_idx").on(t.blogPostId),
]);

// Native BMS widget config (US 3.1). public_key is baked into the embed <script data-bms-key>.
export const widgetConfigs = pgTable("widget_configs", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  publicKey: text("public_key").notNull().unique(),         // 'wgt_<nanoid>' — rotatable
  name: text("name").notNull().default("Default"),
  theme: jsonb("theme").notNull().default({}),              // { accent, fontFamily, layout, customCss, badge }
  allowedOrigins: text("allowed_origins").array(),          // optional origin allowlist; null = any (public read)
  // Where the customer actually publishes — reconstructs the public per-post URL on THEIR domain so
  // canonical can credit them: (siteBaseUrl,'/blog/{slug}') → https://acme.com/blog/my-post. BOTH
  // required before we canonicalise to the customer; site_post_path alone collapses the blog (see
  // blog-seo-metadata.sql). CHECK enforces a rooted path containing the {slug} placeholder.
  siteBaseUrl: text("site_base_url"),                       // e.g. 'https://acme.com'
  sitePostPath: text("site_post_path"),                     // e.g. '/blog/{slug}'
  badgeEnabled: boolean("badge_enabled").notNull().default(true), // AI Transparency Badge (US 6.1 AC2)
  status: text("status").notNull().default("active"),       // active | disabled
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("widget_configs_org_idx").on(t.organisationId),
  check("widget_configs_status_check", sql`${t.status} IN ('active','disabled')`),
  check("widget_configs_site_post_path_check", sql`${t.sitePostPath} IS NULL OR (${t.sitePostPath} LIKE '/%' AND ${t.sitePostPath} LIKE '%{slug}%')`),
]);

// A/B engagement aggregates per (blog_post, variant) — upserted by widget-ab-beacon (US 5.2).
export const blogAbStats = pgTable("blog_ab_stats", {
  blogPostId: integer("blog_post_id").notNull().references(() => blogPosts.id, { onDelete: "cascade" }),
  variantId: text("variant_id").notNull(),                  // 'A' | 'B' | 'C'
  impressions: integer("impressions").notNull().default(0),
  engagedCount: integer("engaged_count").notNull().default(0),
  sumDwellMs: bigint("sum_dwell_ms", { mode: "number" }).notNull().default(0),
  sumScrollPct: bigint("sum_scroll_pct", { mode: "number" }).notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  unique("blog_ab_stats_pk").on(t.blogPostId, t.variantId),
  index("blog_ab_stats_post_idx").on(t.blogPostId),
]);

// Anonymous per-POST reader engagement from widget.js — dwell time and scroll depth for every
// published post, not just ones running a headline test (db/blog-engagement-stats.sql).
//
// ⚠️ Deliberately NOT folded into blogAbStats above. That table is keyed per variant and is scored
// by resolve-ab-tests to pick a headline winner; a whole-post row in it would be treated as a
// competing variant and would win on volume alone. Different question, different table.
export const blogEngagementStats = pgTable("blog_engagement_stats", {
  blogPostId: integer("blog_post_id").primaryKey().references(() => blogPosts.id, { onDelete: "cascade" }),
  views: integer("views").notNull().default(0),          // measured reads (beacon flushes), not page loads
  sumDwellMs: bigint("sum_dwell_ms", { mode: "number" }).notNull().default(0),
  sumScrollPct: bigint("sum_scroll_pct", { mode: "number" }).notNull().default(0),
  engagedCount: integer("engaged_count").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ────────────────────────────────────────────────────────────────────────────
// Lead Generator — Outbound Discovery Layer
// Design: docs/lead-generator-discovery-plan.md. SQL: db/lead-discovery.sql
// (apply manually — no drizzle-kit push). Turns the inbound Lead Generator
// (roleKey `lead_qualifier`) into a proactive outbound discovery engine.
//
// NOTE: distinct from the `leads` table above (that is Be More Swan's OWN
// trial/upgrade sales pipeline). Qualified `discovered_leads` are mirrored into
// `assistant_records` (recordType 'lead', approvalStatus 'pending_approval') so
// the existing Data Hub / Review Queue / Calendar UI renders them unchanged.
// ────────────────────────────────────────────────────────────────────────────

// The user-authored "Idea / Campaign Blueprint" — the Phase-1 hypothesis that
// drives a discovery run. Supersedes the LLM-generated `lead_idea` records.
export const discoveryCampaigns = pgTable("discovery_campaigns", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  // Short human label for the saved search, e.g. "UK retreat venues". Nullable: every campaign
  // predating db/signal-inbox-1a.sql has none, and readers fall back to a truncated `idea`.
  // Exists because `idea` is a paragraph — the Signal Inbox needs something chip-sized to filter by.
  name: text("name"),
  // The user's business hypothesis, e.g. "Boutique hotels in Southern Europe with no booking app".
  idea: text("idea").notNull(),
  // { demographics, industries: string[], painSignals: string[], sizeBand }.
  targetPersona: jsonb("target_persona"),
  // draft → active (runs on schedule) → paused → archived.
  status: text("status").notNull().default("draft"),
  // ICP snapshot taken at activation so a run is reproducible if onboarding changes later.
  icpSnapshot: jsonb("icp_snapshot"),
  // The search plan a human read and approved before the run was allowed to spend anything —
  // { queries, persona, exclusions, approvedAt, approvedBy }. NULL means no brief was ever
  // approved, which is how every campaign predating db/discovery-approved-brief.sql reads.
  // ⚠️ Deliberately NOT nested inside icpSnapshot: that column is the attribution key stamped
  // onto every revenue-ledger event, and overloading it would change what those rows mean.
  // ⚠️ The stored queries are the FIRST run's instance, not a script to replay — identical
  // queries re-find identical domains and the (campaign_id, domain) dedupe then discards them all.
  approvedBrief: jsonb("approved_brief"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("discovery_campaigns_assistant_idx").on(t.organisationId, t.aiAssistantId, t.status),
  check("discovery_campaigns_status_check", sql`${t.status} IN ('draft','active','paused','archived')`),
]);

// Declarative cadence per campaign. The dispatcher reads these — we never register
// per-campaign Netlify crons.
export const discoverySchedules = pgTable("discovery_schedules", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => discoveryCampaigns.id, { onDelete: "cascade" }),
  cadence: text("cadence").notNull().default("weekly"),          // 'one_off' | 'daily' | 'weekly'
  daysOfWeek: jsonb("days_of_week"),                             // [1] = Monday, for weekly cadence
  runAtHourUtc: integer("run_at_hour_utc").notNull().default(8), // 08:00 batch
  timezone: text("timezone").notNull().default("UTC"),
  isEnabled: boolean("is_enabled").notNull().default(true),
  lastRunAt: timestamp("last_run_at"),
  nextRunAt: timestamp("next_run_at"),                           // the dispatcher's claim key
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("discovery_schedules_due_idx").on(t.isEnabled, t.nextRunAt),
  uniqueIndex("discovery_schedules_campaign_uidx").on(t.campaignId),
  check("discovery_schedules_cadence_check", sql`${t.cadence} IN ('one_off','daily','weekly')`),
]);

// Per-campaign cost ceilings + brand-safety lists. Counters are enforced inside the
// worker before each search/scrape/LLM call.
export const discoveryGuardrails = pgTable("discovery_guardrails", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => discoveryCampaigns.id, { onDelete: "cascade" }),
  maxLeadsPerRun: integer("max_leads_per_run").notNull().default(50),
  maxLeadsPerMonth: integer("max_leads_per_month").notNull().default(500),
  maxSearchCallsPerRun: integer("max_search_calls_per_run").notNull().default(100),
  // Ceiling on PAID contact lookups per run (tier-2 enrichment, src/lib/discovery-enrich-provider.ts).
  // Counts ATTEMPTS, not hits — a miss costs the same as a find. Deliberately smaller than
  // maxLeadsPerRun: the free scraper covers roughly a third of hot/warm leads unaided, so a run
  // needing more than this many purchases has a targeting problem worth noticing rather than
  // spending through. Inert unless DISCOVERY_ENRICH_PROVIDER names a provider.
  // SQL: db/discovery-enrichment-cap.sql (MANUAL APPLY — keep this line in sync or a push drops it).
  maxEnrichmentCallsPerRun: integer("max_enrichment_calls_per_run").notNull().default(200),  // raised from 25 for §5 — see db/discovery-enrichment-cap-raise.sql
  maxTokensPerRun: integer("max_tokens_per_run").notNull().default(200000),
  maxCostGbpPerRun: decimal("max_cost_gbp_per_run", { precision: 10, scale: 2 }).notNull().default("2.00"),
  negativeKeywords: jsonb("negative_keywords"),                  // hard-exclude terms (competitors, sensitive)
  excludedDomains: jsonb("excluded_domains"),                    // hard-exclude domains
  requireHumanApproval: boolean("require_human_approval").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("discovery_guardrails_campaign_uidx").on(t.campaignId),
]);

// The job queue — drained by process-discovery-jobs.ts using FOR UPDATE SKIP LOCKED,
// mirroring content_generation_jobs. `cursor` makes a run resumable across the
// per-tick wall-clock budget so a logical run survives function timeouts.
export const discoveryJobs = pgTable("discovery_jobs", {
  id: serial().primaryKey(),
  jobId: text("job_id").notNull().unique(),                      // UUID assigned at enqueue time
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => discoveryCampaigns.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("queued"),            // queued | processing | completed | failed
  stage: text("stage"),                                          // query_gen | searching | scoring | promoting
  attempt: integer("attempt").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  nextRetryAt: timestamp("next_retry_at"),
  errorMessage: text("error_message"),
  triggerType: text("trigger_type").notNull().default("scheduled"), // 'scheduled' | 'on_demand'
  // Resumable cursor: { queries, queryIndex, leadsFound, tokensUsed, costGbp }.
  cursor: jsonb("cursor"),
  // Signal Inbox (db/signal-inbox-1a.sql): when this run's results were published to the inbox and
  // the user notified. The IDEMPOTENCY key for that notification — a run is resumable across ticks
  // and can be retried, so without this a single logical run could notify several times.
  signalsPublishedAt: timestamp("signals_published_at"),
  leadsFound: integer("leads_found").notNull().default(0),
  searchCallsMade: integer("search_calls_made").notNull().default(0),
  tokensUsed: integer("tokens_used").notNull().default(0),
  costGbp: decimal("cost_gbp", { precision: 10, scale: 4 }).notNull().default("0"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("discovery_jobs_status_idx").on(t.status, t.nextRetryAt),
  index("discovery_jobs_campaign_idx").on(t.campaignId, t.status),
  check("discovery_jobs_status_values_check", sql`${t.status} IN ('queued','processing','completed','failed')`),
]);

// Raw discovery output with provenance. Dedupe key is (campaign, normalised domain).
// Qualified rows are mirrored into assistant_records via assistantRecordId.
export const discoveredLeads = pgTable("discovered_leads", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => discoveryCampaigns.id, { onDelete: "cascade" }),
  jobId: integer("job_id").references(() => discoveryJobs.id, { onDelete: "set null" }), // run that found it
  companyName: text("company_name").notNull(),
  domain: text("domain"),                                        // normalised (lowercased, no www) — dedupe key
  contactName: text("contact_name"),
  contactEmail: text("contact_email"),
  // Provenance — why/where this was surfaced.
  sourceUrl: text("source_url"),
  discoveredVia: text("discovered_via"),                         // 'niche_scrape' | 'intent_signal' | 'footprint'
  matchedQuery: text("matched_query"),                           // the exact query that surfaced it
  signals: jsonb("signals"),                                     // { hiring, techStack: string[], pressMentions: string[] }
  // Qualification (reuses the lead_scoring_card shape).
  score: integer("score"),
  rating: text("rating"),                                        // 'hot' | 'warm' | 'cold'
  scoringCard: jsonb("scoring_card"),
  // Discovery-side lifecycle, distinct from the assistant_records approval gate.
  status: text("status").notNull().default("discovered"),        // discovered → qualified → promoted → discarded
  assistantRecordId: integer("assistant_record_id").references(() => assistantRecords.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("discovered_leads_campaign_domain_uidx").on(t.campaignId, t.domain).where(sql`domain IS NOT NULL`),
  index("discovered_leads_campaign_status_idx").on(t.campaignId, t.status),
  check("discovered_leads_status_check", sql`${t.status} IN ('discovered','qualified','promoted','discarded')`),
]);

// ────────────────────────────────────────────────────────────────────────────
// REVENUE LEDGER — Phase 0 of docs/lead-generator-revenue-engine-plan.md
// ────────────────────────────────────────────────────────────────────────────
// The append-only fact stream behind the whole revenue engine. Every lifecycle transition a lead
// goes through lands here, and the Strategy Agent (Phase 5) reads ONLY from this table.
//
// Append-only is load-bearing, not stylistic: the strategy loop must be re-runnable over history
// after a prompt change without corrupting state, which is what lets a proposed ICP pivot be
// evaluated against past outcomes before it is applied.
//
// Written exclusively through src/utils/revenue-ledger.ts `recordEvent()` — the notify.ts pattern.
// Do not insert here directly; the vocabularies in src/config/revenue-events.ts and the CHECK
// constraints below are only enforceable if there is one writer.
//
// Migration: db/revenue-events.sql (MANUAL APPLY — no drizzle-kit push). The check() calls here
// MUST stay in sync with the SQL, or a later push silently reverts the DDL.
export const revenueEvents = pgTable("revenue_events", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  // Nullable: a backfilled or org-level event may have no surviving assistant instance.
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),

  // Subject of the event. discoveredLeadId is the common case; assistantRecordId links to the
  // human-facing record (Review Queue row) when one exists. Both nullable — a signal can arrive
  // before either exists.
  discoveredLeadId: integer("discovered_lead_id").references(() => discoveredLeads.id, { onDelete: "cascade" }),
  assistantRecordId: integer("assistant_record_id").references(() => assistantRecords.id, { onDelete: "set null" }),

  eventType: text("event_type").notNull(),
  // 'system' | 'agent' | 'user' — makes "how much of this pipeline is genuinely autonomous?"
  // answerable, and is the join key for judging whether raising an autonomy level helped.
  actor: text("actor").notNull().default("system"),
  actorUserId: integer("actor_user_id").references(() => users.id, { onDelete: "set null" }),

  // Terminal-event fields. NULL on every non-terminal event — the partial index below depends on it.
  outcome: text("outcome"),                                 // 'won' | 'lost' | 'disqualified'
  lossReason: text("loss_reason"),                          // closed vocabulary; see LOSS_REASONS
  valueGbp: decimal("value_gbp", { precision: 12, scale: 2 }),
  cycleDays: integer("cycle_days"),                         // first touch → terminal, denormalised

  // THE ATTRIBUTION JOIN KEY. Without these you can measure that win rate moved but not WHICH
  // strategy version moved it, and the Phase 5 loop degenerates into correlating noise.
  // NULL on backfilled rows — they predate strategy versioning and are unattributable by design.
  icpSnapshot: jsonb("icp_snapshot"),
  blueprintVersion: text("blueprint_version"),              // ai_blueprints.blueprintVersion

  payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
  occurredAt: timestamp("occurred_at").defaultNow().notNull(),
}, (t) => [
  index("revenue_events_org_type_idx").on(t.organisationId, t.eventType, t.occurredAt),
  index("revenue_events_lead_idx").on(t.discoveredLeadId, t.occurredAt),
  // The Strategy Agent's hot path: terminal outcomes for one org over a trailing window. Partial,
  // because non-terminal rows are the overwhelming majority and never match this predicate.
  index("revenue_events_outcome_idx").on(t.organisationId, t.outcome, t.occurredAt).where(sql`outcome IS NOT NULL`),
  check("revenue_events_actor_check", sql`${t.actor} IN ('system','agent','user')`),
  check("revenue_events_outcome_check", sql`${t.outcome} IS NULL OR ${t.outcome} IN ('won','lost','disqualified')`),
  check("revenue_events_loss_reason_check", sql`${t.lossReason} IS NULL OR ${t.lossReason} IN ('price','timing','no_budget','competitor','no_response','wrong_contact','not_icp','feature_gap','went_silent','against_ai','undeliverable','other')`),
]);

// ────────────────────────────────────────────────────────────────────────────
// LEAD CONVERSATIONS — Phase 2a of docs/lead-generator-revenue-engine-plan.md
// ────────────────────────────────────────────────────────────────────────────
// Outreach today is fire-and-forget: send_outreach sends one email, sets a calendar reminder, and
// that is the end of it. There is no record of the exchange and NO REPLY DETECTION, so the system
// cannot tell a lead that answered from one that ignored us. These two tables make it stateful.
//
// ⚠️ NOT the same as `leads` / `lead_replies` near the top of this file — those are Be More Swan's
// OWN trial/upgrade pipeline (Admin → Contacts). These are the TENANT's conversations with THEIR
// prospects. Overloading one for the other has been a recurring mistake; keep them apart.
//
// Migration: db/lead-threads.sql (MANUAL APPLY).
export const leadThreads = pgTable("lead_threads", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  discoveredLeadId: integer("discovered_lead_id").references(() => discoveredLeads.id, { onDelete: "cascade" }),
  // The Review Queue row this conversation belongs to. Always set — a thread starts from an
  // approved lead record, and a manually-added lead has a record but no discovery row.
  assistantRecordId: integer("assistant_record_id").references(() => assistantRecords.id, { onDelete: "set null" }),
  channel: text("channel").notNull().default("email"),      // 'email' | 'dm' (dm is Phase 2b/§5.4)

  // Per-thread inbound alias: reply+<token>@parse.bemoreswan.com. This is what makes a reply
  // attributable to ONE conversation without parsing quoted text or guessing from the sender —
  // the same person can be a prospect of two different assistants in the same org.
  replyToken: text("reply_token").notNull().unique(),
  // The address we actually wrote to, so a reply from a DIFFERENT address on the same thread
  // (a colleague, an assistant) is still recognisable as belonging here.
  contactEmail: text("contact_email"),

  state: text("state").notNull().default("open"),           // open | replied | stalled | closed
  lastOutboundAt: timestamp("last_outbound_at"),
  lastInboundAt: timestamp("last_inbound_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("lead_threads_org_state_idx").on(t.organisationId, t.state, t.lastOutboundAt),
  index("lead_threads_record_idx").on(t.assistantRecordId),
  check("lead_threads_state_check", sql`${t.state} IN ('open','replied','stalled','closed')`),
  check("lead_threads_channel_check", sql`${t.channel} IN ('email','dm')`),
]);

// One row per message, in or out.
export const leadMessages = pgTable("lead_messages", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  leadThreadId: integer("lead_thread_id").notNull().references(() => leadThreads.id, { onDelete: "cascade" }),
  direction: text("direction").notNull(),                   // 'outbound' | 'inbound'
  fromEmail: text("from_email"),
  subject: text("subject"),

  // What actually went out / came in.
  body: text("body").notNull(),
  // OUTBOUND ONLY: the agent's draft, kept verbatim even when a human edited it before sending.
  // Without this you cannot tell an edited message from an unedited one, and the whole
  // template-feedback loop in §2.6 has no input. Keep both.
  generatedBody: text("generated_body"),
  editedBy: integer("edited_by").references(() => users.id, { onDelete: "set null" }),
  // ai_blueprints.blueprintVersion the draft came from — attribution for template performance.
  templateVersion: text("template_version"),

  // INBOUND ONLY: what the reply meant. Populated by the classifier; NULL until then.
  classification: text("classification"),                   // 'interested'|'not_now'|'not_interested'|'objection'|'ooo'|'unsubscribe'|'other'
  sentiment: text("sentiment"),                             // 'positive' | 'neutral' | 'negative'
  objections: jsonb("objections"),                          // string[] of matched objection categories

  occurredAt: timestamp("occurred_at").defaultNow().notNull(),
}, (t) => [
  index("lead_messages_thread_idx").on(t.leadThreadId, t.occurredAt),
  check("lead_messages_direction_check", sql`${t.direction} IN ('outbound','inbound')`),
]);

// Human edits as EVIDENCE (plan §2.6, the ⭐ option). A reviewer who rewrites a draft is telling us
// something about the template; capturing why turns that into training signal instead of throwing
// it away. Accumulates until the Strategy Agent has MIN_SAMPLE similar edits, then proposes the
// template change through the normal proposal flow — with a sample size behind it, unlike a
// "save as default" click which generalises from n=1.
export const templateFeedback = pgTable("template_feedback", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  leadMessageId: integer("lead_message_id").references(() => leadMessages.id, { onDelete: "cascade" }),
  // The assistant whose playbook this edit is about — the edit-pattern proposer's grouping key.
  // ⚠️ NOT derivable from leadMessageId: the ⭐ review-time path writes that as NULL by design (the
  // edit precedes the send, so no lead_messages row exists yet), and that is the only writer today.
  // Joining through lead_messages to find the assistant matches nothing. db/template-feedback-assistant.sql.
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),
  templateVersion: text("template_version"),
  // CLOSED vocabulary — src/config/template-feedback.ts EDIT_REASONS. It is the GROUP BY key for
  // the edit-pattern proposer, and free text cannot be clustered.
  editReason: text("edit_reason"),
  // The reviewer's own words, typed after "Something else" (Fix pipeline #37). For people only —
  // never grouped or fed to the proposer. db/z-template-feedback-edit-note.sql.
  editNote: text("edit_note"),
  diffSummary: text("diff_summary"),                        // one line, computed from the before/after
  appliedToTemplate: boolean("applied_to_template").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("template_feedback_org_reason_idx").on(t.organisationId, t.editReason, t.createdAt),
  index("template_feedback_assistant_reason_idx").on(t.aiAssistantId, t.editReason, t.createdAt)
    .where(sql`ai_assistant_id IS NOT NULL`),
  check("template_feedback_edit_reason_check", sql`${t.editReason} IS NULL OR ${t.editReason} IN (
    'too_formal','too_casual','wrong_value_prop','wrong_pain_point',
    'too_long','factually_wrong','bad_subject','personalisation_missing','other')`),
]);

// Human REJECTIONS as evidence — db/lead-reject-feedback.sql. The mirror of templateFeedback above:
// that one captures what was wrong with the message, this one what was wrong with the TARGETING
// that surfaced the lead at all. Rejecting used to write only approval_status plus a lead_rejected
// ledger event nothing reads, so a reviewer could reject twenty leads for one reason and the next
// discovery run was built from identical inputs.
export const leadRejectFeedback = pgTable("lead_reject_feedback", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  // SET NULL, not CASCADE — the evidence outlives the lead. Clearing out old records must not
  // delete the reasons the searches exist to learn from.
  assistantRecordId: integer("assistant_record_id").references(() => assistantRecords.id, { onDelete: "set null" }),
  discoveredLeadId: integer("discovered_lead_id").references(() => discoveredLeads.id, { onDelete: "set null" }),
  // Denormalised so a cluster can be required to span more than one campaign — a question that
  // cannot be asked through a SET NULL link that may already be gone.
  campaignId: integer("campaign_id").references(() => discoveryCampaigns.id, { onDelete: "set null" }),
  // CLOSED vocabulary — src/config/lead-reject-reasons.ts LEAD_REJECT_REASONS.
  reason: text("reason").notNull(),
  appliedToTarget: boolean("applied_to_target").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("lead_reject_feedback_assistant_reason_idx").on(t.aiAssistantId, t.reason, t.createdAt)
    .where(sql`applied_to_target = false`),
  index("lead_reject_feedback_org_idx").on(t.organisationId, t.createdAt),
  check("lead_reject_feedback_reason_check", sql`${t.reason} IN (
    'competitor','not_a_business','wrong_industry','too_small','too_large',
    'wrong_geography','existing_customer','no_buying_signal','bad_contact','other')`),
]);

// ────────────────────────────────────────────────────────────────────────────
// OUTREACH SEQUENCES — Phase 2b of docs/lead-generator-revenue-engine-plan.md
// ────────────────────────────────────────────────────────────────────────────
// Phase 2a made a conversation observable; 2b makes it PERSISTENT. One email and a calendar
// reminder is not a cadence — the reminder asks a human to remember, which is exactly the manual
// step the assistant exists to remove.
//
// The stop condition is Phase 2a's reply detection: `lead_threads.state` flipping to 'replied' is
// what halts a sequence. That ordering is why 2b could not be built first. A sequence engine that
// does not reliably notice replies sends follow-ups to people who already answered, which is the
// single most damaging thing this system can do to a tenant's reputation.
//
// Migration: db/outreach-sequences.sql (MANUAL APPLY — no drizzle-kit push). The check() calls
// here MUST stay in sync with the SQL, or a later push silently reverts the DDL.

// A named cadence. Auto-provisioned per assistant on first enrolment (see
// src/utils/outreach-sequences.ts ensureDefaultSequence) so the engine works with no admin UI —
// there is no "configure a sequence" screen yet and a table nobody can populate does nothing.
export const outreachSequences = pgTable("outreach_sequences", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  name: text("name").notNull().default("Default follow-up"),
  isEnabled: boolean("is_enabled").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // One enabled sequence per assistant. Choosing BETWEEN sequences by ICP segment is Phase 5
  // territory; until something can make that choice, a second sequence would just be ambiguity
  // about which one enrolment picks.
  uniqueIndex("outreach_sequences_assistant_uidx").on(t.aiAssistantId),
]);

// The steps, in order. `delayDays` is measured from the PREVIOUS send, not from enrolment, so
// editing one step's delay shifts everything after it the way a human reading the cadence expects.
export const sequenceSteps = pgTable("sequence_steps", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sequenceId: integer("sequence_id").notNull().references(() => outreachSequences.id, { onDelete: "cascade" }),
  stepNumber: integer("step_number").notNull(),             // 1-based; step 1 is the FIRST follow-up
  delayDays: integer("delay_days").notNull().default(3),    // wait after the previous send
  // An instruction to the drafting model, NOT a static template. A fixed body sent three times is
  // recognisably a mail-merge; the whole point of drafting per-send is that the follow-up can
  // reference what was already said in this specific thread.
  bodyPrompt: text("body_prompt").notNull(),
  isEnabled: boolean("is_enabled").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("sequence_steps_seq_step_uidx").on(t.sequenceId, t.stepNumber),
  check("sequence_steps_step_number_check", sql`${t.stepNumber} > 0`),
  check("sequence_steps_delay_days_check", sql`${t.delayDays} >= 0`),
]);

// One lead's progress through one sequence. `nextSendAt` is the worker's claim key.
export const sequenceEnrolments = pgTable("sequence_enrolments", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  sequenceId: integer("sequence_id").notNull().references(() => outreachSequences.id, { onDelete: "cascade" }),
  // THE HALT KEY. Every send re-reads this thread's state and refuses unless it is still 'open'.
  leadThreadId: integer("lead_thread_id").notNull().references(() => leadThreads.id, { onDelete: "cascade" }),
  assistantRecordId: integer("assistant_record_id").references(() => assistantRecords.id, { onDelete: "set null" }),
  discoveredLeadId: integer("discovered_lead_id").references(() => discoveredLeads.id, { onDelete: "set null" }),
  contactEmail: text("contact_email"),

  state: text("state").notNull().default("active"),         // active | completed | halted | cancelled
  // Why it stopped. Closed vocabulary (SEQUENCE_HALT_REASONS) for the same reason LOSS_REASONS is
  // closed: "why do sequences stop early?" must be a GROUP BY, not a prose summary.
  haltReason: text("halt_reason"),
  lastStepSent: integer("last_step_sent").notNull().default(0),   // 0 = only the opening email has gone
  nextSendAt: timestamp("next_send_at"),                    // NULL once terminal
  lastError: text("last_error"),
  attempt: integer("attempt").notNull().default(0),         // consecutive failures at the current step
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // One enrolment per thread. A lead enrolled twice gets two overlapping cadences and receives
  // double the follow-ups — the unique index is the only thing that makes double-enrolment
  // impossible rather than merely unlikely.
  uniqueIndex("sequence_enrolments_thread_uidx").on(t.leadThreadId),
  // The worker's claim: active rows whose next_send_at has passed.
  index("sequence_enrolments_due_idx").on(t.state, t.nextSendAt),
  index("sequence_enrolments_org_idx").on(t.organisationId, t.createdAt),
  check("sequence_enrolments_state_check", sql`${t.state} IN ('active','completed','halted','cancelled')`),
  check("sequence_enrolments_halt_reason_check", sql`${t.haltReason} IS NULL OR ${t.haltReason} IN ('replied','suppressed','no_recipient','not_connected','send_failed','max_steps','record_closed','do_not_contact','manual','signed_up','company_closed')`),
]);

// ────────────────────────────────────────────────────────────────────────────
// ACCOUNT GRAPH + MEMORY (the "Anti-CRM") — Phase 3, plan §5.3
// ────────────────────────────────────────────────────────────────────────────
// A CRM makes a human type what happened. This makes the system remember it. Three stores, chosen
// by ACCESS PATTERN rather than by fashion (plan §5.3's memory tiering):
//
//   working memory      lead_threads + lead_messages   direct FK read, no embedding — small, bounded
//   long-term semantic  account_memory + pgvector      cosine kNN, voyage-3.5-lite
//   structural          account_nodes + account_edges  recursive CTE, depth-capped at 4
//   strategy state      revenue_events + ai_blueprints aggregate SQL
//
// No Redis. Working memory is a bounded set of rows keyed by thread id and Postgres serves it in
// one indexed read; a cache goes in when a measured query proves it necessary, not before.
//
// Migration: db/account-graph.sql (MANUAL APPLY — pgvector column + HNSW index, which drizzle-kit
// push cannot express). The check() calls here MUST stay in sync with the SQL.

// The durable entities memory is ABOUT. Identity resolution is by normalised domain: it is the one
// key that survives a contact changing name, job title or email address.
export const accountNodes = pgTable("account_nodes", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  nodeType: text("node_type").notNull(),                    // 'account' | 'contact' | 'deal'
  label: text("label").notNull(),
  domain: text("domain"),                                   // normalised — the identity resolution key
  attributes: jsonb("attributes").notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // PARTIAL unique index: one account per domain per org. Contacts and deals are deliberately
  // excluded — several contacts share one company domain, and collapsing them would merge distinct
  // people into one node. The `domain IS NOT NULL` half matters just as much: Postgres treats NULLs
  // as distinct, but stating it keeps the index small and the intent legible.
  uniqueIndex("account_nodes_org_domain_uidx").on(t.organisationId, t.domain)
    .where(sql`node_type = 'account' AND domain IS NOT NULL`),
  index("account_nodes_org_type_idx").on(t.organisationId, t.nodeType),
  check("account_nodes_type_check", sql`${t.nodeType} IN ('account','contact','deal')`),
]);

// Typed, directed edges. Traversed with a recursive CTE, depth-capped at 4.
export const accountEdges = pgTable("account_edges", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  fromNodeId: integer("from_node_id").notNull().references(() => accountNodes.id, { onDelete: "cascade" }),
  toNodeId: integer("to_node_id").notNull().references(() => accountNodes.id, { onDelete: "cascade" }),
  edgeType: text("edge_type").notNull(),                    // 'works_at' | 'engaged_with' | 'competitor_of' | 'referred_by'
  weight: integer("weight").notNull().default(1),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("account_edges_uidx").on(t.fromNodeId, t.toNodeId, t.edgeType),
  index("account_edges_from_idx").on(t.fromNodeId, t.edgeType),
  index("account_edges_org_idx").on(t.organisationId),
  check("account_edges_type_check", sql`${t.edgeType} IN ('works_at','engaged_with','competitor_of','referred_by')`),
  // A self-edge is never meaningful here and makes cycle handling in the traversal harder to reason
  // about. Reject it at the boundary rather than filtering it on every read.
  check("account_edges_no_self_check", sql`${t.fromNodeId} <> ${t.toNodeId}`),
]);

// Long-term semantic memory. IDENTICAL model and dimensions to kb_chunks so ONE embed path
// (src/utils/kb-embeddings.ts) serves everything — a second provider or dimension here would mean
// two embedding budgets, two failure modes and vectors that cannot be compared.
//
// ⚠️ GDPR: every insert here MUST be paired with a vector_embeddings row
// (sourceType 'account_memory'). See src/utils/account-memory.ts — that pairing is the only
// registration of these vectors, and src/config/vector-sources.ts explains why the source_type
// half of the key is load-bearing.
export const accountMemory = pgTable("account_memory", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  accountNodeId: integer("account_node_id").references(() => accountNodes.id, { onDelete: "cascade" }),
  sourceType: text("source_type").notNull(),                // 'message' | 'engagement' | 'note' | 'outcome'
  sourceId: integer("source_id"),
  content: text("content").notNull(),
  // NULL when no embedding provider is configured — retrieval then falls back to Postgres
  // full-text search over `content`, exactly as kb_chunks does. The content_tsv generated column
  // lives in the SQL migration only (drizzle cannot express GENERATED ALWAYS).
  embedding: vector("embedding", { dimensions: 1024 }),     // voyage-3.5-lite, matches kb_chunks
  occurredAt: timestamp("occurred_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("account_memory_node_idx").on(t.accountNodeId, t.occurredAt),
  index("account_memory_org_idx").on(t.organisationId, t.occurredAt),
  // The ingestion worker's idempotency key: one memory per source row. Without it, re-running the
  // backfill re-embeds every message — paying the provider twice for duplicate rows that then
  // double-count in retrieval.
  uniqueIndex("account_memory_source_uidx").on(t.organisationId, t.sourceType, t.sourceId)
    .where(sql`source_id IS NOT NULL`),
  check("account_memory_source_type_check", sql`${t.sourceType} IN ('message','engagement','note','outcome')`),
]);

// ────────────────────────────────────────────────────────────────────────────
// STRATEGY PROPOSALS — Phase 5a of docs/lead-generator-revenue-engine-plan.md §7
// ────────────────────────────────────────────────────────────────────────────
// One proposed change to one tunable field, awaiting a human decision.
//
// A row here changes NOTHING until a human clicks Apply having read the diff. `status='pending'`
// is inert by construction, and that inertness IS the safety argument for the phase: the proposer
// is LLM-driven over text that includes third-party email arriving through a public webhook, so
// the guarantee cannot come from the prompt — it comes from the only thing the function can write
// being a row that does nothing (docs/strategy-agent-plan.md §5.2).
//
// Written exclusively through src/utils/strategy-proposals.ts — the recordEvent()/notify.ts
// pattern. Do not insert here directly; the vocabularies in src/config/strategy-proposals.ts and
// the CHECK constraints below only hold if there is one writer.
//
// ⚠️ Mirrors db/strategy-proposals.sql (MANUAL apply). The check()s and the partial unique index
// must stay declared here too, or a later `drizzle-kit push` reverts them.
export const strategyProposals = pgTable("strategy_proposals", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),

  // 'win_loss' | 'edit_pattern' | 'lead_rejection' | 'human'. MIN_SAMPLE means a different thing per source and the
  // evidence blob has a different shape, so the UI cannot honestly label a sample size without it.
  // 'human' is the synthetic source for §2.6's "Save as the new default", which routes a human's
  // own edit through the SAME apply path rather than building a second mechanism (§5.4).
  source: text("source").notNull(),

  // A key of STRATEGY_TUNABLE_FIELDS — never a free string from the model.
  targetField: text("target_field").notNull(),
  previousValue: jsonb("previous_value"),                   // makes Apply reversible
  proposedValue: jsonb("proposed_value").notNull(),
  // { sampleSize, segments[], metrics{}, eventIds[] } — computed in SQL, never taken from the model.
  evidence: jsonb("evidence").notNull(),

  status: text("status").notNull().default("pending"),

  // CLOSED vocabulary: a reject reason is an INPUT to the next run, not a record of this one.
  rejectReason: text("reject_reason"),
  rejectNote: text("reject_note"),                          // free text, for humans not the model
  decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at"),

  // Rollback restores previousValue and stamps rolledBackAt; the row STAYS 'applied' so history
  // shows it happened. A separate status would make "was this ever applied?" a two-value question.
  appliedAt: timestamp("applied_at"),
  rolledBackAt: timestamp("rolled_back_at"),

  expiresAt: timestamp("expires_at").notNull(),             // never auto-applies; lapses instead
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("strategy_proposals_org_status_idx").on(t.organisationId, t.status, t.createdAt),
  // ⚠️ LOAD-BEARING. §7 says "one change per run" but not "one PENDING proposal per field", and the
  // run is weekly. Without this a confident field accumulates a proposal a week, each with a
  // previousValue snapshotted against a different world; applying the oldest LAST silently reverts
  // the others. The proposer must catch the conflict and SKIP — a run that dies on a duplicate
  // stops proposing for every other org in the batch.
  uniqueIndex("strategy_proposals_pending_field_uidx")
    .on(t.organisationId, t.targetField)
    .where(sql`status = 'pending'`),
  check("strategy_proposals_status_check", sql`${t.status} IN ('pending','applied','rejected','expired')`),
  check("strategy_proposals_source_check", sql`${t.source} IN ('win_loss','edit_pattern','human')`),
  check("strategy_proposals_reject_reason_check", sql`${t.rejectReason} IS NULL OR ${t.rejectReason} IN ('sample_unrepresentative','already_tried','wrong_causation','off_brand','bad_timing','too_narrow','too_broad','other')`),
  check("strategy_proposals_rejected_has_reason_check", sql`${t.status} <> 'rejected' OR ${t.rejectReason} IS NOT NULL`),
  check("strategy_proposals_rollback_requires_apply_check", sql`${t.rolledBackAt} IS NULL OR ${t.appliedAt} IS NOT NULL`),
]);

// ── Campaign Assistant (roleKey `campaign_orchestrator`) ─────────────────────────────────────
// SQL: db/campaigns.sql + db/campaign-records.sql (apply manually — no drizzle-kit push).
// Design: docs/campaign-orchestrator-plan.md.
//
// A campaign allocates TWO budgets against one objective: `work` (pieces of work commissioned from
// other assistants — posts, articles, searches; one work item == one artefact) and `money` (the
// customer's own ad account — Phase 3, blocked on platform approvals; pinned to zero for organic).
//
// ⚠️ A work item is NOT a billing task. usage_counters.task_count counts finished work weighted by
// src/config/task-weights.ts (docs/task-metering.md) — a unit of its own, spent by the assistants
// the orchestrator gives orders to, not by this budget. Mixing the two would double-count. The plan
// cap is read separately, as a gate (campaign-ledger.ts readPlanTaskGate).
//
// The orchestrator produces nothing itself: its artefacts are ORDERS to other assistants and
// DECISIONS a human approves. Both mirror into assistantRecords so the existing Data Hub and
// Review Queue render them unchanged — the tables here stay the source of truth.
export const campaigns = pgTable("campaigns", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  // The objective in the founder's own words — quoted verbatim into the generation directive.
  objective: text().notNull(),
  outcomeMetric: text("outcome_metric").notNull().default("leads"),
  targetValue: integer("target_value"),
  // 'awareness' | 'consideration' | 'conversion' | 'retention' (db/z-campaign-funnel-stage.sql,
  // plan §9.6). Decides which outcomes may be the target, what drafting optimises for, and whether
  // the lead-quality halt may fire. Every pre-§9.6 campaign was a lead campaign, hence the default.
  funnelStage: text("funnel_stage").notNull().default("conversion"),
  // The tone this campaign asks for, inside the brand voice (db/z-campaign-creative.sql, §9.3) —
  // "warm, no discount language". Quoted into blueprint §13. NULL = the brand voice alone.
  tone: text(),
  // Umbrella → child, ONE level (db/z-campaign-hierarchy.sql, §9.4; depth enforced in campaigns.ts).
  // SET NULL: removing an umbrella never takes its campaigns with it. Budgets do not roll down.
  parentCampaignId: integer("parent_campaign_id").references((): AnyPgColumn => campaigns.id, { onDelete: "set null" }),
  // Business-as-usual: no end date, ever (CHECK below). Drawn as a band on the year view.
  alwaysOn: boolean("always_on").notNull().default(false),
  // What the usual Autopilot posting does while this campaign is live (db/z-team-feed.sql):
  // { social, blog } each 'make_way' | 'pause' | 'normal'. Read only while live, so it restarts itself.
  usualPosting: jsonb("usual_posting").$type<{ social?: string; blog?: string }>().notNull().default({ social: 'make_way', blog: 'make_way' }),
  // 'organic' | 'paid' | 'blended'. Phase 1 creates only 'organic'; the others are refused at the
  // HTTP boundary until the ad rails exist.
  mode: text().notNull().default("organic"),
  // 'draft' | 'active' | 'throttled' | 'paused' | 'finished' | 'archived'.
  // 'throttled' (agent optimising, still running) and 'paused' (stopped) are deliberately
  // distinct — a shared label hides which one happened.
  status: text().notNull().default("draft"),
  startsAt: timestamp("starts_at"),
  endsAt: timestamp("ends_at"),
  // What the human has already turned down, as counts per reason (CampaignConstraints).
  // Written by the reject flow, read by the next proposal — src/config/campaign-reject-reasons.ts.
  // This column is the reason the Reject button is a feedback loop and not a status flip.
  constraints: jsonb().notNull().default({ rejections: {}, notes: [] }),
  // A stopped campaign must say why (CHECK below). A pause with no recorded reason is a pause
  // nobody can safely undo.
  haltReason: text("halt_reason"),
  haltedAt: timestamp("halted_at"),
  haltedBy: integer("halted_by").references(() => users.id, { onDelete: "set null" }),

  // ── Audience (db/z-campaign-audience.sql, plan §9.2) ──
  // { persona?, description?, excludeDomains? } — CampaignAudience in src/config/campaign-audience.ts.
  // NULL = not said yet; the directive omits the line rather than inventing an audience.
  audience: jsonb(),
  // Leave companies already marked "won" out of this campaign's lead searches. Default ON: an
  // acquisition campaign hunting existing customers wastes the budget it was given.
  excludeExistingCustomers: boolean("exclude_existing_customers").notNull().default(true),

  // ── Paid rails (db/campaign-paid.sql). NULL on every organic campaign, which is all of them. ──
  adNetwork: text("ad_network"),
  externalCampaignId: text("external_campaign_id"),
  // 'ok' | 'lost' — whether we can still STOP this campaign. ⚠️ Deliberately ORTHOGONAL to status
  // rather than another status value: the dangerous case is a campaign that is still ACTIVE and no
  // longer controllable, and a single column could only say one of those at a time.
  controlState: text("control_state").notNull().default("ok"),
  controlCheckedAt: timestamp("control_checked_at"),
  controlDetail: text("control_detail"),
  // ⚠️ Read by assessHeartbeat(). A paid campaign whose optimiser has gone quiet halts itself — a
  // dead cron is invisible here, and its invisibility is the danger: every guardrail stops being
  // enforced while the spend continues.
  optimiserLastRunAt: timestamp("optimiser_last_run_at"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("campaigns_assistant_idx").on(t.organisationId, t.aiAssistantId, t.status),
  index("campaigns_active_idx").on(t.status, t.endsAt).where(sql`status IN ('active','throttled')`),
  check("campaigns_parent_not_self_check", sql`${t.parentCampaignId} IS NULL OR ${t.parentCampaignId} <> ${t.id}`),
  check("campaigns_always_on_no_end_check", sql`NOT ${t.alwaysOn} OR ${t.endsAt} IS NULL`),
  index("campaigns_parent_idx").on(t.parentCampaignId).where(sql`parent_campaign_id IS NOT NULL`),
  check("campaigns_funnel_stage_check", sql`${t.funnelStage} IN ('awareness','consideration','conversion','retention')`),
  check("campaigns_mode_check", sql`${t.mode} IN ('organic','paid','blended')`),
  check("campaigns_status_check", sql`${t.status} IN ('draft','active','throttled','paused','finished','archived')`),
  check("campaigns_halt_reason_check", sql`${t.status} <> 'paused' OR ${t.haltReason} IS NOT NULL`),
  check("campaigns_control_state_check", sql`${t.controlState} IN ('ok','lost')`),
]);

// ── Ad variants (db/campaign-paid.sql) ──────────────────────────────────────────────────────────
// The creatives, and the audit trail for "a human authorised this spend".
export const adVariants = pgTable("ad_variants", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  // The tracked link this creative points at, so clicks reach the attribution ledger and not only
  // the network's own reporting.
  linkId: integer("link_id").references(() => campaignLinks.id, { onDelete: "set null" }),
  network: text().notNull(),
  externalVariantId: text("external_variant_id"),
  headline: text().notNull(),
  body: text().notNull(),
  // 'thought_leader' | 'single_image' | 'video_script'
  format: text().notNull().default("single_image"),
  targeting: jsonb().notNull().default({}),
  // ⚠️ 'staged' IS NOT 'paused'. staged = pushed to the network paused, never approved, never
  // spent. paused = it ran and was stopped. Collapsing them makes "never launched" and "launched
  // and stopped" identical everywhere, and lets a Resume start something nobody approved.
  status: text().notNull().default("staged"),
  pauseReason: text("pause_reason"),
  approvedBy: integer("approved_by").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("ad_variants_campaign_idx").on(t.campaignId, t.status),
  uniqueIndex("ad_variants_external_uidx").on(t.externalVariantId).where(sql`external_variant_id IS NOT NULL`),
  check("ad_variants_status_check", sql`${t.status} IN ('staged','active','paused','archived','rejected')`),
  check("ad_variants_pause_reason_check", sql`${t.pauseReason} IS NULL OR ${t.pauseReason} IN ('creative_fatigue','cost_per_outcome','budget_exhausted','human','control_lost')`),
  // The database half of the human-in-the-loop rule. Without it, "approved" is a field the
  // application merely promises to set.
  check("ad_variants_approval_check", sql`${t.status} NOT IN ('active','paused') OR ${t.approvedBy} IS NOT NULL`),
]);

// One row per variant per day. Stored rather than re-fetched: the optimiser needs a 7-day window
// every day, and re-pulling it would multiply our rate-limit exposure by seven for no benefit —
// and the evidence behind a pause would not survive for the user to question.
export const adVariantMetrics = pgTable("ad_variant_metrics", {
  id: bigint({ mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  variantId: integer("variant_id").notNull().references(() => adVariants.id, { onDelete: "cascade" }),
  // The NETWORK's day boundary, as a date: ad platforms report in their account's timezone and
  // converting would invent precision we do not have.
  day: date().notNull(),
  impressions: integer().notNull().default(0),
  clicks: integer().notNull().default(0),
  spendGbp: numeric("spend_gbp", { precision: 12, scale: 2 }).notNull().default("0.00"),
  // ⚠️ What the NETWORK claims, kept apart from our own attributed conversions. They WILL disagree
  // — every platform counts view-through conversions we cannot see, and we count some it cannot.
  // One column for both would silently pick a winner.
  reportedConversions: integer("reported_conversions").notNull().default(0),
  fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
}, (t) => [
  // A re-fetch UPSERTs on this rather than appending, or every rate is divided by a doubled
  // denominator.
  uniqueIndex("ad_variant_metrics_day_uidx").on(t.variantId, t.day),
  check("ad_variant_metrics_nonneg_check", sql`${t.impressions} >= 0 AND ${t.clicks} >= 0 AND ${t.spendGbp} >= 0 AND ${t.reportedConversions} >= 0`),
]);

// The two ceilings + the autonomy dial, one row per campaign.
export const campaignBudgets = pgTable("campaign_budgets", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  maxWorkItems: integer("max_work_items").notNull().default(100),
  // ⚠️ Also guarded by a BEFORE trigger in db/campaigns.sql: an organic campaign cannot carry a
  // non-zero money ceiling. The trigger is invisible to Drizzle — do not "clean it up".
  maxSpendGbp: numeric("max_spend_gbp", { precision: 10, scale: 2 }).notNull().default("0.00"),
  // ⚠️ NULLABLE, and null means "no ceiling — never pause on cost". That is the only safe default:
  // any number we chose would be us deciding what a customer's lead is worth, and being wrong in
  // the expensive direction quietly pauses ads that were working. A ceiling exists only because a
  // human typed one. db/campaign-cost-ceiling.sql.
  maxCostPerOutcomeGbp: numeric("max_cost_per_outcome_gbp", { precision: 10, scale: 2 }),
  // A reallocation at or below this many work items happens on its own; larger ones become a
  // decision. 0 (the default) means nothing is automatic.
  autonomyThresholdWork: integer("autonomy_threshold_work").notNull().default(0),
  // Runaway guards. Optimisation is divergent: a loop that reallocates every tick burns the whole
  // allowance on churn. Enforced in the reallocation path, not by the database.
  maxReallocationsPerDay: integer("max_reallocations_per_day").notNull().default(3),
  minReallocationWork: integer("min_reallocation_work").notNull().default(3),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("campaign_budgets_campaign_uidx").on(t.campaignId),
  check("campaign_budgets_max_work_check", sql`${t.maxWorkItems} > 0`),
  check("campaign_budgets_spend_nonneg_check", sql`${t.maxSpendGbp} >= 0`),
  check("campaign_budgets_autonomy_check", sql`${t.autonomyThresholdWork} >= 0`),
  // Zero is not a ceiling anyone means to set — it would pause every variant on its first
  // conversion. A typo, and a costly one.
  check("campaign_budgets_cost_ceiling_check", sql`${t.maxCostPerOutcomeGbp} IS NULL OR ${t.maxCostPerOutcomeGbp} > 0`),
]);

// One instruction to one colleague. The orchestrator's only output.
export const campaignOrders = pgTable("campaign_orders", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  // Nullable instance id (it can be deleted) but the role key is kept, so a delivered order still
  // reads correctly after the assistant is gone.
  targetAssistantId: integer("target_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  targetRoleKey: text("target_role_key").notNull(),
  // Closed vocabulary — src/config/campaign-vocab.ts, asserted by tests/campaign-vocab.test.ts.
  action: text().notNull(),
  brief: jsonb().notNull().default({}),
  costWorkItems: integer("cost_work_items").notNull().default(0),
  costGbp: numeric("cost_gbp", { precision: 10, scale: 2 }).notNull().default("0.00"),
  status: text().notNull().default("queued"),
  blockedOnOrderId: integer("blocked_on_order_id"),
  // artefactKind names the table so the client builds the right link without a polymorphic guess.
  artefactKind: text("artefact_kind"),
  artefactId: integer("artefact_id"),
  resultSummary: text("result_summary"),
  // Best-effort Data Hub mirror. Nullable: a failed mirror must never fail the order.
  assistantRecordId: integer("assistant_record_id").references(() => assistantRecords.id, { onDelete: "set null" }),
  issuedAt: timestamp("issued_at"),
  deliveredAt: timestamp("delivered_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("campaign_orders_campaign_idx").on(t.campaignId, t.status),
  index("campaign_orders_org_idx").on(t.organisationId, t.createdAt),
  index("campaign_orders_target_idx").on(t.targetAssistantId, t.status),
  check("campaign_orders_status_check", sql`${t.status} IN ('queued','issued','in_review','delivered','blocked','cancelled','rejected')`),
  check("campaign_orders_cost_check", sql`${t.costWorkItems} >= 0 AND ${t.costGbp} >= 0`),
  // Widened by db/z-campaign-email-orders.sql (§9.7) — an email order's artefact is a sequence or an email —
  // and by db/z-video-producer-phase7.sql (a video order's artefact is its video_projects row).
  check("campaign_orders_artefact_check", sql`${t.artefactKind} IS NULL OR ${t.artefactKind} IN ('scheduled_post','blog_post','discovery_campaign','assistant_record','newsletter_sequence','newsletter_issue','visual_brief','video_project')`),
  check("campaign_orders_no_self_block_check", sql`${t.blockedOnOrderId} IS NULL OR ${t.blockedOnOrderId} <> ${t.id}`),
]);

// APPEND-ONLY ledger of budget actually consumed. A correction is a new compensating row with a
// negative amount, never an edit — history that can be rewritten cannot be audited.
// A campaign's own visuals (db/z-campaign-creative.sql, §9.3). A link table, not a column on
// content_assets: one picture can serve two campaigns, and content_assets is read with bare selects
// that a new column would break on an un-migrated environment. Posts a campaign commissions use
// these first (media-resolver.ts), least-used first, before the assistant's usual sources.
export const campaignAssets = pgTable("campaign_assets", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  contentAssetId: integer("content_asset_id").notNull().references(() => contentAssets.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("campaign_assets_pair_uidx").on(t.campaignId, t.contentAssetId),
  index("campaign_assets_asset_idx").on(t.contentAssetId),
]);

// ── A/B tests and campaign learnings (db/z-campaign-learning.sql, plan §9.8) ──
// One `ab_test_posts` order drafts N posts per angle. Each drafting job's variant is tagged in
// campaignExperimentJobs (not a new content_generation_jobs column — several workers read that
// table), and the drafting worker gives each job ITS angle from here.
export const campaignExperiments = pgTable("campaign_experiments", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  orderId: integer("order_id").references((): AnyPgColumn => campaignOrders.id, { onDelete: "set null" }),
  hypothesis: text().notNull(),
  angleA: text("angle_a").notNull(),
  angleB: text("angle_b").notNull(),
  postsPerVariant: integer("posts_per_variant").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("campaign_experiments_campaign_idx").on(t.campaignId),
  uniqueIndex("campaign_experiments_order_uidx").on(t.orderId).where(sql`order_id IS NOT NULL`),
  check("campaign_experiments_posts_check", sql`${t.postsPerVariant} BETWEEN 1 AND 20`),
]);

export const campaignExperimentJobs = pgTable("campaign_experiment_jobs", {
  jobId: integer("job_id").primaryKey().references((): AnyPgColumn => contentGenerationJobs.id, { onDelete: "cascade" }),
  experimentId: integer("experiment_id").notNull().references(() => campaignExperiments.id, { onDelete: "cascade" }),
  variant: text().notNull(),
}, (t) => [
  index("campaign_experiment_jobs_exp_idx").on(t.experimentId, t.variant),
  check("campaign_experiment_jobs_variant_check", sql`${t.variant} IN ('A','B')`),
]);

// What the user chose to keep from a finished campaign or a concluded test. Read by the Campaign
// Assistant's chat when it plans the next one; optionally ALSO written as a content_rules row
// (origin 'campaign_learning') on each writing assistant the campaign briefed. SET NULL: a lesson
// outlives its campaign.
export const campaignLearnings = pgTable("campaign_learnings", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
  learning: text().notNull(),
  source: text().notNull(),
  appliedToDrafting: boolean("applied_to_drafting").notNull().default(false),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("campaign_learnings_org_idx").on(t.organisationId, t.createdAt),
  check("campaign_learnings_source_check", sql`${t.source} IN ('summary','test','user')`),
]);

export const campaignSpendEvents = pgTable("campaign_spend_events", {
  id: bigint({ mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  orderId: integer("order_id").references(() => campaignOrders.id, { onDelete: "set null" }),
  // 'work' | 'money'. Separate rows rather than two columns, so no query has to decide which of
  // two amounts is the meaningful one.
  currency: text().notNull(),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  reason: text().notNull(),
  occurredAt: timestamp("occurred_at").defaultNow().notNull(),
}, (t) => [
  index("campaign_spend_campaign_idx").on(t.campaignId, t.currency, t.occurredAt),
  check("campaign_spend_currency_check", sql`${t.currency} IN ('work','money')`),
]);

// What the human is asked to approve. Anything above the campaign's autonomy threshold lands
// here INSTEAD of happening.
export const campaignDecisions = pgTable("campaign_decisions", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  // 'strategy' | 'reallocation' | 'escalation' | 'halt'
  kind: text().notNull(),
  title: text().notNull(),
  // Structured so the numbers stay checkable instead of being prose a model can drift.
  evidence: jsonb().notNull().default([]),
  // The orders it would place. Applied verbatim — the model gets no second turn between the
  // human's approval and execution.
  proposed: jsonb().notNull().default({}),
  // What happens if the user does nothing. A card without this is a demand, not a choice.
  costOfInaction: text("cost_of_inaction"),
  costWorkItems: integer("cost_work_items").notNull().default(0),
  costGbp: numeric("cost_gbp", { precision: 10, scale: 2 }).notNull().default("0.00"),
  status: text().notNull().default("pending"),
  // Closed vocabulary — src/config/campaign-reject-reasons.ts. This column is a GROUP BY key, so
  // free text is not allowed: "four people rejected this for the same reason" has to survive as a
  // count, not as prose for a model to re-summarise.
  rejectReason: text("reject_reason"),
  rejectNote: text("reject_note"),
  // Every decision expires. An eight-week-old proposal built on eight-week-old evidence is not
  // something a user should be able to approve by scrolling far enough down.
  expiresAt: timestamp("expires_at").notNull(),
  decidedAt: timestamp("decided_at"),
  decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  assistantRecordId: integer("assistant_record_id").references(() => assistantRecords.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("campaign_decisions_campaign_idx").on(t.campaignId, t.status),
  index("campaign_decisions_pending_idx").on(t.organisationId, t.status, t.expiresAt).where(sql`status = 'pending'`),
  check("campaign_decisions_kind_check", sql`${t.kind} IN ('strategy','reallocation','escalation','halt')`),
  check("campaign_decisions_status_check", sql`${t.status} IN ('pending','approved','rejected','expired','superseded')`),
  // The constraint that makes the feedback loop real rather than optional. Without it "reject"
  // degrades into a status flip that teaches nothing — exactly what happened to lead rejection.
  check("campaign_decisions_reject_reason_check", sql`${t.status} <> 'rejected' OR ${t.rejectReason} IS NOT NULL`),
]);

// ── Campaign attribution (db/campaign-attribution.sql) ──────────────────────────────────────────
// The click half of the ROI funnel: campaign → tracked link → click → the thing the person became.
// Migration is MANUAL APPLY (no drizzle-kit push); the check() calls below MUST stay in sync with
// the SQL, or a later push silently reverts the DDL.
//
// ⚠️ Not to be confused with src/utils/attribution.ts, which is the "Powered by Be More Swan"
// export footer and has nothing to do with any of this. The module here is
// src/utils/campaign-attribution.ts.

// One row per destination a campaign points people at. The token is the entire public surface:
// /go/<token> → 302 to destinationUrl.
export const campaignLinks = pgTable("campaign_links", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  // Unguessable — knowing another org's token lets you inflate their click count. mintLinkToken().
  token: text().notNull(),
  // ⚠️ Validated at the WRITE boundary, never here. A link whose destination was never checked is
  // an open redirector, which is the classic phishing gift.
  destinationUrl: text("destination_url").notNull(),
  label: text(),
  // Closed vocabulary, so the funnel splits paid from organic without string-matching a UTM.
  // 'paid' is legal TODAY even though paid CAMPAIGNS are not — a tenant running ads by hand on
  // their own account can already tag the link.
  medium: text().notNull().default("organic"),
  // Which network, when medium='paid'. Free text on purpose: we do not control the list, and
  // pinning it would make a tenant's Reddit ad unrecordable.
  network: text(),
  // Soft delete. Hard-deleting would leave dangling click rows and silently under-count.
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("campaign_links_token_uidx").on(t.token),
  index("campaign_links_campaign_idx").on(t.campaignId, t.archivedAt),
  check("campaign_links_medium_check", sql`${t.medium} IN ('organic','paid','email','social','other')`),
  // A paid link must name its network, or "which channel worked" degrades to "some of it was paid".
  check("campaign_links_paid_network_check", sql`${t.medium} <> 'paid' OR ${t.network} IS NOT NULL`),
]);

// APPEND-ONLY. Same discipline as campaignSpendEvents and revenueEvents — a correction appends,
// it never edits. This table is the denominator of every cost-per-outcome figure in the product.
export const campaignClickEvents = pgTable("campaign_click_events", {
  id: bigint({ mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  linkId: integer("link_id").notNull().references(() => campaignLinks.id, { onDelete: "cascade" }),
  // Our first-party cookie. ⚠️ In a third-party context (the tenant's own site) Safari/ITP caps or
  // drops it, so treating this as THE answer would quietly report Safari users as unattributed.
  visitorId: text("visitor_id").notNull(),
  // The cookie-free path: appended to the destination as ?bmsc=… so a capture form can echo it.
  clickRef: text("click_ref").notNull(),
  // The AD NETWORK's own click id, when it appended one. The only key that can ever be reconciled
  // against the network's own reporting. NULL is the common case and is not a failure.
  networkClickId: text("network_click_id"),
  networkClickKind: text("network_click_kind"),
  // Stored whole, not parsed into columns: they are the caller's data, frequently malformed, and
  // a column per parameter is a migration per campaign tool.
  utm: jsonb().notNull().default({}),
  // ⚠️ NEVER a raw IP — personal data, and this ledger is retained indefinitely.
  // src/utils/ip-pseudonymise.ts exists for exactly this.
  ipPrefix: text("ip_prefix"),
  refererHost: text("referer_host"),
  // Deliberately not the full UA: a UA is a strong fingerprint and the only question the funnel
  // ever asks of it is "was this a bot?".
  isProbableBot: boolean("is_probable_bot").notNull().default(false),
  occurredAt: timestamp("occurred_at").defaultNow().notNull(),
}, (t) => [
  index("campaign_click_link_idx").on(t.linkId, t.occurredAt),
  index("campaign_click_campaign_idx").on(t.campaignId, t.occurredAt),
  index("campaign_click_visitor_idx").on(t.visitorId, t.occurredAt),
  uniqueIndex("campaign_click_ref_uidx").on(t.clickRef),
]);

// The join that makes the funnel a funnel.
//
// ⚠️ POLYMORPHIC, SO subjectType IS MANDATORY. A click can become an audience contact, a
// discovered lead, or a generic assistant_record — three tables. vectorEmbeddings taught this the
// expensive way: a polymorphic key without its type column silently matches the WRONG table's row
// with the same id. No foreign key for the same reason; subjectType plus one application writer is
// the integrity story.
export const campaignAttributions = pgTable("campaign_attributions", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  linkId: integer("link_id").references(() => campaignLinks.id, { onDelete: "set null" }),
  clickEventId: bigint("click_event_id", { mode: "number" }).references(() => campaignClickEvents.id, { onDelete: "set null" }),
  subjectType: text("subject_type").notNull(),
  subjectId: integer("subject_id").notNull(),
  // 'click_ref' (echoed ?bmsc=) or 'cookie'. Stored because the two have very different
  // reliability, and a funnel that cannot say which it used cannot be argued with.
  boundVia: text("bound_via").notNull(),
  boundAt: timestamp("bound_at").defaultNow().notNull(),
}, (t) => [
  // ⚠️ ONE ATTRIBUTION PER SUBJECT — the model, not an optimisation. Someone who clicks three ads
  // and then signs up is ONE outcome. Without this, every multi-touch journey double-counts and
  // the funnel reports more subscribers than the tenant has. LAST CLICK AT CAPTURE; every touch is
  // still in campaignClickEvents if multi-touch reporting is wanted later.
  uniqueIndex("campaign_attributions_subject_uidx").on(t.subjectType, t.subjectId),
  index("campaign_attributions_campaign_idx").on(t.campaignId, t.subjectType, t.boundAt),
  check("campaign_attributions_subject_check", sql`${t.subjectType} IN ('audience_contact','discovered_lead','assistant_record')`),
  check("campaign_attributions_bound_via_check", sql`${t.boundVia} IN ('click_ref','cookie')`),
]);

// ── Shared Audience layer (db/audience.sql) ─────────────────────────────────────────────────────
// The ORGANISATION's own contacts, readable by every assistant it hires. ⚠️ NOT `leads` (that is
// Be More Swan's own sales CRM, admin-visible, no mandatory org) and NOT `assistant_records` (per
// assistant, dies with it). The grain is (organisationId, email). See docs/newsletter-assistant-plan.md.
export const audienceContacts = pgTable("audience_contacts", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  // Normalised lowercase + trimmed by the writer. Never insert a raw form value.
  email: text("email").notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  company: text("company"),
  phone: text("phone"),
  // ⚠️ 'pending' (double opt-in not completed) is NEVER mailable. Nothing that can send may read
  // this column directly — ask src/utils/audience-consent.ts, which also consults lead_opt_outs.
  status: text("status").notNull().default("pending"),
  source: text("source").notNull().default("manual"),
  sourceDetail: jsonb("source_detail").notNull().default({}),   // { formId, importJobId, assistantRecordId, page }
  consentBasis: text("consent_basis"),
  confirmedAt: timestamp("confirmed_at"),
  unsubscribedAt: timestamp("unsubscribed_at"),
  lastSentAt: timestamp("last_sent_at"),
  // ⚠️ Preference centre. A pause is a TIMESTAMP, not a flag, so it ends on its own — a flag would
  // need a sweep to clear it, and a sweep that stops running mutes people for ever. Both columns
  // are read by src/utils/audience-consent.ts (the pause, which binds EVERY assistant) and by the
  // newsletter's own recipient selection (the frequency cap, which is newsletter-only).
  // ⚠️ The subscriber's OWN zone, reported by their browser at sign-up. NULL is normal — it cannot
  // be inferred from an address, and inferring it from an IP would be a guess presented as a fact
  // in the one place where being wrong means arriving at 3am.
  timezone: text("timezone"),
  pausedUntil: timestamp("paused_until"),
  emailFrequency: text("email_frequency").notNull().default("all"),
  preferencesUpdatedAt: timestamp("preferences_updated_at"),
  customFields: jsonb("custom_fields").notNull().default({}),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  unique("audience_contacts_org_email_unique").on(t.organisationId, t.email),
  index("audience_contacts_org_status_idx").on(t.organisationId, t.status),
  index("audience_contacts_org_email_idx").on(t.organisationId, t.email),
  // 'suppressed' is OUR verdict; 'unsubscribed' is THEIRS. Collapsing them loses the why.
  check("audience_contacts_status_check", sql`${t.status} IN ('pending','subscribed','unsubscribed','bounced','complained','suppressed')`),
  check("audience_contacts_source_check", sql`${t.source} IN ('web_form','csv_import','manual','lead_promotion','api')`),
  check("audience_contacts_consent_basis_check", sql`${t.consentBasis} IS NULL OR ${t.consentBasis} IN ('double_opt_in','single_opt_in','imported_declared','soft_opt_in','manual_entry')`),
]);

export const audienceSegments = pgTable("audience_segments", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  kind: text("kind").notNull().default("manual"),               // 'manual' | 'dynamic' | 'tag'
  rules: jsonb("rules").notNull().default({}),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // Case-insensitive: "Newsletter" and "newsletter" as two segments is a support ticket.
  uniqueIndex("audience_segments_org_name_unique").on(t.organisationId, sql`lower(${t.name})`),
  // 'tag' is a manual segment shown separately — see db/audience-tags.sql for why a tag is not a
  // table of its own. ⚠️ Widened in that file with DROP + ADD; db/audience.sql still declares the
  // narrower list and adds it only IF NOT EXISTS.
  check("audience_segments_kind_check", sql`${t.kind} IN ('manual','dynamic','tag')`),
]);

export const audienceContactSegments = pgTable("audience_contact_segments", {
  contactId: integer("contact_id").notNull().references(() => audienceContacts.id, { onDelete: "cascade" }),
  segmentId: integer("segment_id").notNull().references(() => audienceSegments.id, { onDelete: "cascade" }),
  addedAt: timestamp("added_at").defaultNow().notNull(),
  addedBy: integer("added_by").references(() => users.id, { onDelete: "set null" }),
}, (t) => [
  primaryKey({ columns: [t.contactId, t.segmentId] }),
  index("audience_contact_segments_segment_idx").on(t.segmentId),
]);

// Append-only consent evidence. ⚠️ Nothing may UPDATE or DELETE these rows: a contact row is
// mutable and this is the proof of what was agreed, from which page, and when.
export const audienceConsentEvents = pgTable("audience_consent_events", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  // SET NULL, not CASCADE — deleting the contact must not delete the evidence. The address is kept
  // on the event for exactly that reason.
  contactId: integer("contact_id").references(() => audienceContacts.id, { onDelete: "set null" }),
  email: text("email").notNull(),
  event: text("event").notNull(),
  channel: text("channel"),
  sourceUrl: text("source_url"),
  // PSEUDONYMISED (/24) — src/utils/ip-pseudonymise.ts. Never a raw address.
  ipHash: text("ip_hash"),
  userAgent: text("user_agent"),
  formId: integer("form_id"),
  issueId: integer("issue_id"),
  evidence: text("evidence"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("audience_consent_events_org_email_idx").on(t.organisationId, t.email, t.createdAt),
  index("audience_consent_events_contact_idx").on(t.contactId, t.createdAt),
  check("audience_consent_events_event_check", sql`${t.event} IN ('subscribe_requested','confirmed','unsubscribed','bounced','complained','imported','promoted','manual_added','erased','resubscribed','paused','resumed','frequency_changed')`),
]);

// The tenant's own columns. ⚠️ `key` is immutable once created — it is the JSONB key on every
// contact and the value in every saved segment rule; renaming it would orphan both. `label` is the
// human name and may change freely. See db/audience-custom-fields.sql.
// Keys that let a tenant's own systems write into their audience. ⚠️ Stored as a HASH — a bearer
// credential that can subscribe people must not be readable from a row or a backup. `keyPrefix` is
// kept in clear only so two keys can be told apart in a list. See db/tenant-api-keys.sql.
// Telling a tenant's own systems what just happened. ⚠️ The signing secret is NOT here — it must be
// readable to sign with, so it lives in the vault under `secretRef`. See db/webhooks.sql for why the
// retry story is designed around an existing sweep rather than a new schedule.
export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  description: text("description"),
  events: text("events").notNull().default("contact.subscribed,contact.unsubscribed"),
  secretRef: text("secret_ref").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  // Reset to zero by any success; auto-disable counts this.
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  disabledAt: timestamp("disabled_at"),
  disabledReason: text("disabled_reason"),
  lastSuccessAt: timestamp("last_success_at"),
  lastError: text("last_error"),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("webhook_endpoints_org_idx").on(t.organisationId, t.isActive),
]);

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  endpointId: integer("endpoint_id").notNull().references(() => webhookEndpoints.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  // ⚠️ The exact body that was signed. A retry sends the SAME bytes — rebuilding it later would
  // re-read a contact who has since changed, and describe a state that never existed.
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at").defaultNow().notNull(),
  responseStatus: integer("response_status"),
  lastError: text("last_error"),
  deliveredAt: timestamp("delivered_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt),
  index("webhook_deliveries_endpoint_idx").on(t.endpointId, t.createdAt),
]);

export const apiKeys = pgTable("api_keys", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name: text("name").notNull().default("API key"),
  keyHash: text("key_hash").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  scopes: text("scopes").notNull().default("audience:write"),
  lastUsedAt: timestamp("last_used_at"),
  // ⚠️ Revoked, never deleted: "this key existed and was turned off on the 3rd" is the question
  // asked after something goes wrong, and a deleted row answers it the same way as a key that was
  // never ours.
  revokedAt: timestamp("revoked_at"),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("api_keys_hash_uidx").on(t.keyHash),
  index("api_keys_org_idx").on(t.organisationId, t.createdAt),
]);

export const audienceCustomFields = pgTable("audience_custom_fields", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  key: text("key").notNull(),
  label: text("label").notNull(),
  // 'number' and 'date' are reserved in the CHECK and refused by the API — comparing them means
  // casting tenant-entered text, which throws 22P02 mid-send on the first "about 40".
  type: text("type").notNull().default("text"),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("audience_custom_fields_org_key_uidx").on(t.organisationId, t.key),
  index("audience_custom_fields_org_idx").on(t.organisationId, t.label),
  check("audience_custom_fields_type_check", sql`${t.type} IN ('text','number','date')`),
  check("audience_custom_fields_key_check", sql`${t.key} ~ '^[a-z][a-z0-9_]{0,39}$'`),
]);

export const audienceImportJobs = pgTable("audience_import_jobs", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  filename: text("filename"),
  rowCount: integer("row_count").notNull().default(0),
  imported: integer("imported").notNull().default(0),
  skipped: integer("skipped").notNull().default(0),
  failed: integer("failed").notNull().default(0),
  status: text("status").notNull().default("queued"),
  errorSummary: jsonb("error_summary").notNull().default([]),
  // The tenant's assertion that they hold consent — the only lawful basis an imported list has.
  declaredConsent: boolean("declared_consent").notNull().default(false),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  completedAt: timestamp("completed_at"),
}, (t) => [
  index("audience_import_jobs_org_idx").on(t.organisationId, t.createdAt),
  check("audience_import_jobs_status_check", sql`${t.status} IN ('queued','running','completed','failed')`),
]);

// Leads board Phase 1b (db/z-lead-send-queue.sql): background "Approve & send" runs and the queue of
// first emails waiting for a working day under the 50-a-day cap. Sent by process-lead-sends.ts.
export const leadSendJobs = pgTable("lead_send_jobs", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  status: text("status").notNull().default("running"),
  pauseReason: text("pause_reason"),
  pauseDetail: text("pause_detail"),
  total: integer("total").notNull().default(0),
  sent: integer("sent").notNull().default(0),
  skipped: integer("skipped").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  finishedAt: timestamp("finished_at"),
}, (t) => [
  index("lead_send_jobs_assistant_idx").on(t.aiAssistantId, t.createdAt),
  check("lead_send_jobs_status_check", sql`${t.status} IN ('running','paused','stopped','done')`),
]);

export const leadSendQueue = pgTable("lead_send_queue", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  assistantRecordId: integer("assistant_record_id").notNull().references(() => assistantRecords.id, { onDelete: "cascade" }),
  jobId: integer("job_id").references(() => leadSendJobs.id, { onDelete: "set null" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  status: text("status").notNull().default("queued"),
  reason: text("reason"),
  detail: text("detail"),
  confirmPersonal: boolean("confirm_personal").notNull().default(false),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at").defaultNow().notNull(),
  leaseUntil: timestamp("lease_until"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  sentAt: timestamp("sent_at"),
}, (t) => [
  uniqueIndex("lead_send_queue_waiting_uidx").on(t.assistantRecordId).where(sql`${t.status} IN ('queued','sending')`),
  index("lead_send_queue_due_idx").on(t.organisationId, t.nextAttemptAt).where(sql`${t.status} = 'queued'`),
  index("lead_send_queue_job_idx").on(t.jobId, t.status),
  check("lead_send_queue_status_check", sql`${t.status} IN ('queued','sending','sent','skipped','cancelled')`),
]);

// The embeddable capture form. ⚠️ Its own key namespace ('aud_'), NOT widgetConfigs.publicKey:
// that one is a READ key for cacheable content, this one authorises anonymous WRITES.
export const audienceForms = pgTable("audience_forms", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  publicKey: text("public_key").notNull().unique(),             // 'aud_<nanoid>' — rotatable
  name: text("name").notNull().default("Default"),
  // ⚠️ NULL = any origin. An EMPTY ARRAY = nothing allowed. The two are different states and
  // conflating them turns "I cleared the list" into a wide-open endpoint (see originAllowed).
  allowedOrigins: text("allowed_origins").array(),
  segmentId: integer("segment_id").references(() => audienceSegments.id, { onDelete: "set null" }),
  doubleOptIn: boolean("double_opt_in").notNull().default(true),
  // ⚠️ A page WE host at /s/<public_key>, for customers with no website to embed in. Off by
  // default: a public url on our domain carrying a tenant's name is switched on deliberately. It
  // is also what allows our own origin past allowed_origins — see db/audience-hosted-pages.sql.
  hostedEnabled: boolean("hosted_enabled").notNull().default(false),
  hostedHeadline: text("hosted_headline"),
  hostedIntro: text("hosted_intro"),
  fields: jsonb("fields").notNull().default(["email", "first_name"]),
  theme: jsonb("theme").notNull().default({}),
  successMessage: text("success_message"),
  redirectUrl: text("redirect_url"),
  // The exact sentence shown beside the submit button, stored because "what did the form say" is
  // a question that gets asked later and must not be answered with the current template.
  consentText: text("consent_text"),
  status: text("status").notNull().default("active"),
  // ⚠️ The FORM DEFINITION (src/utils/form-definition.ts) — authoritative when present. The columns
  // above are derived from it on every save (columnsFromDefinition), so their readers agree with it.
  // NULL on a row saved before the form builder: legacyToDefinition() reads the columns instead.
  definition: jsonb("definition"),
  slug: text("slug"),                                            // bemoreswan.com/f/<slug>
  sequenceId: integer("sequence_id").references((): AnyPgColumn => newsletterSequences.id, { onDelete: "set null" }),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("audience_forms_org_idx").on(t.organisationId),
  uniqueIndex("audience_forms_slug_uidx").on(sql`lower(${t.slug})`).where(sql`slug IS NOT NULL`),
  index("audience_forms_sequence_idx").on(t.sequenceId),
  check("audience_forms_status_check", sql`${t.status} IN ('active','disabled')`),
]);

// What each form submission said — consent evidence, and the tags its confirmation applies.
export const audienceFormSubmissions = pgTable("audience_form_submissions", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  formId: integer("form_id").references(() => audienceForms.id, { onDelete: "set null" }),
  contactId: integer("contact_id").references(() => audienceContacts.id, { onDelete: "cascade" }),
  definitionHash: text("definition_hash").notNull(),
  consentText: text("consent_text").notNull(),
  answers: jsonb("answers").notNull().default({}),
  tags: jsonb("tags").notNull().default([]),
  pageUrl: text("page_url"),
  surface: text("surface").notNull(),
  tagsAppliedAt: timestamp("tags_applied_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("audience_form_submissions_form_idx").on(t.formId, t.createdAt),
  index("audience_form_submissions_contact_idx").on(t.contactId, t.formId),
  check("audience_form_submissions_surface_check", sql`${t.surface} IN ('embed','hosted')`),
]);

// Double opt-in pending tokens. tokenHash, never the token — it is the whole credential and it
// lives in an inbox.
export const audienceConfirmations = pgTable("audience_confirmations", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  contactId: integer("contact_id").notNull().references(() => audienceContacts.id, { onDelete: "cascade" }),
  formId: integer("form_id").references(() => audienceForms.id, { onDelete: "set null" }),
  tokenHash: text("token_hash").notNull().unique(),             // sha256(token), hex
  expiresAt: timestamp("expires_at").notNull(),
  confirmedAt: timestamp("confirmed_at"),
  // Throttle state — an unthrottled resend is an email-bombing tool pointed at strangers.
  sentCount: integer("sent_count").notNull().default(1),
  lastSentAt: timestamp("last_sent_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("audience_confirmations_contact_idx").on(t.contactId, t.createdAt),
]);

// ── Email Marketing Assistant (db/newsletter.sql) ────────────────────────────────────────────────────
// Mirrors blogPosts deliberately: same status vocabulary, same reuse of content_generation_jobs /
// ai_blueprints / content_provenance. An issue is a blog post that is mailed instead of published.
export const newsletterIssues = pgTable("newsletter_issues", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  ownerId: integer("owner_id").references(() => users.id, { onDelete: "set null" }),
  ownerLabel: text("owner_label"),
  subject: text("subject").notNull(),
  preheader: text("preheader"),
  bodyMarkdown: text("body_markdown").notNull().default(""),
  // The laid-out issue (db/newsletter-design.sql): { version, theme, blocks[] }. NULL = plain
  // Markdown, which is what every issue was before the Design Studio and what the assistant still
  // writes by default. ⚠️ It does NOT replace bodyMarkdown — the prose stays canonical (the text
  // part, the assistant and the word-count findings all read it) and src/utils/newsletter-design.ts
  // keeps the two in step.
  design: jsonb("design"),
  // What kind of email this is — src/config/newsletter-purposes.ts. Steers the starting template,
  // the drafting brief and the label in the list. ⚠️ Deliberately unconstrained in SQL: the
  // vocabulary grows, and an unknown value degrades to 'newsletter' rather than failing a write.
  purpose: text("purpose").notNull().default("newsletter"),
  // Snapshot taken at APPROVAL: { html, text }. ⚠️ Sending never re-renders from bodyMarkdown — a
  // human approved these exact words, and an edit landing mid-send would ship two versions.
  renderedPayload: jsonb("rendered_payload"),
  // NULL = every 'subscribed' contact in the org.
  segmentId: integer("segment_id").references(() => audienceSegments.id, { onDelete: "set null" }),
  status: text("status").notNull().default("draft"),
  scheduledFor: timestamp("scheduled_for"),
  sendingStartedAt: timestamp("sending_started_at"),
  sentAt: timestamp("sent_at"),
  isAutonomous: boolean("is_autonomous").notNull().default(false),
  generationReason: text("generation_reason"),
  // The topic it was written under (db/z-content-topics.sql): a content_pillars row on this assistant.
  pillarId: integer("pillar_id").references(() => contentPillars.id, { onDelete: "set null" }),
  pillar: text("pillar"),
  provenanceContentId: text("provenance_content_id"),
  confidenceScore: text("confidence_score"),
  factualClaims: jsonb("factual_claims"),
  jobId: text("job_id"),
  blueprintId: integer("blueprint_id").references(() => aiBlueprints.id, { onDelete: "set null" }),
  // The blog post this issue was drafted from, when a Blog Writer handed off to a Newsletter
  // Assistant. ⚠️ Also the idempotency key: unpublish → republish is a supported round trip and
  // fires the hand-off again, so a unique index on (assistant_id, source_blog_post_id) is what
  // stops a republish drafting a second issue about the same post. SET NULL, not CASCADE — an
  // issue may already have been sent, and deleting the post must not delete the record of it.
  sourceBlogPostId: integer("source_blog_post_id").references(() => blogPosts.id, { onDelete: "set null" }),
  // The Campaign Assistant order that commissioned this email (db/z-campaign-email-orders.sql, §9.7).
  // How a campaign counts its email opens and clicks. SET NULL: a sent email outlives its order.
  campaignOrderId: integer("campaign_order_id").references((): AnyPgColumn => campaignOrders.id, { onDelete: "set null" }),
  // Set on an issue that IS a resend, pointing at the one it repeats. ⚠️ Unique where not null:
  // one resend per issue, ever — a retry or a double-click must not mail the same people twice.
  // The resend carries its OWN counters, so "did the second subject line do better?" is a
  // comparison of two rows rather than a number nobody can pull apart.
  resendOfIssueId: integer("resend_of_issue_id").references((): AnyPgColumn => newsletterIssues.id, { onDelete: "set null" }),
  // Denormalised on purpose: KPI cards must not COUNT(*) a ledger of hundreds of thousands of rows.
  // ⚠️ Could this issue report engagement at all? True on the Resend route with tracking on, false
  // from a tenant's own mailbox. Without it, "0% opened" and "we cannot see opens" look identical.
  engagementTracked: boolean("engagement_tracked").notNull().default(false),
  // Why a send stopped. A failed issue with no reason is undiagnosable — the gap that
  // scheduled_posts.failure_reason exists to close on the social side.
  failureReason: text("failure_reason"),
  // ── When it goes out. See db/newsletter-send-time.sql.
  // ⚠️ The zone the tenant was looking at when they scheduled, STAMPED — an assistant's
  // posting_timezone can change between scheduling and sending, and the issue must go out at the
  // moment the human agreed to.
  sendTimezone: text("send_timezone"),
  sendMode: text("send_mode").notNull().default("at_once"),
  sendLocalTime: text("send_local_time"),
  // ── A/B subject test. See db/newsletter-ab-subjects.sql.
  subjectB: text("subject_b"),
  abState: text("ab_state").notNull().default("off"),
  abSamplePercent: integer("ab_sample_percent").notNull().default(30),
  abDecideAfterHours: integer("ab_decide_after_hours").notNull().default(4),
  abSampleSentAt: timestamp("ab_sample_sent_at"),
  abWinner: text("ab_winner"),
  abDecidedAt: timestamp("ab_decided_at"),
  // ⚠️ WHY that winner, in the tenant's words — including "too close to call", which is often the
  // honest answer and which a bare winner column cannot say.
  abNote: text("ab_note"),
  // Which route sent it, and the exact From line used — frozen at send time. A tenant who later
  // changes their sending domain must not rewrite the record of what recipients actually saw.
  sendProvider: text("send_provider"),
  fromAddress: text("from_address"),
  recipientCount: integer("recipient_count").notNull().default(0),
  deliveredCount: integer("delivered_count").notNull().default(0),
  openedCount: integer("opened_count").notNull().default(0),
  clickedCount: integer("clicked_count").notNull().default(0),
  bouncedCount: integer("bounced_count").notNull().default(0),
  complainedCount: integer("complained_count").notNull().default(0),
  unsubscribedCount: integer("unsubscribed_count").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("newsletter_issues_org_status_idx").on(t.organisationId, t.status),
  index("newsletter_issues_assistant_idx").on(t.assistantId, t.createdAt),
  index("newsletter_issues_due_idx").on(t.status, t.scheduledFor),
  check("newsletter_issues_status_check", sql`${t.status} IN ('draft','pending_approval','in_review','approved','scheduled','sending','sent','paused','failed','rejected','archived')`),
]);

// ⚠️ The UNIT OF WORK for dispatch, not a log written afterwards. One row per recipient is minted
// BEFORE anything sends, and (issueId, email) is what makes a half-failed batch resumable instead
// of duplicative — the lesson from 5 blog jobs producing 9 published posts on production.
export const newsletterSends = pgTable("newsletter_sends", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  issueId: integer("issue_id").notNull().references(() => newsletterIssues.id, { onDelete: "cascade" }),
  contactId: integer("contact_id").references(() => audienceContacts.id, { onDelete: "set null" }),
  email: text("email").notNull(),
  status: text("status").notNull().default("queued"),
  // 'skipped' with no reason is the shape of a silent bug.
  skipReason: text("skip_reason"),
  provider: text("provider"),
  providerMessageId: text("provider_message_id"),
  // FIRST touch per recipient (db/newsletter-engagement.sql). ⚠️ Rates are computed from these,
  // never from the counts below — one person opening five times is one person.
  openedAt: timestamp("opened_at"),
  clickedAt: timestamp("clicked_at"),
  openCount: integer("open_count").notNull().default(0),
  clickCount: integer("click_count").notNull().default(0),
  lastClickedUrl: text("last_clicked_url"),
  // Per-(issue, contact) unsubscribe credential. Mirrors leadThreads.replyToken: unique, NOT NULL,
  // ROTATED rather than cleared.
  unsubscribeToken: text("unsubscribe_token").notNull(),
  // Which subject line THIS recipient was sent. Stamped, never inferred: the record of what
  // somebody received must survive a later edit to the issue.
  variant: text("variant"),
  // When this recipient's copy becomes due. NULL = with everybody else.
  dueAt: timestamp("due_at"),
  error: text("error"),
  sentAt: timestamp("sent_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  unique("newsletter_sends_issue_email_unique").on(t.issueId, t.email),
  unique("newsletter_sends_token_unique").on(t.unsubscribeToken),
  index("newsletter_sends_issue_status_idx").on(t.issueId, t.status),
  index("newsletter_sends_provider_idx").on(t.providerMessageId),
  index("newsletter_sends_org_email_idx").on(t.organisationId, t.email),
  check("newsletter_sends_status_check", sql`${t.status} IN ('queued','sent','delivered','bounced','complained','failed','skipped')`),
  check("newsletter_sends_skip_reason_check", sql`${t.skipReason} IS NULL OR ${t.skipReason} IN ('opted_out','suppressed','unconfirmed','not_in_audience','bounced_previously','complained_previously','consent_check_failed','invalid_address','do_not_contact','paused')`),
]);

// ── Newsletter dispatch (db/newsletter-dispatch.sql) ────────────────────────────────────────────
// The tenant's own verified sending domain. ⚠️ NOT organisations.domainVerified, which means
// "verified for same-domain org auto-join" — a different claim about a different thing.
// Which link worked. ⚠️ ONE ROW PER (recipient, link) — the row IS the unique click, so
// count(*) is how many PEOPLE and sum(click_count) is how many TIMES, both exact. See
// db/newsletter-link-clicks.sql for why the hash is the key rather than the url.
export const newsletterLinkClicks = pgTable("newsletter_link_clicks", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  issueId: integer("issue_id").notNull().references(() => newsletterIssues.id, { onDelete: "cascade" }),
  sendId: integer("send_id").notNull().references(() => newsletterSends.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  urlHash: text("url_hash").notNull(),
  clickCount: integer("click_count").notNull().default(1),
  firstClickedAt: timestamp("first_clicked_at").defaultNow().notNull(),
  lastClickedAt: timestamp("last_clicked_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("newsletter_link_clicks_send_url_uidx").on(t.sendId, t.urlHash),
  index("newsletter_link_clicks_issue_idx").on(t.issueId, t.urlHash),
]);

export const newsletterSendingDomains = pgTable("newsletter_sending_domains", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  // A SUBDOMAIN by convention ('mail.acme.com'), never the root — a bad campaign must not be able
  // to take down the domain their invoices come from.
  domain: text("domain").notNull(),
  provider: text("provider").notNull().default("resend"),
  providerDomainId: text("provider_domain_id"),
  status: text("status").notNull().default("pending"),
  // Stored as the provider returned them, so the setup screen still works when its API does not.
  dnsRecords: jsonb("dns_records").notNull().default([]),
  fromName: text("from_name"),
  fromLocalPart: text("from_local_part").notNull().default("hello"),
  replyTo: text("reply_to"),
  // Tenant's choice. Off ⇒ the provider embeds no pixel and rewrites no links, and every issue
  // sent from this domain records engagementTracked = false.
  openTracking: boolean("open_tracking").notNull().default(true),
  clickTracking: boolean("click_tracking").notNull().default(true),
  lastCheckedAt: timestamp("last_checked_at"),
  verifiedAt: timestamp("verified_at"),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  unique("newsletter_sending_domains_org_domain_unique").on(t.organisationId, t.domain),
  index("newsletter_sending_domains_org_idx").on(t.organisationId, t.status),
  check("newsletter_sending_domains_status_check", sql`${t.status} IN ('pending','verified','failed','disabled')`),
]);

// ── Welcome sequence (db/newsletter-sequences.sql) ──────────────────────────────────────────────
// ⚠️ NOT outreach_sequences. That model's enrolment is keyed on lead_threads.id NOT NULL — the halt
// key its worker re-reads inside the claiming transaction. An audience contact has no thread.
export const newsletterSequences = pgTable("newsletter_sequences", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  name: text("name").notNull().default("Welcome sequence"),
  triggerEvent: text("trigger_event").notNull().default("subscribed"),
  // Who a 'segment' flow is for, and when ANY flow stops early (db/z-segment-email-flows.sql,
  // src/utils/newsletter-segment-flow.ts). A deleted segment leaves NULL, which starts nobody.
  segmentId: integer("segment_id").references(() => audienceSegments.id, { onDelete: "set null" }),
  stopOnLeave: boolean("stop_on_leave").notNull().default(true),
  stopSegmentId: integer("stop_segment_id").references(() => audienceSegments.id, { onDelete: "set null" }),
  // ⚠️ OFF until a human turns it on — drafted steps must not start sending to real subscribers
  // the moment they are written.
  isEnabled: boolean("is_enabled").notNull().default(false),
  enabledAt: timestamp("enabled_at"),
  enabledBy: integer("enabled_by").references(() => users.id, { onDelete: "set null" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  // The Campaign Assistant order that commissioned this email campaign (§9.7). Saved switched OFF.
  campaignOrderId: integer("campaign_order_id").references((): AnyPgColumn => campaignOrders.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // Any number of "everyone who subscribes" campaigns; at most ONE switched on per org
  // (db/newsletter-sequences-everyone-campaigns.sql — replaced the one-welcome-per-org indexes).
  uniqueIndex("newsletter_sequences_org_everyone_on_uidx").on(t.organisationId).where(sql`trigger_event = 'subscribed' AND is_enabled`),
  // At most ONE "first order" flow on per org (db/z-shop-first-order-flow.sql, online shop slice 4b).
  uniqueIndex("newsletter_sequences_org_first_order_on_uidx").on(t.organisationId).where(sql`trigger_event = 'first_order' AND is_enabled`),
  index("newsletter_sequences_segment_on_idx").on(t.organisationId).where(sql`trigger_event = 'segment' AND is_enabled`),
  check("newsletter_sequences_trigger_check", sql`${t.triggerEvent} IN ('subscribed', 'form', 'first_order', 'segment')`),
]);

// People who were ALREADY in a 'segment' flow's segment when it was switched on: not started. A row goes when its
// person leaves the segment, so joining again counts as joining (db/z-segment-email-flows.sql).
export const newsletterSequenceBaseline = pgTable("newsletter_sequence_baseline", {
  sequenceId: integer("sequence_id").notNull().references(() => newsletterSequences.id, { onDelete: "cascade" }),
  contactId: integer("contact_id").notNull().references(() => audienceContacts.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  primaryKey({ columns: [t.sequenceId, t.contactId] }),
]);

export const newsletterSequenceSteps = pgTable("newsletter_sequence_steps", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sequenceId: integer("sequence_id").notNull().references(() => newsletterSequences.id, { onDelete: "cascade" }),
  stepNumber: integer("step_number").notNull(),
  // From the PREVIOUS step, not from enrolment — inserting a step shifts what follows rather than
  // bunching two emails onto one day.
  delayDays: integer("delay_days").notNull().default(0),
  subject: text("subject").notNull(),
  preheader: text("preheader"),
  // ⚠️ A FIXED body, unlike sequenceSteps.bodyPrompt on the outreach side. A welcome series goes to
  // people who have never spoken to the business and is reviewed once — drafting per send would put
  // unreviewed copy in front of strangers on a schedule.
  bodyMarkdown: text("body_markdown").notNull().default(""),
  // Same laid-out-issue shape as newsletterIssues.design, for the same reason: a welcome email is
  // read in the same inboxes as an issue and was the one email in the product that could not carry
  // a picture. NULL = plain Markdown.
  design: jsonb("design"),
  // Snapshot, rebuilt on save. An edit made after somebody enrolled must not change what they get
  // mid-sequence — same rule as newsletterIssues.renderedPayload.
  renderedPayload: jsonb("rendered_payload"),
  isEnabled: boolean("is_enabled").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("newsletter_sequence_steps_seq_step_uidx").on(t.sequenceId, t.stepNumber),
  check("newsletter_sequence_steps_number_check", sql`${t.stepNumber} > 0 AND ${t.delayDays} >= 0`),
]);

export const newsletterSequenceEnrolments = pgTable("newsletter_sequence_enrolments", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sequenceId: integer("sequence_id").notNull().references(() => newsletterSequences.id, { onDelete: "cascade" }),
  contactId: integer("contact_id").notNull().references(() => audienceContacts.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  // ⚠️ Minted once per enrolment and stable for the whole series — a welcome step has no
  // newsletter_sends row to carry one, and a footer link that resolves to nothing is worse than
  // no link. newsletter-unsubscribe.ts falls back to this after newsletter_sends.
  unsubscribeToken: text("unsubscribe_token"),
  state: text("state").notNull().default("active"),
  haltReason: text("halt_reason"),
  lastStepSent: integer("last_step_sent").notNull().default(0),
  nextSendAt: timestamp("next_send_at"),
  lastError: text("last_error"),
  attempt: integer("attempt").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // ⚠️ ONE ENROLMENT PER CONTACT, EVER. Somebody who unsubscribes and later re-subscribes must not
  // restart the welcome series — that reads as a company which has forgotten it already met them.
  uniqueIndex("newsletter_sequence_enrolments_contact_uidx").on(t.sequenceId, t.contactId),
  uniqueIndex("newsletter_sequence_enrolments_token_uidx").on(t.unsubscribeToken).where(sql`unsubscribe_token IS NOT NULL`),
  index("newsletter_sequence_enrolments_due_idx").on(t.state, t.nextSendAt),
  check("newsletter_sequence_enrolments_state_check", sql`${t.state} IN ('active','completed','halted')`),
  check("newsletter_sequence_enrolments_halt_check", sql`${t.haltReason} IS NULL OR ${t.haltReason} IN ('unsubscribed','bounced','complained','suppressed','consent_check_failed','no_route','send_failed','sequence_disabled','no_steps','manual','left_segment','joined_stop_segment')`),
]);

// One row per email a campaign (sequence) sends to one person — db/newsletter-sequence-sends.sql.
// The campaign twin of newsletterSends: matched by providerMessageId in newsletter-webhook.ts, so a
// campaign can report delivery, opens, clicks, bounces and complaints per email.
export const newsletterSequenceSends = pgTable("newsletter_sequence_sends", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sequenceId: integer("sequence_id").notNull().references(() => newsletterSequences.id, { onDelete: "cascade" }),
  stepId: integer("step_id").references(() => newsletterSequenceSteps.id, { onDelete: "set null" }),
  stepNumber: integer("step_number").notNull(),
  enrolmentId: integer("enrolment_id").references(() => newsletterSequenceEnrolments.id, { onDelete: "cascade" }),
  contactId: integer("contact_id").references(() => audienceContacts.id, { onDelete: "set null" }),
  email: text("email").notNull(),
  provider: text("provider"),
  providerMessageId: text("provider_message_id"),
  status: text("status").notNull().default("sent"),
  openedAt: timestamp("opened_at"),
  clickedAt: timestamp("clicked_at"),
  openCount: integer("open_count").notNull().default(0),
  clickCount: integer("click_count").notNull().default(0),
  lastClickedUrl: text("last_clicked_url"),
  error: text("error"),
  sentAt: timestamp("sent_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("newsletter_sequence_sends_enrolment_step_uidx").on(t.enrolmentId, t.stepNumber),
  index("newsletter_sequence_sends_provider_idx").on(t.providerMessageId),
  index("newsletter_sequence_sends_sequence_step_idx").on(t.sequenceId, t.stepNumber),
  check("newsletter_sequence_sends_status_check", sql`${t.status} IN ('sent','delivered','bounced','complained')`),
]);

// Relational-query definitions for the chat tables live in db/relations.ts
// (drizzle-orm v2 `defineRelations` API — this drizzle version has no per-table
// `relations()` export).

// ────────────────────────────────────────────────────────────────────────────
// The Swan Index — first-party syndication destination (theswanindex.com).
// Schema + the reasoning behind it: db/swan-index.sql. The short version:
// swanIndexPosts is a CURATION LAYER over blogPosts, not a copy of it. Only the
// fields the list queries sort/filter on are denormalised here; the body is read
// from blogPosts.publishedPayload at render time so an author's edit or unpublish
// is reflected without a sync job.
// ────────────────────────────────────────────────────────────────────────────
export const swanIndexProfiles = pgTable("swan_index_profiles", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().unique().references(() => organisations.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),

  handle: text("handle").notNull(),                          // URL segment: /@handle
  displayName: text("display_name").notNull(),
  roleTitle: text("role_title"),
  companyName: text("company_name"),
  bio: text("bio"),
  avatarAssetId: integer("avatar_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
  siteUrl: text("site_url"),                                 // the author's own domain — the point of the network
  // Validated profile URLs keyed by platform ({"linkedin":"https://…"}). One column rather than six:
  // the set is src/config/platform-formats.ts's, and it has grown twice already.
  socials: jsonb("socials").notNull().default({}),

  status: text("status").notNull().default("active"),        // active | suspended | withdrawn
  frontPageTier: boolean("front_page_tier").notNull().default(false),
  // Server-side spam-farm control. NULL = uncapped (staff/partner only).
  monthlyPostCap: integer("monthly_post_cap").default(8),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // Case-insensitive: /@AcmeCorp and /@acmecorp must not be two publications.
  uniqueIndex("swan_index_profiles_handle_unique").on(sql`lower(${t.handle})`),
  index("swan_index_profiles_status_idx").on(t.status),
  check("swan_index_profiles_status_check", sql`${t.status} IN ('active','suspended','withdrawn')`),
  check("swan_index_profiles_handle_check", sql`${t.handle} ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'`),
  check("swan_index_profiles_cap_check", sql`${t.monthlyPostCap} IS NULL OR ${t.monthlyPostCap} > 0`),
]);

export const swanIndexPosts = pgTable("swan_index_posts", {
  id: serial("id").primaryKey(),
  // UNIQUE — re-syndicating updates this row instead of duplicating, which is what makes the
  // adapter's publish() idempotent in the same way every external adapter's is.
  blogPostId: integer("blog_post_id").notNull().unique().references(() => blogPosts.id, { onDelete: "cascade" }),
  profileId: integer("profile_id").notNull().references(() => swanIndexProfiles.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),

  status: text("status").notNull().default("pending"),       // pending|live|featured|rejected|withdrawn
  section: text("section"),
  featuredRank: integer("featured_rank"),                    // front-page order; 1 = lead story
  editorNote: text("editor_note"),
  editorScore: integer("editor_score"),                      // 1–5

  // Defaults to noindex — see db/swan-index.sql for why. Curation lifts it to 'index,follow'.
  robots: text("robots").notNull().default("noindex,follow"),

  slug: text("slug").notNull(),                              // unique per profile, not globally
  title: text("title").notNull(),
  dek: text("dek"),                                          // standfirst under the headline
  tags: jsonb("tags").notNull().default([]),
  // Copied from blogPosts.canonicalUrl at submit time; emitted as rel=canonical on every page here.
  authorCanonicalUrl: text("author_canonical_url"),

  // The card thumbnail, denormalised at submit time as a REFERENCE, never a URL to our own storage
  // (presigned R2 URLs expire). Chosen by src/utils/blog-card-image.ts: feature image → first body
  // image → nothing. Exactly one of the two source columns is ever set — see the CHECK in
  // db/swan-index-card-image.sql, and that file for why a list denormalises this at all.
  cardImageAssetId: integer("card_image_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
  cardImageUrl: text("card_image_url"),
  cardImageAlt: text("card_image_alt"),

  submittedAt: timestamp("submitted_at").defaultNow().notNull(),
  liveAt: timestamp("live_at"),
  featuredAt: timestamp("featured_at"),

  viewCount: integer("view_count").notNull().default(0),
  readCount: integer("read_count").notNull().default(0),     // dwell > 15s or > 50% scrolled

  // The editorial safety screen an editor sees before approving. Stored, not recomputed per view:
  // it is also the record of what was true when the decision was made. See swan-index/safety.ts.
  safetyCheck: jsonb("safety_check"),
  safetyCheckedAt: timestamp("safety_checked_at"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("swan_index_posts_profile_slug_unique").on(t.profileId, t.slug),
  index("swan_index_posts_profile_live_idx").on(t.profileId, t.status, t.liveAt),
  index("swan_index_posts_featured_idx").on(t.featuredRank).where(sql`status = 'featured'`),
  index("swan_index_posts_live_at_idx").on(t.liveAt).where(sql`status IN ('live','featured')`),
  index("swan_index_posts_section_idx").on(t.section, t.liveAt).where(sql`status IN ('live','featured')`),
  index("swan_index_posts_pending_idx").on(t.submittedAt).where(sql`status = 'pending'`),
  check("swan_index_posts_status_check", sql`${t.status} IN ('pending','live','featured','rejected','withdrawn')`),
  check("swan_index_posts_robots_check", sql`${t.robots} IN ('index,follow','index,nofollow','noindex,follow','noindex,nofollow')`),
  check("swan_index_posts_score_check", sql`${t.editorScore} IS NULL OR ${t.editorScore} BETWEEN 1 AND 5`),
  // Featured ⇔ ranked. Either half alone leaves a silently empty front-page slot.
  check("swan_index_posts_featured_rank_check", sql`(${t.status} = 'featured' AND ${t.featuredRank} IS NOT NULL) OR (${t.status} <> 'featured' AND ${t.featuredRank} IS NULL)`),
  // One image source or the other, never both — otherwise two readers are free to disagree about
  // which wins, and the same post shows different thumbnails on different lists.
  check("swan_index_posts_card_image_check", sql`${t.cardImageAssetId} IS NULL OR ${t.cardImageUrl} IS NULL`),
]);

// The masthead's editorial taxonomy — deliberately NOT the authors' free-text tags. Tags are
// whatever the AI put on a post; a section is a decision, and a fixed set of them is most of what
// separates a magazine from a feed.
export const swanIndexSections = pgTable("swan_index_sections", {
  key: text("key").primaryKey(),                             // URL segment: /section/{key}
  label: text("label").notNull(),
  standfirst: text("standfirst"),
  position: integer("position").notNull().default(0),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  check("swan_index_sections_key_check", sql`${t.key} ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'`),
]);

// ── The curated music library ───────────────────────────────────────────────────────────────────
// Tracks we licensed ourselves and host ourselves — deliberately not a stock provider's search API.
// A customer publishes commercially, so the exposure from a wrongly-licensed bed lands on them and
// on us; a library we can produce the paperwork for is one we can answer for. Full reasoning in
// db/music-library.sql; the rules about what may be offered and what must be credited are pure and
// live in src/lib/music-library.ts.
//
// ⚠️ A picked track does NOT become a new kind of asset. It creates an ordinary content_assets row
// with provider 'library' and external_url pointing at our own storage, so the Sound layer, the
// timeline, audio_overlays and the Remotion render all carry on unchanged — it is a new SOURCE of an
// assetId, not a new pipeline.
export const musicTracks = pgTable("music_tracks", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  artist: text("artist").notNull(),
  // ⚠️ The OBJECT is the identity, and there is no durable url. R2 objects here are private:
  // resolveAudioTracks presigns storageKey for an hour and only falls back to external_url when
  // there is no key, and the picker mints a signed url to preview with. A stored public url would
  // have meant a public bucket for files we paid to licence. See db/music-library-storage-key.sql.
  storageKey: text("storage_key").notNull(),
  // ⚠️ STORED, not measured. A clip's length is measured in the browser because Pexels supplies
  // none, and a failed measurement is what once removed the trim slider from a correct-looking
  // timeline. We control ingestion here, so the picker can state a length before fetching anything.
  durationS: real("duration_s").notNull(),
  // Mood and genre, lower-case. Free-form on purpose — curation is human and a fixed vocabulary
  // would be wrong within a month.
  tags: text("tags").array().notNull().default([]),
  // ── Licence, as the vendor words it ──
  // ⚠️ attributionRequired is NOT a preference and must never be joined to one. Pexels credits are a
  // courtesy offered per organisation; a licence that DEMANDS a credit is a condition of use, so an
  // organisation with credits off must not be OFFERED those tracks at all. Defaults true: an
  // unrecorded licence is treated as the stricter one.
  licenceName: text("licence_name").notNull(),
  licenceTermsUrl: text("licence_terms_url"),
  attributionRequired: boolean("attribution_required").notNull().default(true),
  attributionText: text("attribution_text"),
  // NULL = perpetual. A date, because licences run to a day rather than an instant.
  licenceExpiresAt: date("licence_expires_at"),
  // Provenance. No code path reads these — they are the answer to "prove you may use this", which
  // is the whole argument for owning the library rather than borrowing it.
  source: text("source"),
  sourceReference: text("source_reference"),
  acquiredAt: timestamp("acquired_at").defaultNow().notNull(),
  // ⚠️ Withdrawal is not retroactive: this stops a track being OFFERED and never hides it from a
  // post that already carries it. Rows are not deleted, so published posts keep resolving.
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ── What's new at Be More Swan — the weekly product-update email ─────────────
// A weekly Claude task uploads a draft (copy + screenshots); an admin approves it in
// Growth → What's New emails before anything is sent. Requires db/product-update-emails.sql.
// See docs/weekly-product-update.md and src/utils/product-update-email.ts.
export interface ProductUpdateItem {
  heading: string;
  body: string;
  /** product_update_images.id, or null for an item without a screenshot. */
  imageId: number | null;
}

export const productUpdateDigests = pgTable("product_update_digests", {
  id: serial().primaryKey(),
  status: text("status").notNull().default("ready"), // 'ready' | 'sending' | 'sent' | 'discarded'
  subject: text("subject").notNull(),
  preheader: text("preheader"),
  intro: text("intro"),
  items: jsonb("items").$type<ProductUpdateItem[]>().notNull().default(sql`'[]'::jsonb`),
  commitFrom: text("commit_from"),
  commitTo: text("commit_to"),
  periodStart: date("period_start"),
  periodEnd: date("period_end"),
  reminderSentAt: timestamp("reminder_sent_at"),
  approvedBy: integer("approved_by").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at"),
  sentAt: timestamp("sent_at"),
  recipientCount: integer("recipient_count"),
  sentCount: integer("sent_count").notNull().default(0),
  failedCount: integer("failed_count").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  check("product_update_digests_status_check", sql`${t.status} IN ('ready','sending','sent','discarded')`),
]);

export const productUpdateImages = pgTable("product_update_images", {
  id: serial().primaryKey(),
  digestId: integer("digest_id").notNull().references(() => productUpdateDigests.id, { onDelete: "cascade" }),
  mime: text("mime").notNull(),
  dataB64: text("data_b64").notNull(),
  width: integer("width"),
  height: integer("height"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const productUpdateSends = pgTable("product_update_sends", {
  id: serial().primaryKey(),
  digestId: integer("digest_id").notNull().references(() => productUpdateDigests.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("sending"), // 'sending' | 'sent' | 'failed'
  error: text("error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  sentAt: timestamp("sent_at"),
}, (t) => [
  uniqueIndex("product_update_sends_digest_user_uidx").on(t.digestId, t.userId),
]);

// ── Brand Designer (db/z-brand-designer.sql, docs/brand-designer-plan.md §4) ───────────────────
// A brief says what a picture is FOR; each round of generation adds options; the user approves.
// Options are NOT content_assets: the library lists every content_assets row, so candidates would
// bury real pictures. Approving an option is what creates the content_assets row.
// The Video Producer (docs/video-producer-plan.md §5, db/z-video-producer.sql): one video from brief
// to finished post. The storyboard is stored AFTER src/lib/storyboard.ts enforced its rules.
export const videoProjects = pgTable("video_projects", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  title: text().notNull().default("New video"),
  status: text().notNull().default("draft"),
  brief: jsonb().notNull(),
  storyboard: jsonb(),
  changes: jsonb().notNull().default([]),
  sceneAssets: jsonb("scene_assets").notNull().default({}),
  voiceoverAssetId: integer("voiceover_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
  scheduledPostId: integer("scheduled_post_id").references(() => scheduledPosts.id, { onDelete: "set null" }),
  crosspostGroupId: text("crosspost_group_id"),
  creditHold: integer("credit_hold").notNull().default(0),
  creditsSpent: integer("credits_spent").notNull().default(0),
  note: text(),
  // db/z-video-producer-phase7.sql — what the video came from: 'user' | 'autopilot' | 'handoff' | 'campaign'.
  origin: text().notNull().default("user"),
  sourcePostId: integer("source_post_id").references(() => scheduledPosts.id, { onDelete: "set null" }),
  campaignId: integer("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
  campaignOrderId: integer("campaign_order_id").references(() => campaignOrders.id, { onDelete: "set null" }),
  // db/z-video-producer-footage.sql — a video from the owner's own footage: what was seen, the
  // suggested edits and the owner's ticks (src/lib/footage.ts FootageReview). NULL for other videos.
  footageReview: jsonb("footage_review"),
  // db/z-video-producer-studio.sql — the video as a studio makes it (docs/video-producer-studio-plan.md):
  // the timeline the build assembled, rendered to `outputAssetId` in My Content. No post is made.
  timeline: jsonb(),
  outputAssetId: integer("output_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
  version: integer().notNull().default(1),
  parentProjectId: integer("parent_project_id"),
  renderId: text("render_id"),
  renderBucket: text("render_bucket"),
  renderRegion: text("render_region"),
  // db/z-video-producer-seven.sql — notes on moments of a Ready video, and storyboard edits before it was made.
  momentNotes: jsonb("moment_notes").notNull().default([]),
  editCount: integer("edit_count").notNull().default(0),
  // db/z-video-archive.sql — when the owner archived it (Videos tab "Archived" pill). NULL = not archived.
  archivedAt: timestamp("archived_at"),
  startedAt: timestamp("started_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// What the Video Producer understood of one of the workspace's own videos — made once per video
// (db/z-video-producer-footage.sql, src/utils/footage-review.ts). Frames and sound live in R2.
export const footageAnalyses = pgTable("footage_analyses", {
  assetId: integer("asset_id").primaryKey().references(() => contentAssets.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  status: text().notNull().default("prepared"),
  durationS: real("duration_s").notNull(),
  width: integer(),
  height: integer(),
  framesKey: text("frames_key").notNull(),
  frameCount: integer("frame_count").notNull().default(0),
  audioKey: text("audio_key"),
  analysis: jsonb(),
  words: jsonb().notNull().default([]),
  error: text(),
  version: integer().notNull().default(1),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const visualBriefs = pgTable("visual_briefs", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  title: text().notNull(),
  purpose: text().notNull().default("social_post"),
  aspectRatio: text("aspect_ratio").notNull().default("1:1"),
  mediaType: text("media_type").notNull().default("image"),
  message: text(),
  headline: text(),
  mood: text(),
  mustInclude: text("must_include"),
  mustAvoid: text("must_avoid"),
  sources: jsonb().notNull().default(["stock", "ai_image", "brand_card"]),
  status: text().notNull().default("open"),
  origin: text().notNull().default("user"),
  dueDate: date("due_date"),
  rounds: integer().notNull().default(0),
  artDirection: jsonb("art_direction"),
  // Credits held by the round in flight; settled and zeroed in ONE update, so only once.
  creditHold: integer("credit_hold").notNull().default(0),
  // How many pictures this brief is for (db/z-campaign-picture-counts.sql). A campaign brief for 10 posts asks for 10.
  picturesNeeded: integer("pictures_needed").notNull().default(1),
  // The AI-VIDEO part of creditHold (db/z-brand-designer-sources.sql): images and a video succeed
  // or fail separately, so each part is charged or refunded on its own.
  creditHoldVideo: integer("credit_hold_video").notNull().default(0),
  // "Someone on my team is making it" — who. Nothing is sent to them.
  waitingOn: text("waiting_on"),
  generationStartedAt: timestamp("generation_started_at"),
  generationNote: text("generation_note"),
  // A campaign's commission (db/z-campaign-visuals.sql). SET NULL: an approved picture outlives it.
  campaignId: integer("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
  campaignOrderId: integer("campaign_order_id").references(() => campaignOrders.id, { onDelete: "set null" }),
  // The draft post this brief is finding a picture for (db/z-brand-designer-post-briefs.sql).
  scheduledPostId: integer("scheduled_post_id").references(() => scheduledPosts.id, { onDelete: "set null" }),
  // A printed flyer (db/z-brand-designer-flyers.sql): its paper, and the words a round draws.
  paperSize: text("paper_size"),
  flyerContent: jsonb("flyer_content"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("visual_briefs_campaign_order_idx").on(t.campaignOrderId),
  index("visual_briefs_scheduled_post_idx").on(t.scheduledPostId),
  index("visual_briefs_assistant_status_idx").on(t.organisationId, t.aiAssistantId, t.status),
  check("visual_briefs_purpose_check", sql`${t.purpose} IN ('social_post','blog_header','ad','email_header','story','other','flyer')`),
  check("visual_briefs_paper_size_check", sql`${t.paperSize} IS NULL OR ${t.paperSize} IN ('A5','A4','A6','DL')`),
  check("visual_briefs_aspect_ratio_check", sql`${t.aspectRatio} IN ('1:1','4:5','16:9','9:16')`),
  check("visual_briefs_media_type_check", sql`${t.mediaType} IN ('image','video')`),
  check("visual_briefs_status_check", sql`${t.status} IN ('open','generating','in_review','approved','cancelled')`),
  check("visual_briefs_origin_check", sql`${t.origin} IN ('user','chat','campaign','assistant')`),
]);

// Saved designs a workspace can start from (db/z-design-templates.sql, src/utils/design-templates.ts).
export const designTemplates = pgTable("design_templates", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name: text().notNull(),
  design: jsonb().notNull(),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at", { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { mode: 'date' }).defaultNow().notNull(),
});

export const visualBriefOptions = pgTable("visual_brief_options", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  briefId: integer("brief_id").notNull().references(() => visualBriefs.id, { onDelete: "cascade" }),
  round: integer().notNull(),
  source: text().notNull(),
  status: text().notNull().default("proposed"),
  storageKey: text("storage_key"),
  externalUrl: text("external_url"),
  mimeType: text("mime_type"),
  width: integer(),
  height: integer(),
  prompt: text(),
  providerAssetId: text("provider_asset_id"),
  attributionName: text("attribution_name"),
  attributionUrl: text("attribution_url"),
  renderParams: jsonb("render_params"),
  rejectReason: text("reject_reason"),
  contentAssetId: integer("content_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("visual_brief_options_brief_idx").on(t.briefId, t.round),
  check("visual_brief_options_source_check", sql`${t.source} IN ('stock','ai_image','brand_card','stock_video','ai_video','own','flyer_layout')`),
  check("visual_brief_options_status_check", sql`${t.status} IN ('proposed','approved','rejected')`),
]);

// ── Products & Services — what the business sells (Business Information ▸ Products & Services) ──
// Read by every assistant: chat, social drafting, articles, emails, outreach and the quality review,
// all through src/utils/org-products.ts (one loader, one renderer). Only `active` rows reach a
// prompt. Requires db/z-org-products.sql.
export const orgProducts = pgTable("org_products", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  kind: text().notNull().default("product"),
  name: text().notNull(),
  description: text(),
  benefits: text(),
  price: text(),
  audience: text(),
  url: text(),
  // Structured price (db/z-product-pricing.sql). `price` above is the DISPLAYED wording, written by
  // the server from these (product-price.ts). Only 'fixed' can be bought online.
  priceType: text("price_type"),          // 'fixed' | 'from' | 'on_request' | 'text' | null
  priceAmount: integer("price_amount"),   // pence
  priceCurrency: text("price_currency").notNull().default("GBP"),  // db/z-product-price-currency.sql: GBP | USD | EUR | AUD | CAD
  priceUnit: text("price_unit"),
  durationMinutes: integer("duration_minutes"),
  // Deposit when booked from the website (db/z-booking-deposits.sql): 'fixed' pence | 'percent' of a fixed price.
  // Dietary markers + the owner's allergen words, for menus (db/z-product-dietary.sql; product-dietary.ts).
  dietary: jsonb(),
  allergens: text(),
  depositType: text("deposit_type"),
  depositAmount: integer("deposit_amount"),
  // Where a booked service happens (db/z-booking-meeting-links.sql): 'in_person' | 'phone' | 'video'; NULL = in person.
  meetingLocation: text("meeting_location"),
  imageAssetId: integer("image_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
  status: text().notNull().default("active"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("org_products_org_status_idx").on(t.organisationId, t.status, t.sortOrder),
  check("org_products_kind_check", sql`${t.kind} IN ('product','service')`),
  check("org_products_status_check", sql`${t.status} IN ('active','archived')`),
]);

// Product options (online shop Phase 1, db/z-shop-options.sql). Mirrored here ONLY for the workspace data
// export; the app reads and writes it with raw SQL in src/utils/shop-options.ts (missing table = no options).
export const productOptions = pgTable("product_options", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  productId: integer("product_id").notNull().references(() => orgProducts.id, { onDelete: "cascade" }),
  groupName: text("group_name").notNull().default("Option"),
  label: text().notNull(),
  priceAmount: integer("price_amount"),
  stock: integer(),
  sortOrder: integer("sort_order").notNull().default(0),
  status: text().notNull().default("active"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ── Business Information ▸ Reviews (db/z-reviews.sql) ─────────────────────────────────────────────
// The customer's words, word for word. `hidden` reviews are not quoted but still count in the average.
export const orgReviews = pgTable("org_reviews", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  authorName: text("author_name").notNull(),
  authorDetail: text("author_detail"),
  rating: smallint(),
  body: text().notNull(),
  source: text().notNull().default("direct"),
  sourceUrl: text("source_url"),
  reviewedOn: date("reviewed_on"),
  status: text().notNull().default("published"),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("org_reviews_org_idx").on(t.organisationId, t.status, t.reviewedOn),
  check("org_reviews_rating_check", sql`${t.rating} BETWEEN 1 AND 5`),
  check("org_reviews_status_check", sql`${t.status} IN ('published','hidden','pending','declined')`),
]);

// ── Website visitor counts (db/z-site-visits.sql; src/utils/site-visits.ts) ──────────────────────
// Daily totals only; no IPs, user agents or cookies. site_visit_seen holds a one-way daily hash per
// visitor so each counts once a day, and is deleted after two days.
export const siteVisitDays = pgTable("site_visit_days", {
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  day: date().notNull(),
  views: integer().notNull().default(0),
  visitors: integer().notNull().default(0),
}, (t) => [primaryKey({ columns: [t.siteId, t.day] })]);
export const siteVisitPages = pgTable("site_visit_pages", {
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  day: date().notNull(),
  path: text().notNull(),
  views: integer().notNull().default(0),
}, (t) => [primaryKey({ columns: [t.siteId, t.day, t.path] })]);
export const siteVisitRefs = pgTable("site_visit_refs", {
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  day: date().notNull(),
  refHost: text("ref_host").notNull(),
  visits: integer().notNull().default(0),
}, (t) => [primaryKey({ columns: [t.siteId, t.day, t.refHost] })]);
export const siteVisitSeen = pgTable("site_visit_seen", {
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  day: date().notNull(),
  visitor: text().notNull(),
}, (t) => [primaryKey({ columns: [t.siteId, t.day, t.visitor] })]);

// ── Listings (db/z-site-listings.sql; src/utils/site-listings.ts) ───────────────────────────────
// A workspace's own lists shown on its website: events (dated) and entries (places, people, jobs…).
// Dates/times kept as typed (no timezone maths). 'pending' = sent in by a visitor, never shown until approved.
export const siteListings = pgTable("site_listings", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  kind: text().notNull().default("event"),
  title: text().notNull(),
  slug: text().notNull(),
  category: text(),
  summary: text(),
  body: text(),
  startsOn: date("starts_on"),
  startTime: text("start_time"),
  endsOn: date("ends_on"),
  endTime: text("end_time"),
  location: text(),
  imageAssetId: integer("image_asset_id"),
  imageAlt: text("image_alt"),
  linkUrl: text("link_url"),
  linkLabel: text("link_label"),
  status: text().notNull().default("published"),
  source: text().notNull().default("owner"),
  submitterName: text("submitter_name"),
  submitterEmail: text("submitter_email"),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("site_listings_org_slug_idx").on(t.organisationId, t.slug),
  index("site_listings_org_idx").on(t.organisationId, t.status, t.startsOn),
  check("site_listings_kind_check", sql`${t.kind} IN ('event','entry')`),
  check("site_listings_status_check", sql`${t.status} IN ('published','hidden','pending','declined')`),
  check("site_listings_source_check", sql`${t.source} IN ('owner','public')`),
]);

// ── What the business offers (db/z-org-offer-profile.sql; src/utils/offer-profile.ts) ──────────────
// Decides which product fields and booking sections Business Information shows. No row = not
// answered (guessed from the business's data); an empty array = answered "neither".
export const orgOfferProfile = pgTable("org_offer_profile", {
  organisationId: integer("organisation_id").primaryKey().references(() => organisations.id, { onDelete: "cascade" }),
  offers: text().array().notNull().default(sql`'{}'::text[]`),
  updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// "Do you offer a free trial or an introductory offer?" (db/z-org-intro-offer.sql, src/utils/intro-offer.ts)
export const orgIntroOffer = pgTable("org_intro_offer", {
  organisationId: integer("organisation_id").primaryKey().references(() => organisations.id, { onDelete: "cascade" }),
  offer: jsonb().notNull(),
  updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ── Asking customers for reviews (db/z-review-requests.sql) ──────────────────────────────────────
export const reviewSettings = pgTable("review_settings", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  askAfterBookings: boolean("ask_after_bookings").notNull().default(false),
  askAfterOrders: boolean("ask_after_orders").notNull().default(false),
  bookingDelayHours: integer("booking_delay_hours").notNull().default(24),
  orderDelayDays: integer("order_delay_days").notNull().default(7),
  googleReviewUrl: text("google_review_url"),
  enabledAt: timestamp("enabled_at"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("review_settings_org_uq").on(t.organisationId)]);

export const reviewRequests = pgTable("review_requests", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  siteId: integer("site_id").references(() => sites.id, { onDelete: "set null" }),
  bookingId: integer("booking_id").references(() => bookings.id, { onDelete: "set null" }),
  orderId: integer("order_id").references(() => siteOrders.id, { onDelete: "set null" }),
  customerName: text("customer_name"),
  customerEmail: text("customer_email").notNull(),
  about: text(),
  sentAt: timestamp("sent_at"),
  skippedReason: text("skipped_reason"),
  respondedAt: timestamp("responded_at"),
  reviewId: integer("review_id").references(() => orgReviews.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const reviewOptOuts = pgTable("review_opt_outs", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  emailKey: text("email_key").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("review_opt_outs_org_email_uq").on(t.organisationId, t.emailKey)]);

// ── The Team feed (db/z-team-feed.sql) ───────────────────────────────────────────────────────────
// Assistants and the person tell each other things and ask questions. Assistant messages are
// generated from real state changes (src/utils/team-messages.ts is the ONLY writer); a person's
// message is theirs, word for word.
export const teamMessages = pgTable("team_messages", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  campaignId: integer("campaign_id").references(() => campaigns.id, { onDelete: "cascade" }),
  campaignOrderId: integer("campaign_order_id").references(() => campaignOrders.id, { onDelete: "set null" }),
  fromAssistantId: integer("from_assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),
  fromUserId: integer("from_user_id").references(() => users.id, { onDelete: "set null" }),
  toAssistantId: integer("to_assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),
  toUser: boolean("to_user").notNull().default(false),
  kind: text().notNull(),
  body: text().notNull(),
  link: jsonb(),
  question: jsonb(),
  answer: text(),
  answeredAt: timestamp("answered_at"),
  answeredBy: integer("answered_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const teamReads = pgTable("team_reads", {
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  lastReadId: integer("last_read_id").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.organisationId, t.userId] })]);

// ── Mystery Shopper — audits, runs and fixes (docs/mystery-shopper-plan.md §5) ─────────────────
// One audit per hired Mystery Shopper; one run per check (an 'unchanged' run is still a row — the
// proof it looked); fixes verified by a later run that no longer finds the old text. Pipeline in
// src/utils/site-audit.ts. Requires db/z-mystery-shopper.sql.
export const siteAudits = pgTable("site_audits", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  url: text().notNull(),
  icp: text(),
  conversionGoal: text("conversion_goal"),
  competitorUrls: jsonb("competitor_urls").notNull().default([]),
  checkWeekday: smallint("check_weekday").notNull().default(1),
  baselineScore: integer("baseline_score"),
  currentScore: integer("current_score"),
  targetScore: integer("target_score").notNull().default(85),
  status: text().notNull().default("active"),
  lastHashes: jsonb("last_hashes").notNull().default({}),
  lastRunId: integer("last_run_id"),
  // FR#76 (db/z-mystery-shopper-extra-pages.sql): the other pages it scores, their last hashes, and the
  // average of every listed page's latest score. current_score stays the main page's own.
  extraPages: jsonb("extra_pages").notNull().default([]),
  pageHashes: jsonb("page_hashes").notNull().default({}),
  overallScore: integer("overall_score"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("site_audits_assistant_uq").on(t.aiAssistantId),
  index("site_audits_org_idx").on(t.organisationId),
  index("site_audits_dispatch_idx").on(t.status, t.checkWeekday),
  check("site_audits_check_weekday_check", sql`${t.checkWeekday} BETWEEN 0 AND 6`),
  check("site_audits_target_score_check", sql`${t.targetScore} BETWEEN 1 AND 100`),
  check("site_audits_status_check", sql`${t.status} IN ('active','paused','goal_met')`),
]);

export const siteAuditRuns = pgTable("site_audit_runs", {
  id: serial().primaryKey(),
  auditId: integer("audit_id").references(() => siteAudits.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
  requestedBy: integer("requested_by").references(() => users.id, { onDelete: "set null" }),
  kind: text().notNull(),
  status: text().notNull().default("queued"),
  overallScore: integer("overall_score"),
  scores: jsonb(),
  pages: jsonb(),
  changes: jsonb(),
  report: jsonb(),
  groundingDropped: integer("grounding_dropped").notNull().default(0),
  error: text(),
  charged: boolean().notNull().default(false),
  emailHash: text("email_hash"),
  urlHash: text("url_hash"),
  // FR#76: the page this check read. NULL on older checks = the audit's page at the time.
  pageUrl: text("page_url"),
  // FR#76: true = this page only ("Check if this is done"); false = the week goes on to the next page.
  singlePage: boolean("single_page").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  startedAt: timestamp("started_at"),
  finishedAt: timestamp("finished_at"),
}, (t) => [
  index("site_audit_runs_audit_idx").on(t.auditId, t.createdAt.desc()),
  index("site_audit_runs_taster_url_idx").on(t.urlHash, t.createdAt.desc()).where(sql`kind = 'public_taster'`),
  uniqueIndex("site_audit_runs_one_in_flight_uq").on(t.auditId).where(sql`status IN ('queued', 'running') AND audit_id IS NOT NULL`),
  check("site_audit_runs_kind_check", sql`${t.kind} IN ('baseline','weekly','manual','public_taster')`),
  check("site_audit_runs_status_check", sql`${t.status} IN ('queued','running','done','unchanged','unreadable','failed')`),
  check("site_audit_runs_owner_check", sql`${t.kind} = 'public_taster' OR (${t.auditId} IS NOT NULL AND ${t.organisationId} IS NOT NULL)`),
]);

export const siteAuditFixes = pgTable("site_audit_fixes", {
  id: serial().primaryKey(),
  auditId: integer("audit_id").notNull().references(() => siteAudits.id, { onDelete: "cascade" }),
  runId: integer("run_id").notNull().references(() => siteAuditRuns.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  lens: text().notNull(),
  location: text(),
  problem: text().notNull(),
  beforeText: text("before_text").notNull(),
  afterText: text("after_text").notNull(),
  whyItMatters: text("why_it_matters"),
  impact: text().notNull().default("medium"),
  status: text().notNull().default("open"),
  verifiedRunId: integer("verified_run_id").references(() => siteAuditRuns.id, { onDelete: "set null" }),
  // Which page the fix was suggested for — verification only compares a fix with ITS page
  // (db/z-mystery-shopper-weekly.sql).
  pageUrl: text("page_url"),
  // The score check this fix puts right (a code check or rubric question id), kept only when the page failed it
  // — so a missed check shows its own fix (db/z-mystery-shopper-fix-check-link.sql). NULL = not linked.
  checkId: text("check_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("site_audit_fixes_audit_status_idx").on(t.auditId, t.status),
  check("site_audit_fixes_lens_check", sql`${t.lens} IN ('clarity','compete','ai')`),
  check("site_audit_fixes_impact_check", sql`${t.impact} IN ('high','medium','low')`),
  check("site_audit_fixes_status_check", sql`${t.status} IN ('open','accepted','done','dismissed')`),
]);

// What the user did with the Mystery Shopper's ideas for their other assistants: a "Brief <name>"
// click marks the suggestion actioned and moves it to the Website tab's History.
// Requires db/z-mystery-shopper-briefs.sql.
export const siteAuditBriefs = pgTable("site_audit_briefs", {
  id: serial().primaryKey(),
  auditId: integer("audit_id").notNull().references(() => siteAudits.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  source: text().notNull(),
  runId: integer("run_id").references(() => siteAuditRuns.id, { onDelete: "cascade" }),
  handoffIndex: smallint("handoff_index"),
  fixId: integer("fix_id").references(() => siteAuditFixes.id, { onDelete: "cascade" }),
  targetRole: text("target_role").notNull(),
  targetAssistantId: integer("target_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  targetName: text("target_name"),
  title: text(),
  brief: text().notNull(),
  briefedBy: integer("briefed_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("site_audit_briefs_audit_idx").on(t.auditId, t.createdAt.desc()),
  uniqueIndex("site_audit_briefs_idea_uq").on(t.runId, t.handoffIndex).where(sql`source = 'idea'`),
  uniqueIndex("site_audit_briefs_fix_uq").on(t.fixId).where(sql`source = 'stalled_fix'`),
  check("site_audit_briefs_source_check", sql`${t.source} IN ('idea','stalled_fix','chat')`),
]);

// "I'll work on this" on "Why your score isn't higher" (db/z-mystery-shopper-check-work.sql).
export const siteAuditCheckWork = pgTable("site_audit_check_work", {
  id: serial().primaryKey(),
  auditId: integer("audit_id").notNull().references(() => siteAudits.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  pageUrl: text("page_url").notNull(),
  checkId: text("check_id").notNull(),
  lens: text().notNull(),
  weight: smallint().notNull(),
  label: text().notNull(),
  status: text().notNull(),
  verifiedRunId: integer("verified_run_id").references(() => siteAuditRuns.id, { onDelete: "set null" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("site_audit_check_work_uq").on(t.auditId, t.pageUrl, t.checkId),
  check("site_audit_check_work_status_check", sql`${t.status} IN ('accepted','done')`),
]);

// "Check if this is done" and the loop through the Website Assistant (same SQL file).
export const siteAuditItemChecks = pgTable("site_audit_item_checks", {
  id: serial().primaryKey(),
  auditId: integer("audit_id").notNull().references(() => siteAudits.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  itemKind: text("item_kind").notNull(),
  itemId: integer("item_id").notNull(),
  runId: integer("run_id").references(() => siteAuditRuns.id, { onDelete: "set null" }),
  websiteAskedAt: timestamp("website_asked_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("site_audit_item_checks_uq").on(t.auditId, t.itemKind, t.itemId),
  check("site_audit_item_checks_kind_check", sql`${t.itemKind} IN ('fix','check')`),
]);

// ── Website Assistant — one site per hired assistant (docs/website-assistant-plan.md §6) ─────────
// `draft` has always passed normaliseSiteDefinition (src/utils/site-definition.ts). The live site is
// served from site_versions (published_version), never from the draft. Requires
// db/z-website-assistant.sql + db/z-website-hosting.sql.
export const sites = pgTable("sites", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  status: text().notNull().default("draft"),
  draft: jsonb().notNull(),
  slug: text(),
  credit: boolean().notNull().default(true),
  draftingAt: timestamp("drafting_at"),
  draftNote: text("draft_note"),
  publishedVersion: integer("published_version"),
  publishedAt: timestamp("published_at"),
  suspendedAt: timestamp("suspended_at"),
  suspendedReason: text("suspended_reason"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sites_assistant_uq").on(t.aiAssistantId),
  uniqueIndex("sites_slug_uq").on(t.slug).where(sql`slug IS NOT NULL`),
  index("sites_org_idx").on(t.organisationId),
  check("sites_status_check", sql`${t.status} IN ('draft','published','suspended')`),
]);

// A business's own domain for its site (db/z-site-domains.sql, src/utils/site-domains.ts).
export const siteDomains = pgTable("site_domains", {
  id: serial().primaryKey(),
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  domain: text().notNull(),
  altDomain: text("alt_domain"),
  altLive: boolean("alt_live").notNull().default(false),
  status: text().notNull().default("pending_dns"),
  statusDetail: text("status_detail"),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  provisionRequestedAt: timestamp("provision_requested_at", { withTimezone: true }),
  liveAt: timestamp("live_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("site_domains_domain_uq").on(t.domain).where(sql`status <> 'removed'`),
  uniqueIndex("site_domains_alt_uq").on(t.altDomain).where(sql`status <> 'removed' AND alt_domain IS NOT NULL`),
  uniqueIndex("site_domains_site_uq").on(t.siteId).where(sql`status <> 'removed'`),
  index("site_domains_org_idx").on(t.organisationId),
  check("site_domains_status_check", sql`${t.status} IN ('pending_dns','securing','live','removed')`),
]);

// Every publish, frozen (db/z-website-hosting.sql). The newest 20 per site are kept.
export const siteVersions = pgTable("site_versions", {
  id: serial().primaryKey(),
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  version: integer().notNull(),
  definition: jsonb().notNull(),
  publishedBy: integer("published_by").references(() => users.id, { onDelete: "set null" }),
  publishedAt: timestamp("published_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("site_versions_site_version_uq").on(t.siteId, t.version),
]);

// "Import my current site" (db/z-site-import.sql, src/utils/site-import.ts): one per site. While
// status is 'reading' the worker is reading their old site; 'ready' holds the imported DRAFT the owner
// reviews — it replaces sites.draft only when they press "Use this as my draft"; 'failed' says why
// (e.g. we could only read a little of a JavaScript-only site). Never published from here.
export const siteImports = pgTable("site_imports", {
  id: serial().primaryKey(),
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sourceUrl: text("source_url").notNull(),
  pictures: text().notNull().default("skip"),
  status: text().notNull().default("reading"),
  definition: jsonb(),
  report: jsonb(),
  message: text(),
  requestedBy: integer("requested_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("site_imports_site_uq").on(t.siteId),
  index("site_imports_org_idx").on(t.organisationId),
  check("site_imports_status_check", sql`${t.status} IN ('reading','ready','failed')`),
  check("site_imports_pictures_check", sql`${t.pictures} IN ('copy','skip')`),
]);

// A message from a site's contact section (db/z-website-forms.sql). Not a sign-up: nothing here
// touches the Audience.
export const siteEnquiries = pgTable("site_enquiries", {
  id: serial().primaryKey(),
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name: text().notNull(),
  email: text().notNull(),
  phone: text(),
  message: text().notNull(),
  pagePath: text("page_path"),
  status: text().notNull().default("new"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("site_enquiries_site_idx").on(t.siteId, t.createdAt),
  index("site_enquiries_org_idx").on(t.organisationId),
  check("site_enquiries_status_check", sql`${t.status} IN ('new','done')`),
]);

// ── Bookings (db/z-bookings.sql, docs/booking-plan.md) ────────────────────────────────────────
// Opening hours + booking rules, one row per workspace (Business Information ▸ Opening hours & bookings).
export const bookingSettings = pgTable("booking_settings", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  timezone: text().notNull().default("Europe/London"),
  weeklyHours: jsonb("weekly_hours").notNull().default({}),
  closures: jsonb().notNull().default([]),
  mode: text().notNull().default("request"),
  minNoticeMinutes: integer("min_notice_minutes").notNull().default(120),
  maxAdvanceDays: integer("max_advance_days").notNull().default(60),
  slotIntervalMinutes: integer("slot_interval_minutes").notNull().default(30),
  bufferMinutes: integer("buffer_minutes").notNull().default(0),
  tableMinutes: integer("table_minutes").notNull().default(90),
  maxPartySize: integer("max_party_size").notNull().default(8),
  cancellationPolicy: text("cancellation_policy"),
  // Where customers find the business (db/z-business-location.sql) — published on the website.
  visitAddress: text("visit_address"),
  whatsapp: text(),
  // Phase 3 (db/z-calendar-sync.sql): the private subscribe link's secret, and the business calendar's busy-time status.
  calendarFeedToken: text("calendar_feed_token"),
  /** Where the business's busy times come from: 'ical' | 'microsoft' (db/z-calendar-microsoft.sql). */
  busySource: text("busy_source"),
  busyCalendarHost: text("busy_calendar_host"),
  busySyncedAt: timestamp("busy_synced_at"),
  busySyncError: text("busy_sync_error"),
  busyCount: integer("busy_count"),
  // The business's reusable video link for video services (db/z-booking-meeting-links.sql).
  meetingUrl: text("meeting_url"),
  // How video links are made: 'link' (NULL) | 'teams' | 'meet', and why the last one failed (db/z-booking-meeting-providers.sql).
  meetingProvider: text("meeting_provider"),
  meetingProviderError: text("meeting_provider_error"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("booking_settings_org_uq").on(t.organisationId),
  check("booking_settings_mode_check", sql`${t.mode} IN ('instant','request')`),
]);

// Who or what is booked: staff, a table / seating area (capacity = seats), a room.
export const bookableResources = pgTable("bookable_resources", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name: text().notNull(),
  kind: text().notNull().default("staff"),
  capacity: integer().notNull().default(1),
  weeklyHours: jsonb("weekly_hours"),
  serviceIds: jsonb("service_ids"),
  // Phase 3: this person's own calendar (the address is in the vault), and its status.
  busyCalendarHost: text("busy_calendar_host"),
  busySyncedAt: timestamp("busy_synced_at"),
  busySyncError: text("busy_sync_error"),
  busyCount: integer("busy_count"),
  // This person's own video link — wins over the business's (db/z-booking-meeting-links.sql).
  meetingUrl: text("meeting_url"),
  status: text().notNull().default("active"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("bookable_resources_org_idx").on(t.organisationId, t.status, t.sortOrder),
  check("bookable_resources_kind_check", sql`${t.kind} IN ('staff','table','room','other')`),
  check("bookable_resources_status_check", sql`${t.status} IN ('active','archived')`),
]);

export const bookings = pgTable("bookings", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  siteId: integer("site_id").references(() => sites.id, { onDelete: "set null" }),
  serviceId: integer("service_id").references(() => orgProducts.id, { onDelete: "set null" }),
  resourceId: integer("resource_id").references(() => bookableResources.id, { onDelete: "set null" }),
  kind: text().notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  partySize: integer("party_size").notNull().default(1),
  customerName: text("customer_name").notNull(),
  customerEmail: text("customer_email").notNull(),
  customerPhone: text("customer_phone"),
  notes: text(),
  serviceName: text("service_name"),
  resourceName: text("resource_name"),
  status: text().notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  decidedAt: timestamp("decided_at"),
  // Phase 2 (db/z-bookings-changes.sql): who cancelled, the booking a move replaced, the reminder.
  cancelledBy: text("cancelled_by"),
  movedFromId: integer("moved_from_id"),
  reminderSentAt: timestamp("reminder_sent_at"),
  // Phase 5 (db/z-classes.sql): the class session a 'class' booking is for; party_size = places.
  sessionId: integer("session_id").references((): any => classSessions.id, { onDelete: "set null" }),
  // Phase 4 (db/z-booking-deposits.sql): a deposit paid on the business's own Stripe account.
  depositPence: integer("deposit_pence"),
  paymentStatus: text("payment_status"),
  checkoutSessionId: text("checkout_session_id"),
  paymentIntentId: text("payment_intent_id"),
  holdExpiresAt: timestamp("hold_expires_at", { withTimezone: true }),
  // Where it happens and the video link, copied when made (db/z-booking-meeting-links.sql; booking-meeting.ts).
  meetingLocation: text("meeting_location"),
  meetingUrl: text("meeting_url"),
  // 'link' (NULL, the pasted link) | 'teams' | 'meet' — made for this booking (db/z-booking-meeting-providers.sql).
  meetingSource: text("meeting_source"),
  // Stays — holiday lets and B&B rooms (db/z-stays.sql, docs/holiday-lets-plan.md). party_size = guests.
  stayTypeId: integer("stay_type_id").references((): any => stayTypes.id, { onDelete: "set null" }),
  checkIn: date("check_in"),
  checkOut: date("check_out"),
  rooms: integer(),
  quote: jsonb(),
  currency: text(),
  balancePence: integer("balance_pence"),
  balanceStatus: text("balance_status"),
  balanceDueOn: date("balance_due_on"),
  balanceCollection: text("balance_collection"),
  stripeCustomerId: text("stripe_customer_id"),
  paymentMethodId: text("payment_method_id"),
  damageDepositPence: integer("damage_deposit_pence"),
  damageDepositStatus: text("damage_deposit_status"),
  damageDepositKeptPence: integer("damage_deposit_kept_pence"),
  damageDepositKeptReason: text("damage_deposit_kept_reason"),
  damageDepositReturnOn: date("damage_deposit_return_on"),
  // Collecting the balance and returning the damage deposit (stay-jobs.ts).
  balancePaymentIntentId: text("balance_payment_intent_id"),
  balanceCheckoutSessionId: text("balance_checkout_session_id"),
  balanceRequestedAt: timestamp("balance_requested_at", { withTimezone: true }),
  balanceRemindedAt: timestamp("balance_reminded_at", { withTimezone: true }),
  balanceOwnerToldAt: timestamp("balance_owner_told_at", { withTimezone: true }),
  damagePaymentIntentId: text("damage_payment_intent_id"),
  damageRemindedAt: timestamp("damage_reminded_at", { withTimezone: true }),
  damageDecidedAt: timestamp("damage_decided_at", { withTimezone: true }),
}, (t) => [
  index("bookings_org_time_idx").on(t.organisationId, t.startsAt),
  check("bookings_kind_check", sql`${t.kind} IN ('appointment','consultation','table','class','stay')`),
  check("bookings_status_check", sql`${t.status} IN ('pending','confirmed','declined','cancelled','awaiting_payment')`),
]);

// Busy times read from the owner's (or a person's) own calendar (db/z-calendar-sync.sql). Start and end only.
export const calendarBusy = pgTable("calendar_busy", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  resourceId: integer("resource_id").references(() => bookableResources.id, { onDelete: "cascade" }),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
}, (t) => [index("calendar_busy_org_time_idx").on(t.organisationId, t.startsAt)]);

// Which event in the owner's own calendar is which booking or class date (db/z-calendar-microsoft.sql).
export const calendarEvents = pgTable("calendar_events", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  provider: text().notNull().default("microsoft"),
  itemKey: text("item_key").notNull(),
  externalId: text("external_id").notNull(),
  contentHash: text("content_hash").notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("calendar_events_org_item_uq").on(t.organisationId, t.provider, t.itemKey)]);

// Classes and events (db/z-classes.sql): dated sessions with places, and their waitlist.
export const classSessions = pgTable("class_sessions", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  serviceId: integer("service_id").references(() => orgProducts.id, { onDelete: "set null" }),
  title: text().notNull(),
  resourceId: integer("resource_id").references(() => bookableResources.id, { onDelete: "set null" }),
  resourceName: text("resource_name"),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  capacity: integer().notNull(),
  status: text().notNull().default("scheduled"),
  seriesKey: text("series_key"),
  notes: text(),
  // An online class or event: its video link, copied onto each place booked (db/z-booking-meeting-providers.sql).
  meetingUrl: text("meeting_url"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("class_sessions_org_time_idx").on(t.organisationId, t.startsAt),
  check("class_sessions_status_check", sql`${t.status} IN ('scheduled','cancelled')`),
]);

export const classWaitlist = pgTable("class_waitlist", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sessionId: integer("session_id").notNull().references(() => classSessions.id, { onDelete: "cascade" }),
  name: text().notNull(),
  email: text().notNull(),
  places: integer().notNull().default(1),
  offeredAt: timestamp("offered_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Stays — holiday lets and B&B rooms (db/z-stays.sql, docs/holiday-lets-plan.md). Kept apart from
// bookable_resources: appointment readers treat every non-table resource as staff.
export const stayTypes = pgTable("stay_types", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  stayType: text("stay_type").notNull().default("whole"),
  name: text().notNull(),
  slug: text().notNull(),
  summary: text(),
  description: text(),
  maxGuests: integer("max_guests").notNull().default(2),
  bedrooms: integer(),
  bathrooms: integer(),
  beds: text(),
  amenities: jsonb().notNull().default([]),
  houseRules: text("house_rules"),
  address: text(),
  licenceNumber: text("licence_number"),
  images: jsonb().notNull().default([]),
  checkInTime: text("check_in_time").notNull().default("16:00"),
  checkOutTime: text("check_out_time").notNull().default("10:00"),
  mode: text().notNull().default("request"),
  /** Door code, Wi-Fi, directions — NEVER on the site; emailed arrival_details_days before check-in. */
  arrivalDetails: text("arrival_details"),
  arrivalDetailsDays: integer("arrival_details_days").notNull().default(3),
  breakfast: text().notNull().default("none"),
  singleDiscount: integer("single_discount"),
  currency: text().notNull().default("GBP"),
  depositPercent: integer("deposit_percent").notNull().default(0),
  balanceDays: integer("balance_days").notNull().default(28),
  balanceCollection: text("balance_collection").notNull().default("link"),
  damageDeposit: integer("damage_deposit"),
  damageDepositReturnDays: integer("damage_deposit_return_days").notNull().default(7),
  cancellation: jsonb().notNull().default([]),
  minNoticeDays: integer("min_notice_days").notNull().default(1),
  maxAdvanceDays: integer("max_advance_days").notNull().default(540),
  gapNights: integer("gap_nights").notNull().default(0),
  status: text().notNull().default("active"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("stay_types_org_slug_uq").on(t.organisationId, t.slug),
  index("stay_types_org_idx").on(t.organisationId, t.status, t.sortOrder),
]);

export const stayRates = pgTable("stay_rates", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  stayTypeId: integer("stay_type_id").notNull().references(() => stayTypes.id, { onDelete: "cascade" }),
  name: text().notNull().default("Standard"),
  startsOn: date("starts_on"),
  endsOn: date("ends_on"),
  nightly: integer().notNull(),
  weekendNightly: integer("weekend_nightly"),
  weeklyNightly: integer("weekly_nightly"),
  minNights: integer("min_nights").notNull().default(1),
  changeoverDays: jsonb("changeover_days"),
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [index("stay_rates_type_idx").on(t.stayTypeId)]);

export const stayFees = pgTable("stay_fees", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  stayTypeId: integer("stay_type_id").notNull().references(() => stayTypes.id, { onDelete: "cascade" }),
  kind: text().notNull(),
  label: text().notNull(),
  amount: integer().notNull(),
  per: text().notNull().default("stay"),
  afterGuests: integer("after_guests"),
  optional: boolean().notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [index("stay_fees_type_idx").on(t.stayTypeId)]);

export const stayUnits = pgTable("stay_units", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  stayTypeId: integer("stay_type_id").notNull().references(() => stayTypes.id, { onDelete: "cascade" }),
  name: text().notNull(),
  status: text().notNull().default("active"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("stay_units_type_idx").on(t.stayTypeId, t.status, t.sortOrder)]);

export const stayBlocks = pgTable("stay_blocks", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  unitId: integer("unit_id").notNull().references(() => stayUnits.id, { onDelete: "cascade" }),
  startsOn: date("starts_on").notNull(),
  endsOn: date("ends_on").notNull(),
  note: text(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("stay_blocks_unit_idx").on(t.unitId, t.startsOn)]);

// Which unit (house or room) a stay booking holds, for the whole stay. check_out exclusive.
export const bookingUnits = pgTable("booking_units", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  bookingId: integer("booking_id").notNull().references(() => bookings.id, { onDelete: "cascade" }),
  unitId: integer("unit_id").notNull().references(() => stayUnits.id, { onDelete: "cascade" }),
  checkIn: date("check_in").notNull(),
  checkOut: date("check_out").notNull(),
}, (t) => [
  index("booking_units_unit_idx").on(t.unitId, t.checkIn),
  index("booking_units_booking_idx").on(t.bookingId),
]);

// A workspace's Stripe STANDARD account for selling on its site (db/z-website-shop.sql). We take no
// fee (decision D5); the business is the merchant of record.
export const stripeConnectAccounts = pgTable("stripe_connect_accounts", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  stripeAccountId: text("stripe_account_id").notNull(),
  livemode: boolean().notNull().default(true),
  chargesEnabled: boolean("charges_enabled").notNull().default(false),
  detailsSubmitted: boolean("details_submitted").notNull().default(false),
  payoutsEnabled: boolean("payouts_enabled").notNull().default(false),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("stripe_connect_accounts_org_uq").on(t.organisationId),
  uniqueIndex("stripe_connect_accounts_acct_uq").on(t.stripeAccountId),
]);

// A paid Checkout Session from a site's products section (db/z-website-shop.sql), recorded by the
// Connect webhook. checkout_session_id is unique so a webhook retry records nothing twice.
export const siteOrders = pgTable("site_orders", {
  id: serial().primaryKey(),
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  stripeAccountId: text("stripe_account_id").notNull(),
  checkoutSessionId: text("checkout_session_id").notNull(),
  itemName: text("item_name").notNull(),
  quantity: integer().notNull().default(1),
  amountTotal: integer("amount_total").notNull(),
  currency: text().notNull(),
  customerName: text("customer_name"),
  customerEmail: text("customer_email"),
  shippingAddress: jsonb("shipping_address"),
  pagePath: text("page_path"),
  status: text().notNull().default("paid"),
  // db/z-shop-settings.sql: a Stripe refund (charge.refunded) is matched back by payment intent.
  paymentIntentId: text("payment_intent_id"),
  refundedAmount: integer("refunded_amount").notNull().default(0),
  buyerEmailedAt: timestamp("buyer_emailed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("site_orders_session_uq").on(t.checkoutSessionId),
  index("site_orders_site_idx").on(t.siteId, t.createdAt),
  index("site_orders_org_idx").on(t.organisationId),
  index("site_orders_pi_idx").on(t.paymentIntentId),
  // 'posted': db/z-shop-orders.sql (its columns stay raw SQL in shop-orders.ts).
  check("site_orders_status_check", sql`${t.status} IN ('paid','posted','done','refunded')`),
]);

// Shop baskets (online shop Phase 1, db/z-shop-basket.sql): mirrored for the data inventories only; the app reads
// and writes them with raw SQL in src/utils/shop-basket.ts. Not exported: a basket is an anonymous buyer's.
export const siteBaskets = pgTable("site_baskets", {
  id: text().primaryKey(),
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  items: jsonb().notNull().default([]),
  checkoutLines: jsonb("checkout_lines"),
  checkoutSessionId: text("checkout_session_id"),
  // The abandoned-checkout reminder (db/z-shop-checkout-reminder.sql, src/utils/shop-checkout-reminder.ts).
  reminderEmail: text("reminder_email"),
  checkoutExpiresAt: timestamp("checkout_expires_at"),
  remindedAt: timestamp("reminded_at"),
  reminderResult: text("reminder_result"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  check("site_baskets_reminder_result_check", sql`${t.reminderResult} IS NULL OR ${t.reminderResult} IN ('sent', 'no_route', 'refused', 'failed')`),
  index("site_baskets_org_reminded_idx").on(t.organisationId, t.remindedAt).where(sql`${t.remindedAt} IS NOT NULL`),
]);

// A paid basket order's lines (online shop Phase 1, db/z-shop-basket.sql). Mirrored here ONLY for the workspace
// data export; the app reads and writes it with raw SQL in src/utils/shop-basket.ts (missing table = no lines).
export const siteOrderLines = pgTable("site_order_lines", {
  id: serial().primaryKey(),
  orderId: integer("order_id").notNull().references(() => siteOrders.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  productId: integer("product_id"),
  optionId: integer("option_id"),
  itemName: text("item_name").notNull(),
  unitAmount: integer("unit_amount").notNull(),
  quantity: integer().notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// "Tell me when it's back" (db/z-shop-waitlist.sql, src/utils/shop-waitlist.ts): one row per person waiting for a product.
export const shopWaitlist = pgTable("shop_waitlist", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  siteId: integer("site_id").references(() => sites.id, { onDelete: "set null" }),
  productId: integer("product_id").notNull().references(() => orgProducts.id, { onDelete: "cascade" }),
  email: text().notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  notifiedAt: timestamp("notified_at"),
  skipReason: text("skip_reason"),
}, (t) => [
  check("shop_waitlist_email_check", sql`char_length(${t.email}) BETWEEN 3 AND 254`),
  uniqueIndex("shop_waitlist_waiting_uidx").on(t.productId, sql`lower(${t.email})`).where(sql`${t.notifiedAt} IS NULL`),
  index("shop_waitlist_org_product_idx").on(t.organisationId, t.productId).where(sql`${t.notifiedAt} IS NULL`),
]);

// What UK consumer law needs a buyer to see (db/z-shop-settings.sql, src/utils/shop-settings.ts):
// one row per workspace; the Delivery & returns page and the buyer's email are drawn from it.
export const shopSettings = pgTable("shop_settings", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  traderName: text("trader_name"),
  traderAddress: text("trader_address"),
  contactEmail: text("contact_email"),
  contactPhone: text("contact_phone"),
  vatNumber: text("vat_number"),
  deliveryText: text("delivery_text"),
  returnsDays: integer("returns_days").notNull().default(14),
  returnPostage: text("return_postage").notNull().default("buyer"),
  exceptions: jsonb().notNull().default([]),
  extraTerms: text("extra_terms"),
  updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("shop_settings_org_uq").on(t.organisationId),
  check("shop_settings_returns_days_check", sql`${t.returnsDays} BETWEEN 14 AND 365`),
  check("shop_settings_return_postage_check", sql`${t.returnPostage} IN ('buyer','seller')`),
]);

// "Report this site" — public, from every hosted site's footer (db/z-website-hosting.sql).
export const siteReports = pgTable("site_reports", {
  id: serial().primaryKey(),
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  reason: text().notNull(),
  details: text(),
  reporterEmail: text("reporter_email"),
  status: text().notNull().default("open"),
  reviewedBy: integer("reviewed_by").references(() => users.id, { onDelete: "set null" }),
  reviewedAt: timestamp("reviewed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("site_reports_site_idx").on(t.siteId),
  check("site_reports_reason_check", sql`${t.reason} IN ('scam','impersonation','harmful','copyright','other')`),
  check("site_reports_status_check", sql`${t.status} IN ('open','dismissed','actioned')`),
]);

// ── Affiliate Partner Programme — db/z-affiliate-partners.sql ────────────────
// Plan: docs/affiliate-partner-programme-plan.md. Partners earn CASH; customers who refer a friend
// stay on userReferrals + the token vault. Money is integer pence, rates integer basis points
// (2500 = 25%). Period rules (no overlaps, no programme gaps, started periods frozen) live in
// src/utils/partner-rate-periods.ts.

// Non-rate programme settings — exactly one row (id = 1).
export const partnerProgrammeSettings = pgTable("partner_programme_settings", {
  id: smallint().primaryKey().default(1),
  holdingDays: integer("holding_days").notNull().default(30),
  minPayoutPence: integer("min_payout_pence").notNull().default(5000),
  currency: text().notNull().default("GBP"),
  updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  check("partner_programme_settings_id_check", sql`${t.id} = 1`),
  check("partner_programme_settings_holding_days_check", sql`${t.holdingDays} BETWEEN 0 AND 365`),
  check("partner_programme_settings_min_payout_pence_check", sql`${t.minPayoutPence} >= 0`),
  check("partner_programme_settings_currency_check", sql`${t.currency} IN ('GBP')`),
]);

// One per person. userId is nulled (not cascaded) on user delete — the ledger must survive.
export const partners = pgTable("partners", {
  id: serial().primaryKey(),
  userId: integer("user_id").unique().references(() => users.id, { onDelete: "set null" }),
  status: text().notNull().default("applied"),               // applied | approved | rejected | suspended | ended (z-affiliate-partner-ended.sql)
  application: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  stripeCouponId: text("stripe_coupon_id"),                  // UNUSED — partner codes are BMS codes, see promoCode
  stripePromoCodeId: text("stripe_promo_code_id").unique(),  // UNUSED
  // A memorable partner code (db/z-affiliate-partner-codes.sql), set by an admin. Resolves to this
  // partner like their link does (src/utils/invite-codes.ts). Null = off.
  promoCode: text("promo_code"),
  // Partner Terms acceptance (db/z-affiliate-partner-terms.sql; src/config/partner-terms.ts).
  termsVersion: text("terms_version"),
  termsAcceptedAt: timestamp("terms_accepted_at"),
  payoutMethod: text("payout_method"),                       // wise | paypal | bank | us_bank | eu_bank (db/z-partner-us-bank.sql, z-partner-eu-bank.sql)
  payoutDetailsEnc: text("payout_details_enc"),              // UNUSED (always null) — details live in the vault, see below
  payoutDetailsConfirmedAt: timestamp("payout_details_confirmed_at"),
  // Payout details (db/z-affiliate-partner-payouts.sql): the details are in the VAULT
  // (aura/partner-<id>/payout); only a masked summary is here. A change waits as "pending" until the
  // partner confirms it from their email (src/utils/partner-payouts.ts).
  payoutDisplay: text("payout_display"),
  payoutPendingMethod: text("payout_pending_method"),
  payoutPendingDisplay: text("payout_pending_display"),
  payoutPendingTokenHash: text("payout_pending_token_hash"),
  payoutPendingExpiresAt: timestamp("payout_pending_expires_at"),
  vatRegistered: boolean("vat_registered").notNull().default(false),
  vatNumber: text("vat_number"),
  decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at"),
  decisionNote: text("decision_note"),
  // Applying without an account (db/z-affiliate-partner-applications.sql): who applied, and the
  // hashed one-time link approval emails so they can create their partner account.
  applicantName: text("applicant_name"),
  applicantEmail: text("applicant_email"),
  inviteTokenHash: text("invite_token_hash"),
  inviteExpiresAt: timestamp("invite_expires_at"),
  invitedAt: timestamp("invited_at"),
  // "Your first week" steps no other column records (db/z-partner-onboarding.sql;
  // docs/partner-onboarding-plan.md): { link_copied_at?, first_draft_at?, dismissed_at? } as ISO strings.
  onboarding: jsonb().$type<{ link_copied_at?: string; first_draft_at?: string; dismissed_at?: string; assistant_started_at?: string; weekly_nudge_off_at?: string; nudge_started_at?: string; last_nudge_week?: string }>().notNull().default({}),
  // Their own invite page (db/z-partner-invite-page.sql; src/utils/partner-invite-profile.ts). Live only once
  // an admin approves it: invite_profile = approved (public), invite_profile_pending = submitted / sent back.
  inviteProfile: jsonb("invite_profile").$type<{ headline: string; quote: string; photoKey: string | null; submittedAt: string } | null>(),
  inviteProfilePending: jsonb("invite_profile_pending").$type<{ headline: string; quote: string; photoKey: string | null; submittedAt: string } | null>(),
  inviteProfileNote: text("invite_profile_note"),
  inviteProfileReviewedAt: timestamp("invite_profile_reviewed_at"),
  // Partner Terms 1.3 §7.5 Staying active (db/z-partner-activity.sql; src/utils/partner-activity.ts).
  approvedAt: timestamp("approved_at"),                      // most recent move to approved — the activity clock starts here
  partnerSince: timestamp("partner_since"),                  // start of the CURRENT partnership — tenure, and §7.5(i) re-approval
  endedAt: timestamp("ended_at"),
  endReason: text("end_reason"),                             // inactivity | closure | left | change_declined | breach | other — drives the run-off (Terms 7.4)
  activityPauseDays: integer("activity_pause_days").notNull().default(0),
  activityPauseLastDay: date("activity_pause_last_day"),
  activityPauseAnchor: timestamp("activity_pause_anchor"),    // the clock start the paused days count against
  inactivityNoticeAt: timestamp("inactivity_notice_at"),
  inactivityNoticeEnds: timestamp("inactivity_notice_ends"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("partners_status_idx").on(t.status, t.createdAt),
  uniqueIndex("partners_applicant_email_uq").on(sql`lower(${t.applicantEmail})`).where(sql`applicant_email IS NOT NULL`),
  uniqueIndex("partners_invite_token_uq").on(t.inviteTokenHash).where(sql`invite_token_hash IS NOT NULL`),
  uniqueIndex("partners_promo_code_uq").on(sql`upper(${t.promoCode})`).where(sql`promo_code IS NOT NULL`),
  uniqueIndex("partners_payout_pending_token_uq").on(t.payoutPendingTokenHash).where(sql`payout_pending_token_hash IS NOT NULL`),
  check("partners_status_check", sql`${t.status} IN ('applied','approved','rejected','suspended','ended')`),   // matches db/z-affiliate-partner-ended.sql
  check("partners_payout_method_check", sql`${t.payoutMethod} IN ('wise','paypal','bank','us_bank','eu_bank')`),
]);

// Commission rates over time. partnerId null = programme-wide; endsAt null = open-ended;
// durationMonths null = lifetime.
export const partnerRatePeriods = pgTable("partner_rate_periods", {
  id: serial().primaryKey(),
  partnerId: integer("partner_id").references(() => partners.id, { onDelete: "cascade" }),
  rateBps: integer("rate_bps").notNull(),
  costDeductionBps: integer("cost_deduction_bps").notNull().default(0), // taken off for costs before the rate (2000 = 20%)
  durationMonths: integer("duration_months"),
  startsAt: timestamp("starts_at").notNull(),
  endsAt: timestamp("ends_at"),
  label: text(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("partner_rate_periods_scope_start_uq").on(sql`COALESCE(${t.partnerId}, 0)`, t.startsAt),
  index("partner_rate_periods_partner_idx").on(t.partnerId, t.startsAt),
  check("partner_rate_periods_rate_bps_check", sql`${t.rateBps} BETWEEN 0 AND 10000`),
  check("partner_rate_periods_cost_deduction_bps_check", sql`${t.costDeductionBps} BETWEEN 0 AND 10000`),
  check("partner_rate_periods_duration_months_check", sql`${t.durationMonths} IS NULL OR ${t.durationMonths} BETWEEN 1 AND 120`),
  check("partner_rate_periods_range_check", sql`${t.endsAt} IS NULL OR ${t.endsAt} > ${t.startsAt}`),
]);

// The partner side of a userReferrals row. Terms are LOCKED (copied) at the customer's first
// payment that takes money.
export const partnerReferrals = pgTable("partner_referrals", {
  id: serial().primaryKey(),
  referralId: integer("referral_id").notNull().unique().references(() => userReferrals.id, { onDelete: "cascade" }),
  partnerId: integer("partner_id").notNull().references(() => partners.id, { onDelete: "restrict" }),
  source: text().notNull().default("link"),                  // link | promo_code | manual
  subscribedAt: timestamp("subscribed_at"),
  // The running shortfall: this customer's costs above what they paid, taken off their next months (z-partner-actual-costs.sql).
  costCarryPence: integer("cost_carry_pence").notNull().default(0),
  // 'fixed' | 'actual' — set when terms lock (z-partner-actual-costs.sql): actual costs only for customers whose partner had
  // accepted the Terms version with the rule (ACTUAL_COSTS_TERMS_VERSION) when they first paid.
  costBasis: text("cost_basis").notNull().default("fixed"),
  ratePeriodId: integer("rate_period_id").references(() => partnerRatePeriods.id, { onDelete: "set null" }),
  rateBps: integer("rate_bps"),
  costDeductionBps: integer("cost_deduction_bps"),
  durationMonths: integer("duration_months"),
  // Partner Terms 1.3 §7.5(b) (db/z-partner-activity.sql): first payment came while the partner was suspended — never a Qualifying Customer.
  lockedWhileSuspended: boolean("locked_while_suspended").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("partner_referrals_partner_idx").on(t.partnerId, t.createdAt),
  check("partner_referrals_source_check", sql`${t.source} IN ('link','promo_code','manual')`),
  check("partner_referrals_rate_bps_check", sql`${t.rateBps} IS NULL OR ${t.rateBps} BETWEEN 0 AND 10000`),
  check("partner_referrals_cost_deduction_bps_check", sql`${t.costDeductionBps} IS NULL OR ${t.costDeductionBps} BETWEEN 0 AND 10000`),
  check("partner_referrals_locked_check", sql`(${t.subscribedAt} IS NULL) = (${t.rateBps} IS NULL)`),
]);

export const partnerPayoutBatches = pgTable("partner_payout_batches", {
  id: serial().primaryKey(),
  status: text().notNull().default("draft"),                 // draft | exported | paid | cancelled
  currency: text().notNull().default("GBP"),
  totalPence: integer("total_pence").notNull().default(0),
  partnerCount: integer("partner_count").notNull().default(0),
  note: text(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  exportedAt: timestamp("exported_at"),
  paidBy: integer("paid_by").references(() => users.id, { onDelete: "set null" }),
  paidAt: timestamp("paid_at"),
}, (t) => [
  check("partner_payout_batches_status_check", sql`${t.status} IN ('draft','exported','paid','cancelled')`),
]);

// The ledger. One 'invoice' row per Stripe invoice (partial unique index = retried webhooks are
// no-ops); 'bonus' = admin goodwill; 'adjustment' = negative carry-forward for a refunded payout.
export const partnerCommissions = pgTable("partner_commissions", {
  id: serial().primaryKey(),
  partnerId: integer("partner_id").notNull().references(() => partners.id, { onDelete: "restrict" }),
  partnerReferralId: integer("partner_referral_id").references(() => partnerReferrals.id, { onDelete: "set null" }),
  kind: text().notNull().default("invoice"),                 // invoice | bonus | adjustment
  stripeInvoiceId: text("stripe_invoice_id"),
  stripeChargeId: text("stripe_charge_id"),
  netAmountPence: integer("net_amount_pence"),               // customer payment excl. VAT
  rateBps: integer("rate_bps"),                              // snapshot of the rate used
  costDeductionBps: integer("cost_deduction_bps").notNull().default(0), // snapshot of the cost deduction used
  // Actual costs (db/z-partner-actual-costs.sql; docs/partner-actual-costs-plan.md): cost_deduction_bps is the MINIMUM;
  // the month-end true-up records what was measured and which deduction applied. costs_checked_at NULL = provisional.
  servicePeriodStart: timestamp("service_period_start"),
  servicePeriodEnd: timestamp("service_period_end"),
  costPence: integer("cost_pence"),
  cardFeePence: integer("card_fee_pence"),
  deductionPence: integer("deduction_pence"),
  deductionBasis: text("deduction_basis"),                  // 'minimum' | 'actual'
  carryInPence: integer("carry_in_pence"),
  carryOutPence: integer("carry_out_pence"),
  usdGbpRate: decimal("usd_gbp_rate", { precision: 12, scale: 6 }),
  costsCheckedAt: timestamp("costs_checked_at"),
  commissionPence: integer("commission_pence").notNull(),
  currency: text().notNull().default("GBP"),
  status: text().notNull().default("pending"),               // pending | payable | paid | voided
  availableAt: timestamp("available_at").notNull(),
  payoutBatchId: integer("payout_batch_id").references(() => partnerPayoutBatches.id, { onDelete: "set null" }),
  paidAt: timestamp("paid_at"),
  voidedAt: timestamp("voided_at"),
  voidReason: text("void_reason"),
  note: text(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("partner_commissions_invoice_uq").on(t.stripeInvoiceId).where(sql`kind = 'invoice'`),
  index("partner_commissions_partner_idx").on(t.partnerId, t.status, t.createdAt),
  index("partner_commissions_due_idx").on(t.status, t.availableAt),
  index("partner_commissions_charge_idx").on(t.stripeChargeId),
  index("partner_commissions_batch_idx").on(t.payoutBatchId),
  check("partner_commissions_kind_check", sql`${t.kind} IN ('invoice','bonus','adjustment')`),
  check("partner_commissions_status_check", sql`${t.status} IN ('pending','payable','paid','voided')`),
  check("partner_commissions_invoice_check", sql`${t.kind} <> 'invoice' OR (${t.stripeInvoiceId} IS NOT NULL AND ${t.netAmountPence} IS NOT NULL AND ${t.rateBps} IS NOT NULL AND ${t.commissionPence} >= 0)`),
  check("partner_commissions_cost_deduction_bps_check", sql`${t.costDeductionBps} BETWEEN 0 AND 10000`),
  check("partner_commissions_sign_check", sql`(${t.kind} = 'adjustment' AND ${t.commissionPence} < 0) OR (${t.kind} <> 'adjustment' AND ${t.commissionPence} >= 0)`),
]);

// A special rate agreed with a partner that has NO dates yet (db/z-partner-start-on-acceptance.sql): it becomes a
// partnerRatePeriods row starting the day the partner accepts the Partner Terms after approval (src/utils/partner-start.ts).
export const partnerPendingRates = pgTable("partner_pending_rates", {
  partnerId: integer("partner_id").primaryKey().references(() => partners.id, { onDelete: "cascade" }),
  rateBps: integer("rate_bps").notNull(),
  costDeductionBps: integer("cost_deduction_bps").notNull().default(2000),
  durationMonths: integer("duration_months"),
  windowMonths: integer("window_months").notNull().default(12),
  label: text(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Terms 4.5(b)/(c) (db/z-partner-terms-cross-border.sql): each partner's VAT in a payout run, frozen at creation so
// statements and exports never follow a later VAT-number edit.
export const partnerPayoutVat = pgTable("partner_payout_vat", {
  batchId: integer("batch_id").notNull().references(() => partnerPayoutBatches.id, { onDelete: "cascade" }),
  partnerId: integer("partner_id").notNull().references(() => partners.id, { onDelete: "cascade" }),
  vatNumber: text("vat_number"),
  vatPence: integer("vat_pence").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.batchId, t.partnerId] })]);

// Partner Terms 1.2 (cross-border review 2026-11-23; db/z-partner-terms-cross-border.sql): an append-only record of
// every acceptance — partners.terms_version says what is current, this keeps the history and the channel.
export const partnerTermsAcceptances = pgTable("partner_terms_acceptances", {
  id: serial().primaryKey(),
  partnerId: integer("partner_id").notNull().references(() => partners.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  applicantEmail: text("applicant_email"),
  version: text().notNull(),
  channel: text().notNull(),                                 // application | partner_page
  acceptedAt: timestamp("accepted_at").notNull().defaultNow(),
}, (t) => [
  index("partner_terms_acceptances_partner_idx").on(t.partnerId, t.acceptedAt),
  check("partner_terms_acceptances_channel_check", sql`${t.channel} IN ('application','partner_page')`),
]);

// /invite/<code> clicks per partner per day — no IP, nothing on the visitor's device.
export const partnerLinkStats = pgTable("partner_link_stats", {
  partnerId: integer("partner_id").notNull().references(() => partners.id, { onDelete: "cascade" }),
  day: date().notNull(),
  clicks: integer().notNull().default(0),
}, (t) => [primaryKey({ columns: [t.partnerId, t.day] })]);

// ── Transactional email delivery — what Resend did with OUR mail after accepting it ──────────────
// See db/z-email-delivery-events.sql. Written by newsletter-webhook for events that match no
// newsletter/campaign send; read by src/utils/email-delivery.ts for the admin user panel. Keyed by
// address, not user id: a webhook event knows only the recipient.
export const emailDeliveryEvents = pgTable("email_delivery_events", {
  id: serial().primaryKey(),
  email: text().notNull(),
  eventType: text("event_type").notNull(), // 'delivered' | 'bounced' | 'soft_bounced' | 'complained' | 'suppressed' | 'failed'
  providerMessageId: text("provider_message_id").notNull(),
  subject: text(),
  reason: text(),
  occurredAt: timestamp("occurred_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("email_delivery_events_message_event_unique").on(t.providerMessageId, t.eventType),
  index("email_delivery_events_email_idx").on(t.email, t.occurredAt),
  index("email_delivery_events_occurred_idx").on(t.occurredAt),
]);

// ── Logins — one row each time a session cookie is issued to someone signing in ─────────────────
// See db/z-login-events.sql. Written only by src/utils/login-events.ts (verify, review-login,
// accept-invite). org-switch re-signs an existing session and is not a login.
export const loginEvents = pgTable("login_events", {
  id: serial().primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "set null" }),
  method: text().notNull(), // 'magic_link' | 'review_login' | 'invite'
  ip: text(),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("login_events_created_idx").on(t.createdAt),
  index("login_events_user_idx").on(t.userId, t.createdAt),
]);

// Business Mentor (docs/business-mentor-plan.md §3.13, §8.2) — every suggestion the Mentor shows and
// what the user did with it. Feeds the 3-a-week cap, dismiss reasons, the Dismissed list and
// Admin ▸ Mentor activity. Created by db/z-business-mentor.sql.
export const mentorProposals = pgTable("mentor_proposals", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  targetAssistantId: integer("target_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  evidence: jsonb("evidence").notNull().default([]),
  payload: jsonb("payload").notNull().default({}),
  // 'shown' | 'accepted' | 'dismissed' | 'failed' | 'expired'
  status: text("status").notNull().default("shown"),
  // 'not_relevant' | 'already_done' | 'disagree' | 'not_now'
  dismissReason: text("dismiss_reason"),
  snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
  shownAt: timestamp("shown_at", { withTimezone: true }).defaultNow().notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  chatSessionId: integer("chat_session_id"),
  chatMessageId: integer("chat_message_id"),
}, (t) => [
  index("mentor_proposals_org_shown_idx").on(t.organisationId, t.shownAt),
  index("mentor_proposals_org_kind_status_idx").on(t.organisationId, t.kind, t.status),
]);

// Business Mentor Phase 2 (docs/business-mentor-plan.md §4.4) — the idea check, business plan and
// marketing plan, versioned: one draft and one approved per kind; approving supersedes the old one.
// Approved documents reach drafting through src/utils/business-knowledge.ts. Created by
// db/z-business-mentor-phase-2.sql; readers tolerate the table being missing.
export const strategyDocuments = pgTable("strategy_documents", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  // 'idea_check' | 'business_plan' | 'marketing_plan'
  kind: text("kind").notNull(),
  version: integer("version").notNull(),
  // 'draft' | 'approved' | 'superseded'
  status: text("status").notNull().default("draft"),
  body: jsonb("body").notNull().default({}),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  approvedBy: integer("approved_by").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  unique("strategy_documents_version_key").on(t.organisationId, t.kind, t.version),
]);

// The Business Mentor's background work (§4.5): research with sources and drafting a strategy
// document. Run by mentor-job-background.ts; 1 task each when delivered. Created by
// db/z-business-mentor-phase-2.sql.
export const mentorJobs = pgTable("mentor_jobs", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  // 'research' | 'strategy_draft' | 'client_advice'
  kind: text("kind").notNull(),
  // 'queued' | 'running' | 'done' | 'failed'
  status: text("status").notNull().default("queued"),
  input: jsonb("input").notNull().default({}),
  result: jsonb("result"),
  error: text("error"),
  chatSessionId: integer("chat_session_id").references(() => chatSessions.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [
  index("mentor_jobs_org_created_idx").on(t.organisationId, t.kind, t.createdAt),
  uniqueIndex("mentor_jobs_one_client_advice").on(t.organisationId).where(sql`kind = 'client_advice' AND status IN ('queued', 'running')`),
]);

// ── Business Mentor, Phase 3: the weekly review (db/z-business-mentor-phase-3.sql) ──────────────
// docs/business-mentor-plan.md §5. Code tolerates all three missing (src/utils/mentor-review.ts).
export const mentorReviews = pgTable("mentor_reviews", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  // Who pressed "Review my week now"; null for the schedule.
  requestedBy: integer("requested_by").references(() => users.id, { onDelete: "set null" }),
  // 'schedule' | 'on_demand'
  trigger: text("trigger").notNull().default("schedule"),
  // Monday of the review's week, UK time.
  weekStart: date("week_start").notNull(),
  // 'queued' | 'running' | 'done' | 'failed'
  status: text("status").notNull().default("queued"),
  // 'reviewed' | 'not_enough_data' (set when done)
  outcome: text("outcome"),
  summary: text("summary"),
  // { sections: [{ title, text }], figures: [...], proposals: [{ id, type, title, target }] }
  body: jsonb("body"),
  proposalIds: integer("proposal_ids").array().notNull().default(sql`'{}'::integer[]`),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [
  index("mentor_reviews_org_created_idx").on(t.organisationId, t.createdAt),
]);

// The morning summary (db/z-mentor-morning.sql, src/utils/mentor-morning.ts): one row per workspace per
// local day — the latch against a second send, what it said, and who was emailed.
export const mentorMornings = pgTable("mentor_mornings", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  // The workspace's local date the summary is for (it describes the day before).
  day: date("day").notNull(),
  // 'sent' | 'empty' (nothing to say) | 'failed'
  status: text("status").notNull().default("sent"),
  summary: jsonb("summary"),
  emailedUserIds: integer("emailed_user_ids").array().notNull().default(sql`'{}'::integer[]`),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("mentor_mornings_org_day_uq").on(t.organisationId, t.day),
  index("mentor_mornings_created_idx").on(t.createdAt),
]);

// §5.1: 1–3 things a person will do this week, and why a missed one was missed (a closed list).
export const mentorCommitments = pgTable("mentor_commitments", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  ownerUserId: integer("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  weekStart: date("week_start").notNull(),
  text: text("text").notNull(),
  // 'open' | 'done' | 'missed' | 'dropped'
  status: text("status").notNull().default("open"),
  // no_time | didnt_know_how | priorities_changed | waiting_on_someone | decided_against | other
  missReason: text("miss_reason"),
  note: text("note"),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: integer("closed_by").references(() => users.id, { onDelete: "set null" }),
}, (t) => [
  index("mentor_commitments_org_week_idx").on(t.organisationId, t.weekStart),
]);

// §5.3: every accepted suggestion, the measure it was meant to move, and what happened SINCE.
export const mentorOutcomes = pgTable("mentor_outcomes", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  proposalId: integer("proposal_id").notNull().references(() => mentorProposals.id, { onDelete: "cascade" }),
  targetAssistantId: integer("target_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  kind: text("kind").notNull(),
  change: text("change").notNull(),
  measureKey: text("measure_key"),
  measureLabel: text("measure_label"),
  beforeValue: numeric("before_value"),
  afterValue: numeric("after_value"),
  // A draft the Mentor's suggestion asked for (content_generation_jobs.job_id) — its "Requested by" pill.
  jobId: text("job_id"),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }).defaultNow().notNull(),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("mentor_outcomes_proposal_uidx").on(t.proposalId),
  index("mentor_outcomes_org_idx").on(t.organisationId, t.acceptedAt),
]);

// Admin → Growth → AI visibility (db/z-ai-visibility.sql). Does Be More Swan come up when a
// prospect asks an AI assistant? The same questions, asked of each assistant, once a month.
export const aiVisibilityQuestions = pgTable("ai_visibility_questions", {
  id: serial("id").primaryKey(),
  // 'category' | 'industry' | 'comparison' | 'brand'
  category: text("category").notNull(),
  text: text("text").notNull().unique(),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const aiVisibilityRuns = pgTable("ai_visibility_runs", {
  id: serial("id").primaryKey(),
  label: text("label").notNull().unique(),
  notes: text("notes"),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// One per question × assistant × run. source 'api' = fetched automatically (Claude / ChatGPT through
// their APIs, labelled "API answer" on the page); 'manual' = asked in the app by an admin.
export const aiVisibilityAnswers = pgTable("ai_visibility_answers", {
  id: serial("id").primaryKey(),
  runId: integer("run_id").notNull().references(() => aiVisibilityRuns.id, { onDelete: "cascade" }),
  questionId: integer("question_id").notNull().references(() => aiVisibilityQuestions.id, { onDelete: "cascade" }),
  // 'chatgpt' | 'copilot' | 'gemini' | 'claude' | 'google_ai_overview'
  assistant: text("assistant").notNull(),
  source: text("source").notNull().default("manual"),
  mentioned: boolean("mentioned"),
  position: integer("position"),
  // 'our_site' | 'other_site' | 'no_link'
  link: text("link"),
  // 'yes' | 'partly' | 'no'
  accurate: text("accurate"),
  wrongFacts: text("wrong_facts"),
  // Claude's SUGGESTED accuracy (src/lib/ai-visibility-accuracy.ts), kept apart from `accurate`,
  // which only an admin sets. db/z-ai-visibility-accuracy.sql.
  suggestedAccurate: text("suggested_accurate"),
  suggestedWrongFacts: text("suggested_wrong_facts"),
  suggestedAt: timestamp("suggested_at"),
  competitors: text("competitors").array().notNull().default([]),
  notes: text("notes"),
  answerText: text("answer_text"),
  citedUrls: text("cited_urls").array().notNull().default([]),
  model: text("model"),
  error: text("error"),
  answeredBy: integer("answered_by").references(() => users.id, { onDelete: "set null" }),
  answeredAt: timestamp("answered_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("ai_visibility_answers_run_question_assistant_key").on(t.runId, t.questionId, t.assistant),
  index("ai_visibility_answers_run_idx").on(t.runId, t.assistant),
]);

// Reviews OF Be More Swan from the people using it (db/z-platform-reviews.sql,
// src/utils/platform-reviews.ts). Not org_reviews — those are a customer's reviews of their business.
export const platformReviews = pgTable("platform_reviews", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").references(() => organisations.id, { onDelete: "set null" }),
  rating: smallint("rating").notNull(),
  body: text("body").notNull(),
  displayName: text("display_name"),
  displayDetail: text("display_detail"),
  consentToPublish: boolean("consent_to_publish").notNull().default(false),
  // What they got from us, shown beside any public quote (DMCC Act 2024) — "Free access during beta".
  incentiveNote: text("incentive_note"),
  // 'pending' | 'published' | 'hidden' — hidden is still counted in any average
  status: text("status").notNull().default("pending"),
  // 'in_app' | 'email'
  source: text("source").notNull().default("in_app"),
  // Public sites they clicked through to afterwards: 'trustpilot' | 'g2'
  sharedTo: text("shared_to").array().notNull().default([]),
  decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("platform_reviews_user_uq").on(t.userId),
  index("platform_reviews_status_idx").on(t.status, t.createdAt),
]);

export const platformReviewAsks = pgTable("platform_review_asks", {
  userId: integer("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  askCount: integer("ask_count").notNull().default(0),
  lastAskedAt: timestamp("last_asked_at"),
  snoozedUntil: timestamp("snoozed_until"),
  optedOutAt: timestamp("opted_out_at"),
  requestedAt: timestamp("requested_at"),
  requestedBy: integer("requested_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ── Discussions (Lead Generator) — db/z-discussions.sql ──────────────────────
// Public forum threads where someone asks for what the business sells, each with a drafted reply
// that a PERSON posts from their own account. Nothing in the product posts to these sites.
export const discussionWatches = pgTable("discussion_watches", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  // Plain-English phrases searched for; sites are keys of DISCUSSION_SITES (src/config/discussion-sites.ts).
  topics: text("topics").array().notNull().default([]),
  sites: text("sites").array().notNull().default([]),
  enabled: boolean("enabled").notNull().default(true),
  // 'idle' | 'running' — held only while a worker is on it; scanStartedAt releases a stuck run.
  scanStatus: text("scan_status").notNull().default("idle"),
  scanStartedAt: timestamp("scan_started_at"),
  lastScannedAt: timestamp("last_scanned_at"),
  // { searches, found, kept, error? } — what the last scan did, for the tab to say.
  lastScan: jsonb("last_scan"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("discussion_watches_assistant_uq").on(t.aiAssistantId),
  index("discussion_watches_org_idx").on(t.organisationId),
  check("discussion_watches_scan_status_check", sql`${t.scanStatus} IN ('idle','running')`),
]);

export const discussions = pgTable("discussions", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  site: text("site").notNull(),
  // Normalised (normaliseThreadUrl) so one thread found by two searches is one row.
  url: text("url").notNull(),
  title: text("title").notNull(),
  snippet: text("snippet"),
  // Google's own "3 days ago" label, when it gave one.
  postedLabel: text("posted_label"),
  matchedTopic: text("matched_topic"),
  relevance: integer("relevance").notNull().default(0),
  // 'asking_for' | 'can_help'
  fit: text("fit").notNull().default("can_help"),
  why: text("why"),
  // Always ends with the disclosure line, added in code (discussionDisclosure), never by the model.
  draftReply: text("draft_reply"),
  // 'page' | 'snippet' — whether the thread itself was read or only Google's two lines.
  readFrom: text("read_from").notNull().default("snippet"),
  // 'new' | 'replied' | 'dismissed'
  status: text("status").notNull().default("new"),
  decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("discussions_assistant_url_uq").on(t.aiAssistantId, t.url),
  index("discussions_assistant_status_idx").on(t.aiAssistantId, t.status, t.createdAt),
  check("discussions_relevance_check", sql`${t.relevance} BETWEEN 0 AND 100`),
  check("discussions_fit_check", sql`${t.fit} IN ('asking_for','can_help')`),
  check("discussions_read_from_check", sql`${t.readFrom} IN ('page','snippet')`),
  check("discussions_status_check", sql`${t.status} IN ('new','replied','dismissed')`),
]);

// ── Page comments (Social Media assistant's Comments tab) — db/z-page-comments.sql ──────────────
// Comments on posts this workspace published to a LinkedIn Company Page, each with a reply the
// assistant drafts and a Page admin approves; the reply is posted AS the Page. src/utils/page-comments.ts.
export const pageComments = pgTable("page_comments", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),
  connectionId: integer("connection_id").notNull().references(() => systemConnections.id, { onDelete: "cascade" }),
  scheduledPostId: integer("scheduled_post_id").references(() => scheduledPosts.id, { onDelete: "cascade" }),
  // 'linkedin' | 'facebook' | 'instagram' (Facebook / Instagram only while META_COMMENTS_ENABLED — db/z-page-comments-meta.sql).
  platform: text("platform").notNull().default("linkedin"),
  // urn:li:comment:(<thread>,<id>)
  commentUrn: text("comment_urn").notNull(),
  // The post the comment is on — a reply's `object`.
  objectUrn: text("object_urn"),
  // urn:li:person:… or urn:li:organization:… — never a name: LinkedIn gives this app none, and its terms
  // bar storing other members' profile data (db/z-page-comments-drop-author-name.sql).
  authorUrn: text("author_urn"),
  body: text("body").notNull(),
  commentedAt: timestamp("commented_at"),
  draftReply: text("draft_reply"),
  // 'new' | 'replied' | 'dismissed'
  status: text("status").notNull().default("new"),
  // 'app' | the platform it was answered on directly ('linkedin' | 'facebook' | 'instagram')
  repliedVia: text("replied_via"),
  replyText: text("reply_text"),
  replyCommentUrn: text("reply_comment_urn"),
  decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("page_comments_connection_urn_uq").on(t.connectionId, t.commentUrn),
  index("page_comments_assistant_status_idx").on(t.aiAssistantId, t.status, t.commentedAt),
  index("page_comments_org_idx").on(t.organisationId),
  check("page_comments_platform_check", sql`${t.platform} IN ('linkedin','facebook','instagram')`),
  check("page_comments_status_check", sql`${t.status} IN ('new','replied','dismissed')`),
  check("page_comments_replied_via_check", sql`${t.repliedVia} IN ('app','linkedin','facebook','instagram')`),
]);

// ── Engage (Social Media assistant's Engage tab) — db/z-engage.sql ──────────────────────────────
// Other people's posts worth commenting on, each with a drafted comment that a PERSON posts from their
// own account (nothing in the product comments anywhere), and a daily follower snapshot for the tab's
// weekly report. src/utils/engage.ts. Behind the `engage_tab` feature flag.
export const engageWatches = pgTable("engage_watches", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  // Subjects the audience posts about; accounts are `linkedin:<handle>` (src/config/engage.ts).
  topics: text("topics").array().notNull().default([]),
  accounts: text("accounts").array().notNull().default([]),
  // Facebook groups and Pages, as https URLs — listed to open, never read (no API finds their posts).
  places: text("places").array().notNull().default([]),
  dailyLimit: integer("daily_limit").notNull().default(8),
  enabled: boolean("enabled").notNull().default(true),
  scanStatus: text("scan_status").notNull().default("idle"),
  scanStartedAt: timestamp("scan_started_at"),
  lastScannedAt: timestamp("last_scanned_at"),
  lastScan: jsonb("last_scan"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("engage_watches_assistant_uq").on(t.aiAssistantId),
  index("engage_watches_org_idx").on(t.organisationId),
  check("engage_watches_scan_status_check", sql`${t.scanStatus} IN ('idle','running')`),
  check("engage_watches_daily_limit_check", sql`${t.dailyLimit} BETWEEN 1 AND 20`),
]);

export const engageSuggestions = pgTable("engage_suggestions", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  platform: text("platform").notNull(),
  // Normalised (normaliseThreadUrl) so one post found by two searches is one row.
  url: text("url").notNull(),
  title: text("title").notNull(),
  snippet: text("snippet"),
  author: text("author"),
  postedLabel: text("posted_label"),
  // The topic or account that found it.
  matched: text("matched"),
  // 'in_niche' | 'watched_account' | 'conversation' | 'pasted'
  reason: text("reason").notNull().default("in_niche"),
  score: integer("score").notNull().default(0),
  why: text("why"),
  draftComment: text("draft_comment"),
  // The SMART goal the scan leant toward (goal-metrics.ts key), when there was one.
  goalMetric: text("goal_metric"),
  // 'new' | 'commented' | 'dismissed'
  status: text("status").notNull().default("new"),
  decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("engage_suggestions_assistant_url_uq").on(t.aiAssistantId, t.url),
  index("engage_suggestions_assistant_status_idx").on(t.aiAssistantId, t.status, t.createdAt),
  index("engage_suggestions_org_idx").on(t.organisationId),
  check("engage_suggestions_platform_check", sql`${t.platform} IN ('linkedin','instagram','facebook')`),
  check("engage_suggestions_reason_check", sql`${t.reason} IN ('in_niche','watched_account','conversation','pasted')`),
  check("engage_suggestions_score_check", sql`${t.score} BETWEEN 0 AND 100`),
  check("engage_suggestions_status_check", sql`${t.status} IN ('new','commented','dismissed')`),
]);

export const engageSnapshots = pgTable("engage_snapshots", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  takenOn: date("taken_on").notNull(),
  // { "<platform>": <count> }
  followers: jsonb("followers").notNull().default({}),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("engage_snapshots_assistant_day_uq").on(t.aiAssistantId, t.takenOn),
]);

// Facebook Page + Instagram messages (db/z-social-messages.sql, docs/meta-messages-plan.md). One
// conversation per (connection, person); meta-webhook.ts writes both tables. A reply goes out only
// from a person's click, and only while window_closes_at (last inbound + 24h) is in the future.
export const socialConversations = pgTable("social_conversations", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  connectionId: integer("connection_id").notNull().references(() => systemConnections.id, { onDelete: "cascade" }),
  // 'facebook' | 'instagram'
  platform: text("platform").notNull(),
  // The Page id (facebook) or the IG professional account id (instagram) the message was sent to.
  accountExternalId: text("account_external_id").notNull(),
  // Page-scoped / Instagram-scoped id of the person. Not a Facebook user id.
  participantId: text("participant_id").notNull(),
  participantName: text("participant_name"),
  lastInboundAt: timestamp("last_inbound_at"),
  lastOutboundAt: timestamp("last_outbound_at"),
  // last_inbound_at + 24h. Our own replies never move it.
  windowClosesAt: timestamp("window_closes_at"),
  // 'new' | 'replied' | 'dismissed'
  status: text("status").notNull().default("new"),
  draftReply: text("draft_reply"),
  // db/z-social-messages-2.sql: the "4 hours left" reminder went out for the window ending at this
  // time. A new message moves window_closes_at, so a later window gets its own reminder.
  remindedForWindow: timestamp("reminded_for_window"),
  // When we last asked Meta for the person's name — a refused lookup is not repeated for a day.
  nameLookedUpAt: timestamp("name_looked_up_at"),
  decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("social_conversations_connection_participant_uq").on(t.connectionId, t.participantId),
  index("social_conversations_assistant_status_idx").on(t.aiAssistantId, t.status, t.lastInboundAt),
  index("social_conversations_org_idx").on(t.organisationId),
  index("social_conversations_window_idx").on(t.status, t.windowClosesAt),
  check("social_conversations_platform_check", sql`${t.platform} IN ('facebook','instagram')`),
  check("social_conversations_status_check", sql`${t.status} IN ('new','replied','dismissed')`),
]);

export const socialMessages = pgTable("social_messages", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  conversationId: integer("conversation_id").notNull().references(() => socialConversations.id, { onDelete: "cascade" }),
  // 'in' (from the person) | 'out' (from the Page / IG account — sent here or in Meta's own apps)
  direction: text("direction").notNull(),
  // Meta's message id. Webhook retries and echoes of our own sends dedupe on it.
  mid: text("mid").notNull(),
  // Null for an attachment-only message, and after the 90-day text purge.
  body: text("body"),
  // e.g. 'image' | 'video' | 'audio' | 'file' | 'sticker' | 'share' — Meta's URL is NOT copied.
  attachmentType: text("attachment_type"),
  sentAt: timestamp("sent_at").notNull(),
  // The person who clicked Send here; null for inbound and for replies typed in Meta's apps.
  sentBy: integer("sent_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("social_messages_mid_uq").on(t.mid),
  index("social_messages_conversation_idx").on(t.conversationId, t.sentAt),
  index("social_messages_org_idx").on(t.organisationId),
  check("social_messages_direction_check", sql`${t.direction} IN ('in','out')`),
]);

// The site page directory (db/z-site-directory.sql, src/utils/site-directory.ts): one per workspace,
// a map of its website — each page's address, title, one-line summary and what it offers — that
// every live assistant reads (capped). 'hosted' is read from the published Be More Swan site,
// 'crawl' from organisations.website_url. A failed refresh keeps the last good pages; `excluded`
// (paths the owner left out) survives every refresh.
export const siteDirectories = pgTable("site_directories", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  source: text().notNull(),
  sourceUrl: text("source_url").notNull(),
  status: text().notNull().default("reading"),
  pages: jsonb().notNull().default([]),
  excluded: jsonb().notNull().default([]),
  message: text(),
  refreshedAt: timestamp("refreshed_at", { withTimezone: true }),
  nextRefreshAt: timestamp("next_refresh_at", { withTimezone: true }),
  requestedBy: integer("requested_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("site_directories_org_uq").on(t.organisationId),
  index("site_directories_due_idx").on(t.nextRefreshAt),
  check("site_directories_source_check", sql`${t.source} IN ('hosted','crawl')`),
  check("site_directories_status_check", sql`${t.status} IN ('reading','ready','failed')`),
]);

// Growth funnel (db/z-growth-funnel.sql; Admin → Analytics). Daily totals of public page views from
// our own cookieless counter — no IP, user agent, cookie or visitor id; a row is only a count.
export const siteVisitCounts = pgTable("site_visit_counts", {
  day: date("day", { mode: "string" }).notNull(),
  path: text("path").notNull(),
  source: text("source").notNull(),
  campaign: text("campaign").notNull().default(""),
  views: integer("views").notNull().default(0),
  entries: integer("entries").notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.day, t.path, t.source, t.campaign] }),
  index("site_visit_counts_day_idx").on(t.day),
]);

// Free guest review links (db/review-links.sql, docs/review-link-plan.md). One link opens one item.
// The token is never stored, and neither is a guest's email or IP address.
export const reviewLinks = pgTable("review_links", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  itemKind: text("item_kind").notNull(), // 'social_post' | 'design_brief' | 'video_project'
  itemId: integer("item_id").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  label: text("label"),
  expiresAt: timestamp("expires_at").notNull(),
  revokedAt: timestamp("revoked_at"),
  viewCount: integer("view_count").notNull().default(0),
  firstViewedAt: timestamp("first_viewed_at"),
  trialClicks: integer("trial_clicks").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("review_links_item").on(t.organisationId, t.itemKind, t.itemId),
]);

export const reviewLinkResponses = pgTable("review_link_responses", {
  id: serial("id").primaryKey(),
  linkId: integer("link_id").notNull().references(() => reviewLinks.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  guestName: text("guest_name").notNull(),
  decision: text("decision").notNull(), // 'approved' | 'changes' | 'comment'
  optionId: integer("option_id"),
  body: text("body"),
  contentHash: text("content_hash").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  // The subscriber's own call on a comment: 'done' | 'ignored' | null (db/review-link-response-resolved.sql).
  resolution: text("resolution"),
  resolvedAt: timestamp("resolved_at"),
  resolvedBy: integer("resolved_by").references(() => users.id, { onDelete: "set null" }),
  // Seconds into the video a guest's comment is about, for a shared video (db/z-review-link-video.sql). NULL otherwise.
  atS: real("at_s"),
}, (t) => [
  index("review_link_responses_link").on(t.linkId, t.createdAt),
]);

// The source a new account arrived with (src/utils/visit-source.ts cleanSignupSource), when known.
export const signupSources = pgTable("signup_sources", {
  userId: integer("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  source: text("source").notNull(),
  campaign: text("campaign").notNull().default(""),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// A Social Media assistant's content pillars, one row each (db/z-content-pillars.sql,
// src/utils/content-pillars-store.ts). The TRUTH: onboarding_context.content_pillars is derived from
// the active rows. Archived, never deleted, so posts keep their pillar_id.
export const contentPillars = pgTable("content_pillars", {
  id: serial("id").primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  assistantId: integer("assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("content_pillars_assistant_idx").on(t.assistantId, t.sortOrder),
]);

// ── Buying triggers Phase 2: the Lead Generator's Watch list (db/z-lead-watch.sql) ──────────────────
// Mirror only: src/utils/lead-watch.ts reads and writes these with raw SQL. Declared here so
// workspace-export.ts includes them and the Mentor data inventory test sees them.
export const leadWatch = pgTable("lead_watch", {
  id: bigint({ mode: "number" }).primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  assistantRecordId: integer("assistant_record_id").references(() => assistantRecords.id, { onDelete: "cascade" }),
  watchKind: text("watch_kind").notNull(),
  companyName: text("company_name"),
  country: text("country").notNull().default('gb'),
  chNumber: text("ch_number").notNull(),
  fhrsId: text("fhrs_id"),
  placeId: text("place_id"),
  chLastFilingId: text("ch_last_filing_id"),
  chStatus: text("ch_status"),
  checksDone: integer("checks_done").notNull().default(0),
  nextCheckAt: timestamp("next_check_at", { withTimezone: true }).notNull().defaultNow(),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  lastError: text("last_error"),
  pausedReason: text("paused_reason"),
  addedByUserId: integer("added_by_user_id"),
  // Phase 4 (db/z-site-markers.sql): the monthly first-website look (crt.sh).
  crtshCheckedAt: timestamp("crtsh_checked_at", { withTimezone: true }),
  launchDomain: text("launch_domain"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [unique("lead_watch_ai_assistant_id_ch_number_key").on(t.aiAssistantId, t.chNumber)]);

export const leadWatchSignals = pgTable("lead_watch_signals", {
  id: bigint({ mode: "number" }).primaryKey(),
  watchId: bigint("watch_id", { mode: "number" }).notNull().references(() => leadWatch.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  text: text("text").notNull(),
  direction: text("direction").notNull(),
  occurredOn: date("occurred_on").notNull(),
  ref: text("ref").notNull(),
  url: text("url"),
  source: text("source").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  notifiedAt: timestamp("notified_at", { withTimezone: true }),
}, (t) => [unique("lead_watch_signals_watch_id_ref_key").on(t.watchId, t.ref)]);

export const leadWatchSettings = pgTable("lead_watch_settings", {
  aiAssistantId: integer("ai_assistant_id").primaryKey().references(() => aiAssistants.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  updatedByUserId: integer("updated_by_user_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── Why now Phase 2, website + US part (db/z-lead-site-watch.sql) ────────────────────────────────
// Beside the Companies House Watch list above: the lead's own team page and careers page / job board,
// and SEC Form D for US leads. Same switch (lead_watch_settings), same daily run and note. See
// src/utils/lead-site-watch.ts.
export const leadSiteWatch = pgTable("lead_site_watch", {
  assistantRecordId: integer("assistant_record_id").primaryKey().references(() => assistantRecords.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  domain: text("domain").notNull(),
  country: text("country"),
  secCik: text("sec_cik"),
  secLinkTriedAt: timestamp("sec_link_tried_at", { withTimezone: true }),
  secLastAccession: text("sec_last_accession"),
  teamNames: jsonb("team_names"),
  careersSource: text("careers_source"),
  careersHash: text("careers_hash"),
  careersTitles: jsonb("careers_titles"),
  // Phase 4 (db/z-site-markers.sql): tools last seen on the home page. NULL = never read.
  siteMarkers: jsonb("site_markers"),
  checksDone: integer("checks_done").notNull().default(0),
  nextCheckAt: timestamp("next_check_at", { withTimezone: true }).notNull().defaultNow(),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  lastError: text("last_error"),
  pausedReason: text("paused_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const leadSiteWatchSignals = pgTable("lead_site_watch_signals", {
  id: bigint({ mode: "number" }).primaryKey(),
  assistantRecordId: integer("assistant_record_id").notNull().references(() => assistantRecords.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").notNull().references(() => aiAssistants.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  text: text("text").notNull(),
  direction: text("direction").notNull(),
  occurredOn: date("occurred_on").notNull(),
  ref: text("ref").notNull(),
  url: text("url"),
  source: text("source").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  notifiedAt: timestamp("notified_at", { withTimezone: true }),
}, (t) => [unique("lead_site_watch_signals_assistant_record_id_ref_key").on(t.assistantRecordId, t.ref)]);

// ── Meeting pick-up (Note Taker reads Google Meet / Teams / Zoom transcripts) — db/z-meeting-imports.sql ──
// One row per platform meeting per workspace; the unique key means a meeting is never written up twice.
// src/utils/meeting-pickup.ts is the engine. docs/meeting-apps-pickup-plan.md §2.
export const meetingImports = pgTable("meeting_imports", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "cascade" }),
  // 'google_meet' | 'teams' | 'zoom'
  platform: text("platform").notNull(),
  // The platform's own id for the meeting (Meet: the conference record name).
  externalId: text("external_id").notNull(),
  title: text("title"),
  meetingLink: text("meeting_link"),
  startedAt: timestamp("started_at"),
  endedAt: timestamp("ended_at"),
  // 'found' | 'writing' | 'written' | 'skipped' | 'failed'
  status: text("status").notNull().default("found"),
  // Why a meeting was never written: 'no_transcript' | 'no_meeting' | 'task_limit' | 'assistant_gone'
  skipReason: text("skip_reason"),
  attempts: integer("attempts").notNull().default(0),
  // Never transcript text.
  lastError: text("last_error"),
  leaseUntil: timestamp("lease_until"),
  recordId: integer("record_id").references(() => assistantRecords.id, { onDelete: "set null" }),
  writtenAt: timestamp("written_at"),
  // 'transcript' (the platform's own, picked up) | 'bot' (the Note Taker joined the call). db/z-meeting-bots.sql.
  via: text("via").notNull().default("transcript"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("meeting_imports_org_platform_external_uq").on(t.organisationId, t.platform, t.externalId),
  check("meeting_imports_platform_check", sql`${t.platform} IN ('google_meet','teams','zoom')`),
  check("meeting_imports_status_check", sql`${t.status} IN ('found','writing','written','skipped','failed')`),
  check("meeting_imports_via_check", sql`${t.via} IN ('transcript','bot')`),
]);

// The Note Taker joining a call itself: one row per Recall.ai bot sent (docs/note-taker-bot-plan.md §4,
// db/z-meeting-bots.sql). When the call ends its transcript becomes a meeting_imports row (via 'bot').
export const meetingBots = pgTable("meeting_bots", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  // SET NULL, not cascade: a purged Note Taker's bot rows stay so Recall's copy can still be tracked and deleted.
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  requestedByUserId: integer("requested_by_user_id").references(() => users.id, { onDelete: "set null" }),
  // 'link' | 'chat' | 'calendar'
  source: text("source").notNull().default("link"),
  // 'google_meet' | 'teams' | 'zoom'
  platform: text("platform").notNull(),
  meetingUrl: text("meeting_url").notNull(),
  title: text("title"),
  joinAt: timestamp("join_at").notNull(),
  lengthLimitMinutes: integer("length_limit_minutes").notNull().default(120),
  // 'eu' | 'us': which Recall account. Fixed per bot.
  recallRegion: text("recall_region").notNull(),
  recallBotId: text("recall_bot_id"),
  // scheduled | joining | waiting_room | in_call | ended | done | not_admitted | removed | cancelled | failed
  status: text("status").notNull().default("scheduled"),
  // A Recall sub-code or our own short reason; never meeting text.
  statusReason: text("status_reason"),
  joinedAt: timestamp("joined_at"),
  leftAt: timestamp("left_at"),
  minutesInCall: integer("minutes_in_call"),
  importId: integer("import_id").references(() => meetingImports.id, { onDelete: "set null" }),
  mediaDeletedAt: timestamp("media_deleted_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // Open bots only (z-meeting-bots.sql): a cancelled or finished bot never blocks re-booking the same time.
  uniqueIndex("meeting_bots_org_url_join_open_uq").on(t.organisationId, t.meetingUrl, t.joinAt)
    .where(sql`${t.status} IN ('scheduled','joining','waiting_room','in_call','ended')`),
  check("meeting_bots_platform_check", sql`${t.platform} IN ('google_meet','teams','zoom')`),
  check("meeting_bots_region_check", sql`${t.recallRegion} IN ('eu','us')`),
  check("meeting_bots_source_check", sql`${t.source} IN ('link','chat','calendar')`),
  check("meeting_bots_status_check", sql`${t.status} IN ('scheduled','joining','waiting_room','in_call','ended','done','not_admitted','removed','cancelled','failed')`),
]);

// Per workspace and platform: when meetings were last checked and how far (the Connections tab's line).
export const meetingPickupState = pgTable("meeting_pickup_state", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  platform: text("platform").notNull(),
  lastCheckedAt: timestamp("last_checked_at"),
  checkedThrough: timestamp("checked_through"),
  lastFound: integer("last_found").notNull().default(0),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("meeting_pickup_state_org_platform_uq").on(t.organisationId, t.platform),
  check("meeting_pickup_state_platform_check", sql`${t.platform} IN ('google_meet','teams','zoom')`),
]);

// The European Central Bank's daily USD→GBP reference rate (db/z-partner-actual-costs.sql), saved by the nightly partner
// sweep; partner commission converts costs logged in USD with the rate for the day.
export const fxRates = pgTable("fx_rates", {
  day: date("day").primaryKey(),
  usdGbp: decimal("usd_gbp", { precision: 12, scale: 6 }).notNull(),
  source: text().notNull().default("ECB"),
  fetchedAt: timestamp("fetched_at").notNull().defaultNow(),
});

// ── The Clients page (db/z-client-work.sql) — behind the `client_work` feature flag ─────────────
// The business's OWN clients, projects, tasks and invoices to send or chase. src/utils/client-work.ts.
// ⚠️ NOT `leads` / `contactTasks` (Be More Swan's sales CRM), NOT `invoices` (Be More Swan's billing).
export const workClients = pgTable("work_clients", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  contactName: text("contact_name"),
  email: text("email"),
  notes: text("notes"),
  billingAddress: text("billing_address"),                   // db/z-client-invoicing.sql: printed on invoices
  status: text("status").notNull().default("active"),        // 'active' | 'past'
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("work_clients_org_idx").on(t.organisationId, t.status),
  check("work_clients_status_check", sql`${t.status} IN ('active','past')`),
]);

// Which Audience contacts belong to a client (db/z-client-contacts.sql): several per client, one client each.
export const workClientContacts = pgTable("work_client_contacts", {
  contactId: integer("contact_id").primaryKey().references(() => audienceContacts.id, { onDelete: "cascade" }),
  clientId: integer("client_id").notNull().references(() => workClients.id, { onDelete: "cascade" }),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("work_client_contacts_client_idx").on(t.organisationId, t.clientId),
]);

// Assistants' work linked to a client (db/z-client-items.sql, src/utils/client-items.ts).
export const workClientItems = pgTable("work_client_items", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  clientId: integer("client_id").references(() => workClients.id, { onDelete: "cascade" }),
  aiAssistantId: integer("ai_assistant_id").references(() => aiAssistants.id, { onDelete: "set null" }),
  itemKey: text("item_key").notNull(),
  title: text("title").notNull(),
  happenedAt: timestamp("happened_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  unique("work_client_items_organisation_id_item_key_key").on(t.organisationId, t.itemKey),
  index("work_client_items_client_idx").on(t.organisationId, t.clientId, t.happenedAt),
]);

export const workProjects = pgTable("work_projects", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  clientId: integer("client_id").notNull().references(() => workClients.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  status: text("status").notNull().default("active"),        // 'active' | 'on_hold' | 'done'
  dueDate: date("due_date"),
  feePence: integer("fee_pence"),
  hoursSpent: numeric("hours_spent", { precision: 8, scale: 2 }),
  hoursLog: jsonb("hours_log").notNull().default([]),        // db/z-client-reports.sql: HoursChange[] (src/config/client-report.ts)
  notes: text("notes"),                                      // db/z-client-board.sql
  shareKey: text("share_key"),                               // db/z-client-share.sql: signs the client's private link; null = no link
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("work_projects_org_idx").on(t.organisationId, t.status),
  index("work_projects_client_idx").on(t.clientId),
  check("work_projects_status_check", sql`${t.status} IN ('active','on_hold','done')`),
]);

export const workTasks = pgTable("work_tasks", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  clientId: integer("client_id").references(() => workClients.id, { onDelete: "cascade" }),
  projectId: integer("project_id").references(() => workProjects.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  owedBy: text("owed_by").notNull().default("me"),           // 'me' | 'them' (waiting_on says who)
  waitingOn: text("waiting_on"),
  priority: text("priority").notNull().default("normal"),    // 'high' | 'normal' | 'low'
  dueDate: date("due_date"),
  dueNote: text("due_note"),                                 // a meeting's own words ("by Friday") when not a date
  status: text("status").notNull().default("open"),          // 'open' | 'done' | 'dropped'
  source: text("source").notNull().default("manual"),        // 'manual' | 'meeting'
  meetingRecordId: integer("meeting_record_id").references(() => assistantRecords.id, { onDelete: "set null" }),
  meetingText: text("meeting_text"),                         // the meeting's own wording; title may be edited
  repeat: text("repeat"),                                    // db/z-client-repeat.sql: how often (src/config/client-repeat.ts); null = once
  repeatDay: integer("repeat_day"),
  repeatOf: integer("repeat_of"),                            // the finished task this one followed
  boardColumn: text("board_column"),                         // db/z-client-board.sql: where someone moved it; null = placed by the board
  notes: text("notes"),                                      // db/z-client-task-notes.sql: the user's own, never shown to the client
  clientView: text("client_view"),                           // db/z-client-share.sql: 'see' | 'approve'; null = the client never sees it
  clientAnswer: jsonb("client_answer"),                      // ClientAnswer (src/config/client-share.ts)
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("work_tasks_org_idx").on(t.organisationId, t.status, t.dueDate),
  uniqueIndex("work_tasks_meeting_text_uq").on(t.meetingRecordId, t.meetingText),
  check("work_tasks_owed_by_check", sql`${t.owedBy} IN ('me','them')`),
  check("work_tasks_priority_check", sql`${t.priority} IN ('high','normal','low')`),
  check("work_tasks_status_check", sql`${t.status} IN ('open','done','dropped')`),
  check("work_tasks_source_check", sql`${t.source} IN ('manual','meeting')`),
  check("work_tasks_client_view_check", sql`${t.clientView} IN ('see','approve')`),
]);

// Files and links for a client or one of their projects (db/z-client-files.sql, src/utils/client-files.ts). No assistant reads them.
export const workFiles = pgTable("work_files", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  clientId: integer("client_id").references(() => workClients.id, { onDelete: "set null" }),
  projectId: integer("project_id").references(() => workProjects.id, { onDelete: "set null" }),
  addedBy: integer("added_by").references(() => users.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  url: text("url"),                                          // a link; otherwise r2Key, never both
  r2Key: text("r2_key"),
  mimeType: text("mime_type"),
  sizeBytes: integer("size_bytes"),
  status: text("status").notNull().default("pending"),       // 'pending' | 'ready' | 'deleted' (until the nightly clean-up)
  clientSees: boolean("client_sees").notNull().default(false), // db/z-client-share-files.sql: on its project's page for the client
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("work_files_org_idx").on(t.organisationId, t.status),
  check("work_files_status_check", sql`${t.status} IN ('pending','ready','deleted')`),
  check("work_files_place_check", sql`(${t.url} IS NULL) <> (${t.r2Key} IS NULL)`),
]);

// db/z-client-board.sql. The task board's columns, in order: BoardColumn[] (src/config/client-board.ts).
export const workBoards = pgTable("work_boards", {
  organisationId: integer("organisation_id").primaryKey().references(() => organisations.id, { onDelete: "cascade" }),
  columns: jsonb("columns").notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// db/z-client-goal.sql. The monthly income goal, from this month until a later row; 0 = removed (src/config/client-goal.ts).
export const workIncomeGoals = pgTable("work_income_goals", {
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  fromMonth: text("from_month").notNull(),                   // 'YYYY-MM', a UK month
  pence: integer("pence").notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.organisationId, t.fromMonth] })]);

export const workInvoices = pgTable("work_invoices", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  clientId: integer("client_id").notNull().references(() => workClients.id, { onDelete: "cascade" }),
  projectId: integer("project_id").references(() => workProjects.id, { onDelete: "set null" }),
  reference: text("reference"),
  amountPence: integer("amount_pence").notNull(),
  status: text("status").notNull().default("to_send"),       // 'to_send' | 'sent' | 'paid' | 'cancelled'
  sendOn: date("send_on"),
  dueDate: date("due_date"),
  paidAt: timestamp("paid_at"),
  // db/z-client-invoicing.sql. issued = the invoice as the client got it, frozen; null = a draft or tracked only.
  lines: jsonb("lines"),
  suppliedOn: date("supplied_on"),
  note: text("note"),
  issued: jsonb("issued"),
  issuedAt: timestamp("issued_at"),
  emailedAt: timestamp("emailed_at"),
  emailedTo: text("emailed_to"),
  remindedAt: timestamp("reminded_at"),
  reminders: integer("reminders").notNull().default(0),
  // db/z-client-invoice-pay.sql. What has arrived by card: CardPayment[] (src/config/client-work.ts).
  paySessionId: text("pay_session_id"),
  cardPayments: jsonb("card_payments").notNull().default([]),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("work_invoices_org_idx").on(t.organisationId, t.status, t.dueDate),
  check("work_invoices_status_check", sql`${t.status} IN ('to_send','sent','paid','cancelled')`),
  uniqueIndex("work_invoices_number_uq").on(t.organisationId, sql`lower(${t.reference})`).where(sql`${t.issued} IS NOT NULL`),
]);

// Quotes, for a client or someone who isn't one yet, and how the business sends them (db/z-client-quotes.sql).
export const workQuotes = pgTable("work_quotes", {
  id: serial().primaryKey(),
  organisationId: integer("organisation_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  clientId: integer("client_id").references(() => workClients.id, { onDelete: "cascade" }),
  projectId: integer("project_id").references(() => workProjects.id, { onDelete: "set null" }),
  toName: text("to_name"),
  toContact: text("to_contact"),
  toEmail: text("to_email"),
  toAddress: text("to_address"),
  title: text("title").notNull(),
  reference: text("reference"),
  amountPence: integer("amount_pence").notNull(),
  lines: jsonb("lines").notNull(),
  note: text("note"),
  validUntil: date("valid_until"),
  status: text("status").notNull().default("draft"),         // QUOTE_STATUSES (src/config/client-quote.ts)
  issued: jsonb("issued"),                                   // IssuedQuote, frozen; null = a draft or being changed
  issuedAt: timestamp("issued_at"),
  shareKey: text("share_key"),
  emailedAt: timestamp("emailed_at"),
  emailedTo: text("emailed_to"),
  remindedAt: timestamp("reminded_at"),
  reminders: integer("reminders").notNull().default(0),
  answer: jsonb("answer"),
  answeredAt: timestamp("answered_at"),
  invoiceId: integer("invoice_id").references(() => workInvoices.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("work_quotes_org_idx").on(t.organisationId, t.status),
  uniqueIndex("work_quotes_number_uq").on(t.organisationId, sql`lower(${t.reference})`).where(sql`${t.reference} IS NOT NULL`),
  check("work_quotes_status_check", sql`${t.status} IN ('draft','sent','changes','accepted','declined','withdrawn')`),
  check("work_quotes_to_check", sql`${t.clientId} IS NOT NULL OR ${t.toName} IS NOT NULL`),
]);

export const workQuoteSettings = pgTable("work_quote_settings", {
  organisationId: integer("organisation_id").primaryKey().references(() => organisations.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  validDays: integer("valid_days").notNull().default(30),
  chaseDays: integer("chase_days").notNull().default(7),
  numberPrefix: text("number_prefix").notNull().default("QU-"),
  nextNumber: integer("next_number").notNull().default(1),
  terms: text("terms"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// What goes on every invoice the workspace sends its clients (db/z-client-invoicing.sql).
export const workInvoiceSettings = pgTable("work_invoice_settings", {
  organisationId: integer("organisation_id").primaryKey().references(() => organisations.id, { onDelete: "cascade" }),
  businessName: text("business_name").notNull(),
  legalName: text("legal_name"),
  address: text("address").notNull(),
  email: text("email"),
  phone: text("phone"),
  companyNumber: text("company_number"),
  vatNumber: text("vat_number"),                             // set = VAT registered
  paymentDetails: text("payment_details").notNull(),
  termsDays: integer("terms_days").notNull().default(30),
  numberPrefix: text("number_prefix").notNull().default("INV-"),
  nextNumber: integer("next_number").notNull().default(1),
  cardPayments: boolean("card_payments").notNull().default(false), // db/z-client-invoice-pay.sql
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
