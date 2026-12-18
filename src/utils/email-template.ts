// src/utils/email-template.ts
// US-COMMS-1.1.3 / 1.2: The "Be More Swan" master email wrapper + merge-variable engine.
//
// Two responsibilities, kept dependency-free so both the live senders (sendTemplatedEmail)
// and the admin preview/test-send endpoints can call them identically:
//
//   1. renderMasterTemplate(bodyHtml, opts) — wraps admin-edited inner body content in the
//      IMMUTABLE branded shell (logo header, brand colours, mobile-responsive layout, legal
//      footer + unsubscribe). Admins only ever edit the inner body; this shell is code-owned.
//
//   2. renderMergeVars(text, context) — resolves {{path}} tags with optional fallbacks,
//      e.g. {{user.first_name | "there"}} → "there" when the value is null/missing.
//
// The variable CATALOG (EMAIL_VARIABLES) is the single source of truth for the admin
// "Insert Variable" dropdown (AC1.2.1) and the dummy data used by test sends (AC1.3.2).

const BASE_URL = process.env.BASE_URL || 'https://bemoreswan.com';

// ── Brand tokens — the only place email colours/identity are defined ──────────
const BRAND = {
    primary: '#0f766e',      // teal-700 — matches the app's emerald/teal identity
    text: '#1f2937',         // gray-800
    muted: '#6b7280',        // gray-500
    border: '#e5e7eb',       // gray-200
    bg: '#f3f4f6',           // gray-100 page background
    card: '#ffffff',
    logoText: 'Be More Swan',
};

// ─────────────────────────────────────────────────────────────────────────────
// 1. Master wrapper (AC1.1.3)
// ─────────────────────────────────────────────────────────────────────────────

export interface MasterTemplateOptions {
    /** Preview/preheader text shown in the inbox list (hidden in the body). */
    preheader?: string;
    /** Override the unsubscribe URL; defaults to the account notification settings page. */
    unsubscribeUrl?: string;
    /** When true, omit the unsubscribe link (transactional/critical mail, e.g. password reset). */
    transactional?: boolean;
    /**
     * Logo colour override. The shell's teal predates the pink rebrand; the weekly "What's new"
     * email passes the brand pink so it matches the app it is describing. Omitted → unchanged, so
     * every existing template renders exactly as before.
     */
    accent?: string;
}

/**
 * Wrap inner body HTML in the immutable branded shell. The body is inserted verbatim —
 * callers are responsible for having already resolved merge variables and sanitised any
 * admin-authored HTML (see sanitiseBodyHtml).
 */
export function renderMasterTemplate(bodyHtml: string, opts: MasterTemplateOptions = {}): string {
    const year = new Date().getFullYear();
    const unsubscribe = opts.transactional
        ? ''
        : `<a href="${opts.unsubscribeUrl || `${BASE_URL}/workspace.html?view=settings`}" style="color:${BRAND.muted};text-decoration:underline;">Unsubscribe</a> &nbsp;·&nbsp; `;

    const preheader = opts.preheader
        ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(opts.preheader)}</div>`
        : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="x-apple-disable-message-reformatting">
<title>${BRAND.logoText}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.bg};">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.bg};padding:24px 0;">
  <tr>
    <td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
        <!-- Logo header -->
        <tr>
          <td style="padding:8px 24px 20px;text-align:center;">
            <span style="font-family:'Segoe UI',Helvetica,Arial,sans-serif;font-size:22px;font-weight:800;color:${opts.accent || BRAND.primary};letter-spacing:-0.5px;">${BRAND.logoText}</span>
          </td>
        </tr>
        <!-- Card body -->
        <tr>
          <td style="background:${BRAND.card};border:1px solid ${BRAND.border};border-radius:16px;padding:32px;font-family:'Segoe UI',Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:${BRAND.text};">
            ${bodyHtml}
          </td>
        </tr>
        <!-- Legal footer -->
        <tr>
          <td style="padding:24px;text-align:center;font-family:'Segoe UI',Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:${BRAND.muted};">
            ${unsubscribe}<a href="${BASE_URL}/privacy.html" style="color:${BRAND.muted};text-decoration:underline;">Privacy</a> &nbsp;·&nbsp; <a href="${BASE_URL}/terms_of_service.html" style="color:${BRAND.muted};text-decoration:underline;">Terms</a>
            <br><br>
            © ${year} ${BRAND.logoText}. All rights reserved.
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Merge-variable engine (AC1.2.2 / 1.2.3)
// ─────────────────────────────────────────────────────────────────────────────

export type MergeContext = Record<string, unknown>;

const VAR_PATTERN = /\{\{\s*([a-zA-Z0-9_.]+)\s*(?:\|\s*(?:"([^"]*)"|'([^']*)'|([^}|\s]+))\s*)?\}\}/g;

/**
 * Resolve {{path}} and {{path | "fallback"}} tags against a nested context object.
 * Missing/null/empty values use the fallback (or "" when none is given), so templates
 * never render a literal "{{user.first_name}}" or an awkward "Hi ,".
 *
 * `escape` (default true) HTML-escapes resolved values to keep user-supplied data from
 * injecting markup. Pass false only for trusted, pre-formatted values.
 */
export function renderMergeVars(text: string, context: MergeContext, escape = true): string {
    if (!text) return '';
    return text.replace(VAR_PATTERN, (_match, path: string, dq?: string, sq?: string, bare?: string) => {
        const fallback = dq ?? sq ?? bare ?? '';
        const value = resolvePath(context, path);
        const resolved = value === null || value === undefined || value === '' ? fallback : String(value);
        return escape ? escapeHtml(resolved) : resolved;
    });
}

/**
 * Merge a template's subject, HTML body and text part against a context. Each part gets the
 * escaping its format needs — merge values are user-controlled (first names, workspace and
 * assistant names), so getting this wrong lets a name render as markup:
 *   • body  — HTML: admin input sanitised, merged values HTML-escaped. URL vars land in
 *             href="..." attributes, where `&` → `&amp;` is the correct encoding.
 *   • subject / text / preheader — plain text: merged values verbatim (escaping would show `&lt;`
 *             literally; renderMasterTemplate escapes the preheader once when it wraps it).
 * The text part, when not supplied, is derived from the sanitised body BEFORE merging, so tags
 * survive the tag-stripper and the two parts can't drift.
 */
export function mergeTemplateParts(
    parts: { subject: string; bodyHtml: string; bodyText?: string | null; preheader?: string | null },
    vars: MergeContext,
): { subject: string; body: string; text: string; preheader: string } {
    const sanitisedBody = sanitiseBodyHtml(parts.bodyHtml);
    return {
        subject: renderMergeVars(parts.subject, vars, false),
        body: renderMergeVars(sanitisedBody, vars, true),
        text: renderMergeVars(parts.bodyText ?? htmlToPlainText(sanitisedBody), vars, false),
        // The inbox preview line. It was once passed to the wrapper unmerged, so customers saw
        // `{{review.proposals | "…"}}` as the preview text of the Business Mentor email.
        preheader: renderMergeVars(parts.preheader ?? '', vars, false),
    };
}

function resolvePath(obj: MergeContext, path: string): unknown {
    return path.split('.').reduce<unknown>((acc, key) => {
        if (acc && typeof acc === 'object' && key in (acc as Record<string, unknown>)) {
            return (acc as Record<string, unknown>)[key];
        }
        return undefined;
    }, obj);
}

// ─────────────────────────────────────────────────────────────────────────────
// Variable catalog — drives the admin "Insert Variable" dropdown + test dummy data
// ─────────────────────────────────────────────────────────────────────────────

export interface EmailVariable {
    /** The merge path, e.g. "user.first_name". */
    key: string;
    /** Human label for the dropdown. */
    label: string;
    group: 'User' | 'Workspace' | 'Assistant' | 'Billing' | 'Digest' | 'Support' | 'System';
    /** Dummy value used when rendering a test send / preview. */
    sample: string;
}

export const EMAIL_VARIABLES: EmailVariable[] = [
    { key: 'user.first_name', label: 'First name', group: 'User', sample: 'Jane' },
    { key: 'user.last_name', label: 'Last name', group: 'User', sample: 'Doe' },
    { key: 'user.email', label: 'Email address', group: 'User', sample: 'jane@example.com' },
    { key: 'workspace.name', label: 'Workspace name', group: 'Workspace', sample: 'Acme Marketing' },
    { key: 'assistant.name', label: 'Assistant name', group: 'Assistant', sample: 'Social Media Assistant' },
    { key: 'assistant.role', label: 'Assistant role', group: 'Assistant', sample: 'Lead Generator' },
    { key: 'billing.amount', label: 'Amount', group: 'Billing', sample: '£49.00' },
    { key: 'billing.plan_name', label: 'Plan name', group: 'Billing', sample: 'Growth' },
    { key: 'billing.portal_url', label: 'Billing portal URL', group: 'Billing', sample: `${BASE_URL}/billing.html` },
    // Empty unless a discount applies. Written to sit straight after the amount, so it starts with " — ".
    { key: 'billing.discount_note', label: 'Discount note (after the amount)', group: 'Billing', sample: ' — that includes your FOUNDER30 discount (30% off, until July 2027)' },
    { key: 'billing.renewal_date', label: 'Renewal date', group: 'Billing', sample: '26 October 2026' },
    // Empty unless a voucher applies (renewalVoucherDetails in billing-doc.ts). A full sentence or three.
    { key: 'billing.voucher_details', label: 'Voucher details (renewal reminder)', group: 'Billing', sample: 'Your voucher: Founding Member (code FOUNDER30), 30% off for 12 months (until 13 October 2027). It saves you £8.70 on this renewal. After 13 October 2027, your plan renews at the full price of £29.00/month.' },
    // Weekly digest figures (netlify/functions/weekly-digest.ts) — counted through roi-activity.ts.
    { key: 'digest.tasks_handled', label: 'Tasks handled (7 days)', group: 'Digest', sample: '42' },
    { key: 'digest.hours_saved', label: 'Hours saved (7 days)', group: 'Digest', sample: '6.5' },
    { key: 'digest.tasks_used', label: 'Tasks used this month', group: 'Digest', sample: '118' },
    { key: 'digest.task_allowance', label: 'Monthly task allowance', group: 'Digest', sample: '500' },
    // Free workspace invite (src/utils/free-workspace-invites.ts) — filled per invite by the admin.
    { key: 'free.plan_name', label: 'Free plan name', group: 'Billing', sample: 'The Workflow Saver' },
    { key: 'free.free_for', label: 'How long it is free', group: 'Billing', sample: 'free for as long as you’re with us' },
    { key: 'free.email', label: 'Email they must sign up with', group: 'Billing', sample: 'owner@example.com' },
    // End of beta (src/utils/beta-ending.ts) — the offer is worked out per workspace before sending.
    { key: 'beta.ends_on', label: 'Beta end date', group: 'Billing', sample: 'Friday 13 November 2026' },
    { key: 'beta.plan_name', label: 'Plan offered', group: 'Billing', sample: 'The Workflow Saver' },
    { key: 'beta.offer_line', label: 'Founding offer sentence', group: 'Billing', sample: 'As a founding member, you can carry on with The Workflow Saver for £20.30 a month for your first 12 months (then £29) — code FOUNDER30 is already applied at the link below.' },
    // Plan prices are read from master_plans at send time (trial-sweep.ts), never typed into a template.
    { key: 'plans.saver_price', label: 'Workflow Saver monthly price', group: 'Billing', sample: '(the live Workflow Saver price)' },
    { key: 'plans.buster_price', label: 'Busywork Buster monthly price', group: 'Billing', sample: '(the live Busywork Buster price)' },
    // Admin ▸ Plan moves (src/utils/plan-moves.ts) — filled per customer from the move.
    { key: 'plan_move.from_plan', label: 'Plan they are on now', group: 'Billing', sample: 'The Digital Employee' },
    { key: 'plan_move.to_plan', label: 'Plan they are moving to', group: 'Billing', sample: 'The Busywork Buster' },
    { key: 'plan_move.new_price', label: 'New price (with its period)', group: 'Billing', sample: '(the new plan price) a month' },
    { key: 'plan_move.starts_on', label: 'Date the new plan starts', group: 'Billing', sample: '26 November 2026' },
    { key: 'plan_move.price_change_line', label: 'Price change sentence', group: 'Billing', sample: 'That is (the difference) a month less than you pay now.' },
    { key: 'plan_move.discount_line', label: 'What happens to their discount', group: 'Billing', sample: 'Your FOUNDER30 discount (30% off) carries on until July 2027, so you will pay (the discounted price) a month while it lasts.' },
    { key: 'plan_move.current_price', label: 'Price they keep paying', group: 'Billing', sample: '(their current price) a month' },
    { key: 'plan_move.assistants_line', label: 'Assistants that will pause (blank when none)', group: 'Billing', sample: '' },
    // Support thank-you emails (src/utils/support-acknowledgement.ts) — the report / idea / ticket it is about.
    { key: 'support.ref', label: 'Issue or feature request number', group: 'Support', sample: '482' },
    { key: 'support.title', label: 'Idea title', group: 'Support', sample: 'Bulk post scheduling' },
    { key: 'support.ticket_ref', label: 'Support request number it came from', group: 'Support', sample: '1207' },
    // Feature request status emails (src/utils/feature-status-email.ts).
    { key: 'feature.title', label: 'Feature request title', group: 'Support', sample: 'Bulk post scheduling' },
    { key: 'feature.your_part', label: '"you suggested" or "you voted for"', group: 'Support', sample: 'you suggested' },
    { key: 'feature.into_title', label: 'Request it was combined into (Merge)', group: 'Support', sample: 'Schedule posts in bulk' },
    // Review requests (src/utils/platform-review-request.ts) — Be More Swan's own links, from Admin → Reviews.
    { key: 'review.trustpilot_url', label: 'Trustpilot review link', group: 'System', sample: 'https://uk.trustpilot.com/evaluate/bemoreswan.com' },
    { key: 'review.g2_url', label: 'G2 review link', group: 'System', sample: 'https://www.g2.com/products/be-more-swan/take_survey' },
    { key: 'link.action_url', label: 'Primary action URL', group: 'System', sample: `${BASE_URL}/dashboard.html` },
    { key: 'system.app_url', label: 'App URL', group: 'System', sample: BASE_URL },
];

/** Build the dummy-data context used for previews and test sends (AC1.3.2). */
export function sampleContext(): MergeContext {
    const ctx: Record<string, Record<string, string>> = {};
    for (const v of EMAIL_VARIABLES) {
        const [group, field] = v.key.split('.');
        (ctx[group] ||= {})[field] = v.sample;
    }
    return ctx;
}

// ─────────────────────────────────────────────────────────────────────────────
// Save-time validation (US-COMMS-2 AC5)
// ─────────────────────────────────────────────────────────────────────────────

/** Any {{...}} span, however malformed — the net that VAR_PATTERN's matches are subtracted from. */
const ANY_TAG_PATTERN = /\{\{[^{}]*\}\}/g;

export interface MergeValidation {
    /** Well-formed tags naming a variable the caller will never supply. */
    unknown: string[];
    /** {{...}} spans the merge engine cannot parse — these would ship to users verbatim. */
    malformed: string[];
}

/**
 * Check admin-authored copy for merge tags that would not render.
 *
 * Two distinct failures, reported separately because they read very differently to an admin:
 *   • malformed — `{{user first_name}}`, `{{ }}`: VAR_PATTERN won't match, so the literal
 *     braces reach the recipient's inbox/feed.
 *   • unknown   — `{{user.middle_name}}`: well-formed, but nothing supplies it, so it
 *     silently renders as "" (or its fallback) and the sentence quietly loses a word.
 *
 * An unclosed `{{` with no closing braces is caught by the leftover-brace check, not by
 * ANY_TAG_PATTERN (which requires a closing `}}`).
 */
export function validateMergeVars(text: string, allowedKeys: string[]): MergeValidation {
    const unknown = new Set<string>();
    const malformed = new Set<string>();
    if (!text) return { unknown: [], malformed: [] };

    const allowed = new Set(allowedKeys);

    // Well-formed tags: collect their paths and blank them out of the scratch copy so that
    // whatever {{...}} remains is, by definition, something the engine won't parse.
    let remaining = text;
    for (const m of text.matchAll(new RegExp(VAR_PATTERN.source, 'g'))) {
        const path = m[1];
        if (!allowed.has(path)) unknown.add(path);
        remaining = remaining.replace(m[0], '');
    }
    for (const m of remaining.matchAll(ANY_TAG_PATTERN)) {
        malformed.add(m[0]);
    }
    // Unbalanced opener, e.g. "Hi {{user.first_name".
    if (/\{\{/.test(remaining.replace(ANY_TAG_PATTERN, ''))) malformed.add('{{');

    return { unknown: [...unknown], malformed: [...malformed] };
}

// ─────────────────────────────────────────────────────────────────────────────
// HTML → plain text (US-COMMS-2 AC3)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Derive a readable plain-text part from body HTML, used when an admin hasn't authored an
 * explicit text override. Block tags become line breaks and links keep their href, so the
 * text part stays useful rather than a wall of stripped words.
 *
 * Merge tags are preserved verbatim — this runs BEFORE the merge pass at send time.
 */
export function htmlToPlainText(html: string): string {
    if (!html) return '';
    return html
        // Links first: "<a href="X">label</a>" → "label (X)" — dropping the URL would strand
        // the reader on a text-only client with no way to reach the CTA.
        .replace(/<a\b[^>]*href\s*=\s*("([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
            (_m, _q, dq, sq, label) => {
                const url = dq ?? sq ?? '';
                const text = label.replace(/<[^>]+>/g, '').trim();
                return url && text !== url ? `${text} (${url})` : text || url;
            })
        .replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
        .replace(/<\s*br\s*\/?\s*>/gi, '\n')
        .replace(/<\s*\/\s*(p|div|h[1-6]|tr|li)\s*>/gi, '\n')
        .replace(/<\s*li\b[^>]*>/gi, '• ')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .split('\n').map((l) => l.trim()).join('\n')
        .trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

export function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Minimal allow-list sanitiser for admin-authored body HTML coming out of the WYSIWYG
 * editor. Strips <script>/<style>/<iframe> and on*= event handlers and javascript: URLs.
 * The editor only emits a small tag set (p, br, strong, em, ul/ol/li, a, h1-h3), so this
 * is a defence-in-depth backstop, not the primary control.
 */
export function sanitiseBodyHtml(html: string): string {
    return html
        .replace(/<\s*(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
        .replace(/<\s*(script|style|iframe|object|embed)\b[^>]*\/?>/gi, '')
        .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1=$2#$2');
}
