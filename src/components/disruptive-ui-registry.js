// What work costs comes from Admin → Money → Task costs (/task-costs.js); this keeps a page that didn't load it working.
window.taskCost = window.taskCost || ((kind, fallback) => fallback || '1 task');
/**
 * src/components/disruptive-ui-registry.js
 *
 * "Disruptive UI" registry — the factory that turns chatMessages.uiElementJson payloads
 * (emitted by netlify/functions/chat-orchestrator.ts route parsers) into interactive
 * cards mounted inline with the chat transcript.
 *
 * Usage:
 *   window.DisruptiveUIRegistry.register(type, (uiElement) => HTMLElement)
 *     → Add a renderer for a uiElement.type. Later registrations win, so pages can
 *       override the built-in stubs.
 *
 *   window.DisruptiveUIRegistry.render(uiElement, opts?)   // opts describes the SURFACE, not the data
 *     → Returns the mounted HTMLElement for a known type, or null for unknown/absent
 *       types (the chat falls back to text-only — an unrecognised card must never
 *       break a transcript). Renderer exceptions are caught and also return null.
 *
 * Every value inside uiElement originates from an LLM response: treat it as untrusted.
 * Renderers must escape all interpolated strings (use the escapeHtml passed as the
 * second argument) — never innerHTML raw payload values.
 */
(function () {
  'use strict';

  // What a campaign does to usual Autopilot posting (campaign-usual-posting.ts). Only the two known
  // kinds and three known values are passed on; anything else is dropped and the server's default stands.
  const USUAL_POSTING_WORDS = { make_way: 'make way for the campaign', pause: 'paused until it ends', normal: 'carry on as normal' };
  function usualPostingOf(ui) {
    const u = ui && ui.usualPosting;
    if (!u || typeof u !== 'object') return undefined;
    const out = {};
    if (USUAL_POSTING_WORDS[u.social]) out.social = u.social;
    if (USUAL_POSTING_WORDS[u.blog]) out.blog = u.blog;
    return Object.keys(out).length ? out : undefined;
  }

  const renderers = new Map();

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function register(type, renderFn) {
    if (typeof type !== 'string' || !type || typeof renderFn !== 'function') return;
    renderers.set(type, renderFn);
  }

  function has(type) {
    return renderers.has(type);
  }

  /**
   * `opts` describes the SURFACE, not the data — the same stored card renders in the chat
   * transcript and inside a record's detail panel, and one of its sentences is only true on one of
   * them. Renderers that do not care ignore it; see renderLeadScoringCard's `sendsOnApproval`.
   */
  function render(uiElement, opts) {
    if (!uiElement || typeof uiElement !== 'object' || typeof uiElement.type !== 'string') return null;
    const renderFn = renderers.get(uiElement.type);
    if (!renderFn) return null;
    try {
      const el = renderFn(uiElement, escapeHtml, opts || {});
      return el instanceof HTMLElement ? el : null;
    } catch (err) {
      console.error(`[DisruptiveUIRegistry] renderer for "${uiElement.type}" threw:`, err);
      return null;
    }
  }

  // ── Built-in: Lead Scoring Card ─────────────────────────────────────────────
  // Renderer for the lead-qualifier route's wire shape (chat-orchestrator.ts):
  // { type: 'lead_scoring_card', leadName, score: 0-100, rating: 'hot'|'warm'|'cold',
  //   reasons: [...], suggestedNextStep,
  //   outreachDraft?: { to: string|null, subject, body } | null }
  // ⚠️ outreachDraft still rides on the wire but this card renders NOTHING for it. "Draft
  // Outreach in Gmail" pushed it into the user's Gmail Drafts via /api/actions/sync until
  // 2026-08-26; that call needed gmail.compose, a RESTRICTED scope carrying a CASA security
  // assessment, and the app now requests gmail.send only. Acting on the draft — read it, edit
  // it, copy it, send it — belongs to the Review tab, which shows the email before it acts.
  /**
   * The rating chip + score bar, from the GENERATED mirror (window.LeadRating.chips, built from
   * src/config/lead-rating-chips.ts) — orange hot, yellow warm, blue cold.
   *
   * ⚠️ Not a local table any more. Three surfaces draw this chip (this card, the Searches result
   * row, the Leads tab's Rating column) and each used to own its class strings, so the same rating
   * was emerald on a card and neutral grey in the table.
   *
   * The neutral fallback covers both an unknown rating and a page that has not loaded the constants
   * script. `cardLabel` is blank in that case, so the card renders no chip rather than inventing a
   * band — this card is the one surface with no column heading to qualify the word.
   */
  function ratingStyle(rating) {
    const c = (window.LeadRating && typeof window.LeadRating.chipFor === 'function')
      ? window.LeadRating.chipFor(rating)
      : null;
    return c
      ? { chip: c.cls, bar: c.bar, label: c.cardLabel }
      : { chip: 'bg-gray-100 text-gray-500 border-gray-200', bar: 'bg-gray-400', label: '' };
  }

  /**
   * `opts.sendsOnApproval` — does pressing Approve, on the surface this card is sitting in, put the
   * email in the post?
   *
   * ⚠️ It depends on the surface, and getting it wrong points a compliance warning at the wrong
   * button. Approving in the REVIEW QUEUE calls send_outreach and the mail goes (assistants.js);
   * the LEADS TAB does not approve at all — its button is "Move to Outreach", which puts the lead
   * in the review column and sends nothing. This card was written for the first case and rendered
   * unchanged in the second, so a user reading a lead in the Leads tab was told, directly above
   * that button, that pressing it would email a named individual automatically. Default true:
   * chat and the Review Queue are where this card came from, and a surface that does send must
   * never be the one that forgets to say so.
   */
  /**
   * `opts.nextStep` — who performs the suggested next step, and the one button that starts it.
   *
   * ── Why the card cannot work this out for itself ────────────────────────────
   * `suggestedNextStep` is a free-text sentence from the model — "Email the head of ops about
   * their Q4 rollout", "Call them", "Check whether they still run in-house". The card rendered it
   * as an instruction with no subject, so nobody could tell whether it described something the
   * assistant was about to do or something waiting on the user. Both readings were live: an
   * approved, deliverable lead really does get its outreach sent and chased for you, and every
   * other step in that list is yours alone.
   *
   * Deciding that from the SENTENCE would mean regex-matching prose from an LLM, which is guessing
   * dressed as logic. It is decided from the lead's STATE instead — approval gate, address,
   * outcome — by the surface that holds the record (assistant-data-hub.js `nextStepGuidance`), and
   * this renderer only draws the verdict it is handed:
   *
   *   { owner: 'you' | 'assistant' | 'closed',
   *     note: '<one sentence naming what the platform will and will not do>',
   *     action: { key: '<host-defined>', label: '<button text>' } | null }
   *
   * ⚠️ The button carries `data-lead-next-step="<key>"` and NOTHING ELSE — no handler, no fetch.
   * The host that supplied the guidance is the host that wires it, so a surface which cannot
   * actually perform the action cannot accidentally render a button that pretends it can. Omit
   * `opts.nextStep` (chat, the Review Queue) and the step renders exactly as it always did.
   */
  const NEXT_STEP_OWNER = {
    you: { label: 'Yours to do', cls: 'bg-white text-emerald-800 border-emerald-300' },
    // border-emerald-200, not -700: only the classes already compiled into style.css may be used
    // here, and a Tailwind rebuild to gain one border colour churns unrelated selectors app-wide.
    assistant: { label: 'Your assistant does this', cls: 'bg-emerald-700 text-white border-emerald-200' },
    closed: { label: 'Nothing is happening', cls: 'bg-gray-100 text-gray-600 border-gray-300' },
  };

  function nextStepFooter(guidance, esc) {
    const owner = guidance && NEXT_STEP_OWNER[guidance.owner];
    if (!owner) return '';
    const action = guidance.action && guidance.action.key && guidance.action.label ? guidance.action : null;
    // `data-next-step-footer` is the handle the host re-renders through. Approving a lead changes
    // who owns its next step — the sentence "approving clears this lead for outreach" is wrong the
    // instant it has been approved — and the panel is not rebuilt around it, so the host swaps
    // this node in place (assistant-data-hub.js syncNextStepFooter).
    // The sentence sits on its own line under the chip and button (2026-10-27): beside them, on a
    // phone, it was squeezed into a column two words wide.
    return `
      <div data-next-step-footer class="mt-2 pt-2 border-t border-emerald-200">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-xs font-bold px-2 py-0.5 rounded-full border ${owner.cls}">${esc(guidance.ownerLabel || owner.label)}</span>
          ${action ? `<button type="button" data-lead-next-step="${esc(action.key)}"
            class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg transition disabled:opacity-60 disabled:cursor-not-allowed ml-auto shrink-0">${esc(action.label)}</button>` : ''}
        </div>
        ${guidance.note ? `<p class="text-xs text-emerald-800 mt-1.5">${esc(guidance.note)}</p>` : ''}
      </div>`;
  }

  function renderLeadScoringCard(ui, esc, opts) {
    const sendsOnApproval = !opts || opts.sendsOnApproval !== false;
    const score = Math.max(0, Math.min(100, Number(ui.score) || 0));
    // ⚠️ Was `RATING_STYLES[ui.rating] || RATING_STYLES.cold` — an unrated lead was drawn as COLD,
    // which is a verdict the scorer never reached. ratingStyle() returns the neutral chip with an
    // empty label instead, and the chip below is omitted entirely when there is nothing to say.
    const rating = ratingStyle(ui.rating);
    const reasons = Array.isArray(ui.reasons) ? ui.reasons.filter((r) => typeof r === 'string') : [];

    // Enriched contact (process-discovery-jobs.ts `enriching` stage). Approving a
    // discovered lead AUTO-SENDS to this address, so the reviewer must be able to see
    // it. 'personal' = a named individual's inbox rather than a generic role inbox:
    // weaker footing for cold B2B outreach, so it's called out rather than shown
    // identically to info@/enquiries@.
    //
    // ⚠️ WHERE the address came from is deliberately NOT rendered here any more. The line read
    // "Found on <emailFoundOn> — published by the company, not verified", and on a paid-provider
    // hit `emailFoundOn` is the provider's name, so the card announced "Found on hunter" to a user
    // who has never heard of Hunter and cannot act on the fact. Naming our data supplier is
    // plumbing; the decision it was supposed to inform ("is this a named individual?") is made by
    // the personal-inbox warning below, which is kept. The provenance itself is NOT discarded —
    // emailKind / emailSource still ride on the record and still drive
    // needsPersonalInboxConfirmation at the send seam (src/config/lead-email-kind.ts), which is
    // the gate that actually has to know.
    const contactEmail = typeof ui.contactEmail === 'string' && ui.contactEmail.trim() ? ui.contactEmail.trim() : null;
    // A user who marked this address as a shared inbox has answered the question (emailMarkedShared).
    const markedShared = typeof ui.emailMarkedShared === 'string' && contactEmail
      && ui.emailMarkedShared.trim().toLowerCase() === contactEmail.toLowerCase();
    const isPersonalInbox = contactEmail && ui.emailKind === 'personal' && !markedShared;

    const el = document.createElement('div');
    el.className = 'bg-white border border-gray-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <div class="flex items-start justify-between gap-3 mb-3">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 bg-emerald-100 rounded-lg flex items-center justify-center text-xl shrink-0">🎯</div>
          <div class="min-w-0">
            <p class="text-xs font-bold text-emerald-700 tracking-wider uppercase">Lead Score</p>
            <p class="font-bold text-gray-900 truncate">${esc(ui.leadName) || 'Unnamed lead'}</p>
          </div>
        </div>
        ${rating.label ? `<span class="text-xs font-bold px-2 py-0.5 rounded-full border shrink-0 ${rating.chip}">${rating.label}</span>` : ''}
      </div>

      <div class="flex items-center gap-3 mb-4">
        <div class="bg-gray-100 h-2 rounded-full grow overflow-hidden">
          <div class="${rating.bar} h-2 rounded-full transition-all duration-500" style="width: ${score}%;"></div>
        </div>
        <span class="text-sm font-extrabold text-gray-900 shrink-0">${score}<span class="text-xs font-semibold text-gray-500">/100</span></span>
      </div>

      ${reasons.length ? `
        <ul class="space-y-1.5 mb-4">
          ${reasons.map((r) => `
            <li class="flex items-start gap-2 text-sm text-gray-700">
              <svg class="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>
              <span>${esc(r)}</span>
            </li>`).join('')}
        </ul>` : ''}

      ${ui.suggestedNextStep ? `
        <div class="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-sm text-emerald-900">
          <span class="font-bold">Suggested next step:</span> ${esc(ui.suggestedNextStep)}
          ${nextStepFooter(opts && opts.nextStep, esc)}
        </div>`
        // ⚠️ The footer was nested INSIDE this box, so it existed only on leads whose model output
        // happened to include a `suggestedNextStep` sentence. Everything the footer carries — who
        // owns the next step, and the button that starts it — silently vanished on every lead
        // without one, which is not a property of the lead, just of what the drafter wrote. The
        // host also hides the action-bar button the footer promotes, so on those leads the action
        // had nowhere left to be pressed from. Rendered standalone when there is no sentence: it
        // already carries its own top border and reads as a strip.
        : nextStepFooter(opts && opts.nextStep, esc)}

      ${contactEmail ? `
        <div class="mt-4 pt-3 border-t border-gray-100">
          <p class="text-xs font-bold text-gray-500 tracking-wider uppercase mb-1.5">${sendsOnApproval ? 'Outreach will be sent to' : 'Outreach is addressed to'}</p>
          <p class="text-sm font-semibold text-gray-900 break-all">${esc(contactEmail)}</p>
          ${isPersonalInbox ? `
            <div class="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-2">
              <p class="text-xs font-bold text-amber-900">One person’s address — check before approving</p>
              <p class="text-xs text-amber-800 mt-0.5">This looks like one person’s work address rather than a shared one like info@. ${sendsOnApproval
                ? 'Approving sends the outreach email automatically.'
                : 'Moving it to To approve records your decision only — the email goes out when you approve it there.'}</p>
            </div>` : ''}
        </div>` : ''}

    `;

    return el;
  }

  register('lead_scoring_card', renderLeadScoringCard);
  // Alias for callers/routes that use the PascalCase component name as the type key.
  register('LeadScoringCard', renderLeadScoringCard);

  // ── Shared: POST an action payload to the generic sync endpoint ─────────────
  // /api/actions/sync (netlify/functions/sync-action.ts) resolves the workspace's
  // OAuth token for the target provider and executes the third-party call.
  // Throws Error(message) on any non-2xx / {error} response so callers can render
  // their local error state.
  async function postSyncAction(actionType, payload) {
    const res = await fetch('/api/actions/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actionType, payload }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `Sync failed (HTTP ${res.status}).`);
    return data;
  }

  // ── Built-in: Aging Invoices Table Card ─────────────────────────────────────
  // Renderer for the accounts-receivable-clerk route's wire shape (chat-orchestrator.ts):
  // { type: 'aging_invoices_table', title?, accountingProvider?, invoices: [{ clientName,
  //   daysPastDue, amount, status: 'reminder'|'overdue'|'final_notice'|'escalated',
  //   invoiceNumber?: string|null,
  //   emailDraft?: { subject, body } | null }, ...] }
  // emailDraft is the tone-matched chasing email (friendly at ~7 days, firm at 30+);
  // drafts render as expandable blocks under the table with a copy action.
  // accountingProvider echoes the onboarding accountingPlatform: 'quickbooks' routes the
  // "Log note" button to qbo_log_note (invoice private-memo update), anything else
  // defaults to Xero (xero_log_note, invoice history note) — both via /api/actions/sync.
  // The "Pause chasing" toggle is still a client-side mock — it dims the row but does
  // not persist anywhere yet.
  const INVOICE_STATUS_STYLES = {
    reminder: { chip: 'bg-emerald-50 text-emerald-800 border-emerald-200', label: 'Reminder' },
    overdue: { chip: 'bg-amber-50 text-amber-800 border-amber-200', label: 'Overdue' },
    final_notice: { chip: 'bg-orange-50 text-orange-800 border-orange-200', label: 'Final notice' },
    escalated: { chip: 'bg-red-50 text-red-700 border-red-200', label: 'Escalated' },
  };

  function renderAgingInvoicesTableCard(ui, esc) {
    const invoices = (Array.isArray(ui.invoices) ? ui.invoices : [])
      .filter((inv) => inv && typeof inv === 'object');
    if (invoices.length === 0) return null; // nothing to tabulate — fall back to text-only

    const isQuickBooks = /^(quickbooks|qbo)$/.test(String(ui.accountingProvider || '').trim().toLowerCase());
    const acctLabel = isQuickBooks ? 'QuickBooks' : 'Xero';
    const acctAction = isQuickBooks ? 'qbo_log_note' : 'xero_log_note';

    const el = document.createElement('div');
    el.className = 'bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden max-w-2xl';
    el.innerHTML = `
      <div class="flex items-center gap-3 px-5 py-4 border-b border-gray-100">
        <div class="w-10 h-10 bg-emerald-100 rounded-lg flex items-center justify-center text-xl shrink-0">💷</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-emerald-700 tracking-wider uppercase">Aged Receivables</p>
          <p class="font-bold text-gray-900 truncate">${esc(ui.title) || 'Overdue invoices'}</p>
        </div>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs font-bold text-gray-500 uppercase tracking-wider border-b border-gray-100">
              <th class="px-5 py-3">Client</th>
              <th class="px-3 py-3 text-right">Days overdue</th>
              <th class="px-3 py-3 text-right">Amount</th>
              <th class="px-3 py-3">Status</th>
              <th class="px-3 py-3 text-right">Chasing</th>
              <th class="px-5 py-3 text-right">${acctLabel}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            ${invoices.map((inv, i) => {
              const status = INVOICE_STATUS_STYLES[inv.status] || INVOICE_STATUS_STYLES.overdue;
              const days = Number(inv.daysPastDue);
              return `
              <tr data-invoice-row>
                <td class="px-5 py-3 font-semibold text-gray-900">${esc(inv.clientName) || 'Unknown client'}</td>
                <td class="px-3 py-3 text-right font-semibold ${days >= 60 ? 'text-red-600' : days >= 30 ? 'text-orange-600' : 'text-gray-700'}">${Number.isFinite(days) ? days : '—'}</td>
                <td class="px-3 py-3 text-right font-extrabold text-gray-900">${esc(inv.amount)}</td>
                <td class="px-3 py-3"><span class="text-xs font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${status.chip}">${status.label}</span></td>
                <td class="px-3 py-3 text-right">
                  <label class="relative inline-flex items-center cursor-pointer align-middle" title="Pause chasing">
                    <input type="checkbox" class="sr-only peer" data-pause-chasing checked>
                    <span class="w-9 h-5 bg-gray-200 rounded-full peer-checked:bg-emerald-700 peer-focus:ring-2 peer-focus:ring-emerald-700 transition
                      after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:bg-white after:rounded-full after:shadow after:transition-all peer-checked:after:translate-x-4"></span>
                  </label>
                </td>
                <td class="px-5 py-3 text-right">
                  <button type="button" data-log-note="${i}"
                    class="btn-primary px-3 py-1.5 border text-xs font-bold rounded-lg transition whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed">
                    Log note
                  </button>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
      ${invoices.some((inv) => inv.emailDraft && typeof inv.emailDraft === 'object' && inv.emailDraft.body) ? `
      <div class="px-5 py-4 border-t border-gray-100 space-y-2">
        <p class="text-xs font-bold text-gray-500 tracking-wider uppercase">Chasing emails — ready to send</p>
        ${invoices.map((inv, i) => {
          const draft = (inv.emailDraft && typeof inv.emailDraft === 'object' && inv.emailDraft.body) ? inv.emailDraft : null;
          if (!draft) return '';
          return `
          <details class="group bg-gray-50 border border-gray-200 rounded-lg">
            <summary class="flex items-center justify-between gap-3 px-4 py-2.5 cursor-pointer select-none list-none">
              <span class="text-sm font-semibold text-gray-900 truncate">${esc(inv.clientName) || 'Unknown client'} <span class="font-normal text-gray-500">— ${esc(draft.subject) || 'chasing email'}</span></span>
              <svg class="w-4 h-4 text-gray-400 shrink-0 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
            </summary>
            <div class="px-4 pb-3">
              <p class="text-sm text-gray-700 whitespace-pre-line">${esc(draft.body)}</p>
              <button type="button" data-copy-chase="${i}"
                class="btn-utility mt-3 px-3 py-1.5 border text-xs font-bold rounded-lg transition">
                Copy email
              </button>
            </div>
          </details>`;
        }).join('')}
      </div>` : ''}
      <p class="px-5 py-3 text-xs text-gray-400 border-t border-gray-100" data-table-status>Toggle off to pause chasing a client (visual only). "Log note" writes a chasing note against the invoice in ${acctLabel}.</p>
    `;

    // Mock behaviour: unticking "chasing" dims the row so the pause reads visually.
    el.addEventListener('change', (e) => {
      const toggle = e.target.closest('[data-pause-chasing]');
      if (!toggle) return;
      const row = toggle.closest('[data-invoice-row]');
      if (row) row.classList.toggle('opacity-40', !toggle.checked);
    });

    // Copy a chasing email draft — the no-accounting-platform (spreadsheet fallback) path.
    el.addEventListener('click', async (e) => {
      const copyBtn = e.target.closest('[data-copy-chase]');
      if (!copyBtn) return;
      const draft = invoices[Number(copyBtn.getAttribute('data-copy-chase'))]?.emailDraft;
      if (!draft) return;
      try {
        await navigator.clipboard.writeText(`Subject: ${draft.subject || ''}\n\n${draft.body || ''}`);
        copyBtn.textContent = 'Copied ✓';
      } catch {
        copyBtn.textContent = 'Copy failed';
      }
    });

    // Live behaviour: "Log note" pushes a chasing note onto the invoice in the
    // configured accounting platform.
    const statusLine = el.querySelector('[data-table-status]');
    el.addEventListener('click', async (e) => {
      const button = e.target.closest('[data-log-note]');
      if (!button || button.disabled) return;
      const inv = invoices[Number(button.getAttribute('data-log-note'))];
      if (!inv) return;

      button.disabled = true;
      button.textContent = 'Logging…';
      statusLine.className = 'px-5 py-3 text-xs text-gray-400 border-t border-gray-100';
      try {
        const data = await postSyncAction(acctAction, {
          title: ui.title ?? null,
          clientName: inv.clientName ?? null,
          invoiceNumber: inv.invoiceNumber ?? null,
          invoiceId: inv.invoiceId ?? null,
          daysPastDue: inv.daysPastDue ?? null,
          amount: inv.amount ?? null,
          status: inv.status ?? null,
        });
        button.textContent = 'Logged ✓';
        button.className = 'px-3 py-1.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold rounded-lg cursor-default whitespace-nowrap';
        statusLine.textContent = data.message || `Note logged in ${acctLabel}.`;
        statusLine.className = 'px-5 py-3 text-xs font-semibold text-emerald-700 border-t border-gray-100';
      } catch (err) {
        button.disabled = false;
        button.textContent = 'Retry note';
        button.className = 'px-3 py-1.5 bg-red-50 border border-red-200 text-red-700 hover:border-red-300 text-xs font-bold rounded-lg transition whitespace-nowrap';
        statusLine.textContent = err.message || `Could not log the note in ${acctLabel}.`;
        statusLine.className = 'px-5 py-3 text-xs font-semibold text-red-600 border-t border-gray-100';
      }
    });

    return el;
  }

  register('aging_invoices_table', renderAgingInvoicesTableCard);
  // Alias for callers/routes that use the PascalCase component name as the type key.
  register('AgingInvoicesTableCard', renderAgingInvoicesTableCard);

  // ── Built-in: Data Diff View Card ───────────────────────────────────────────
  // Renderer for the crm-enricher route's wire shape (chat-orchestrator.ts):
  // { type: 'data_diff_view', recordName?, recordEmail?, objectType?, crmProvider?,
  //   fields: [{ fieldName, oldValue: string|null, newValue, propertyName? }, ...] }
  // Side-by-side current → proposed comparison; the proposed value is highlighted in
  // emerald when it differs from the current value (or the current value is blank).
  // crmProvider echoes the user's onboarding primaryCrm: 'salesforce' routes the apply
  // button to salesforce_update_record, anything else defaults to HubSpot
  // (hubspot_update_record). Both PATCH the proposed values onto the matching
  // contact/company record via /api/actions/sync.
  function renderDataDiffViewCard(ui, esc) {
    const fields = (Array.isArray(ui.fields) ? ui.fields : [])
      .filter((f) => f && typeof f === 'object' && f.fieldName);
    if (fields.length === 0) return null; // nothing to compare — fall back to text-only

    const isSalesforce = String(ui.crmProvider || '').trim().toLowerCase() === 'salesforce';
    const crmLabel = isSalesforce ? 'Salesforce' : 'HubSpot';
    const crmAction = isSalesforce ? 'salesforce_update_record' : 'hubspot_update_record';

    const el = document.createElement('div');
    el.className = 'bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden max-w-2xl';
    el.innerHTML = `
      <div class="flex items-center gap-3 px-5 py-4 border-b border-gray-100">
        <div class="w-10 h-10 bg-emerald-100 rounded-lg flex items-center justify-center text-xl shrink-0">🔎</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-emerald-700 tracking-wider uppercase">CRM Enrichment</p>
          <p class="font-bold text-gray-900 truncate">${esc(ui.recordName) || 'Proposed changes'}</p>
        </div>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs font-bold text-gray-500 uppercase tracking-wider border-b border-gray-100">
              <th class="px-5 py-3">Field</th>
              <th class="px-3 py-3">Current</th>
              <th class="px-5 py-3">Proposed</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            ${fields.map((f) => {
              const hasOld = f.oldValue !== null && f.oldValue !== undefined && String(f.oldValue).trim() !== '';
              const changed = !hasOld || String(f.oldValue) !== String(f.newValue);
              return `
              <tr>
                <td class="px-5 py-3 font-semibold text-gray-900 whitespace-nowrap">${esc(f.fieldName)}</td>
                <td class="px-3 py-3 ${hasOld ? 'text-gray-700' : 'text-gray-400 italic'}">${hasOld ? esc(f.oldValue) : 'Empty'}</td>
                <td class="px-5 py-3 font-bold ${changed ? 'text-emerald-600' : 'text-gray-700'}">${esc(f.newValue)}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
      <div class="flex items-center justify-between gap-3 px-5 py-3 border-t border-gray-100">
        <p class="text-xs text-gray-400" data-diff-status>Review the proposed values, then apply them to the record in ${crmLabel}.</p>
        <button type="button" data-apply-diff
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-60 disabled:cursor-not-allowed shrink-0 whitespace-nowrap">
          Apply in ${crmLabel}
        </button>
      </div>
    `;

    // Live behaviour: PATCH the proposed values onto the CRM record.
    const statusLine = el.querySelector('[data-diff-status]');
    el.addEventListener('click', async (e) => {
      const button = e.target.closest('[data-apply-diff]');
      if (!button || button.disabled) return;

      button.disabled = true;
      button.textContent = 'Applying…';
      statusLine.className = 'text-xs text-gray-400';
      try {
        const data = await postSyncAction(crmAction, {
          recordName: ui.recordName ?? null,
          recordEmail: ui.recordEmail ?? null,
          objectType: ui.objectType ?? null,
          fields: fields.map((f) => ({
            fieldName: f.fieldName,
            newValue: f.newValue ?? '',
            propertyName: f.propertyName ?? null,
          })),
        });
        button.textContent = 'Applied ✓';
        button.className = 'px-4 py-2 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-bold rounded-lg cursor-default shrink-0 whitespace-nowrap';
        statusLine.textContent = data.message || `Record updated in ${crmLabel}.`;
        statusLine.className = 'text-xs font-semibold text-emerald-700';
      } catch (err) {
        button.disabled = false;
        button.textContent = 'Retry';
        button.className = 'px-4 py-2 bg-red-50 border border-red-200 text-red-700 hover:border-red-300 text-sm font-bold rounded-lg transition shrink-0 whitespace-nowrap';
        statusLine.textContent = err.message || `Could not update the record in ${crmLabel}.`;
        statusLine.className = 'text-xs font-semibold text-red-600';
      }
    });

    return el;
  }

  register('data_diff_view', renderDataDiffViewCard);
  // Alias for callers/routes that use the PascalCase component name as the type key.
  register('DataDiffViewCard', renderDataDiffViewCard);

  // ── Built-in: Ticket Triage View Card ───────────────────────────────────────
  // Renderer for the tier1-support-agent route's wire shape (chat-orchestrator.ts):
  // { type: 'ticket_triage_view', status: 'Resolved'|'Escalated', helpdeskProvider?,
  //   ticketId?: string|null, confidenceScore: 0-100, summary,
  //   escalationReason: string|null, escalationEmail?: string|null,
  //   kbCitations?: string[]|null, draftReply?: string }
  // kbCitations names the Knowledge Base articles that ground a Resolved answer
  // (KB phase — kb_articles via the Knowledge Base tab); null/absent = ungrounded.
  // draftReply is the ready-to-send customer-facing response (Spreadsheet-fallback
  // path: SMBs without a helpdesk copy it into their own inbox).
  // Escalated tickets get an amber/red warning treatment naming the escalation inbox;
  // resolved tickets get an emerald treatment. helpdeskProvider echoes the onboarding
  // helpdeskPlatform: 'intercom' routes the log button to intercom_add_internal_note
  // (admin note on the conversation), anything else defaults to Zendesk
  // (zendesk_add_internal_note, private ticket comment) — both via /api/actions/sync
  // and never requester-visible.
  function renderTicketTriageViewCard(ui, esc) {
    const escalated = String(ui.status).toLowerCase() === 'escalated';
    const confidence = Math.max(0, Math.min(100, Number(ui.confidenceScore) || 0));

    const isIntercom = String(ui.helpdeskProvider || '').trim().toLowerCase() === 'intercom';
    const deskLabel = isIntercom ? 'Intercom' : 'Zendesk';
    const deskAction = isIntercom ? 'intercom_add_internal_note' : 'zendesk_add_internal_note';

    const el = document.createElement('div');
    el.className = `bg-white border-2 rounded-xl shadow-sm p-5 max-w-md ${escalated ? 'border-red-300' : 'border-emerald-300'}`;
    el.innerHTML = `
      <div class="flex items-start justify-between gap-3 mb-3">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 ${escalated ? 'bg-amber-100' : 'bg-emerald-100'} rounded-lg flex items-center justify-center text-xl shrink-0">${escalated ? '🚨' : '✅'}</div>
          <div class="min-w-0">
            <p class="text-xs font-bold ${escalated ? 'text-red-700' : 'text-emerald-700'} tracking-wider uppercase">Ticket Triage</p>
            <p class="font-bold text-gray-900">${escalated ? 'Escalated' : 'Resolved'}</p>
          </div>
        </div>
        <span class="text-xs font-bold px-2 py-0.5 rounded-full border shrink-0 ${escalated ? 'bg-red-50 text-red-700 border-red-200' : 'bg-emerald-50 text-emerald-800 border-emerald-200'}">${confidence}% confident</span>
      </div>

      <div class="flex items-center gap-3 mb-4">
        <div class="bg-gray-100 h-2 rounded-full grow overflow-hidden">
          <div class="${escalated ? 'bg-amber-500' : 'bg-emerald-700'} h-2 rounded-full transition-all duration-500" style="width: ${confidence}%;"></div>
        </div>
      </div>

      ${ui.summary ? `
        <p class="text-sm text-gray-700 mb-4"><span class="font-bold text-gray-900">Issue:</span> ${esc(ui.summary)}</p>` : ''}

      ${escalated ? `
        <div class="bg-amber-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-800">
          <p class="font-bold mb-0.5">Escalated to ${esc(ui.escalationEmail) || 'your escalation contact'}</p>
          ${ui.escalationReason ? `<p>${esc(ui.escalationReason)}</p>` : ''}
        </div>` : `
        <div class="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-sm text-emerald-900">
          <span class="font-bold">Handled automatically</span> — no human follow-up needed.
        </div>`}

      ${!escalated && Array.isArray(ui.kbCitations) && ui.kbCitations.length ? `
        <div class="mt-3 text-xs text-gray-500">
          <span class="font-bold text-gray-600">📚 Grounded in your Knowledge Base:</span>
          ${ui.kbCitations.map((c) => `<span class="inline-block bg-gray-50 border border-gray-200 rounded-full px-2 py-0.5 font-semibold text-gray-600 ml-1 mt-1">${esc(c)}</span>`).join('')}
        </div>` : ''}

      ${typeof ui.draftReply === 'string' && ui.draftReply.trim() ? `
      <details class="mt-4 group">
        <summary class="flex items-center justify-between gap-3 cursor-pointer select-none list-none">
          <span class="text-xs font-bold text-gray-500 tracking-wider uppercase">Drafted customer reply</span>
          <svg class="w-4 h-4 text-gray-400 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
        </summary>
        <div class="mt-2 bg-gray-50 border border-gray-200 rounded-lg px-4 py-3">
          <p class="text-sm text-gray-700 whitespace-pre-line">${esc(ui.draftReply.trim())}</p>
          <button type="button" data-copy-reply
            class="btn-utility mt-3 px-3 py-1.5 border text-xs font-bold rounded-lg transition">
            Copy reply
          </button>
        </div>
      </details>` : ''}

      <div class="flex items-center justify-between gap-3 mt-4 pt-3 border-t border-gray-100">
        <p class="text-xs text-gray-400" data-helpdesk-status>Logs this triage summary as an internal note on the ${isIntercom ? 'conversation' : 'ticket'}.</p>
        <button type="button" data-log-helpdesk
          class="btn-primary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-60 disabled:cursor-not-allowed shrink-0 whitespace-nowrap">
          Log to ${deskLabel}
        </button>
      </div>
    `;

    // Copy the drafted customer reply — the no-helpdesk (spreadsheet fallback) path.
    el.addEventListener('click', async (e) => {
      const copyBtn = e.target.closest('[data-copy-reply]');
      if (!copyBtn) return;
      try {
        await navigator.clipboard.writeText(String(ui.draftReply).trim());
        copyBtn.textContent = 'Copied ✓';
      } catch {
        copyBtn.textContent = 'Copy failed';
      }
    });

    // Live behaviour: push the triage summary as an internal note in the configured
    // helpdesk (private Zendesk ticket comment / Intercom admin note).
    const helpdeskStatusLine = el.querySelector('[data-helpdesk-status]');
    el.addEventListener('click', async (e) => {
      const button = e.target.closest('[data-log-helpdesk]');
      if (!button || button.disabled) return;

      button.disabled = true;
      button.textContent = 'Logging…';
      helpdeskStatusLine.className = 'text-xs text-gray-400';
      try {
        const data = await postSyncAction(deskAction, {
          ticketId: ui.ticketId ?? null,
          conversationId: ui.ticketId ?? null,
          summary: ui.summary ?? null,
          status: ui.status ?? null,
          confidenceScore: ui.confidenceScore ?? null,
          escalationReason: ui.escalationReason ?? null,
        });
        button.textContent = 'Logged ✓';
        button.className = 'px-4 py-2 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-bold rounded-lg cursor-default shrink-0 whitespace-nowrap';
        helpdeskStatusLine.textContent = data.message || `Internal note added in ${deskLabel}.`;
        helpdeskStatusLine.className = 'text-xs font-semibold text-emerald-700';
      } catch (err) {
        button.disabled = false;
        button.textContent = `Retry ${deskLabel}`;
        button.className = 'px-4 py-2 bg-red-50 border border-red-200 text-red-700 hover:border-red-300 text-sm font-bold rounded-lg transition shrink-0 whitespace-nowrap';
        helpdeskStatusLine.textContent = err.message || `Could not add the note in ${deskLabel}.`;
        helpdeskStatusLine.className = 'text-xs font-semibold text-red-600';
      }
    });

    return el;
  }

  register('ticket_triage_view', renderTicketTriageViewCard);
  // Alias for callers/routes that use the PascalCase component name as the type key.
  register('TicketTriageViewCard', renderTicketTriageViewCard);

  // ── Built-in: Handoff Proposal Card ─────────────────────────────────────────
  // Renderer for the cross-assistant HITL handoff wire shape (chat-orchestrator.ts):
  // { type: 'handoff_proposal', targetAssistantName, targetRoleKey, reason,
  //   payloadToPass: object }
  // Indigo/purple treatment: this is a SYSTEM ROUTING action awaiting human approval,
  // not a final deliverable — it must read visually distinct from the emerald cards.
  // Clicking Approve/Decline dispatches a bubbling 'handoff:response' CustomEvent that
  // chat-session.js turns into an orchestrator submission (Approve carries the
  // payloadToPass + approved-handoff flag; Decline sends a plain decline message).
  function renderHandoffProposalCard(ui, esc) {
    const targetName = typeof ui.targetAssistantName === 'string' && ui.targetAssistantName.trim()
      ? ui.targetAssistantName.trim() : 'another assistant';
    const payload = (ui.payloadToPass && typeof ui.payloadToPass === 'object') ? ui.payloadToPass : {};

    let payloadPreview = '';
    try { payloadPreview = JSON.stringify(payload, null, 2); } catch { payloadPreview = '{}'; }

    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <div class="flex items-start gap-3 mb-3">
        <div class="w-10 h-10 bg-indigo-100 rounded-lg flex items-center justify-center text-xl shrink-0">🔀</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">System Routing · Approval needed</p>
          <p class="font-bold text-gray-900 truncate">Hand off to ${esc(targetName)}</p>
        </div>
      </div>

      ${ui.reason ? `
        <p class="text-sm text-gray-700 mb-3"><span class="font-bold text-indigo-900">Why:</span> ${esc(ui.reason)}</p>` : ''}

      <details class="mb-4 group">
        <summary class="text-xs font-bold text-emerald-800 cursor-pointer select-none hover:text-indigo-900">Data that will be passed</summary>
        <pre class="mt-2 bg-white border border-indigo-100 rounded-lg p-3 text-xs text-gray-600 overflow-x-auto max-h-40 overflow-y-auto whitespace-pre-wrap break-words">${esc(payloadPreview)}</pre>
      </details>

      <div class="flex items-center gap-2" data-handoff-actions>
        <button type="button" data-handoff-approve
          class="btn-golive px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Approve Handoff
        </button>
        <button type="button" data-handoff-decline
          class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Decline
        </button>
      </div>
      <p class="hidden mt-1 text-xs font-semibold text-emerald-800" data-handoff-status></p>
    `;

    function settle(statusText) {
      el.querySelectorAll('[data-handoff-approve], [data-handoff-decline]').forEach((b) => { b.disabled = true; });
      const status = el.querySelector('[data-handoff-status]');
      status.textContent = statusText;
      status.classList.remove('hidden');
    }

    el.addEventListener('click', (e) => {
      const approve = e.target.closest('[data-handoff-approve]');
      const decline = e.target.closest('[data-handoff-decline]');
      if (!approve && !decline) return;
      const approved = Boolean(approve);
      settle(approved ? `Handoff approved — ${targetName} is working in the background…` : 'Handoff declined.');
      el.dispatchEvent(new CustomEvent('handoff:response', {
        bubbles: true,
        detail: {
          approved,
          targetAssistantName: targetName,
          targetRoleKey: typeof ui.targetRoleKey === 'string' ? ui.targetRoleKey : null,
          reason: typeof ui.reason === 'string' ? ui.reason : null,
          payloadToPass: payload,
        },
      }));
    });

    return el;
  }

  register('handoff_proposal', renderHandoffProposalCard);
  // Alias for callers/routes that use the PascalCase component name as the type key.
  register('HandoffProposalCard', renderHandoffProposalCard);

  // ── Built-in: Discovery Campaign Proposal Card ──────────────────────────────
  // Renderer for the lead-qualifier route's outbound-search wire shape
  // (chat-orchestrator.ts): { type: 'discovery_campaign_proposal', name, idea,
  //   cadence: 'one_off'|'daily'|'weekly', rationale?,
  //   guardrails?: { maxLeadsPerRun?, negativeKeywords?: string[],
  //                  requireHumanApproval?: boolean } }
  //
  // The whole point of this card is that the assistant STOPS here. Approving saves the search
  // as a DRAFT — it spends nothing and finds nothing until the user starts it from the Signal
  // Inbox. A run costs real money per run and emails real strangers downstream, so nothing may
  // begin on the strength of a model's judgement plus one click in a chat window.
  //
  // Indigo/purple, matching HandoffProposalCard: in this transcript's visual language that means
  // "an action awaiting your approval", not a finished deliverable (the emerald cards).
  //
  // Approve dispatches a bubbling 'discovery:create' CustomEvent — chat-session.js owns the call
  // because it is what knows the assistantId; the renderer only ever receives `ui`. detail.respond
  // is how the outcome gets back here, since a create can fail (no session, no such assistant) and
  // a card that always claims success is worse than no card.
  function renderDiscoveryCampaignProposalCard(ui, esc) {
    const CADENCE_LABEL = {
      one_off: 'Runs once, when you start it',
      daily: 'Every day at 08:00 UTC, once started',
      weekly: 'Every week, once started',
    };
    const cadence = typeof ui.cadence === 'string' && CADENCE_LABEL[ui.cadence] ? ui.cadence : 'one_off';
    const idea = typeof ui.idea === 'string' ? ui.idea.trim() : '';
    const name = typeof ui.name === 'string' && ui.name.trim() ? ui.name.trim() : 'Untitled search';
    const g = (ui.guardrails && typeof ui.guardrails === 'object') ? ui.guardrails : {};

    // Only state limits the proposal actually set. Printing the table defaults here would be
    // inventing numbers the server was never told, which the user would then read as a promise.
    //
    // maxCostGbpPerRun is deliberately NOT shown, and no longer proposable. It is a ceiling on OUR
    // Serper spend (£0.001/call, so maxSearchCallsPerRun caps a run at ~£0.10 long before any £
    // figure binds) — never the user's money, and nothing bills it to them. Rendering it put a
    // pound sign on a card whose whole job is informed consent, and every user read it as a price.
    const limits = [];
    if (typeof g.maxLeadsPerRun === 'number') limits.push(`Up to ${esc(String(g.maxLeadsPerRun))} leads per run`);
    if (Array.isArray(g.negativeKeywords) && g.negativeKeywords.length) {
      limits.push(`Excluding: ${esc(g.negativeKeywords.filter((k) => typeof k === 'string').join(', '))}`);
    }
    if (g.requireHumanApproval !== false) limits.push('You review every lead before any outreach');

    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <div class="flex items-start gap-3 mb-3">
        <div class="w-10 h-10 bg-indigo-100 rounded-lg flex items-center justify-center text-xl shrink-0">🔍</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">New search · Approval needed</p>
          <p class="font-bold text-gray-900 truncate">${esc(name)}</p>
        </div>
      </div>

      ${idea ? `
        <p class="text-xs font-bold text-indigo-700 uppercase tracking-wide mb-1">Who I'll look for</p>
        <p class="text-sm text-gray-700 mb-3 whitespace-pre-wrap break-words">${esc(idea)}</p>` : ''}

      ${ui.rationale ? `
        <p class="text-sm text-gray-700 mb-3"><span class="font-bold text-indigo-900">Why:</span> ${esc(ui.rationale)}</p>` : ''}

      <ul class="mb-4 space-y-1">
        <li class="text-xs text-gray-600">• ${esc(CADENCE_LABEL[cadence])}</li>
        ${limits.map((l) => `<li class="text-xs text-gray-600">• ${l}</li>`).join('')}
      </ul>

      <div class="flex items-center gap-2" data-dcp-actions>
        <button type="button" data-dcp-approve
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Save this search
        </button>
        <button type="button" data-dcp-decline
          class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Not this one
        </button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-dcp-status></p>
    `;

    const status = el.querySelector('[data-dcp-status]');
    function say(text, tone) {
      status.textContent = text;
      status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`;
    }
    function setBusy(busy) {
      el.querySelectorAll('[data-dcp-approve], [data-dcp-decline]').forEach((b) => { b.disabled = busy; });
    }

    el.addEventListener('click', (e) => {
      const approve = e.target.closest('[data-dcp-approve]');
      const decline = e.target.closest('[data-dcp-decline]');
      if (!approve && !decline) return;

      if (decline) {
        setBusy(true);
        say('Search declined.');
        return;
      }

      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('discovery:create', {
        bubbles: true,
        detail: {
          name,
          idea,
          cadence,
          guardrails: g,
          // Re-enabling on failure is the point: a transient error must leave the user able to
          // try again rather than stranding an approved proposal with two dead buttons.
          respond({ ok, deduped, error }) {
            if (ok) {
              // Tab name must match assistant-dashboard-registry.js `signalInbox.label` — it has
              // been renamed once already ("Signal Inbox" → "Searches"). Pinned by
              // tests/lead-prompt-surfaces.test.ts so this copy cannot drift off the tab silently.
              say(deduped
                ? 'Already saved — it is in your Searches tab.'
                : 'Saved as a draft — press "Start search" on it in your Searches tab.');
              return;
            }
            setBusy(false);
            say(error || 'Could not save that search — please try again.', 'error');
          },
        },
      }));
    });

    return el;
  }

  register('discovery_campaign_proposal', renderDiscoveryCampaignProposalCard);
  register('DiscoveryCampaignProposalCard', renderDiscoveryCampaignProposalCard);

  // ── Built-in: Campaign Strategy Proposal Card ───────────────────────────────
  // Renderer for the campaign_orchestrator route's wire shape (chat-orchestrator.ts):
  //   { type: 'campaign_strategy_proposal', objective, outcomeMetric, targetValue?,
  //     maxWorkItems?, endsAt?, rationale?, campaignId?,
  //     orders?: [{ action, assignedRole, quantity?, angle?, audience?, idea?, discoveryCampaignId? }] }
  //
  // Two modes. Without campaignId it saves a NEW draft campaign with its plan attached; with one it
  // files more work for a campaign that already exists. Either way the briefs become a PENDING plan
  // the user approves on the Campaigns tab — the card itself never places an order (§9.1).
  //
  // Same indigo "awaiting your approval" language as the discovery card above, and for the same
  // reason: approving here SAVES A DRAFT. It commissions nothing, spends nothing and briefs
  // nobody until the user presses Start on the Campaigns tab, with the numbers in front of them.
  // A campaign is the largest blast radius in the product — it can put work into three other
  // assistants at once — so a model's judgement plus one click in a chat window is not enough.
  //
  // ⚠️ NO £ FIGURE APPEARS ON THIS CARD, EVER. Not "£0", not "no cost". Phase 1 campaigns spend
  // capacity, not money, and discovery-spend-cap-is-operator-only is the receipt: a pound sign on
  // a card IS a price to whoever reads it, whatever we meant by it. Work is counted in tasks.
  // Pictures named on a campaign card (§9.3): [{ id, name }] → only positive integer ids, each with
  // a display name. The SERVER checks every id against the org's own library and reports what it
  // actually attached, so a name here is a label for the user, never the authority.
  function campaignCardAssets(list) {
    return (Array.isArray(list) ? list : [])
      .map((a) => ({ id: Number(a && a.id), name: a && typeof a.name === 'string' ? a.name.trim().slice(0, 80) : '' }))
      .filter((a) => Number.isInteger(a.id) && a.id > 0)
      .slice(0, 30);
  }

  function renderCampaignStrategyProposalCard(ui, esc) {
    const C = window.CampaignConstants;
    // Named for the user, not for the schema. "lead_qualifier" on a card is an internal identifier
    // leaking into a founder's inbox; these match the catalog names in db/seed-catalog.ts.
    const ROLE_LABEL = {
      social_media_manager: 'Social Media Assistant',
      blog_writer: 'Blog Writing Assistant',
      lead_qualifier: 'Lead Generation Assistant',
      newsletter_editor: 'Email Marketing Assistant',
      brand_designer: 'Brand Designer',
      video_producer: 'Video Producer',
      human: 'A person on your team',
    };

    const objective = typeof ui.objective === 'string' ? ui.objective.trim() : '';
    const rationale = typeof ui.rationale === 'string' ? ui.rationale.trim() : '';
    const outcomeMetricRaw = typeof ui.outcomeMetric === 'string' ? ui.outcomeMetric : '';
    const targetValue = Number.isFinite(Number(ui.targetValue)) ? Number(ui.targetValue) : null;
    const maxWorkItems = Number.isFinite(Number(ui.maxWorkItems)) ? Number(ui.maxWorkItems) : null;
    const campaignId = Number.isInteger(Number(ui.campaignId)) && Number(ui.campaignId) > 0 ? Number(ui.campaignId) : null;
    // Who it is for (§9.2). Shown as well as sent: the user is approving an audience, and an
    // audience saved without being seen is a decision made for them.
    const aud = ui.audience && typeof ui.audience === 'object' ? ui.audience : null;
    const persona = aud && typeof aud.persona === 'string' ? aud.persona.trim() : '';
    const audDesc = aud && typeof aud.description === 'string' ? aud.description.trim() : '';
    const excludeDomains = aud && Array.isArray(aud.excludeDomains)
      ? aud.excludeDomains.filter((d) => typeof d === 'string' && d.trim()).map((d) => d.trim()) : [];
    const tone = typeof ui.tone === 'string' ? ui.tone.trim().slice(0, 300) : '';
    const attach = campaignCardAssets(ui.attachAssets);
    // §9.4. The umbrella is shown by id only on purpose — the card cannot see campaign names, and
    // the server refuses an umbrella that is not this assistant's, or that would nest two deep.
    const parentId = Number.isInteger(Number(ui.parentCampaignId)) && Number(ui.parentCampaignId) > 0 ? Number(ui.parentCampaignId) : null;
    const alwaysOn = ui.alwaysOn === true;
    // The stage (§9.6). An unknown value falls back to the default rather than being shown raw.
    const stage = C && C.funnelStages.indexOf(ui.funnelStage) !== -1 ? ui.funnelStage : (C ? C.defaultFunnelStage : 'conversion');
    // An explicit choice wins; otherwise the stage decides — the same default the server applies
    // (defaultExcludeCustomers): retention is aimed AT customers, everything else leaves them out.
    const excludeCustomers = typeof ui.excludeExistingCustomers === 'boolean'
      ? ui.excludeExistingCustomers : stage !== 'retention';
    // The card shows the outcome the SERVER will save: one the stage allows, else the stage's
    // default (outcomeForStage). Showing the model's choice when the server will replace it would
    // have the user approve a measure the campaign never uses.
    const allowedOutcomes = C ? C.stageOutcomes(stage) : ['leads'];
    const outcomeMetric = allowedOutcomes.indexOf(outcomeMetricRaw) !== -1 ? outcomeMetricRaw : allowedOutcomes[0];
    const outcomeLabel = C ? C.outcomeLabel(outcomeMetric) : outcomeMetric;

    // Only render orders the client can name. An unknown action or role means the model invented
    // one, and listing it would promise the user work no assistant will ever be asked to do.
    //
    // The orders SENT are exactly the orders SHOWN: `raw` rides along with each rendered row, so an
    // order the card hid can never be saved behind the user's back. The server re-validates all of it.
    const actionSpec = (a) => (C && Array.isArray(C.orderActions) ? C.orderActions.find((x) => x.key === a) : null);
    // Which raw items the SERVER will actually place (campaign-plan.ts normalisePlanOrders): one it
    // can name, whose "after" — if any — points backwards at an item that itself survives. Computed
    // once so the list, the "waits until" note and the task total all agree with what approving does.
    const rawOrders = Array.isArray(ui.orders) ? ui.orders : [];
    const survives = [];
    rawOrders.forEach((r, i) => {
      const shown = !!(r && typeof r === 'object' && ROLE_LABEL[r.assignedRole] && actionSpec(r.action));
      const a = Math.floor(Number(r && r.after));
      const waitsBack = Number.isInteger(a) && a >= 1 && a <= i;
      survives.push(shown && (!waitsBack || survives[a - 1]));
    });
    const orders = (Array.isArray(ui.orders) ? ui.orders : [])
      .filter((o) => o && typeof o === 'object' && ROLE_LABEL[o.assignedRole] && actionSpec(o.action))
      .map((o) => {
        const spec = actionSpec(o.action);
        // Same rule as the server's normalisePlanOrders: no quantity means the action's default
        // (four emails, one post), so the card prices exactly what approving will commit.
        const qty = !spec.takesQuantity ? 1
          : Number.isFinite(Number(o.quantity)) && o.quantity !== null && o.quantity !== ''
            ? Math.max(1, Math.min(spec.maxQuantity, Math.floor(Number(o.quantity))))
            : (spec.defaultQuantity || 1);
        const detail = [o.angle, o.idea, o.task, o.hypothesis, o.show, o.headline, o.videoMessage].find((v) => typeof v === 'string' && v.trim());
        // An A/B test (§9.8) shows BOTH angles — the user is approving a comparison, not one post.
        const testNote = o.action === 'ab_test_posts' && typeof o.angleA === 'string' && typeof o.angleB === 'string'
          ? `A: ${o.angleA.trim()} · B: ${o.angleB.trim()} — per angle, every post still comes to you`
          : '';
        const forWho = typeof o.audience === 'string' && o.audience.trim() ? o.audience.trim() : '';
        // An email order says who gets the emails and that nothing is sent (§9.7) — approving a
        // card that silently meant "email everyone who signs up" would be a decision made for them.
        const emailNote = o.action === 'draft_email_campaign'
          ? (o.emailTrigger === 'custom'
            ? 'Emails you send to a group yourself — saved as drafts, nothing sent'
            : o.emailTrigger === 'form'
              ? 'A follow-up for people who sign up through a form — saved switched off'
              : 'Saved in Email Studio, switched off — nothing is sent until you say')
          : '';
        // Pictures (Brand Designer, Phase 3) say where the choice happens and that AI waits for a
        // click — approving this plan must not read as approving an AI-credit spend.
        const sources = Array.isArray(o.sources) ? o.sources : null;
        const pictureNote = o.action === 'commission_visuals'
          ? `${sources && !sources.some((x) => x === 'ai_image' || x === 'ai_video') ? 'Stock and branded cards, made straight away' : 'Stock and branded cards straight away; AI images and video only when you ask for options on its Briefs tab'} — you choose; the picture joins this campaign`
          : '';
        // A video (Video Producer, Phase 7) says the plan is free and the making is a later click.
        const videoNote = o.action === 'commission_video'
          ? 'Storyboard planned straight away, free — you make the video from the Videos tab, where the tasks it uses are shown first'
          : '';
        // A person's task (§9.5) names who, says nothing is sent to them, and shows what waits.
        const humanNote = o.action === 'request_human_task'
          ? `${typeof o.assignee === 'string' && o.assignee.trim() ? o.assignee.trim() : 'Someone on your team'}${typeof o.dueDate === 'string' && o.dueDate ? ` · due ${o.dueDate}` : ''} — you tell them; nothing is sent${o.fileIn === 'jira' || o.fileIn === 'asana' ? ` · also filed as a ${o.fileIn === 'jira' ? 'Jira' : 'Asana'} ticket` : ''}`
          : '';
        // Named, not numbered: the card hides items it cannot show, so a bare "item 4" would not
        // match anything the user can see. Same positions as the server (raw list, backwards only).
        const rawIdx = rawOrders.indexOf(o);
        const skipped = !survives[rawIdx];
        const afterN = Math.floor(Number(o.after));
        const prereq = Number.isInteger(afterN) && afterN >= 1 && afterN <= rawIdx ? rawOrders[afterN - 1] : null;
        const afterNote = skipped
          ? 'Waits for something that cannot be done, so it will be skipped'
          : prereq
            ? `Waits until: ${actionSpec(prereq.action).label}${typeof prereq.assignee === 'string' && prereq.assignee ? ` (${prereq.assignee})` : ''}`
            : '';
        return {
          raw: o,
          label: spec.label,
          role: ROLE_LABEL[o.assignedRole],
          qty: qty > 1 ? qty : null,
          detail: detail ? String(detail).trim() : '',
          forWho,
          emailNote,
          // Same line on the card as the picture note — one is never both.
          pictureNote: pictureNote || videoNote,
          humanNote,
          testNote,
          afterNote,
          skipped,
          tasks: (spec.workItemsPerUnit || 0) * qty,
        };
      });
    // Skipped items are listed (so the user sees them) but neither priced nor sent.
    const planTasks = orders.reduce((n, o) => n + (o.skipped ? 0 : o.tasks), 0);
    // What is SENT: only the items that survive, with each "after" rewritten from the model's raw
    // position to the position in THIS list. Sending the raw "after" against a filtered list would
    // point every later item at the wrong one — the server counts positions in what it receives.
    const sentPosByRaw = new Map();
    const sendOrders = [];
    orders.forEach((o) => {
      if (o.skipped) return;
      const rawIdx = rawOrders.indexOf(o.raw);
      const a = Math.floor(Number(o.raw.after));
      const copy = Object.assign({}, o.raw);
      delete copy.after;
      if (Number.isInteger(a) && a >= 1 && a <= rawIdx && sentPosByRaw.has(a)) copy.after = sentPosByRaw.get(a);
      sendOrders.push(copy);
      sentPosByRaw.set(rawIdx + 1, sendOrders.length);
    });

    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <div class="flex items-start gap-3 mb-3">
        <div class="w-10 h-10 bg-indigo-100 rounded-lg flex items-center justify-center text-xl shrink-0">🎯</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">${campaignId ? 'More work for a campaign' : 'Campaign plan'} · Approval needed</p>
          <p class="font-bold text-gray-900 break-words">${esc(objective || 'Untitled campaign')}</p>
        </div>
      </div>

      ${rationale ? `
        <p class="text-sm text-gray-700 mb-3"><span class="font-bold text-indigo-900">Why:</span> ${esc(rationale)}</p>` : ''}

      ${!campaignId ? `
        <p class="text-sm text-gray-700 mb-1"><span class="font-bold text-indigo-900">Stage:</span>
          ${esc(C ? C.stageLabel(stage) : stage)}${C && C.stageDescription(stage) ? ` — ${esc(C.stageDescription(stage).toLowerCase())}` : ''}</p>
        <p class="text-sm text-gray-700 mb-1 break-words"><span class="font-bold text-indigo-900">For:</span>
          ${persona || audDesc ? `${esc(persona)}${persona && audDesc ? ' — ' : ''}${esc(audDesc)}` : '<span class="text-amber-700">no audience given yet</span>'}</p>
        ${tone ? `<p class="text-sm text-gray-700 mb-1 break-words"><span class="font-bold text-indigo-900">Tone:</span> ${esc(tone)}</p>` : ''}
        ${alwaysOn ? '<p class="text-sm text-gray-700 mb-1"><span class="font-bold text-indigo-900">Always on</span> — business as usual, no end date</p>' : ''}
        <p class="text-sm text-gray-700 mb-1"><span class="font-bold text-indigo-900">Your usual posts</span> — social: ${escapeHtml(USUAL_POSTING_WORDS[(usualPostingOf(ui) || {}).social || 'make_way'])}; articles: ${escapeHtml(USUAL_POSTING_WORDS[(usualPostingOf(ui) || {}).blog || 'make_way'])}</p>
        ${parentId ? `<p class="text-sm text-gray-700 mb-1"><span class="font-bold text-indigo-900">Inside umbrella:</span> campaign #${esc(String(parentId))}</p>` : ''}
        ${attach.length ? `<p class="text-sm text-gray-700 mb-1 break-words"><span class="font-bold text-indigo-900">Pictures:</span> ${esc(attach.map((a) => a.name || `#${a.id}`).join(', '))}</p>` : ''}
        <p class="text-xs mb-3 ${excludeCustomers ? 'text-gray-600' : 'text-amber-700 font-bold'}">
          ${excludeCustomers
            ? `Leaves out companies you have marked as won${excludeDomains.length ? `, plus ${esc(String(excludeDomains.length))} more you named` : ''}.`
            : 'Includes your existing customers — for a campaign aimed at them.'}
        </p>` : ''}

      ${orders.length ? `
        <p class="text-xs font-bold text-indigo-700 uppercase tracking-wide mb-1">Who I'd brief</p>
        <ul class="mb-3 space-y-1">
          ${orders.map((o) => `
            <li class="text-xs text-gray-600">• ${esc(o.label)}${o.qty ? ` ×${esc(String(o.qty))}` : ''} — ${esc(o.role)}${o.detail ? `<span class="block pl-3 text-gray-500 italic break-words">${esc(o.detail)}</span>` : ''}${o.forWho ? `<span class="block pl-3 text-gray-500 break-words">For: ${esc(o.forWho)}</span>` : ''}${o.emailNote ? `<span class="block pl-3 text-gray-500 break-words">${esc(o.emailNote)}</span>` : ''}${o.pictureNote ? `<span class="block pl-3 text-gray-500 break-words">${esc(o.pictureNote)}</span>` : ''}${o.humanNote ? `<span class="block pl-3 text-gray-500 break-words">${esc(o.humanNote)}</span>` : ''}${o.testNote ? `<span class="block pl-3 text-gray-500 break-words">${esc(o.testNote)}</span>` : ''}${o.afterNote ? `<span class="block pl-3 text-gray-500">${esc(o.afterNote)}</span>` : ''}</li>
          `).join('')}
        </ul>` : ''}

      <ul class="mb-4 space-y-1">
        ${campaignId ? '' /* the campaign's own measure is not on the wire — a default here would misstate it */ : `<li class="text-xs text-gray-600">• Counts ${esc(String(outcomeLabel).toLowerCase())}${targetValue ? `, aiming for ${esc(String(targetValue))}` : ''}</li>`}
        ${!campaignId && maxWorkItems ? `<li class="text-xs text-gray-600">• Uses at most ${esc(String(maxWorkItems))} tasks from your monthly allowance</li>` : ''}
        ${planTasks ? `<li class="text-xs text-gray-600">• ${campaignId ? 'These briefs use' : 'The first briefs use'} ${esc(String(planTasks))} tasks from your monthly allowance</li>` : ''}
        <li class="text-xs text-gray-600">• Nothing is briefed until you approve the plan on the Campaigns tab</li>
        <li class="text-xs text-gray-600">• You approve every piece of work before it goes out</li>
      </ul>

      <div class="flex items-center gap-2" data-csp-actions>
        <button type="button" data-csp-approve
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          ${campaignId ? 'Save this plan' : 'Save this campaign'}
        </button>
        <button type="button" data-csp-decline
          class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Not this one
        </button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-csp-status></p>
    `;

    const status = el.querySelector('[data-csp-status]');
    function say(text, tone) {
      status.textContent = text;
      status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`;
    }
    function setBusy(busy) {
      el.querySelectorAll('[data-csp-approve], [data-csp-decline]').forEach((b) => { b.disabled = busy; });
    }

    el.addEventListener('click', (e) => {
      const approve = e.target.closest('[data-csp-approve]');
      const decline = e.target.closest('[data-csp-decline]');
      if (!approve && !decline) return;

      if (decline) {
        setBusy(true);
        say('Plan declined.');
        return;
      }
      if (campaignId) {
        if (!orders.length) {
          setBusy(true);
          say('This plan has no work an assistant can do, so there is nothing to save.', 'error');
          return;
        }
        setBusy(true);
        say('Saving…');
        el.dispatchEvent(new CustomEvent('campaign:proposePlan', {
          bubbles: true,
          detail: {
            campaignId,
            orders: sendOrders,
            respond({ ok, error }) {
              if (ok) {
                say('Plan saved — approve it on that campaign in your Campaigns tab to brief your assistants.');
                return;
              }
              setBusy(false);
              say(error || 'Could not save that plan — please try again.', 'error');
            },
          },
        }));
        return;
      }

      if (!objective) {
        setBusy(true);
        say('This plan has no objective, so it cannot be saved.', 'error');
        return;
      }

      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('campaign:create', {
        bubbles: true,
        detail: {
          objective,
          outcomeMetric,
          targetValue,
          maxWorkItems,
          endsAt: typeof ui.endsAt === 'string' ? ui.endsAt : null,
          audience: aud ? { persona, description: audDesc, excludeDomains } : null,
          funnelStage: stage,
          tone: tone || null,
          attachAssetIds: attach.map((a) => a.id),
          parentCampaignId: parentId,
          alwaysOn,
          usualPosting: usualPostingOf(ui),
          // Always-on campaigns have no end date — never send one alongside.
          ...(alwaysOn ? { endsAt: null } : {}),
          excludeExistingCustomers: excludeCustomers,
          orders: sendOrders,
          // The success line is built from the SERVER's answer, never from the model's intent —
          // chat-claims-drafts-it-never-saved is a reply that announced drafts which were never
          // written. Re-enabling on failure lets a transient error be retried instead of
          // stranding an approved plan behind two dead buttons.
          respond({ ok, deduped, error }) {
            if (ok) {
              // Tab name must match assistant-dashboard-registry.js `campaignsTab.label` and the
              // chat-orchestrator system prompt. Pinned by tests/campaign-prompt-surfaces.test.ts
              // so this copy cannot drift off the tab silently.
              say(deduped
                ? 'Already saved — it is in your Campaigns tab.'
                : (orders.length
                  ? 'Saved as a draft with its plan — press "Approve plan & start" on it in your Campaigns tab to begin.'
                  : 'Saved as a draft — press "Start" on it in your Campaigns tab to begin.'));
              return;
            }
            setBusy(false);
            say(error || 'Could not save that campaign — please try again.', 'error');
          },
        },
      }));
    });

    return el;
  }

  register('campaign_strategy_proposal', renderCampaignStrategyProposalCard);
  register('CampaignStrategyProposalCard', renderCampaignStrategyProposalCard);

  // ── Built-in: Campaign Edit Proposal Card ───────────────────────────────────
  // { type: 'campaign_edit_proposal', campaignId, objective?, outcomeMetric?, targetValue?, endsAt? }
  //
  // The chat twin of the row's "Edit" button (§9.0 — every capability is reachable both ways).
  // ⚠️ It carries NO budget field and never will: a chat turn may not raise a ceiling (§1.3), and
  // campaigns.ts refuses budget fields on the viaChat path even if a crafted card sent them.
  function renderCampaignEditProposalCard(ui, esc) {
    const C = window.CampaignConstants;
    const campaignId = Number.isInteger(Number(ui.campaignId)) && Number(ui.campaignId) > 0 ? Number(ui.campaignId) : null;
    const changes = {};
    const rows = [];
    if (typeof ui.objective === 'string' && ui.objective.trim()) {
      changes.objective = ui.objective.trim();
      rows.push(['Objective', changes.objective]);
    }
    if (C && C.funnelStages.indexOf(ui.funnelStage) !== -1) {
      changes.funnelStage = ui.funnelStage;
      rows.push(['Stage', C.stageLabel(ui.funnelStage)]);
    }
    if (typeof ui.outcomeMetric === 'string' && C && C.selectableOutcomes.indexOf(ui.outcomeMetric) !== -1) {
      changes.outcomeMetric = ui.outcomeMetric;
      rows.push(['Counts', C.outcomeLabel(ui.outcomeMetric)]);
    }
    if (Number.isFinite(Number(ui.targetValue)) && Number(ui.targetValue) > 0) {
      changes.targetValue = Math.floor(Number(ui.targetValue));
      rows.push(['Aiming for', String(changes.targetValue)]);
    }
    if (typeof ui.endsAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ui.endsAt)) {
      changes.endsAt = ui.endsAt;
      rows.push(['Ends', ui.endsAt]);
    }
    const a = ui.audience && typeof ui.audience === 'object' ? ui.audience : null;
    if (a) {
      const persona = typeof a.persona === 'string' ? a.persona.trim() : '';
      const description = typeof a.description === 'string' ? a.description.trim() : '';
      const excludeDomains = Array.isArray(a.excludeDomains) ? a.excludeDomains.filter((d) => typeof d === 'string' && d.trim()) : [];
      if (persona || description || excludeDomains.length) {
        changes.audience = { persona, description, excludeDomains };
        if (persona || description) rows.push(['For', `${persona}${persona && description ? ' — ' : ''}${description}`]);
        // The server MERGES these on the chat path, so the card says "also" — it never replaces
        // the list the user typed on the tab.
        if (excludeDomains.length) rows.push(['Also leave out', excludeDomains.join(', ')]);
      }
    }
    if (typeof ui.tone === 'string' && ui.tone.trim()) {
      changes.tone = ui.tone.trim().slice(0, 300);
      rows.push(['Tone', changes.tone]);
    }
    const addPics = campaignCardAssets(ui.attachAssets);
    const removePics = campaignCardAssets(ui.detachAssets);
    if (addPics.length) {
      changes.attachAssetIds = addPics.map((a) => a.id);
      rows.push(['Add pictures', addPics.map((a) => a.name || `#${a.id}`).join(', ')]);
    }
    if (removePics.length) {
      changes.detachAssetIds = removePics.map((a) => a.id);
      rows.push(['Remove pictures', removePics.map((a) => a.name || `#${a.id}`).join(', ')]);
    }
    if (ui.parentCampaignId !== undefined && ui.parentCampaignId !== null && Number.isInteger(Number(ui.parentCampaignId)) && Number(ui.parentCampaignId) >= 0) {
      changes.parentCampaignId = Number(ui.parentCampaignId);
      rows.push(['Umbrella', changes.parentCampaignId ? `inside campaign #${changes.parentCampaignId}` : 'taken out of its umbrella']);
    }
    if (typeof ui.alwaysOn === 'boolean') {
      changes.alwaysOn = ui.alwaysOn;
      rows.push(['Always on', ui.alwaysOn ? 'yes — no end date' : 'no']);
    }
    const usual = usualPostingOf(ui);
    if (usual) {
      changes.usualPosting = usual;
      if (usual.social) rows.push(['Usual social posts', USUAL_POSTING_WORDS[usual.social]]);
      if (usual.blog) rows.push(['Usual articles', USUAL_POSTING_WORDS[usual.blog]]);
    }
    // Only ever ON from a card (§9.0). A card carrying false shows nothing and sends nothing.
    if (ui.excludeExistingCustomers === true) {
      changes.excludeExistingCustomers = true;
      rows.push(['Existing customers', 'left out of lead searches']);
    }

    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <div class="flex items-start gap-3 mb-3">
        <div class="w-10 h-10 bg-indigo-100 rounded-lg flex items-center justify-center text-xl shrink-0">✏️</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Change a campaign · Approval needed</p>
          <p class="font-bold text-gray-900">Proposed changes</p>
        </div>
      </div>
      ${rows.length ? `
        <ul class="mb-4 space-y-1">
          ${rows.map(([k, v]) => `<li class="text-xs text-gray-600 break-words"><span class="font-bold text-gray-700">${esc(k)}:</span> ${esc(v)}</li>`).join('')}
        </ul>` : '<p class="text-xs text-gray-500 mb-4">There is nothing here to change.</p>'}
      <div class="flex items-center gap-2">
        <button type="button" data-cep-approve ${rows.length && campaignId ? '' : 'disabled'}
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Save these changes
        </button>
        <button type="button" data-cep-decline
          class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Not now
        </button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-cep-status></p>
    `;

    const status = el.querySelector('[data-cep-status]');
    function say(text, tone) {
      status.textContent = text;
      status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`;
    }
    function setBusy(busy) {
      el.querySelectorAll('[data-cep-approve], [data-cep-decline]').forEach((b) => { b.disabled = busy; });
    }

    el.addEventListener('click', (e) => {
      const approve = e.target.closest('[data-cep-approve]');
      const decline = e.target.closest('[data-cep-decline]');
      if (!approve && !decline) return;
      setBusy(true);
      if (decline) { say('Left as it is.'); return; }
      say('Saving…');
      el.dispatchEvent(new CustomEvent('campaign:edit', {
        bubbles: true,
        detail: {
          campaignId,
          changes,
          respond({ ok, error }) {
            if (ok) { say('Saved — the campaign in your Campaigns tab now shows these changes.'); return; }
            setBusy(false);
            say(error || 'Could not save those changes — please try again.', 'error');
          },
        },
      }));
    });

    return el;
  }

  register('campaign_edit_proposal', renderCampaignEditProposalCard);

  // ── Built-in: Campaign Task Update Card ─────────────────────────────────────
  // { type: 'campaign_task_update', orderId, outcome: 'done'|'wont_happen', note? }
  //
  // The chat twin of a task's "Mark done" / "Won't happen" buttons on the Campaigns tab (§9.0).
  // The user confirms on the card; the click performs campaigns.ts complete_task. "Won't happen"
  // says outright that it cancels the work waiting on the task — that is the consequence the user
  // is approving.
  function renderCampaignTaskUpdateCard(ui, esc) {
    const orderId = Number.isInteger(Number(ui.orderId)) && Number(ui.orderId) > 0 ? Number(ui.orderId) : null;
    const outcome = ui.outcome === 'wont_happen' ? 'wont_happen' : 'done';
    const note = typeof ui.note === 'string' ? ui.note.trim().slice(0, 280) : '';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Campaign task · Confirm</p>
      <p class="font-bold text-gray-900 mt-1">${outcome === 'done' ? 'Mark this task done' : 'This task will not happen'}</p>
      ${note ? `<p class="text-sm text-gray-700 mt-1 break-words">${esc(note)}</p>` : ''}
      <p class="text-xs text-gray-600 mt-2">${outcome === 'done'
        ? 'Any work that was waiting for it starts now.'
        : 'Any work that was waiting for it is cancelled.'}</p>
      <div class="flex items-center gap-2 mt-3">
        <button type="button" data-ctu-confirm ${orderId ? '' : 'disabled'}
          class="${outcome === 'done' ? 'btn-primary' : 'btn-destructive'} px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          ${outcome === 'done' ? 'Mark done' : 'Confirm'}
        </button>
        <button type="button" data-ctu-cancel
          class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Not yet</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-ctu-status></p>`;
    const status = el.querySelector('[data-ctu-status]');
    const say = (text, tone) => {
      status.textContent = text;
      status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`;
    };
    const setBusy = (b) => el.querySelectorAll('[data-ctu-confirm], [data-ctu-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      const confirm = e.target.closest('[data-ctu-confirm]');
      const cancel = e.target.closest('[data-ctu-cancel]');
      if (!confirm && !cancel) return;
      setBusy(true);
      if (cancel) { say('Left open.'); return; }
      say('Saving…');
      el.dispatchEvent(new CustomEvent('campaign:taskUpdate', {
        bubbles: true,
        detail: {
          orderId, outcome, note,
          respond({ ok, error }) {
            if (ok) { say(outcome === 'done' ? 'Done — your Campaigns tab shows it.' : 'Recorded — your Campaigns tab shows it.'); return; }
            setBusy(false);
            say(error || 'Could not save that — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('campaign_task_update', renderCampaignTaskUpdateCard);

  // ── Built-in: Campaign Decision Restore Card ────────────────────────────────
  // { type: 'campaign_decision_restore', decisionId, title }
  //
  // The chat twin of "Restore to Review" under Decisions ▸ Archived. The click performs campaigns.ts
  // restore_decision; the status line is the server's own sentence, which says whether the figures
  // were counted again. Restoring approves nothing — the card says so, and so must the reply.
  function renderCampaignDecisionRestoreCard(ui, esc) {
    const decisionId = Number.isInteger(Number(ui.decisionId)) && Number(ui.decisionId) > 0 ? Number(ui.decisionId) : null;
    const title = typeof ui.title === 'string' ? ui.title.trim().slice(0, 300) : '';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Archived decision · Confirm</p>
      <p class="font-bold text-gray-900 mt-1 break-words">${esc(title || 'Restore this decision')}</p>
      <p class="text-xs text-gray-600 mt-2">It goes back to Decisions ▸ Review with a fresh expiry. Nothing is approved and no one is briefed until you approve it there.</p>
      <div class="flex items-center gap-2 mt-3">
        <button type="button" data-cdr-confirm ${decisionId ? '' : 'disabled'}
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Restore to Review</button>
        <button type="button" data-cdr-cancel
          class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Leave it archived</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-cdr-status></p>`;
    const status = el.querySelector('[data-cdr-status]');
    const say = (text, tone) => {
      status.textContent = text;
      status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`;
    };
    const setBusy = (b) => el.querySelectorAll('[data-cdr-confirm], [data-cdr-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      const confirm = e.target.closest('[data-cdr-confirm]');
      const cancel = e.target.closest('[data-cdr-cancel]');
      if (!confirm && !cancel) return;
      setBusy(true);
      if (cancel) { say('Left archived.'); return; }
      say('Restoring…');
      el.dispatchEvent(new CustomEvent('campaign:restoreDecision', {
        bubbles: true,
        detail: {
          decisionId,
          respond({ ok, error, message }) {
            if (ok) { say(message || 'Back in Decisions ▸ Review.'); return; }
            setBusy(false);
            say(error || 'Could not restore that — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('campaign_decision_restore', renderCampaignDecisionRestoreCard);

  // ── Built-in: Campaign Learning Proposal Card ───────────────────────────────
  // { type: 'campaign_learning_proposal', campaignId?, text, applyToDrafting? }
  //
  // The chat twin of "Keep" on a campaign's Summary (§9.8). The user can untick "also apply to
  // drafting" before saving — that part turns the lesson into a rule on other assistants, and the
  // card says so and says where to remove it.
  function renderCampaignLearningProposalCard(ui, esc) {
    const text = typeof ui.text === 'string' ? ui.text.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    const campaignId = Number.isInteger(Number(ui.campaignId)) && Number(ui.campaignId) > 0 ? Number(ui.campaignId) : null;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Keep a lesson · Approval needed</p>
      <p class="text-sm text-gray-900 mt-2 break-words">${text ? esc(text) : '<span class="text-amber-700">No lesson was written.</span>'}</p>
      ${campaignId ? `
        <label class="flex items-start gap-2 text-xs text-gray-700 mt-3">
          <input type="checkbox" data-clp-apply ${ui.applyToDrafting === true ? 'checked' : ''} class="mt-0.5">
          <span>Also make it a rule for the writing assistants this campaign briefed. You can remove it from each assistant's Do’s and don’ts card.</span>
        </label>` : ''}
      <p class="text-xs text-gray-600 mt-2">Your Campaign Assistant reads kept lessons whenever it plans a campaign.</p>
      <div class="flex items-center gap-2 mt-3">
        <button type="button" data-clp-save ${text ? '' : 'disabled'}
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Keep this lesson</button>
        <button type="button" data-clp-cancel
          class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-clp-status></p>`;
    const status = el.querySelector('[data-clp-status]');
    const say = (t, tone) => {
      status.textContent = t;
      status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`;
    };
    const setBusy = (b) => el.querySelectorAll('[data-clp-save], [data-clp-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      const save = e.target.closest('[data-clp-save]');
      const cancel = e.target.closest('[data-clp-cancel]');
      if (!save && !cancel) return;
      setBusy(true);
      if (cancel) { say('Not kept.'); return; }
      const apply = !!el.querySelector('[data-clp-apply]')?.checked;
      say('Saving…');
      el.dispatchEvent(new CustomEvent('campaign:saveLearning', {
        bubbles: true,
        detail: {
          campaignId, text, applyToDrafting: apply,
          respond({ ok, error, appliedTo }) {
            if (ok) {
              const n = Array.isArray(appliedTo) ? appliedTo.length : 0;
              say(apply
                ? (n ? `Kept, and added as a rule for ${n} ${n === 1 ? 'assistant' : 'assistants'}.` : 'Kept. No writing assistant was briefed by that campaign, so no rule was added.')
                : 'Kept — your Campaign Assistant will plan with it.');
              return;
            }
            setBusy(false);
            say(error || 'Could not save that — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('campaign_learning_proposal', renderCampaignLearningProposalCard);

  // ── Built-in: Visual Brief Proposal Card (Brand Designer) ──────────────────
  /** A handout's headed questions, as the cards show them. */
  function flyerSections(fc) {
    return (Array.isArray(fc.sections) ? fc.sections : []).filter((s) => s && typeof s === 'object')
      .map((s) => ({ heading: typeof s.heading === 'string' ? s.heading.trim() : '', questions: (Array.isArray(s.questions) ? s.questions : []).filter((q) => typeof q === 'string' && q.trim()).map((q) => q.trim()) }))
      .filter((s) => s.questions.length);
  }

  // { type: 'visual_brief_proposal', title, message?, headline?, mood?, mustInclude?, mustAvoid?,
  //   purpose?, aspectRatio?, sources?: string[], dueDate? }
  //
  // The chat twin of "New brief" on the Briefs tab — same server action (brand-briefs.ts create).
  // ⚠️ A card may only MAKE OPTIONS when every source is free. A brief that includes AI images is
  // saved here and its round is started on the Briefs tab, where the button states the credit cost:
  // a chat turn never spends (the Campaign Assistant's rule, and the user's).
  function renderVisualBriefProposalCard(ui, esc) {
    const clean = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
    const brief = {
      title: clean(ui.title, 120), message: clean(ui.message, 1000), headline: clean(ui.headline, 120),
      mood: clean(ui.mood, 300), mustInclude: clean(ui.mustInclude, 500), mustAvoid: clean(ui.mustAvoid, 500),
      purpose: clean(ui.purpose, 40), aspectRatio: clean(ui.aspectRatio, 8),
      sources: Array.isArray(ui.sources) ? ui.sources.filter((x) => ['stock', 'ai_image', 'brand_card', 'stock_video', 'ai_video'].includes(x)) : ['stock', 'ai_image', 'brand_card'],
      waitingOn: clean(ui.waitingOn, 120),
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(ui.dueDate || '')) ? String(ui.dueDate) : '',
    };
    // A printed flyer (docs/brand-designer-flyers-plan.md §3.6). Only the words the model may write
    // are carried — contact details, the QR link and the offer are filled from the business's own
    // records on the server, never from a chat turn.
    const flyer = brief.purpose === 'flyer';
    if (flyer) {
      const fc = ui.flyerContent && typeof ui.flyerContent === 'object' ? ui.flyerContent : {};
      brief.paperSize = ['A5', 'A4', 'A6', 'DL'].includes(ui.paperSize) ? ui.paperSize : 'A5';
      brief.flyerContent = clean(fc.headline, 80) ? {
        headline: clean(fc.headline, 80), subheading: clean(fc.subheading, 160),
        points: (Array.isArray(fc.points) ? fc.points : []).map((p) => clean(p, 110)).filter(Boolean).slice(0, 3),
        callToAction: clean(fc.callToAction, 80), dateLine: clean(fc.dateLine, 80),
        // A handout's questions (Fix pipeline #138). The server checks and limits them; nothing is cut here.
        ...(Array.isArray(fc.sections) && fc.sections.length ? { sections: flyerSections(fc), writingSpace: fc.writingSpace !== false } : {}),
        ...(clean(fc.intro, 5000) ? { intro: clean(fc.intro, 5000) } : {}),
        ...(clean(fc.closing, 5000) ? { closing: clean(fc.closing, 5000) } : {}),
      } : null;
      brief.sources = brief.sources.filter((x) => x === 'stock' || x === 'ai_image');
      delete brief.aspectRatio;
    } else if (!brief.sources.length) brief.sources = ['stock', 'brand_card'];
    // Free = no AI image AND no AI video (PAID_SOURCES in visual-brief-vocab.ts).
    const free = !brief.sources.some((x) => x === 'ai_image' || x === 'ai_video');
    const SOURCE = { stock: 'Stock photos', ai_image: 'AI images', brand_card: 'Branded cards', stock_video: 'Stock videos', ai_video: 'AI video' };
    const row = (label, v) => (v ? `<p class="text-xs text-gray-700 mt-1"><span class="font-bold">${label}:</span> ${esc(v)}</p>` : '');
    const runnable = !!brief.title && !!(brief.message || brief.headline || (flyer && brief.flyerContent));
    // A flyer round needs its words saved; without them the card only saves the brief.
    const canMake = free && (!flyer || !!brief.flyerContent);
    const fw = flyer && brief.flyerContent;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">${flyer ? `New ${esc(brief.paperSize)} flyer` : 'New brief'} · Approval needed</p>
      <p class="text-sm font-bold text-gray-900 mt-2 break-words">${brief.title ? esc(brief.title) : '<span class="text-amber-700">No name was given.</span>'}</p>
      ${row(flyer ? 'For' : 'Shows', brief.message)}
      ${row('Words on the card', flyer ? '' : brief.headline)}
      ${fw ? row('Headline', fw.headline) + row('Subheading', fw.subheading) + (fw.points.length ? `<ul class="text-xs text-gray-700 mt-1 list-disc pl-5">${fw.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : '') + row('Introduction', fw.intro) + (fw.sections || []).map((s) => `${row('Section', s.heading)}<ul class="text-xs text-gray-700 mt-1 list-disc pl-5">${s.questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ul>`).join('') + row('Closing words', fw.closing) + row('Call to action', fw.callToAction) + row('Date', fw.dateLine) : ''}
      ${flyer ? `<p class="text-xs text-gray-600 mt-1">${fw ? 'Your contact details and offer are added from what your business has recorded — check them on “Edit flyer” before you print.' : 'No words yet — write or draft them on the Briefs tab.'}</p>` : ''}
      ${row('Mood', brief.mood)}
      ${row('Must include', brief.mustInclude)}
      ${row('Must avoid', brief.mustAvoid)}
      ${row('Shape', flyer ? '' : brief.aspectRatio)}
      ${row('Due', brief.dueDate)}
      ${row('Someone on your team is making it', brief.waitingOn)}
      <p class="text-xs text-gray-700 mt-1"><span class="font-bold">${flyer ? 'Photo' : 'Options from'}:</span> ${flyer && !brief.sources.length ? 'none — words only' : brief.sources.map((x) => esc(SOURCE[x])).join(flyer ? ' or ' : ', ')}</p>
      <p class="text-xs text-gray-600 mt-2">${free
        ? 'Stock and branded cards are free. Nothing is used anywhere until you approve it.'
        : 'Saved to your Briefs tab. Ask for options there — the cost of any AI images or video is shown before anything is spent.'}</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${canMake ? `<button type="button" data-vbp-save="generate" ${runnable ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${flyer ? 'Save and draw the pages' : 'Save and make options'}</button>` : ''}
        <button type="button" data-vbp-save="save" ${runnable ? '' : 'disabled'} class="${canMake ? 'btn-secondary border' : 'btn-primary'} px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${flyer ? 'Save flyer' : 'Save brief'}</button>
        <button type="button" data-vbp-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-vbp-status></p>`;
    const status = el.querySelector('[data-vbp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      const save = e.target.closest('[data-vbp-save]');
      if (e.target.closest('[data-vbp-cancel]')) { setBusy(true); say('Not saved.'); return; }
      if (!save) return;
      setBusy(true);
      const generate = save.dataset.vbpSave === 'generate' && canMake;
      say(generate ? 'Saving and starting…' : 'Saving…');
      el.dispatchEvent(new CustomEvent('brief:create', {
        bubbles: true,
        detail: {
          brief, generate,
          respond({ ok, error, roundStarted }) {
            if (!ok) { setBusy(false); say(error || 'Could not save that — please try again.', 'error'); return; }
            say(generate && roundStarted
              ? 'Saved. Options are being made — they appear on the Briefs tab in about a minute.'
              : (error ? `Saved, but options could not start: ${error}` : 'Saved to your Briefs tab.'));
          },
        },
      }));
    });
    return el;
  }

  register('visual_brief_proposal', renderVisualBriefProposalCard);

  // ── Built-ins: Video Producer cards (docs/video-producer-plan.md §5.10) ─────────────────────
  // The choices the server reads (src/lib/video-music.ts, video-look.ts, lower-third.ts).
  const VIDEO_MUSIC = { auto: 'Made to suit the video', upbeat: 'Upbeat', chill: 'Chilled', inspiring: 'Inspiring', ambient: 'Calm, in the background', none: 'No music' };
  const VIDEO_LOOKS = { natural: 'Natural (no grade)', brand: 'Your brand colours', warm: 'Warm', cool: 'Cool', punchy: 'Bright and punchy', mono: 'Black and white' };
  const VIDEO_LOWER_THIRDS = { bar: 'Brand-colour bar, left', clean: 'Plain white words, left', boxed: 'White box, centred' };
  const VIDEO_MUSIC_LEVELS = { quiet: 'Quiet', normal: 'Normal', loud: 'Loud' };
  const VIDEO_SHAPE_NAMES = { '9:16': 'Vertical 9:16', '1:1': 'Square 1:1', '16:9': 'Wide 16:9' };

  /**
   * One Video Producer action on a card (2026-11-10): the chat twin of a button on the Videos tab.
   * The click sends `body` to video-projects.ts through chat-session.js (`video:action`), the same action
   * as the button. None of these can spend: approving or rewriting the script, notes and options are free,
   * and other shapes start making only when nothing paid needs making.
   */
  function videoActionCard(esc, { kicker, rows, note, button, body, done }) {
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">${esc(kicker)} · Approval needed</p>
      ${rows.filter(Boolean).map(([l, v]) => `<p class="text-xs text-gray-700 mt-1.5"><span class="font-bold">${esc(l)}:</span> ${esc(v)}</p>`).join('')}
      <p class="text-xs text-gray-600 mt-2">${esc(note)}</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-vac-go ${body ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(button)}</button>
        <button type="button" data-vac-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-vac-status></p>`;
    const status = el.querySelector('[data-vac-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-vac-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-vac-go]') || !body) return;
      setBusy(true);
      say('Working…');
      el.dispatchEvent(new CustomEvent('video:action', {
        bubbles: true,
        detail: { body, respond({ ok, error }) {
          if (!ok) { setBusy(false); say(error || 'That didn’t work — try the button on the Videos tab.', 'error'); return; }
          say(done);
        } },
      }));
    });
    return el;
  }
  const videoId = (ui) => (Number.isInteger(Number(ui.projectId)) && Number(ui.projectId) > 0 ? Number(ui.projectId) : null);
  // Prod #129: a card showed the owner's notes cut at 600 characters, and sent them cut — the end of their
  // script and "make it 60 seconds" never arrived. Notes go whole (the server refuses past 2,000 and says
  // so); the owner's own words go as `script`, shown IN FULL on the card and spoken word for word.
  const videoNotes = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const videoScript = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const videoLength = (v) => ([15, 30, 60].includes(Number(v)) ? Number(v) : null);
  function videoWordsBody(ui) {
    const out = {};
    const feedback = videoNotes(ui.feedback);
    const script = videoScript(ui.script);
    const lengthS = videoLength(ui.lengthS);
    if (feedback) out.feedback = feedback;
    if (script) out.script = script;
    if (lengthS) out.lengthS = lengthS;
    return out;
  }
  function videoWordsRows(ui) {
    const w = videoWordsBody(ui);
    return [
      w.script ? ['Your script, word for word', w.script] : null,
      w.feedback ? ['Your notes', w.feedback] : null,
      w.lengthS ? ['Length', `${w.lengthS} seconds`] : null,
    ];
  }

  // { type: 'video_script_proposal', projectId, action: 'approve' | 'rewrite', feedback?, script?, lengthS? }
  function renderVideoScriptProposalCard(ui, esc) {
    const id = videoId(ui);
    const rewrite = ui.action === 'rewrite';
    const words = videoWordsBody(ui);
    return videoActionCard(esc, rewrite ? {
      kicker: words.script ? 'Use your script' : 'Rewrite the words', rows: videoWordsRows(ui),
      note: words.script
        ? 'Free. These exact words become the voiceover, and every scene keeps its picture. The video grows longer if your words need it. Check where each line falls on the Videos tab in about a minute, then approve it.'
        : 'Free. Only the words change — every scene keeps its picture. The new script appears on the Videos tab in about a minute for you to approve.',
      button: words.script ? 'Use my script' : 'Rewrite the words', body: id ? { action: 'rewrite_script', id, ...words } : null, done: 'Rewriting. The new words appear on the Videos tab in about a minute.',
    } : {
      kicker: 'Approve the script', rows: [],
      note: 'Free, and nothing is made yet. Next you check the pictures beside each line on the Videos tab and press “Make the video”, which shows what it uses.',
      button: 'Approve the script', body: id ? { action: 'approve_script', id } : null, done: 'Approved. Check the pictures on the Videos tab, then press “Make the video”.',
    });
  }
  // { type: 'video_options_proposal', projectId, musicMood?, musicAssetId?, musicTitle?, anotherTrack?, musicLevel?, voiceMode?, look?, lowerThird?, summary? }
  // musicAssetId: a track of the owner's own from My Content; the server checks it is theirs.
  function renderVideoOptionsProposalCard(ui, esc) {
    const id = videoId(ui);
    const body = { action: 'set_options', id };
    const trackId = Number(ui.musicAssetId);
    if (Number.isInteger(trackId) && trackId > 0) body.musicAssetId = trackId;
    else if (VIDEO_MUSIC[ui.musicMood]) body.musicMood = ui.musicMood;
    if (ui.anotherTrack === true) body.anotherTrack = true;
    if (VIDEO_MUSIC_LEVELS[ui.musicLevel]) body.musicLevel = ui.musicLevel;
    if (ui.voiceMode === 'own' || ui.voiceMode === 'ai') body.voiceMode = ui.voiceMode;
    if (VIDEO_LOOKS[ui.look]) body.look = ui.look;
    if (VIDEO_LOWER_THIRDS[ui.lowerThird]) body.lowerThird = ui.lowerThird;
    const any = Object.keys(body).length > 2;
    return videoActionCard(esc, {
      kicker: 'Change the music and look',
      rows: [
        ui.summary ? ['What changes', String(ui.summary).slice(0, 200)] : null,
        body.musicAssetId ? ['Music', ui.musicTitle ? `“${String(ui.musicTitle).slice(0, 80)}” from My Content` : `Your track #${body.musicAssetId} from My Content`] : null,
        body.musicMood ? ['Music', VIDEO_MUSIC[body.musicMood]] : null,
        body.anotherTrack ? ['Music', 'A new track, same mood (made when you press “Make the video”)'] : null,
        body.voiceMode ? ['Voice', body.voiceMode === 'own' ? 'Your own — you record each line on the Videos tab (no voiceover charged)' : 'An AI voice (made when you press “Make the video”)'] : null,
        body.musicLevel ? ['Music volume', `${VIDEO_MUSIC_LEVELS[body.musicLevel]} (it still goes quiet when someone speaks)`] : null,
        body.look ? ['Colour look', VIDEO_LOOKS[body.look]] : null,
        body.lowerThird ? ['Name captions', VIDEO_LOWER_THIRDS[body.lowerThird]] : null,
      ],
      note: 'Free. Used when the video is made; nothing is planned again. A finished video gets a new version — the finished one stays in My Content.',
      button: 'Change it', body: id && any ? body : null, done: 'Changed. It’s used when you press “Make the video” on the Videos tab.',
    });
  }
  // { type: 'video_note_proposal', projectId, atS? | scene?, note }
  function renderVideoNoteProposalCard(ui, esc) {
    const id = videoId(ui);
    const note = typeof ui.note === 'string' ? ui.note.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    const scene = Number.isInteger(Number(ui.scene)) && Number(ui.scene) > 0 ? Number(ui.scene) : null;
    const atS = Number.isFinite(Number(ui.atS)) && ui.atS != null ? Math.max(0, Number(ui.atS)) : null;
    const where = atS != null ? `${Math.floor(atS / 60)}:${String(Math.floor(atS % 60)).padStart(2, '0')}` : scene ? `Scene ${scene}` : '';
    return videoActionCard(esc, {
      kicker: 'Note on the video', rows: [where ? ['At', where] : null, note ? ['Note', note] : null],
      note: 'Free. It’s added to your notes on the finished video. When you’re done, “Make a new version from my notes” changes only those scenes.',
      button: 'Add the note', body: id && note && (atS != null || scene) ? { action: 'add_note', id, text: note, ...(atS != null ? { atS } : { sceneNumber: scene }) } : null,
      done: 'Noted. It’s on the video on the Videos tab.',
    });
  }
  // { type: 'video_chapter_proposal', projectId, chapter, title } — rename a finished video's chapter
  // ("" puts its own name back): the same 'rename_chapter' action as ✎ on the Videos tab. Free.
  function renderVideoChapterProposalCard(ui, esc) {
    const id = videoId(ui);
    const n = Number.isInteger(Number(ui.chapter)) && Number(ui.chapter) > 0 ? Number(ui.chapter) : null;
    const title = typeof ui.title === 'string' ? ui.title.replace(/\s+/g, ' ').trim().slice(0, 60) : null;
    return videoActionCard(esc, {
      kicker: 'Rename a chapter', rows: [n ? ['Chapter', String(n)] : null, title != null ? ['New name', title || 'Its own name back'] : null],
      note: 'Free. Nothing is made again: the name shows on the Videos tab, and goes in the description when the video is posted to YouTube.',
      button: 'Rename it', body: id && n && title != null ? { action: 'rename_chapter', id, chapter: n, title } : null,
      done: 'Renamed. It’s on the video on the Videos tab.',
    });
  }
  // { type: 'video_caption_remove_proposal', projectId, language, languageName? } — remove one translated
  // caption file ('remove_translation'). Free. Adding a translation spends a task, so it is the Translate
  // button on the Videos tab, never a card.
  function renderVideoCaptionRemoveProposalCard(ui, esc) {
    const id = videoId(ui);
    const code = typeof ui.language === 'string' && /^[a-zA-Z-]{2,8}$/.test(ui.language) ? ui.language : null;
    const name = typeof ui.languageName === 'string' ? ui.languageName.trim().slice(0, 40) : code;
    return videoActionCard(esc, {
      kicker: 'Remove translated captions', rows: [name ? ['Language', name] : null],
      note: 'Free. The video and its English captions stay as they are. You can translate it again later.',
      button: 'Remove them', body: id && code ? { action: 'remove_translation', id, language: code } : null,
      done: 'Removed from the video’s caption files.',
    });
  }
  // { type: 'video_notes_version_proposal', projectId }
  function renderVideoNotesVersionProposalCard(ui, esc) {
    const id = videoId(ui);
    return videoActionCard(esc, {
      kicker: 'New version from your notes', rows: [],
      note: 'Free. Only the scenes you left notes on change; everything else, and everything already made for it, is kept. You check it before it’s made.',
      button: 'Make the new version', body: id ? { action: 'notes_to_version', id } : null, done: 'Started. The new version appears on the Videos tab in about a minute.',
    });
  }
  // { type: 'video_reshape_proposal', projectId, shapes? }
  function renderVideoReshapeProposalCard(ui, esc) {
    const id = videoId(ui);
    const shapes = (Array.isArray(ui.shapes) ? ui.shapes : []).filter((x) => VIDEO_SHAPE_NAMES[x]);
    return videoActionCard(esc, {
      kicker: 'Make it in other shapes', rows: [['Shapes', shapes.length ? shapes.map((x) => VIDEO_SHAPE_NAMES[x]).join(', ') : 'Every shape it isn’t in yet']],
      note: 'Free: the voiceover and every clip and picture are kept, cropped to each shape; branded cards are drawn again. Each one is saved to My Content when it’s done.',
      button: 'Make them', body: id ? { action: 'reshape', id, ...(shapes.length ? { shapes } : {}) } : null, done: 'Making them. They appear under “Being made” on the Videos tab.',
    });
  }

  // { type: 'video_brief_proposal', message, purpose?, lengthS?, cta?, voiceover?, allowAi?, shape?, presenter?, screenAssetIds?, screenTitles? }
  // { type: 'video_replan_proposal', projectId, feedback?, script?, lengthS? }
  //
  // The chat twins of "New video" and "Plan it again" on the Videos tab — the same video-projects.ts
  // actions. Both are FREE (planning is one model call). Making the video spends credits, so no card
  // can do it: that is "Make the video" on the Videos tab, which states the cost first.
  // A shape, not platforms: the Video Producer saves the finished video to My Content (studio plan D-S2).
  const VIDEO_BRIEF_SHAPES = { '9:16': 'Vertical 9:16', '1:1': 'Square 1:1', '16:9': 'Wide 16:9' };
  const VIDEO_BRIEF_ALLOW = { stock_and_ai: 'Stock first, AI where it fits', stock_only: 'Stock and your own pictures only', ai_first: 'Leans on AI' };
  const cleanBriefText = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');

  // The brief a video_brief_proposal sends to video-projects.ts 'create' — what the New video form sends
  // (assistant-videos.js). Pure, so tests/repro-issue-126.test.ts can check it against readBrief.
  // Prod #126: screen recordings beside a presenter, and a 2, 5 or 10-minute walkthrough, were form-only,
  // so the chat told the owner to do it on the Videos tab. A long length needs a presenter AND screen
  // recordings, as the server's allowsLongLength (src/lib/storyboard.ts); anything else long is 60 s, as there.
  function videoBriefFromCard(ui) {
    const clean = cleanBriefText;
    const presenter = typeof ui.presenter === 'string' && /^[a-z]{2,20}$/.test(ui.presenter)
      ? { id: ui.presenter, ...(ui.presenterThroughout === true ? { throughout: true } : {}) } : null;
    const screens = presenter && Array.isArray(ui.screenAssetIds)
      ? [...new Set(ui.screenAssetIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 10) : [];
    const asked = Number(ui.lengthS);
    const lengthS = [15, 30, 60].includes(asked) ? asked : [120, 300, 600].includes(asked) ? (screens.length ? asked : 60) : 30;
    const brief = {
      message: clean(ui.message, 1200),
      purpose: clean(ui.purpose, 60) || 'promo',
      lengthS,
      cta: clean(ui.cta, 200),
      voiceover: ui.voiceover !== false,
      // The server checks the voice and normalises the look (video-producer.ts readBrief); a voice it
      // doesn't know becomes the set-up voice.
      ...(ui.voiceover !== false && typeof ui.voice === 'string' && ui.voice ? { voice: clean(ui.voice, 40) } : {}),
      captions: ui.captions !== false,
      ...(ui.captionStyle && typeof ui.captionStyle === 'object' ? { captionStyle: ui.captionStyle } : {}),
      allowAi: VIDEO_BRIEF_ALLOW[ui.allowAi] ? ui.allowAi : 'stock_and_ai',
      shape: VIDEO_BRIEF_SHAPES[ui.shape] ? ui.shape : '9:16',
      // Who it's for and what they should do (fed to the planner); music, look and name captions are
      // left out unless asked for, so the set-up answers fill them (video-producer.ts withSetupDefaults).
      ...(clean(ui.audience, 200) ? { audience: clean(ui.audience, 200) } : {}),
      ...(clean(ui.goal, 200) ? { goal: clean(ui.goal, 200) } : {}),
      ...(VIDEO_MUSIC[ui.musicMood] ? { musicMood: ui.musicMood } : {}),
      ...(VIDEO_LOOKS[ui.look] ? { look: ui.look } : {}),
      ...(VIDEO_LOWER_THIRDS[ui.lowerThird] ? { lowerThird: ui.lowerThird } : {}),
      // Top lists Phase 3: a countdown video (the server checks the hook's count against the scenes).
      ...(ui.countdown === true ? { countdown: true } : {}),
      // FR#80: made from one of their published articles — the server checks it is theirs and published.
      ...(Number.isInteger(Number(ui.sourceBlogPostId)) && Number(ui.sourceBlogPostId) > 0 ? { sourceArticle: { blogPostId: Number(ui.sourceBlogPostId) } } : {}),
      // An AI presenter (A2): the server keeps it only where the workspace has the ai_presenter flag.
      ...(presenter ? { presenter, voiceover: true } : {}),
      // Their screen recordings beside the presenter (A3): the server checks they are this workspace's own
      // videos, and refuses them without the permission tick the card asks for (presenters.ts screenRefusal).
      ...(screens.length ? { screenAssetIds: screens } : {}),
    };
    return brief;
  }

  function renderVideoBriefProposalCard(ui, esc) {
    const clean = cleanBriefText;
    const SHAPES = VIDEO_BRIEF_SHAPES;
    const ALLOW = VIDEO_BRIEF_ALLOW;
    const brief = videoBriefFromCard(ui);
    const screens = brief.screenAssetIds || [];
    const titles = Array.isArray(ui.screenTitles) ? ui.screenTitles : [];
    // The titles come from the model: the id beside each is the one that is sent, so a wrong pairing shows (review of #1062).
    const screenWords = screens.map((id, i) => (clean(titles[i], 80) ? `${clean(titles[i], 80)} (video ${id})` : `video ${id}`)).join(', ');
    const lengthWords = brief.lengthS >= 120 ? `${brief.lengthS / 60} minutes, told in chapters` : `${brief.lengthS} seconds`;
    const row = (label, v) => (v ? `<p class="text-xs text-gray-700 mt-1"><span class="font-bold">${label}:</span> ${esc(v)}</p>` : '');
    const runnable = brief.message.length >= 10;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">New video · Approval needed</p>
      <p class="text-sm text-gray-900 mt-2 break-words">${runnable ? esc(brief.message) : '<span class="text-amber-700">It needs a sentence or two on what the video is about.</span>'}</p>
      ${row('Length', lengthWords)}
      ${/* Prod #127: the chat promised 2 minutes; without a screen recording the card sends 60 seconds — say so. */ ''}
      ${[120, 300, 600].includes(Number(ui.lengthS)) && brief.lengthS < 120 ? `<p class="text-[11px] text-amber-800 mt-0.5">${esc(`${Number(ui.lengthS) / 60} minutes needs an AI presenter walking through one of your screen recordings, so this one is ${brief.lengthS} seconds.`)}</p>` : ''}
      ${row('Kind', brief.purpose)}
      ${brief.countdown ? row('Shape of the story', 'Countdown — one scene per item, down to number 1') : ''}
      ${brief.sourceArticle ? row('Made from your article', `${clean(ui.sourceArticleTitle, 160) || 'the article you named'} — the whole article is read when the storyboard is planned`) : ''}
      ${row('Ends with', brief.cta)}
      ${brief.presenter ? row('AI presenter', `${window.PresenterPicker?.describe(brief.presenter.id) || brief.presenter.id}${brief.presenter.throughout ? ' — throughout' : ' — at the key moments'} (made by AI; uses tasks per second on screen, shown before anything is made)`) : ''}
      ${screens.length ? row('Screen recordings beside the presenter', screenWords) : ''}
      ${screens.length ? '<label class="flex items-start gap-1.5 text-xs text-gray-700 mt-2"><input type="checkbox" data-vdp-consent class="mt-0.5"> <span>I have permission to use the people and music in these videos</span></label>' : ''}
      ${row('Voiceover', brief.voiceover ? (brief.voice ? (window.VoicePicker?.describe(brief.voice) || brief.voice) : 'Yes, in your set-up voice') : 'No — on-screen text only')}
      ${brief.voiceover && brief.voice && window.VoicePicker ? '<button type="button" data-vdp-listen class="text-xs font-bold text-gray-600 hover:text-gray-900 cursor-pointer mt-1" aria-pressed="false">&#9654; Listen to the voice</button>' : ''}
      ${brief.voiceover ? row('Captions', brief.captions ? `On${brief.captionStyle && window.CaptionStyle ? ` — ${window.CaptionStyle.describe(brief.captionStyle).toLowerCase()}` : ''}` : 'Off') : ''}
      ${row('Pictures from', ALLOW[brief.allowAi])}
      ${row('Shape', SHAPES[brief.shape])}
      ${row('Who it’s for', brief.audience)}
      ${row('What they should do', brief.goal)}
      ${row('Music', brief.musicMood ? VIDEO_MUSIC[brief.musicMood] : 'Your usual')}
      ${brief.look ? row('Colour look', VIDEO_LOOKS[brief.look]) : ''}
      ${brief.lowerThird ? row('Name captions', VIDEO_LOWER_THIRDS[brief.lowerThird]) : ''}
      <p class="text-xs text-gray-600 mt-2">Planning the storyboard is free. You check it on the Videos tab before anything is made — the cost of making it is shown there first.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-vdp-save ${runnable ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Plan this video</button>
        <button type="button" data-vdp-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-vdp-status></p>`;
    const status = el.querySelector('[data-vdp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      const listen = e.target.closest('[data-vdp-listen]');
      if (listen) { window.VoicePicker.load().then(() => window.VoicePicker.play(brief.voice, listen)).catch(() => {}); return; }
      if (e.target.closest('[data-vdp-cancel]')) { setBusy(true); say('Not planned.'); return; }
      if (!e.target.closest('[data-vdp-save]')) return;
      // Screen recordings need the same tick as on the New video form; the server refuses them without it.
      if (screens.length && !el.querySelector('[data-vdp-consent]')?.checked) {
        say('Tick that you have permission to use the people and music in these videos first.', 'error');
        return;
      }
      setBusy(true);
      say('Starting the storyboard…');
      el.dispatchEvent(new CustomEvent('video:create', {
        bubbles: true,
        detail: {
          brief: screens.length ? { ...brief, footageConsent: true } : brief,
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'Could not start that — please try again.', 'error'); return; }
            say('Started. The storyboard appears on the Videos tab in about a minute.');
          },
        },
      }));
    });
    return el;
  }

  function renderVideoReplanProposalCard(ui, esc) {
    const projectId = Number(ui.projectId);
    const words = videoWordsBody(ui);
    const ok = Number.isInteger(projectId) && projectId > 0;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Plan the video again · Approval needed</p>
      ${videoWordsRows(ui).filter(Boolean).map(([l, v]) => `<p class="text-xs text-gray-700 mt-2"><span class="font-bold">${esc(l)}:</span> ${esc(v)}</p>`).join('')}
      <p class="text-xs text-gray-600 mt-2">Free. The new storyboard replaces the current one, and any scenes already made for it are dropped.${words.script ? ' Your script is spoken exactly as written; the video grows longer if your words need it.' : ''}</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-vrp-go ${ok ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Plan it again</button>
        <button type="button" data-vrp-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-vrp-status></p>`;
    const status = el.querySelector('[data-vrp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-vrp-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-vrp-go]')) return;
      setBusy(true);
      say('Re-planning…');
      el.dispatchEvent(new CustomEvent('video:replan', {
        bubbles: true,
        detail: {
          projectId, ...words,
          respond({ ok: done, error }) {
            if (!done) { setBusy(false); say(error || 'Could not re-plan that — please try again.', 'error'); return; }
            say('Re-planning. The new storyboard appears on the Videos tab in about a minute.');
          },
        },
      }));
    });
    return el;
  }

  // { type: 'footage_review_proposal', assetIds, message, lengthS?, voiceover?, cta? }
  //
  // The chat twin of "Use my own footage" (docs/video-producer-footage-and-ai-plan.md §4.3). It cannot
  // review from here: only the browser can read a video (footage-reader.js), and the review can use
  // tasks. So the card opens the Videos tab's footage form filled in, where the owner ticks the
  // permission box and presses "Review my footage", which states the cost. On a page without the
  // Videos tab (the standalone chat), the form is filled in the next time that tab opens.
  function renderFootageReviewProposalCard(ui, esc) {
    const clean = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
    const prefill = {
      assetIds: (Array.isArray(ui.assetIds) ? ui.assetIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 10),
      message: clean(ui.message, 1200),
      // 2, 5 and 10 minutes only in their own sound (Phase 4b); with a voiceover a long length is left for them to pick.
      lengthS: [15, 30, 60].includes(Number(ui.lengthS)) || ([120, 300, 600].includes(Number(ui.lengthS)) && ui.voiceover !== true) ? Number(ui.lengthS) : null,
      voiceover: ui.voiceover === true,
      cta: clean(ui.cta, 200),
    };
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Review your footage</p>
      ${prefill.message ? `<p class="text-sm text-gray-900 mt-2">${esc(prefill.message)}</p>` : ''}
      <p class="text-xs text-gray-700 mt-2">${prefill.assetIds.length ? `${prefill.assetIds.length} of your video${prefill.assetIds.length === 1 ? '' : 's'}` : 'Choose your videos'}${prefill.lengthS ? ` · ${prefill.lengthS >= 120 ? `${prefill.lengthS / 60} minutes` : `${prefill.lengthS} seconds`}` : ''} · ${prefill.voiceover ? 'with a voiceover' : 'keeping your own sound'}</p>
      <p class="text-xs text-gray-600 mt-2">Opens “Use my own footage” on the Videos tab, filled in. You check it there and press “Review my footage”, which shows what it uses first.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-frp-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition">Open it</button>
        <button type="button" data-frp-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-frp-status></p>`;
    const status = el.querySelector('[data-frp-status]');
    const say = (t) => { status.textContent = t; status.className = 'mt-2 text-xs font-semibold text-indigo-700'; };
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-frp-cancel]')) { el.querySelectorAll('button').forEach((x) => { x.disabled = true; }); say('Left as it is.'); return; }
      if (!e.target.closest('[data-frp-go]')) return;
      const tab = document.querySelector('.main-tab-btn[data-maintab="videos"]:not(.hidden)');
      if (tab && window.AssistantVideos && typeof window.AssistantVideos.openFootage === 'function') {
        tab.click();
        window.AssistantVideos.openFootage(prefill);
        say('Opened on the Videos tab.');
      } else {
        try { sessionStorage.setItem('bms-footage-prefill', JSON.stringify(prefill)); } catch { /* private window */ }
        say('Open your Video Producer’s Videos tab — it’s filled in for you there.');
      }
    });
    return el;
  }

  register('footage_review_proposal', renderFootageReviewProposalCard);

  // { type: 'screen_recording_proposal', purpose: 'presenter' | 'footage' }
  //
  // "Record my screen" from the chat (docs/video-producer-screen-walkthrough-plan.md Phase 3). Only the browser
  // can record the screen, and only after the owner picks what to share, so the card opens the recorder on the
  // Videos tab (AssistantVideos.recordScreen): 'presenter' = a screen an AI presenter talks over, no microphone;
  // 'footage' = narrated in their own voice for "Use my own footage". Phones and tablets get the reason instead.
  // On a page without the Videos tab, the recorder opens the next time that tab does.
  function renderScreenRecordingProposalCard(ui, esc) {
    const purpose = ui.purpose === 'presenter' ? 'presenter' : 'footage';
    const can = !window.ScreenRecorder || window.ScreenRecorder.supported();
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Record your screen</p>
      <p class="text-sm text-gray-900 mt-2">${purpose === 'presenter' ? 'A screen recording for your AI presenter to walk viewers through. No microphone: the presenter does the talking.' : 'A screen recording you talk through in your own voice, for “Use my own footage”.'}</p>
      <p class="text-xs text-gray-600 mt-2">Your browser asks which window, tab or screen to share. Only share the window you need, and close emails, customer details and passwords first. Up to 10 minutes; you watch it back before it’s saved to My Content. Recording is free.</p>
      ${can ? '' : `<p class="text-xs font-semibold text-amber-700 mt-2">${esc(window.ScreenRecorder.unsupportedReason())}</p>`}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-srp-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50"${can ? '' : ' disabled'}>● Record my screen</button>
        <button type="button" data-srp-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-srp-status></p>`;
    const status = el.querySelector('[data-srp-status]');
    const say = (t) => { status.textContent = t; status.className = 'mt-2 text-xs font-semibold text-indigo-700'; };
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-srp-cancel]')) { el.querySelectorAll('button').forEach((x) => { x.disabled = true; }); say('Left as it is.'); return; }
      if (!e.target.closest('[data-srp-go]')) return;
      const tab = document.querySelector('.main-tab-btn[data-maintab="videos"]:not(.hidden)');
      if (tab && window.AssistantVideos && typeof window.AssistantVideos.recordScreen === 'function' && window.ScreenRecorder) {
        tab.click();
        window.AssistantVideos.recordScreen(purpose);
        say('The recorder is open on the Videos tab.');
      } else if (window.ScreenRecorder || !window.AssistantVideos) {
        try { sessionStorage.setItem('bms-screen-record', purpose); } catch { /* private window */ }
        say('Open your Video Producer’s Videos tab on a computer: the recorder opens there.');
      } else {
        say('Open your Video Producer’s Videos tab and press “Record my screen” there.');
      }
    });
    return el;
  }

  register('screen_recording_proposal', renderScreenRecordingProposalCard);

  // { type: 'video_handover_proposal', projectId, to: 'youtube' | 'post' | 'blog' }
  //
  // The chat twin of "Post to YouTube" / "Use in a post" / "Use in a blog post" on a Ready video. It opens
  // the SAME flows — the Social Media Manager's "Where should this video go?" (YouTube alone for
  // 'youtube') or a new Blog Writer draft with the video in it — so platforms, words and approval stay
  // with that assistant. Free. Restored 2026-11-30 (owner), with 'youtube' added.
  function renderVideoHandoverProposalCard(ui, esc) {
    const projectId = Number(ui.projectId);
    const to = ui.to === 'blog' ? 'blog' : ui.to === 'youtube' ? 'youtube' : 'post';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">${to === 'blog' ? 'Use in a blog post' : to === 'youtube' ? 'Post to YouTube' : 'Use in a post'}</p>
      <p class="text-xs text-gray-700 mt-2">${to === 'blog'
        ? 'Starts a new article for your Blog Writer with this video in it. You write and publish it there.'
        : to === 'youtube'
          ? 'Your Social Media Assistant makes a draft YouTube post with this video. You check it, and approve it in the Review Queue before it goes up.'
          : 'Your Social Media Assistant makes a draft post with this video. You choose where it goes, and approve it in the Review Queue.'} Free.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-vhp-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition">Open it</button>
        <button type="button" data-vhp-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-vhp-status></p>`;
    const status = el.querySelector('[data-vhp-status]');
    const say = (t, bad) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${bad ? 'text-red-600' : 'text-indigo-700'}`; };
    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-vhp-cancel]')) { el.querySelectorAll('button').forEach((x) => { x.disabled = true; }); say('Left as it is.'); return; }
      if (!e.target.closest('[data-vhp-go]')) return;
      try {
        const [p, tm] = await Promise.all([
          fetch(`/.netlify/functions/video-projects?id=${projectId}`, { credentials: 'same-origin' }).then((r) => r.json()),
          fetch('/.netlify/functions/video-projects?teammates=1', { credentials: 'same-origin' }).then((r) => r.json()),
        ]);
        const v = p && p.project;
        if (!v || v.status !== 'ready' || !v.outputAssetId) { say('That video isn’t ready yet — it needs to be finished first.', true); return; }
        const words = (v.storyboard && v.storyboard.caption) || '';
        const shape = (v.brief && v.brief.shape) || '9:16';
        if (to === 'post' || to === 'youtube') {
          if (!tm.social) { say('You don’t have an active Social Media Assistant. Download the video from the Videos tab instead.', true); return; }
          if (typeof window.pceStartPostWithVideo !== 'function') { say(`Open your Video Producer’s Videos tab and press “${to === 'youtube' ? 'Post to YouTube' : 'Use in a post'}” there.`, true); return; }
          window.pceStartPostWithVideo(tm.social.id, { assetId: v.outputAssetId, caption: words || v.title, title: v.title, shape, ...(to === 'youtube' ? { only: 'youtube' } : {}) });
        } else {
          if (!tm.blog) { say('You don’t have an active Blog Writer. Download the video from the Videos tab instead.', true); return; }
          if (typeof window.openBlogStudio !== 'function') { say('Open your Video Producer’s Videos tab and press “Use in a blog post” there.', true); return; }
          window.openBlogStudio({ assistantId: tm.blog.id, withVideo: { assetId: v.outputAssetId, title: v.title, words } });
        }
        say('Opened.');
      } catch { say('That didn’t open — try the button on the Videos tab.', true); }
    });
    return el;
  }
  register('video_handover_proposal', renderVideoHandoverProposalCard);
  register('video_brief_proposal', renderVideoBriefProposalCard);
  register('video_replan_proposal', renderVideoReplanProposalCard);
  register('video_script_proposal', renderVideoScriptProposalCard);
  register('video_options_proposal', renderVideoOptionsProposalCard);

  // { type: 'video_tidy_proposal', action: 'archive' | 'restore' | 'delete', projectIds: [...], titles?: [...] }
  // The chat twin of the Videos tab's bulk bar (video-projects.ts archive / restore / delete). Free.
  function renderVideoTidyProposalCard(ui, esc) {
    const ids = [...new Set((Array.isArray(ui.projectIds) ? ui.projectIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 100);
    const action = ['archive', 'restore', 'delete'].includes(ui.action) ? ui.action : null;
    const titles = (Array.isArray(ui.titles) ? ui.titles : []).filter((t) => typeof t === 'string').map((t) => t.slice(0, 80)).slice(0, 8);
    const n = ids.length;
    const word = n === 1 ? 'video' : 'videos';
    const COPY = {
      archive: { kicker: `Archive ${n} ${word}`, note: 'They move to the Archived pill on the Videos tab, and Restore brings them back. Finished files stay in My Content.', button: `Archive ${n}`, done: 'Archived. They’re on the Archived pill of the Videos tab.' },
      restore: { kicker: `Restore ${n} ${word}`, note: 'They go back to their stage on the Videos tab.', button: `Restore ${n}`, done: 'Restored to the Videos tab.' },
      delete: { kicker: `Delete ${n} ${word}`, note: 'Removed from the Videos tab for good, with their storyboards and notes. This can’t be undone. Finished files stay in My Content until you delete them there.', button: `Delete ${n}`, done: 'Deleted.' },
    };
    const c = COPY[action] || { kicker: 'Tidy videos', note: 'Nothing to do.', button: 'Go', done: '' };
    return videoActionCard(esc, {
      ...c,
      rows: [titles.length ? ['Videos', titles.join(', ') + (n > titles.length ? ` and ${n - titles.length} more` : '')] : null],
      body: action && n ? { action, ids } : null,
    });
  }
  register('video_tidy_proposal', renderVideoTidyProposalCard);

  // { type: 'video_clip_proposal', description, style, lengthS, shape, sound? }
  // An AI clip on its own (src/lib/ai-clip.ts): saving it is free. The first frame (1 task) and the clip
  // itself are buttons on the Videos tab, which say what they use — a chat card never spends.
  const CLIP_STYLE_NAMES = { realistic: 'Realistic', cinematic: 'Cinematic', animated3d: '3D animated', cartoon2d: '2D cartoon', product: 'Product close-up' };
  function renderVideoClipProposalCard(ui, esc) {
    const description = typeof ui.description === 'string' ? ui.description.replace(/\s+/g, ' ').trim().slice(0, 400) : '';
    const style = CLIP_STYLE_NAMES[ui.style] ? ui.style : 'realistic';
    const lengthS = Number(ui.lengthS) === 10 ? 10 : 5;
    const shape = VIDEO_SHAPE_NAMES[ui.shape] ? ui.shape : '9:16';
    return videoActionCard(esc, {
      kicker: 'New AI clip',
      rows: [['Shows', description || '(nothing yet)'], ['Style', CLIP_STYLE_NAMES[style]], ['Length', `${lengthS} seconds`], ['Shape', VIDEO_SHAPE_NAMES[shape]], ui.sound === true ? ['Sound', 'Natural background sound, no speech (1.5× the clip’s tasks, where the model can make it)'] : null],
      note: `Free to save. On the Videos tab you see its first frame (${window.taskCost('ai_image')}) before the clip is made, and “Make the clip” says what it uses. Made-up people only.`,
      button: 'Save the clip', body: description.length >= 8 ? { action: 'clip_create', description, style, lengthS, shape, sound: ui.sound === true } : null,
      done: 'Saved. Press “See the first frame” on the Videos tab.',
    });
  }
  register('video_clip_proposal', renderVideoClipProposalCard);

  // { type: 'ai_video_label_setting', enabled }
  // The workspace's "Made with AI" caption line for realistic AI video (src/utils/ai-disclosure.ts): the same
  // switch as Settings ▸ "Made with AI" on AI videos, saved through the same endpoint (ai-video-label.ts).
  function renderAiVideoLabelSettingCard(ui, esc) {
    const on = ui.enabled !== false;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">“Made with AI” on AI videos · Approval needed</p>
      <p class="text-sm text-gray-900 mt-2">${on ? 'Turn it ON: posts whose video contains realistic AI footage get “Made with AI” after the caption when they publish.' : 'Turn it OFF: posts with realistic AI video publish without the “Made with AI” line.'}</p>
      <p class="text-xs text-gray-600 mt-2">For the whole workspace. 3D animated and cartoon clips are never labelled, and YouTube is always told through its own setting.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-avl-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">${on ? 'Turn it on' : 'Turn it off'}</button>
        <button type="button" data-avl-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-avl-status role="status"></p>`;
    const status = el.querySelector('[data-avl-status]');
    const say = (t, bad) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${bad ? 'text-red-600' : 'text-indigo-700'}`; };
    const busy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-avl-cancel]')) { busy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-avl-go]')) return;
      busy(true); say('Saving…');
      try {
        const r = await fetch('/.netlify/functions/ai-video-label', { method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: on }) });
        if (!r.ok) throw new Error();
        say(on ? 'On. Posts with realistic AI video will say “Made with AI”.' : 'Off. Posts with AI video publish without the line.');
      } catch { busy(false); say('That didn’t save — try the switch in Settings.', true); }
    });
    return el;
  }
  register('ai_video_label_setting', renderAiVideoLabelSettingCard);
  register('video_note_proposal', renderVideoNoteProposalCard);
  register('video_notes_version_proposal', renderVideoNotesVersionProposalCard);
  register('video_reshape_proposal', renderVideoReshapeProposalCard);
  register('video_chapter_proposal', renderVideoChapterProposalCard);
  register('video_caption_remove_proposal', renderVideoCaptionRemoveProposalCard);

  // ── Built-ins: Mystery Shopper cards (docs/mystery-shopper-plan.md §4.6) ──────────────────────
  // The chat twins of the Website tab's buttons — same server actions (site-audits.ts), handled in
  // chat-session.js. Each writes only on the user's click; a check that re-scores spends a task and
  // the card says so before it is pressed.

  // { type: 'site_audit_check', pageUrl? } — pageUrl: one of the pages it scores, checked alone ("Check this page
  // now", pages first Slice 4); without it every page is checked in turn. The server checks the page is one it scores.
  function renderSiteAuditCheckCard(ui, esc) {
    const pageUrl = typeof ui.pageUrl === 'string' && ui.pageUrl.trim() ? ui.pageUrl.trim() : null;
    const pageWords = pageUrl ? pageUrl.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') : '';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Website check</p>
      <p class="text-sm text-gray-800 mt-2">${pageUrl ? `Read ${esc(pageWords)} again now and re-score it.` : 'Read your website again now and re-score it.'}</p>
      <p class="text-xs text-gray-600 mt-2">If nothing on your site or your competitors' sites has changed, the last score stands and nothing is used. A check that re-scores uses ${window.taskCost('site_audit')} from your monthly allowance.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-sac-run class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${pageUrl ? 'Check this page now' : 'Check my site now'}</button>
        <button type="button" data-sac-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-sac-status></p>`;
    const status = el.querySelector('[data-sac-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-sac-cancel]')) { setBusy(true); say('Not checked.'); return; }
      if (!e.target.closest('[data-sac-run]')) return;
      setBusy(true);
      say('Starting…');
      el.dispatchEvent(new CustomEvent('siteaudit:check', {
        bubbles: true,
        detail: {
          pageUrl,
          respond({ ok, error, alreadyRunning }) {
            if (!ok) { setBusy(false); say(error || 'Could not start the check — please try again.', 'error'); return; }
            say(alreadyRunning ? 'A check is already running — the result appears on the Website tab.' : 'Checking your site — the result appears on the Website tab in a minute or two.');
          },
        },
      }));
    });
    return el;
  }
  register('site_audit_check', renderSiteAuditCheckCard);

  // { type: 'site_audit_settings', url?, icp?, conversionGoal?, competitorUrls?, extraPages?, checkWeekday? }
  // Only the fields present are sent, so a card that changes the competitors cannot blank the rest.
  function renderSiteAuditSettingsCard(ui, esc) {
    const clean = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
    const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const change = {};
    if (clean(ui.url, 500)) change.url = clean(ui.url, 500);
    if (clean(ui.icp, 400)) change.icp = clean(ui.icp, 400);
    if (clean(ui.conversionGoal, 200)) change.conversionGoal = clean(ui.conversionGoal, 200);
    if (Array.isArray(ui.competitorUrls)) change.competitorUrls = ui.competitorUrls.map((x) => clean(x, 500)).filter(Boolean).slice(0, 5);
    // FR#76: the other pages of their site it scores. The server checks they're on the same site.
    if (Array.isArray(ui.extraPages)) change.extraPages = ui.extraPages.map((x) => clean(x, 500)).filter(Boolean).slice(0, 8);
    const wd = Number(ui.checkWeekday);
    if (ui.checkWeekday !== undefined && ui.checkWeekday !== null && Number.isInteger(wd) && wd >= 0 && wd <= 6) change.checkWeekday = wd;
    const row = (label, v) => `<p class="text-xs text-gray-700 mt-1"><span class="font-bold">${label}:</span> ${v}</p>`;
    const rows = [
      change.url !== undefined ? row('Website', esc(change.url)) : '',
      change.icp !== undefined ? row('Who it is for', esc(change.icp)) : '',
      change.conversionGoal !== undefined ? row('Visitors should', esc(change.conversionGoal)) : '',
      change.competitorUrls !== undefined ? row('Competitors', change.competitorUrls.length ? change.competitorUrls.map(esc).join(', ') : 'none') : '',
      change.extraPages !== undefined ? row('Other pages it scores', change.extraPages.length ? change.extraPages.map(esc).join(', ') : 'none') : '',
      change.checkWeekday !== undefined ? row('Weekly check', esc(DAYS[change.checkWeekday])) : '',
    ].join('');
    const any = Object.keys(change).length > 0;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Website check settings · Approval needed</p>
      ${any ? rows : '<p class="text-xs text-amber-700 mt-2">Nothing to change was given.</p>'}
      <p class="text-xs text-gray-600 mt-2">Saved to the Website tab. If this is the first time your website is saved, its first check starts straight away (${window.taskCost('site_audit')}).${change.extraPages && change.extraPages.length ? ` Each page gets its own check every week; each check that re-scores uses ${window.taskCost('site_audit')}.` : ''}</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-sas-save ${any ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Save</button>
        <button type="button" data-sas-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-sas-status></p>`;
    const status = el.querySelector('[data-sas-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-sas-cancel]')) { setBusy(true); say('Not saved.'); return; }
      if (!e.target.closest('[data-sas-save]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('siteaudit:save', {
        bubbles: true,
        detail: {
          change,
          respond({ ok, error, started }) {
            if (!ok) { setBusy(false); say(error || 'Could not save that — please try again.', 'error'); return; }
            say(started ? 'Saved. Your first check has started — the result appears on the Website tab.' : 'Saved.');
          },
        },
      }));
    });
    return el;
  }
  register('site_audit_settings', renderSiteAuditSettingsCard);

  // { type: 'site_audit_fix_update', decisions: [{ fixId, status: 'accepted'|'dismissed'|'open'|'done' }] }
  // "done" is the user's "I've made this change"; a later check confirms it (site-audits.ts).
  function renderSiteAuditFixUpdateCard(ui, esc) {
    const WORDS = { accepted: "I'll make this change", dismissed: 'Reject', open: 'Undecided again', done: "I've made this change" };
    const decisions = (Array.isArray(ui.decisions) ? ui.decisions : [])
      .map((d) => ({ fixId: Number(d && d.fixId), status: d && d.status }))
      .filter((d) => Number.isInteger(d.fixId) && d.fixId > 0 && Object.prototype.hasOwnProperty.call(WORDS, d.status))
      .slice(0, 10);
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Suggested fixes · Approval needed</p>
      ${decisions.length
        ? `<ul class="mt-2 space-y-1">${decisions.map((d) => `<li class="text-xs text-gray-800">Fix ${esc(d.fixId)}: <span class="font-bold">${esc(WORDS[d.status])}</span></li>`).join('')}</ul>`
        : '<p class="text-xs text-amber-700 mt-2">No fixes were named.</p>'}
      <p class="text-xs text-gray-600 mt-2">The next check confirms each change once it finds it on your site.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-safu-confirm ${decisions.length ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Confirm</button>
        <button type="button" data-safu-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-safu-status></p>`;
    const status = el.querySelector('[data-safu-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-safu-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-safu-confirm]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('siteaudit:fix', {
        bubbles: true,
        detail: {
          decisions,
          respond({ results }) {
            const failed = (results || []).filter((r) => !r.ok);
            if (!failed.length) { say('Done — the Website tab is up to date.'); return; }
            say(`${(results || []).length - failed.length} saved; ${failed.map((f) => `fix ${f.fixId}: ${f.error}`).join('; ')}`, 'error');
          },
        },
      }));
    });
    return el;
  }
  register('site_audit_fix_update', renderSiteAuditFixUpdateCard);

  // { type: 'site_audit_check_update', decisions: [{ checkId, label, status: 'accepted'|'done'|'dismissed'|'open', pageUrl? }] }
  // pageUrl: the page the line is on (a checkId is per page; none = the main page) — pages first, Slice 4.
  // "I'll work on this" on a line of "Why your score isn't higher". `label` is only what this card
  // shows; the server saves the line's wording from its own latest check (site-audits.ts `check_work`).
  function renderSiteAuditCheckUpdateCard(ui, esc) {
    const WORDS = { accepted: "I'll work on this", done: "I've done this", dismissed: 'Reject', open: 'Not working on this' };
    const decisions = (Array.isArray(ui.decisions) ? ui.decisions : [])
      .map((d) => ({ checkId: String((d && d.checkId) || ''), label: String((d && d.label) || ''), status: d && d.status, pageUrl: d && typeof d.pageUrl === 'string' && d.pageUrl.trim() ? d.pageUrl.trim() : null }))
      .filter((d) => d.checkId && Object.prototype.hasOwnProperty.call(WORDS, d.status))
      .slice(0, 10);
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Why your score isn't higher · Approval needed</p>
      ${decisions.length
        ? `<ul class="mt-2 space-y-1">${decisions.map((d) => `<li class="text-xs text-gray-800">${esc(d.label || 'This check')}${d.pageUrl ? ` <span class="text-gray-500">(${esc(d.pageUrl.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))})</span>` : ''}: <span class="font-bold">${esc(WORDS[d.status])}</span></li>`).join('')}</ul>`
        : '<p class="text-xs text-amber-700 mt-2">No checks were named.</p>'}
      <p class="text-xs text-gray-600 mt-2">The next check confirms each one once your page passes it.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-sacu-confirm ${decisions.length ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Confirm</button>
        <button type="button" data-sacu-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-sacu-status></p>`;
    const status = el.querySelector('[data-sacu-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-sacu-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-sacu-confirm]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('siteaudit:checkwork', {
        bubbles: true,
        detail: {
          decisions,
          respond({ results }) {
            const failed = (results || []).filter((r) => !r.ok);
            if (!failed.length) { say('Done — the Website tab is up to date.'); return; }
            say(`${(results || []).length - failed.length} saved; ${failed.map((f) => f.error).join('; ')}`, 'error');
          },
        },
      }));
    });
    return el;
  }
  register('site_audit_check_update', renderSiteAuditCheckUpdateCard);

  // { type: 'site_audit_item_check', items: [{ kind: 'fix'|'check', id, label }] } — "Check if this is done".
  // One check reads the whole page, so naming several still starts one. It can spend, so it says so.
  // { type: 'site_audit_website_request', kind, id, label } — "Ask <Website Assistant> to make this change".
  function renderSiteAuditItemCard(ui, esc) {
    const asking = ui.type === 'site_audit_website_request';
    const items = (asking ? [ui] : (Array.isArray(ui.items) ? ui.items : []))
      .map((x) => ({ kind: x && x.kind, id: Number(x && x.id), label: String((x && x.label) || '') }))
      .filter((x) => (x.kind === 'fix' || x.kind === 'check') && Number.isInteger(x.id) && x.id > 0)
      .slice(0, 10);
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">${asking ? 'Ask your Website Assistant' : 'Check if this is done'} · Approval needed</p>
      ${items.length
        ? `<ul class="mt-2 space-y-1">${items.map((x) => `<li class="text-xs text-gray-800">${esc(x.label || 'This change')}</li>`).join('')}</ul>`
        : '<p class="text-xs text-amber-700 mt-2">Nothing was named.</p>'}
      <p class="text-xs text-gray-600 mt-2">${asking
        ? 'Opens its chat with this typed in. Nothing is sent or changed until you say so, and when you publish the change the check runs again.'
        : 'A check that re-scores uses ' + window.taskCost('site_audit') + '. If nothing has changed, it\'s free.'}</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-saic-confirm ${items.length ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${asking ? 'Open its chat' : 'Check now'}</button>
        <button type="button" data-saic-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-saic-status></p>`;
    const status = el.querySelector('[data-saic-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-saic-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-saic-confirm]')) return;
      setBusy(true);
      say(asking ? 'Opening…' : 'Starting the check…');
      const init = {
        bubbles: true,
        detail: {
          items,
          respond({ ok, error }) {
            if (ok) { say(asking ? 'Its chat is open with this typed in.' : 'Checking now. The Website tab will show what it finds.'); return; }
            say(error || 'That didn\'t work.', 'error');
          },
        },
      };
      el.dispatchEvent(asking ? new CustomEvent('siteaudit:askwebsite', init) : new CustomEvent('siteaudit:itemcheck', init));
    });
    return el;
  }
  register('site_audit_item_check', renderSiteAuditItemCard);
  register('site_audit_website_request', renderSiteAuditItemCard);

  // { type: 'site_audit_handoff', target: 'social_media_manager'|'blog_writer'|'campaign_orchestrator', title?, brief }
  // Opens the target assistant's chat with the brief TYPED IN — the user reads it and sends it. The
  // same as "Brief <name>" under "Ideas for your other assistants" on the Website tab.
  function renderSiteAuditHandoffCard(ui, esc) {
    const TARGETS = { social_media_manager: 'Social Media Assistant', blog_writer: 'Blog Writing Assistant', campaign_orchestrator: 'Campaign Assistant' };
    const target = Object.prototype.hasOwnProperty.call(TARGETS, ui.target) ? ui.target : null;
    const clean = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
    const brief = clean(ui.brief, 800);
    const title = clean(ui.title, 80);
    const label = target ? ((window.RoleLabels && window.RoleLabels.get && window.RoleLabels.get(target)) || TARGETS[target]) : '';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Brief for your ${esc(label || 'other assistant')}</p>
      ${title ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(title)}</p>` : ''}
      <p class="text-xs text-gray-700 mt-1">${brief ? esc(brief) : '<span class="text-amber-700">No brief was given.</span>'}</p>
      <p class="text-xs text-gray-600 mt-2">Opens their chat with this typed in. Nothing is sent until you send it.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-sah-open ${target && brief ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Open their chat</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-sah-status></p>`;
    const status = el.querySelector('[data-sah-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sah-open]');
      if (!btn) return;
      btn.disabled = true;
      el.dispatchEvent(new CustomEvent('siteaudit:handoff', {
        bubbles: true,
        detail: {
          target, brief, title,
          respond({ ok, error }) {
            btn.disabled = false;
            if (!ok) say(error || 'Could not open their chat.', 'error');
          },
        },
      }));
    });
    return el;
  }
  register('site_audit_handoff', renderSiteAuditHandoffCard);

  // ── Built-ins: Website Assistant cards (docs/website-assistant-plan.md §5.5) ───────────────────
  // The chat twins of the Website tab — same server action (sites.ts `apply` / `draft`), handled in
  // chat-session.js. The user's click applies; the server's gate (site-definition.ts) re-checks every
  // change and refuses the whole batch if any one would break a rule.

  // Plain words for each change — never the internal page or section ids the operations carry.
  const SITE_SECTION_WORDS = { hero: 'top (hero)', features: 'features', steps: 'steps', text: 'text', faq: 'questions', testimonials: 'testimonials', cta: 'call-to-action', social_feed: 'latest social posts', blog_posts: 'latest blog posts', listings: 'listings' };
  const SITE_PROP_WORDS = { headline: 'headline', subheadline: 'line under the headline', eyebrow: 'small label', primaryCta: 'main button', secondaryCta: 'second button',
    image: 'picture', heading: 'heading', intro: 'introduction', items: 'items', body: 'text', button: 'button', layout: 'layout',
    platforms: 'platforms shown', count: 'number of posts', enabled: 'on/off' };
  const SITE_OP_WORDS = {
    add_page: (o) => `Add a page: “${o.title || ''}”`,
    update_page: (o) => (o.title ? `Rename a page to “${o.title}”` : typeof o.menuParent === 'string' && o.menuParent ? 'Put a page in a drop-down in the menu' : o.menuParent === null ? 'Give a page its own place in the menu' : o.hideFromMenu === true ? 'Hide a page from the menu' : o.hideFromMenu === false ? 'Show a page in the menu' : o.seo ? 'Update a page\'s search title and description' : 'Update a page'),
    remove_page: () => 'Remove a page',
    add_section: (o) => `Add a ${SITE_SECTION_WORDS[(o.section || {}).type] || 'new'} section`,
    update_section: (o) => {
      // The social posts section's switch, said as what it does.
      const keys = Object.keys(o.props || {});
      if (keys.length === 1 && keys[0] === 'enabled' && !o.look) return o.props.enabled ? 'Switch the social posts section on' : 'Switch the social posts section off (kept, not shown)';
      const words = Object.keys(o.props || {}).map((k) => SITE_PROP_WORDS[k] || k);
      const look = o.look || {};
      if (look.menuLabel) words.push(`menu label (“${look.menuLabel}”)`);
      if (look.background || look.columns) words.push('look');
      return `Change the ${words.join(', ') || 'section'}`;
    },
    set_structure: (o) => (o.structure === 'one_page' ? 'Make it a one-page site (the menu jumps down the page)' : 'Make it a site of several pages'),
    combine_pages: () => 'Combine every page into one page',
    apply_template: (o) => (o.mode === 'full' ? `Start again with the ${o.templateId} template (replaces your pages)` : `Use the ${o.templateId} template's design (your words and pictures stay)`),
    split_pages: () => 'Split the home page back into separate pages, one per menu entry',
    remove_section: () => 'Remove a section',
    move_section: (o) => (o.toPageId && o.toPageId !== o.pageId ? 'Move a section to another page' : 'Move a section'),
    set_theme: () => 'Change the design (colours, lettering or corners)',
    set_settings: (o) => {
      const f = o.settings && Array.isArray(o.settings.features) ? o.settings.features : null;
      const blog = o.settings && o.settings.blog && typeof o.settings.blog === 'object' ? o.settings.blog : null;
      if (!f && blog) return blog.enabled === false ? 'Take your blog off the website' : `Show your Blog Assistant's posts at /blog${blog.menuLabel ? ` ("${blog.menuLabel}" in the menu)` : ''}`;
      if (!f) return 'Update the business details';
      const WORDS = { shop: 'selling', bookings: 'bookings', menu: 'a menu', hours: 'opening hours', gallery: 'a gallery', reviews: 'reviews', signup: 'email sign-up', faq: 'questions & answers' };
      const on = f.map((k) => WORDS[k]).filter(Boolean);
      return `Set what your website does: ${on.length ? on.join(', ') : 'just the basics'} (everything else hidden)`;
    },
    set_footer: () => 'Change the footer text',
    set_nav: () => 'Change the menu',
  };

  // { type: 'site_changes', summary, ops: SiteOperation[] }
  function renderSiteChangesCard(ui, esc) {
    // Never apply part of a card: the changes land together or not at all. A card with more than the
    // server takes (25), or a change this card can't read, is refused here in words instead of quietly
    // dropping the rest — dropped add_page / add_section ops were pages that "never appeared" (issue #31).
    const given = Array.isArray(ui.ops) ? ui.ops : [];
    const ops = given.filter((o) => o && typeof o === 'object' && SITE_OP_WORDS[o.op]);
    const MAX_SITE_OPS = 25;
    const blocked = ops.length !== given.length
      ? 'This card has a change it can’t make. Ask the assistant to send it again — nothing was changed.'
      : ops.length > MAX_SITE_OPS
        ? `This card has ${ops.length} changes — up to ${MAX_SITE_OPS} can be applied at once. Ask the assistant to split it into two cards — nothing was changed.`
        : '';
    const summary = typeof ui.summary === 'string' ? ui.summary.slice(0, 300) : '';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Changes to your website · Approval needed</p>
      ${summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(summary)}</p>` : ''}
      ${ops.length ? `<ul class="mt-2 space-y-1 list-disc pl-5">${ops.slice(0, MAX_SITE_OPS).map((o) => `<li class="text-xs text-gray-700">${esc(SITE_OP_WORDS[o.op](o))}</li>`).join('')}</ul>` : '<p class="text-xs text-amber-700 mt-2">No changes were given.</p>'}
      ${blocked ? `<p class="text-xs font-semibold text-amber-700 mt-2" data-sc-blocked>${esc(blocked)}</p>` : ''}
      <p class="text-xs text-gray-600 mt-2">Changes your draft only — nothing is live. The preview on the Website tab updates straight away.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-sc-apply ${ops.length && !blocked ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Apply changes</button>
        <button type="button" data-sc-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-sc-status></p>`;
    const status = el.querySelector('[data-sc-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-sc-cancel]')) { setBusy(true); say('Not applied.'); return; }
      if (!e.target.closest('[data-sc-apply]') || blocked) return;
      setBusy(true);
      say('Applying…');
      el.dispatchEvent(new CustomEvent('site:apply', {
        bubbles: true,
        detail: {
          ops,
          respond({ ok, error, warnings }) {
            if (!ok) { setBusy(false); say(error || 'Could not apply that — nothing was changed.', 'error'); return; }
            say(warnings && warnings.length ? `Applied. ${warnings.join(' ')}` : 'Applied — see the preview on the Website tab.');
          },
        },
      }));
    });
    return el;
  }
  register('site_changes', renderSiteChangesCard);

  // { type: 'site_draft_request', request, images?, videos? } — images and videos: 'stock' | 'ai' | 'none',
  // the placeholder media they chose. What AI costs and who may have it comes from the server
  // (site:draftOptions → sites.ts draft_options), so a card reopened later still states the true price.
  function renderSiteDraftRequestCard(ui, esc) {
    const request = typeof ui.request === 'string' ? ui.request.replace(/\s+/g, ' ').trim().slice(0, 2000) : '';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Draft your whole site</p>
      ${request ? `<p class="text-xs text-gray-700 mt-2"><span class="font-bold">Your wishes:</span> ${esc(request)}</p>` : ''}
      <p class="text-xs text-gray-600 mt-2">Writes every page again, replacing your current draft. Nothing is live. Uses ${window.taskCost('site_draft')} from your monthly allowance.</p>
      <div class="grid gap-2 mt-3">
        <label class="block text-xs font-bold text-gray-700">Placeholder pictures
          <select data-sd-images class="mt-1 w-full border border-gray-300 rounded-lg px-2 py-1.5 text-sm font-normal bg-white"></select></label>
        <label class="block text-xs font-bold text-gray-700">Placeholder videos
          <select data-sd-videos class="mt-1 w-full border border-gray-300 rounded-lg px-2 py-1.5 text-sm font-normal bg-white"></select></label>
      </div>
      <p class="hidden mt-1 text-xs text-gray-500" data-sd-why></p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-sd-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Draft my whole site</button>
        <button type="button" data-sd-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-sd-status></p>`;
    const status = el.querySelector('[data-sd-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button, select').forEach((x) => { x.disabled = b; });
    const words = (n) => `${n} task${n === 1 ? '' : 's'}`;
    const fillChoices = (o) => {
      const fill = (select, kind, given, fallback, stock, none, aiText) => {
        const allowed = !!(o && o[kind] && o[kind].aiAllowed);
        const answer = o && o.answers && o.answers[kind];
        const want = given || answer || fallback;
        select.innerHTML = `<option value="stock">${stock}</option>${allowed ? `<option value="ai">${esc(aiText(o[kind]))}</option>` : ''}<option value="none">${none}</option>`;
        select.value = want === 'ai' && !allowed ? fallback : want;
      };
      fill(el.querySelector('[data-sd-images]'), 'images', ui.images, 'stock', 'Stock photos (free)', 'No pictures', (x) => `AI-made: ${words(x.aiTasksEach)} each, up to ${words(x.aiTasksEach * x.aiMax)}`);
      fill(el.querySelector('[data-sd-videos]'), 'videos', ui.videos, 'none', 'Stock videos (free)', 'No videos', (x) => `AI-made: ${words(x.aiTasksEach * x.aiMax)} for one clip`);
      const why = o ? [o.images.aiAllowed ? '' : o.images.aiWhyNot, o.videos.aiAllowed ? '' : o.videos.aiWhyNot].filter(Boolean).join(' ') : '';
      const whyEl = el.querySelector('[data-sd-why]');
      whyEl.textContent = why;
      whyEl.classList.toggle('hidden', !why);
    };
    fillChoices(null);
    // The card is rendered before it is in the page, so ask once it has been added.
    setTimeout(() => {
      el.dispatchEvent(new CustomEvent('site:draftOptions', { bubbles: true, detail: { respond: (o) => { if (o) fillChoices(o); } } }));
    }, 0);
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-sd-cancel]')) { setBusy(true); say('Not started.'); return; }
      if (!e.target.closest('[data-sd-go]')) return;
      const media = { images: el.querySelector('[data-sd-images]').value, videos: el.querySelector('[data-sd-videos]').value };
      setBusy(true);
      say('Starting…');
      el.dispatchEvent(new CustomEvent('site:draft', {
        bubbles: true,
        detail: {
          request,
          media,
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'Could not start the draft.', 'error'); return; }
            say('Drafting your site — it appears on the Website tab in a few minutes, and you\'ll be notified.');
            // Moving dots while it works (the preview says when it's done).
            if (!document.getElementById('cq-dots-style')) {
              const st = document.createElement('style');
              st.id = 'cq-dots-style';
              st.textContent = '@keyframes cq-dot{0%,80%,100%{opacity:.25}40%{opacity:1}}.cq-dots i{display:inline-block;width:6px;height:6px;margin-left:3px;border-radius:9999px;background:currentColor;animation:cq-dot 1.2s infinite}.cq-dots i:nth-child(2){animation-delay:.15s}.cq-dots i:nth-child(3){animation-delay:.3s}';
              document.head.appendChild(st);
            }
            status.insertAdjacentHTML('beforeend', ' <span class="cq-dots" aria-hidden="true"><i></i><i></i><i></i></span>');
            // The Website tab says when the draft has landed (site:drafted); stop the dots then.
            document.addEventListener('site:drafted', (ev) => {
              const ok = !(ev.detail && ev.detail.error);
              say(ok ? (ev.detail && ev.detail.note) || 'Done — your new draft is in the preview.' : (ev.detail.error || 'The draft didn\'t finish.'), ok ? '' : 'error');
            }, { once: true });
          },
        },
      }));
    });
    return el;
  }
  register('site_draft_request', renderSiteDraftRequestCard);

  // { type: 'chat_questions', intro?, questions: [{ question, options: [..], multiple?, other? }] }
  // The step-by-step questions an assistant asks before it builds something (owner 2026-11-04, after
  // trying Lovable): one question at a time, tap an answer (or type "something else"), Back / Next,
  // then "Send answers" sends them as the user's own message (chat:send). It changes nothing and spends
  // nothing itself — the assistant's next reply proposes the work as its usual card. The chat closes
  // the card (questions:closed) as soon as the user sends anything, so typing instead also answers it.
  function renderChatQuestionsCard(ui, esc) {
    const clean = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
    const qs = (Array.isArray(ui.questions) ? ui.questions : []).slice(0, 6).map((q) => ({
      question: clean(q && q.question, 200),
      // An answer is "text", or { label, description } — a line under it saying what it means.
      options: (Array.isArray(q && q.options) ? q.options : []).map((o) => (o && typeof o === 'object'
        ? { label: clean(o.label, 80), description: clean(o.description, 160) } : { label: clean(o, 80), description: '' }))
        .filter((o) => o.label).slice(0, 6),
      multiple: !!(q && q.multiple),
      other: !(q && q.other === false),
    })).filter((q) => q.question && (q.options.length || q.other));
    if (!qs.length) return null;
    const intro = clean(ui.intro, 300);
    const answers = qs.map(() => ({ picked: [], other: '' }));
    let at = 0;
    let sent = false;
    const qid = `cq-${Math.random().toString(36).slice(2, 8)}`;
    const el = document.createElement('div');
    const openClass = 'bg-white border-2 border-gray-200 rounded-xl shadow-sm p-4 w-full max-w-md';
    el.className = openClass;
    el.setAttribute('data-questions-open', '');
    const pill = (on) => `display:inline-flex;align-items:center;gap:6px;text-align:left;border-radius:10px;padding:8px 12px;font-size:13px;font-weight:600;cursor:pointer;border:1.5px solid ${on ? '#db2777' : '#e5e7eb'};background:${on ? '#fdf2f8' : '#fff'};color:${on ? '#831843' : '#1f2937'}`;
    const answerText = (a) => [...a.picked, a.other.trim()].filter(Boolean).join(', ');
    function paint() {
      const q = qs[at];
      const a = answers[at];
      const last = at === qs.length - 1;
      el.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <p class="text-xs font-bold text-gray-500 tracking-wider uppercase">A few quick questions</p>
          <p class="text-xs font-semibold text-gray-500">${at + 1} of ${qs.length}</p>
        </div>
        <div aria-hidden="true" style="height:4px;background:#f3f4f6;border-radius:9999px;margin-top:8px;overflow:hidden"><div style="height:100%;width:${Math.round(((at + 1) / qs.length) * 100)}%;background:#db2777;border-radius:9999px;transition:width .2s"></div></div>
        ${at === 0 && intro ? `<p class="text-xs text-gray-600 mt-3">${esc(intro)}</p>` : ''}
        <p class="text-sm font-bold text-gray-900 mt-3" id="${qid}">${esc(q.question)}</p>
        ${q.multiple ? '<p class="text-xs text-gray-500 mt-0.5">Choose any that fit.</p>' : ''}
        <div class="${q.options.some((o) => o.description) ? 'flex flex-col' : 'flex flex-wrap'} gap-2 mt-3" role="group" aria-labelledby="${qid}">${q.options.map((o, i) => {
          const on = a.picked.includes(o.label);
          return `<button type="button" data-cq-opt="${i}" aria-pressed="${on}" style="${pill(on)}">${q.multiple ? `<span aria-hidden="true">${on ? '☑' : '☐'}</span>` : ''}<span>${esc(o.label)}${o.description ? `<span style="display:block;font-weight:400;font-size:12px;color:#6b7280;margin-top:2px">${esc(o.description)}</span>` : ''}</span></button>`;
        }).join('')}</div>
        ${q.other ? `<input data-cq-other class="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mt-3" placeholder="${q.options.length ? 'Or type something else…' : 'Type your answer…'}" aria-label="${q.options.length ? 'Something else' : 'Your answer'}" value="${esc(a.other)}" maxlength="300">` : ''}
        <div class="flex flex-wrap items-center justify-between gap-2 mt-4">
          <div class="flex gap-2">${at > 0 ? '<button type="button" data-cq-back class="btn-secondary border px-3 py-1.5 text-xs font-bold rounded-lg">Back</button>' : ''}<button type="button" data-cq-skipall class="text-xs font-bold text-gray-500 hover:text-gray-800 px-2" title="Let the assistant decide">Skip all</button></div>
          <div class="flex gap-2">
            ${last ? '' : `<button type="button" data-cq-skip class="btn-secondary border px-3 py-1.5 text-xs font-bold rounded-lg">${answerText(a) ? 'Next' : 'Skip'}</button>`}
            ${last ? '<button type="button" data-cq-send class="btn-primary px-4 py-1.5 text-xs font-bold rounded-lg disabled:opacity-50">Send answers</button>' : ''}
          </div>
        </div>
        <p class="hidden mt-2 text-xs font-semibold text-red-600" data-cq-status></p>`;
    }
    function done(answeredHere, sentText) {
      el.removeAttribute('data-questions-open');
      // A reload: fill the answers back in from the message that sent them ("• question — answer").
      if (sentText) {
        sentText.split('\n').slice(1).forEach((line, i) => {
          const head = qs[i] ? `• ${qs[i].question} — ` : null;
          if (!head || !line.startsWith(head)) return;
          const v = line.slice(head.length);
          answers[i] = { picked: [], other: v === '(skipped)' ? '' : v };
        });
        answeredHere = true;
      }
      // What THEY said, so it sits on their side like their own messages, in their colour, with the
      // answers (not the questions) as the thing to read at a glance.
      const rows = qs.map((q, i) => {
        const v = answerText(answers[i]);
        return `<li><p style="font-size:0.75rem;line-height:1.1rem" class="text-gray-500">${esc(q.question)}</p><p style="font-size:0.875rem" class="font-bold ${v ? 'text-gray-900' : 'text-gray-400'}">${esc(v || 'Skipped')}</p></li>`;
      }).join('');
      if (answeredHere) {
        el.className = 'rounded-2xl rounded-br-md shadow-sm px-4 py-3';
        el.style.cssText = 'align-self:flex-end;width:85%;max-width:24rem;background:var(--color-emerald-50,#fdf2f8);border:1px solid var(--color-emerald-100,#fbcfe8)';
        el.innerHTML = `<div class="flex items-center justify-between gap-2"><p class="text-xs font-bold text-gray-500 tracking-wider uppercase">Your answers</p><button type="button" data-cq-change class="text-xs font-bold text-emerald-800 hover:underline" style="background:none;border:0;cursor:pointer" title="Go through the questions again and send new answers">Change answers</button></div><ul class="mt-2 space-y-2">${rows}</ul>`;
      } else {
        el.innerHTML = `<p class="text-xs font-bold text-gray-500 tracking-wider uppercase">A few quick questions</p><p class="text-xs text-gray-500 mt-1">Answered in the chat.</p>`;
      }
    }
    // "Change answers": the questions again, filled in with what they said; sending sends new answers.
    function reopen() {
      sent = false;
      at = 0;
      el.className = openClass;
      el.style.cssText = '';
      el.setAttribute('data-questions-open', '');
      paint();
      el.querySelector('[data-cq-opt], [data-cq-other]')?.focus();
    }
    el.addEventListener('questions:closed', (e) => done(sent, !sent && e.detail && e.detail.answers));
    el.addEventListener('input', (e) => {
      if (!e.target.matches('[data-cq-other]')) return;
      answers[at].other = e.target.value;
      const skip = el.querySelector('[data-cq-skip]');
      if (skip) skip.textContent = answerText(answers[at]) ? 'Next' : 'Skip';
    });
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !e.target.matches('[data-cq-other]')) return;
      e.preventDefault();
      (el.querySelector('[data-cq-skip]') || el.querySelector('[data-cq-send]'))?.click();
    });
    el.addEventListener('click', (e) => {
      const opt = e.target.closest('[data-cq-opt]');
      const q = qs[at];
      const a = answers[at];
      if (opt) {
        const o = q.options[Number(opt.dataset.cqOpt)].label;
        if (q.multiple) { a.picked = a.picked.includes(o) ? a.picked.filter((x) => x !== o) : [...a.picked, o]; paint(); el.querySelector(`[data-cq-opt="${opt.dataset.cqOpt}"]`)?.focus(); return; }
        a.picked = a.picked[0] === o ? [] : [o];
        // One answer: picking it moves straight on (the last question waits for "Send answers").
        if (a.picked.length && at < qs.length - 1) { at++; paint(); el.querySelector('[data-cq-opt], [data-cq-other]')?.focus(); return; }
        paint();
        el.querySelector(`[data-cq-opt="${opt.dataset.cqOpt}"]`)?.focus();
        return;
      }
      if (e.target.closest('[data-cq-change]')) { reopen(); return; }
      if (e.target.closest('[data-cq-back]')) { at = Math.max(0, at - 1); paint(); el.querySelector('[data-cq-opt], [data-cq-other]')?.focus(); return; }
      if (e.target.closest('[data-cq-skip]')) { at = Math.min(qs.length - 1, at + 1); paint(); el.querySelector('[data-cq-opt], [data-cq-other]')?.focus(); return; }
      const skipAll = !!e.target.closest('[data-cq-skipall]');
      if (!skipAll && !e.target.closest('[data-cq-send]')) return;
      if (!skipAll && !answers.some((x) => answerText(x))) {
        const st = el.querySelector('[data-cq-status]');
        st.textContent = 'Answer at least one question, or just type in the chat instead.';
        st.classList.remove('hidden');
        return;
      }
      const lines = qs.map((x, i) => `• ${x.question} — ${answerText(answers[i]) || '(skipped)'}`);
      const text = skipAll ? 'Skip the questions — use your best judgement from what you know about my business.' : `My answers:\n${lines.join('\n')}`;
      sent = true;
      el.querySelectorAll('button, input').forEach((b) => { b.disabled = true; });
      el.dispatchEvent(new CustomEvent('chat:send', {
        bubbles: true,
        detail: {
          text,
          respond({ ok, error }) {
            if (ok) return;
            sent = false;
            el.querySelectorAll('button, input').forEach((b) => { b.disabled = false; });
            const st = el.querySelector('[data-cq-status]');
            st.textContent = error || 'Could not send your answers.';
            st.classList.remove('hidden');
          },
        },
      }));
    });
    paint();
    return el;
  }
  register('chat_questions', renderChatQuestionsCard);

  // { type: 'site_import_request', url } — "Import my current site" (sites.ts `import`, the same action
  // as the Website tab's "Read my site"). The owner confirms the site is theirs and chooses what happens
  // to its pictures HERE — the assistant never decides either. It makes a draft to review; nothing is
  // replaced until they choose "Use this as my draft".
  function renderSiteImportRequestCard(ui, esc) {
    const url = typeof ui.url === 'string' ? ui.url.replace(/\s+/g, '').slice(0, 500) : '';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    const name = `si-pics-${Math.random().toString(36).slice(2, 8)}`;
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Import your current site</p>
      <label class="block text-xs font-bold text-gray-700 mt-2">Address
        <input data-si-url class="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mt-1" value="${esc(url)}" placeholder="yourbusiness.co.uk"></label>
      <fieldset class="mt-2"><legend class="text-xs font-bold text-gray-700">Its pictures</legend>
        <label class="flex items-start gap-2 text-xs text-gray-700 mt-1"><input type="radio" name="${name}" value="copy"> <span>Copy them into my picture library and use them</span></label>
        <label class="flex items-start gap-2 text-xs text-gray-700 mt-1"><input type="radio" name="${name}" value="skip"> <span>Leave them out</span></label>
      </fieldset>
      <label class="flex items-start gap-2 text-xs text-gray-700 mt-2"><input type="checkbox" data-si-own> <span>This website belongs to my business, and I have the right to use its words and pictures.</span></label>
      <p class="text-xs text-gray-600 mt-2">Your own words are laid out unchanged; prices aren't copied (they belong in Business Information). You'll see the result before it replaces anything. Uses ${window.taskCost('site_words')}, only if a draft is made.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-si-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Read my site</button>
        <button type="button" data-si-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-si-status></p>`;
    const status = el.querySelector('[data-si-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button, input').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-si-cancel]')) { setBusy(true); say('Not started.'); return; }
      if (!e.target.closest('[data-si-go]')) return;
      const address = el.querySelector('[data-si-url]').value.trim();
      const pick = el.querySelector(`input[name="${name}"]:checked`);
      if (!address) { say('Type your website\'s address.', 'error'); return; }
      if (!pick) { say('Choose what happens to your pictures.', 'error'); return; }
      if (!el.querySelector('[data-si-own]').checked) { say('Tick the box to say this website is yours — only import your own site.', 'error'); return; }
      setBusy(true);
      say('Starting…');
      el.dispatchEvent(new CustomEvent('site:import', {
        bubbles: true,
        detail: {
          url: address, pictures: pick.value, ownSite: true,
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'The import couldn\'t be started.', 'error'); return; }
            say('Reading your site — the imported draft appears on the Website tab in a minute or two, and you\'ll be notified. Nothing has changed yet.');
          },
        },
      }));
    });
    return el;
  }
  register('site_import_request', renderSiteImportRequestCard);

  // { type: 'site_publish_open', blocker } — takes them to the Publish card on the Website tab. It never
  // publishes: that is a click there (sites.ts publish), so the owner always decides what goes live.
  function renderSitePublishOpenCard(ui, esc) {
    const blocker = typeof ui.blocker === 'string' && ui.blocker.trim() ? ui.blocker.trim().slice(0, 400) : '';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Publish your site</p>
      ${blocker ? `<p class="text-xs font-semibold text-amber-800 mt-2">Before you can publish: ${esc(blocker)}</p>` : ''}
      <p class="text-xs text-gray-600 mt-2">Publishing is a button on your Website tab, so you always decide what goes live. Nothing changes until you press it there.</p>
      <div class="mt-3"><button type="button" data-sp-open class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition">Open the Publish card</button></div>`;
    el.addEventListener('click', (e) => {
      if (!e.target.closest('[data-sp-open]')) return;
      window._activateMainTab?.('sitebuilder');
      // The Website tab paints its cards as it opens; bring the Publish card into view once it is there.
      let tries = 0;
      const find = () => {
        const card = document.querySelector('[data-site-host="website"] [data-site-block="publish"]:not([hidden])');
        // Painted AND its tab showing (a card in a hidden tab can't be scrolled to).
        if (card && card.getClientRects().length) { card.scrollIntoView({ block: 'start' }); const b = card.querySelector('button:not([disabled]), input'); if (b) b.focus({ preventScroll: true }); return; }
        if (++tries < 20) setTimeout(find, 150);
      };
      find();
    });
    return el;
  }
  register('site_publish_open', renderSitePublishOpenCard);

  // { type: 'site_import_decision', decision: 'use' | 'discard' } — the owner's decision on an imported
  // draft (sites.ts import_accept / import_discard, the Website tab's two buttons).
  function renderSiteImportDecisionCard(ui) {
    const use = ui.decision === 'use';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Your imported site</p>
      <p class="text-xs text-gray-700 mt-2">${use
        ? 'Replace your current draft with the imported pages. Your design stays, and nothing goes live until you publish.'
        : 'Throw the imported pages away. Your current draft stays as it is; any copied pictures stay in your library.'}</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-sid-go class="${use ? 'btn-primary' : 'btn-destructive'} px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">${use ? 'Use this as my draft' : 'Discard it'}</button>
        <button type="button" data-sid-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-sid-status></p>`;
    const status = el.querySelector('[data-sid-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-sid-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-sid-go]')) return;
      setBusy(true);
      say(use ? 'Using it…' : 'Discarding…');
      el.dispatchEvent(new CustomEvent('site:importDecision', {
        bubbles: true,
        detail: {
          decision: use ? 'use' : 'discard',
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'That didn\'t work — nothing changed.', 'error'); return; }
            say(use ? 'Done — the imported pages are your draft. See the preview on the Website tab.' : 'Discarded. Your draft is unchanged.');
          },
        },
      }));
    });
    return el;
  }
  register('site_import_decision', renderSiteImportDecisionCard);

  // { type: 'site_import_products' } — the products the import found on their old shop into Business
  // Information ▸ Products & Services (sites.ts import_products, the import card's same button). All of
  // them; the Website tab's list lets them untick some. Prices go there, never onto the site.
  function renderSiteImportProductsCard() {
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Products from your old shop</p>
      <p class="text-xs text-gray-700 mt-2">Add the products we found on your old shop to Business Information ▸ Products & Services, with their prices and a link to each one's page. Any already there by name stay as they are. Prices never go on your website. To leave some out, untick them on the Website tab instead.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-sip-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Add them</button>
        <button type="button" data-sip-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-sip-status></p>`;
    const status = el.querySelector('[data-sip-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-sip-cancel]')) { setBusy(true); say('Nothing added.'); return; }
      if (!e.target.closest('[data-sip-go]')) return;
      setBusy(true);
      say('Adding…');
      el.dispatchEvent(new CustomEvent('site:importProducts', {
        bubbles: true,
        detail: {
          respond({ ok, error, message }) {
            if (!ok) { setBusy(false); say(error || 'That didn\'t work — nothing was added.', 'error'); return; }
            say(message || 'Added to Business Information ▸ Products & Services.');
          },
        },
      }));
    });
    return el;
  }
  register('site_import_products', renderSiteImportProductsCard);

  // { type: 'shop_settings', settings: {…} } — the shop's Delivery & returns details (online shop
  // Phase 0, shop-settings.ts): shop.ts shop_settings, the Shop tab / Orders tab forms' same save. Shows only the
  // fields the chat proposes; nothing is saved until they click.
  const SHOP_LABELS = { traderName: 'Business or trading name', traderAddress: 'Business address', contactEmail: 'Email for customers', contactPhone: 'Phone', deliveryText: 'How and when you deliver', vatNumber: 'VAT number', returnsDays: 'Days buyers have to cancel', returnPostage: 'Who pays return postage', exceptions: 'Can\'t be returned for a change of mind', extraTerms: 'Anything else buyers should know' };
  const SHOP_EX = { personalised: 'Personalised or made-to-order items', perishable: 'Items that go off quickly', sealed_hygiene: 'Sealed hygiene items once opened', sealed_media: 'Sealed recordings or software once opened', mixed: 'Items mixed with other things after delivery' };
  function renderShopSettingsCard(data) {
    const settings = (data && data.settings && typeof data.settings === 'object') ? data.settings : {};
    const keys = Object.keys(SHOP_LABELS).filter((k) => Object.prototype.hasOwnProperty.call(settings, k));
    const show = (k, v) => {
      if (k === 'returnPostage') return v === 'seller' ? 'We do' : 'The buyer';
      if (k === 'returnsDays') return `${Number(v) || 14} days`;
      if (k === 'exceptions') return (Array.isArray(v) && v.length) ? v.map((x) => SHOP_EX[x] || x).join('; ') : 'None';
      return v == null || v === '' ? '(left empty)' : String(v);
    };
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Delivery &amp; returns details</p>
      <p class="text-xs text-gray-700 mt-2">Buyers see these on your Delivery &amp; returns page, beside the Pay button and in their order email. Check them before saving.</p>
      <dl class="mt-3 space-y-2">${keys.map((k) => `<div><dt class="text-xs font-bold text-gray-700">${escapeHtml(SHOP_LABELS[k])}</dt><dd class="text-xs text-gray-900 whitespace-pre-line">${escapeHtml(show(k, settings[k]))}</dd></div>`).join('') || '<p class="text-xs text-gray-500">No details to save.</p>'}</dl>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-shs-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${keys.length ? '' : 'disabled'}>Save details</button>
        <button type="button" data-shs-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-shs-status role="status"></p>`;
    const status = el.querySelector('[data-shs-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-shs-cancel]')) { setBusy(true); say('Nothing saved.'); return; }
      if (!e.target.closest('[data-shs-go]')) return;
      setBusy(true);
      say('Saving…');
      const clean = {};
      keys.forEach((k) => { clean[k] = settings[k]; });
      el.dispatchEvent(new CustomEvent('site:shopSettings', {
        bubbles: true,
        detail: {
          settings: clean,
          respond({ ok, error, message }) {
            if (!ok) { setBusy(false); say(error || 'That didn\'t work — nothing was saved.', 'error'); return; }
            say(message || 'Saved.');
          },
        },
      }));
    });
    return el;
  }
  register('shop_settings', renderShopSettingsCard);

  // { type: 'product_stock', productId, productName, stock?, lowStockAt? } — a product's stock level
  // (online shop Phase 1, shop-stock.ts): shop.ts product_stock, the Shop tab Stock card's same save.
  // Only the keys the chat sends are changed; null clears (not tracked / no warning). Nothing is saved
  // until they click.
  function renderProductStockCard(data) {
    const d = data || {};
    const has = (k) => Object.prototype.hasOwnProperty.call(d, k);
    const productId = Number(d.productId);
    const words = (v, none) => (v == null || v === '' ? none : `${Number(v)}`);
    const rows = [];
    if (has('stock')) rows.push(['In stock', d.stock === 0 ? '0 (shows as Sold out)' : words(d.stock, 'Not tracked (always buyable)')]);
    if (has('lowStockAt')) rows.push(['Warn me at', words(d.lowStockAt, 'No warning')]);
    const ok = Number.isInteger(productId) && productId > 0 && rows.length;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Stock</p>
      <p class="text-sm font-bold text-gray-900 mt-2">${escapeHtml(d.productName || 'Product')}</p>
      <dl class="mt-2 space-y-1">${rows.map(([k, v]) => `<div class="flex gap-2"><dt class="text-xs font-bold text-gray-700">${escapeHtml(k)}:</dt><dd class="text-xs text-gray-900">${escapeHtml(v)}</dd></div>`).join('') || '<p class="text-xs text-gray-500">Nothing to save.</p>'}</dl>
      <p class="text-xs text-gray-600 mt-2">At 0 your website shows Sold out. Stock goes down by itself when an order is paid.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-pst-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${ok ? '' : 'disabled'}>Save stock</button>
        <button type="button" data-pst-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-pst-status role="status"></p>`;
    const status = el.querySelector('[data-pst-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-pst-cancel]')) { setBusy(true); say('Nothing saved.'); return; }
      if (!e.target.closest('[data-pst-go]')) return;
      setBusy(true);
      say('Saving…');
      const change = { productId };
      if (has('stock')) change.stock = d.stock;
      if (has('lowStockAt')) change.lowStockAt = d.lowStockAt;
      el.dispatchEvent(new CustomEvent('shop:productStock', {
        bubbles: true,
        detail: {
          change,
          respond({ ok: done, error, message }) {
            if (!done) { setBusy(false); say(error || 'That didn\'t work — nothing was saved.', 'error'); return; }
            say(message || 'Saved.');
          },
        },
      }));
    });
    return el;
  }
  register('product_stock', renderProductStockCard);

  // { type: 'product_photo', assetId, pictureName } — a product from a photo the owner attached (online shop Phase 2,
  // shop-product-photo.ts). "Write it from the photo" spends the task (shop.ts product_photo_draft, the Shop tab's
  // same call); the owner checks the words and TYPES the price; "Add product" saves through Business Information's
  // own save (org-products.ts POST). The AI never sets the price. Nothing is charged or saved until they click.
  function renderProductPhotoCard(data) {
    const d = data || {};
    const assetId = Number(d.assetId);
    const ok = Number.isInteger(assetId) && assetId > 0;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Product from a photo</p>
      <p class="text-sm font-bold text-gray-900 mt-2">${escapeHtml(d.pictureName || 'Your photo')}</p>
      <p class="text-xs text-gray-600 mt-1">I write the name and description from the picture; you check them and type the price.</p>
      <div data-pp-form class="hidden mt-3 space-y-2">
        <label class="block text-[11px] font-bold text-gray-600">Name<input type="text" maxlength="80" data-pp-name class="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mt-1"></label>
        <label class="block text-[11px] font-bold text-gray-600">Description<textarea rows="3" maxlength="500" data-pp-desc class="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mt-1"></textarea></label>
        <label class="block text-[11px] font-bold text-gray-600">Price in pounds (you set this)<input type="text" inputmode="decimal" data-pp-price placeholder="e.g. 12.50" class="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mt-1" style="max-width:9rem"></label>
      </div>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-pp-draft class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${ok ? '' : 'disabled'}>Write it from the photo</button>
        <button type="button" data-pp-add class="hidden btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Add product</button>
        <button type="button" data-pp-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-pp-status role="status"></p>`;
    const status = el.querySelector('[data-pp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-pp-cancel]')) { setBusy(true); say('Nothing saved or charged.'); return; }
      if (e.target.closest('[data-pp-draft]')) {
        setBusy(true);
        say('Reading the photo…');
        el.dispatchEvent(new CustomEvent('shop:productPhotoDraft', {
          bubbles: true,
          detail: {
            assetId,
            respond({ ok: done, error, draft, charged }) {
              setBusy(false);
              if (!done) { say(error || 'The photo couldn\'t be read — nothing was charged.', 'error'); return; }
              el.querySelector('[data-pp-form]').classList.remove('hidden');
              el.querySelector('[data-pp-name]').value = draft.name || '';
              el.querySelector('[data-pp-desc]').value = draft.description || '';
              el.querySelector('[data-pp-draft]').classList.add('hidden');
              el.querySelector('[data-pp-add]').classList.remove('hidden');
              say(`Check the words${charged ? ` (${charged} task${charged === 1 ? '' : 's'} used)` : ''}, type the price, then press Add product.`);
              el.querySelector('[data-pp-price]').focus();
            },
          },
        }));
        return;
      }
      if (!e.target.closest('[data-pp-add]')) return;
      const name = el.querySelector('[data-pp-name]').value.trim();
      const description = el.querySelector('[data-pp-desc]').value.trim();
      const price = el.querySelector('[data-pp-price]').value.trim().replace(/^£/, '');
      if (!name) { say('Give it a name.', 'error'); return; }
      if (!/^\d+(\.\d{1,2})?$/.test(price) || Number(price) <= 0) { say('Type the price in pounds, e.g. 12.50.', 'error'); return; }
      setBusy(true);
      say('Adding…');
      el.dispatchEvent(new CustomEvent('shop:productPhotoAdd', {
        bubbles: true,
        detail: {
          product: { kind: 'product', name, description: description || null, priceType: 'fixed', priceAmount: Number(price), priceCurrency: 'GBP', imageAssetId: assetId },
          respond({ ok: done, error }) {
            if (!done) { setBusy(false); say(error || 'It couldn\'t be added — nothing was saved.', 'error'); return; }
            say(`Added "${name}" to Business Information ▸ Products. Tell me how many you have and I'll set the stock.`);
          },
        },
      }));
    });
    return el;
  }
  register('product_photo', renderProductPhotoCard);

  // { type: 'product_options', productId, productName, group, options: [{ id?, label, price?, stock? }] } —
  // a product's options (online shop Phase 1, shop-options.ts): shop.ts product_options, the Shop tab
  // Options editor's same save. It REPLACES the list (an empty list removes the options). Nothing is
  // saved until they click.
  function renderProductOptionsCard(data) {
    const d = data || {};
    const productId = Number(d.productId);
    const list = Array.isArray(d.options) ? d.options.filter((o) => o && String(o.label || '').trim()) : null;
    const ok = Number.isInteger(productId) && productId > 0 && list !== null;
    const group = String(d.group || 'Option');
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Options</p>
      <p class="text-sm font-bold text-gray-900 mt-2">${escapeHtml(d.productName || 'Product')} · ${escapeHtml(group)}</p>
      ${list && list.length ? `<ul class="mt-2 space-y-1">${list.map((o) => `<li class="text-xs text-gray-900"><strong>${escapeHtml(o.label)}</strong> · ${o.price == null || o.price === '' ? 'the product\'s price' : escapeHtml(String(o.price))} · ${o.stock == null || o.stock === '' ? 'stock not tracked' : (Number(o.stock) === 0 ? 'sold out' : `${escapeHtml(String(o.stock))} in stock`)}</li>`).join('')}</ul>`
        : '<p class="text-xs text-gray-700 mt-2">No options: the product is bought as one item again.</p>'}
      <p class="text-xs text-gray-600 mt-2">This replaces the product's options. Buyers choose one on the product's page.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-pop-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${ok ? '' : 'disabled'}>Save options</button>
        <button type="button" data-pop-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-pop-status role="status"></p>`;
    const status = el.querySelector('[data-pop-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-pop-cancel]')) { setBusy(true); say('Nothing saved.'); return; }
      if (!e.target.closest('[data-pop-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('shop:productOptions', {
        bubbles: true,
        detail: {
          change: { productId, group, options: list.map((o) => ({ ...(o.id ? { id: Number(o.id) } : {}), label: o.label, price: o.price == null ? '' : o.price, stock: o.stock == null ? '' : o.stock })) },
          respond({ ok: done, error, message }) {
            if (!done) { setBusy(false); say(error || 'That didn\'t work — nothing was saved.', 'error'); return; }
            say(message || 'Saved.');
          },
        },
      }));
    });
    return el;
  }
  register('product_options', renderProductOptionsCard);

  // { type: 'delivery_rates', rates: [{ name, price, freeOver?, days? }], collect: { on, note? } } — the shop's UK
  // delivery choices (online shop Phase 1, shop-delivery.ts): shop.ts delivery_rates, the Shop tab Delivery card's
  // same save. It REPLACES the choices. Nothing is saved until they click (owner/admin, checked by the server).
  function renderDeliveryRatesCard(data) {
    const d = data || {};
    const rates = Array.isArray(d.rates) ? d.rates.filter((r) => r && String(r.name || '').trim()) : [];
    const collect = d.collect && typeof d.collect === 'object' ? d.collect : { on: false };
    const money = (v) => (v == null || v === '' ? '' : (Number(v) === 0 ? 'free' : `£${escapeHtml(String(v))}`));
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Delivery choices</p>
      ${rates.length || collect.on ? `<ul class="mt-2 space-y-1">${rates.map((r) => `<li class="text-xs text-gray-900"><strong>${escapeHtml(r.name)}</strong> · ${money(r.price)}${r.freeOver ? ` · free over £${escapeHtml(String(r.freeOver))}` : ''}${r.days ? ` · ${escapeHtml(r.days)}` : ''}</li>`).join('')}${collect.on ? `<li class="text-xs text-gray-900"><strong>Collect in person</strong> · free${collect.note ? ` · ${escapeHtml(collect.note)}` : ''}</li>` : ''}</ul>`
        : '<p class="text-xs text-gray-700 mt-2">No delivery choices: basket checkouts charge no delivery.</p>'}
      <p class="text-xs text-gray-600 mt-2">This replaces your delivery choices. Buyers pick one when they check out, and the cost is added before they pay.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-dlv-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Save delivery</button>
        <button type="button" data-dlv-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-dlv-status role="status"></p>`;
    const status = el.querySelector('[data-dlv-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-dlv-cancel]')) { setBusy(true); say('Nothing saved.'); return; }
      if (!e.target.closest('[data-dlv-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('shop:deliveryRates', {
        bubbles: true,
        detail: {
          change: { rates: rates.map((r) => ({ name: r.name, price: r.price == null ? '' : r.price, freeOver: r.freeOver == null ? '' : r.freeOver, days: r.days || '' })), collect: { on: !!collect.on, note: collect.note || '' } },
          respond({ ok: done, error, message }) {
            if (!done) { setBusy(false); say(error || 'That didn\'t work — nothing was saved.', 'error'); return; }
            say(message || 'Saved.');
          },
        },
      }));
    });
    return el;
  }
  register('delivery_rates', renderDeliveryRatesCard);

  // { type: 'order_update', orderId, orderSummary, status: 'posted'|'done'|'new', trackingNumber?, trackingUrl? } — one
  // order's status (online shop Phase 1, shop-orders.ts): shop.ts order_update, the Shop tab's "Mark as posted" /
  // "Mark as dealt with" same save. Posted emails the buyer from the owner's own Gmail or Outlook. Nothing is
  // saved until they click.
  function renderOrderUpdateCard(data) {
    const d = data || {};
    const status = ['posted', 'done', 'new'].includes(d.status) ? d.status : 'done';
    const orderId = Number(d.orderId);
    const num = String(d.trackingNumber || '').trim();
    const url = String(d.trackingUrl || '').trim();
    const label = status === 'posted' ? 'Mark as posted' : status === 'done' ? 'Mark as dealt with' : 'Mark as new';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Order ${Number.isInteger(orderId) ? `#${orderId}` : ''}</p>
      ${d.orderSummary ? `<p class="text-sm text-gray-900 mt-1">${escapeHtml(String(d.orderSummary).slice(0, 200))}</p>` : ''}
      <p class="text-xs text-gray-800 mt-2"><strong>${escapeHtml(label)}</strong>${status === 'posted' && num ? ` · tracking ${escapeHtml(num)}` : ''}${status === 'posted' && url ? ` · ${escapeHtml(url)}` : ''}</p>
      ${status === 'posted' ? '<p class="text-xs text-gray-600 mt-2">The buyer is emailed that it\'s on its way, from your own Gmail or Outlook (if one is connected).</p>' : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-ord-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">${escapeHtml(label)}</button>
        <button type="button" data-ord-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-ord-status role="status"></p>`;
    const say = (t, tone) => { const st = el.querySelector('[data-ord-status]'); st.textContent = t; st.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    if (!Number.isInteger(orderId) || orderId <= 0) { setBusy(true); say('This card has no order to change.', 'error'); return el; }
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-ord-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-ord-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('shop:orderUpdate', {
        bubbles: true,
        detail: {
          change: { id: orderId, status, ...(status === 'posted' ? { trackingNumber: num, trackingUrl: url } : {}) },
          respond({ ok: done, error, message }) {
            if (!done) { setBusy(false); say(error || 'That didn\'t work — nothing was changed.', 'error'); return; }
            say(message || 'Saved.');
          },
        },
      }));
    });
    return el;
  }
  register('order_update', renderOrderUpdateCard);

  // { type: 'site_words', pageId, attachmentId?, quote?, sourceUrl?, note? } — the owner's OWN words onto a page,
  // word for word (sites.ts `words` → site-words.ts). The card never carries their words for the
  // model to retype: it names an attached document, or quotes their own message (checked server-side).
  // Two clicks: "Place my words" shows exactly where everything goes; "Apply" saves it (site:apply).
  function renderSiteWordsCard(ui, esc) {
    const pageId = typeof ui.pageId === 'string' ? ui.pageId.slice(0, 40) : '';
    const attachmentId = Number.isInteger(Number(ui.attachmentId)) && Number(ui.attachmentId) > 0 ? Number(ui.attachmentId) : null;
    const quote = typeof ui.quote === 'string' && ui.quote.trim() ? ui.quote.slice(0, 20000) : null;
    // A page of their current website: the server reads its words (sites.ts words → site-source-page.ts).
    const sourceUrl = !attachmentId && !quote && typeof ui.sourceUrl === 'string' && /^https?:\/\/[^\s]+$/i.test(ui.sourceUrl.trim()) ? ui.sourceUrl.trim().slice(0, 500) : null;
    const sourceLabel = (() => { if (!sourceUrl) return ''; try { const u = new URL(sourceUrl); return (u.host.replace(/^www\./, '') + u.pathname).replace(/\/$/, ''); } catch { return sourceUrl; } })();
    const note = typeof ui.note === 'string' ? ui.note.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Your own words on your website</p>
      ${note ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(note)}</p>` : ''}
      ${sourceUrl ? `<p class="text-xs text-gray-700 mt-2">From your website: <span class="font-semibold break-all">${esc(sourceLabel)}</span></p>` : ''}
      <p class="text-xs text-gray-600 mt-2">${sourceUrl ? 'The words on that page go on this one exactly as they are on your website' : 'Your words go on the page exactly as you wrote them'} — split into headings and paragraphs, never reworded. You'll see where everything goes before anything changes. Uses ${window.taskCost('site_words')}.</p>
      <div data-sw-preview></div>
      <div class="flex flex-wrap items-center gap-2 mt-3" data-sw-actions>
        <button type="button" data-sw-go ${pageId && (attachmentId || quote || sourceUrl) ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Place my words</button>
        <button type="button" data-sw-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-sw-status></p>`;
    const status = el.querySelector('[data-sw-status]');
    const preview = el.querySelector('[data-sw-preview]');
    const actions = el.querySelector('[data-sw-actions]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    let proposal = null;
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-sw-cancel]')) { setBusy(true); say(proposal ? 'Not applied — nothing changed.' : 'Not placed.'); return; }
      if (e.target.closest('[data-sw-go]')) {
        setBusy(true);
        say('Placing your words…');
        el.dispatchEvent(new CustomEvent('site:words', {
          bubbles: true,
          detail: {
            pageId, attachmentId, quote, sourceUrl, note,
            respond({ ok, error, proposal: p, note: serverNote }) {
              if (!ok || !p) { setBusy(false); say(error || 'Your words couldn\'t be placed.', 'error'); return; }
              proposal = p;
              preview.innerHTML = `
                <p class="text-xs font-bold text-green-700 mt-3">Your wording, unchanged</p>
                <ul class="mt-2 space-y-2">${(p.preview || []).map((x) => `<li class="bg-white border border-gray-200 rounded-lg p-2"><p class="text-xs font-bold text-gray-900">${esc(x.label)}</p>${x.text ? `<p class="text-xs text-gray-700 mt-1" style="white-space:pre-wrap">${esc(x.text)}</p>` : ''}</li>`).join('')}</ul>`;
              actions.innerHTML = `
                <button type="button" data-sw-apply class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Apply to my page</button>
                <button type="button" data-sw-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`;
              say(serverNote ? `Nothing has changed yet. ${serverNote}` : 'Nothing has changed yet.');
            },
          },
        }));
        return;
      }
      if (e.target.closest('[data-sw-apply]') && proposal) {
        setBusy(true);
        say('Applying…');
        el.dispatchEvent(new CustomEvent('site:apply', {
          bubbles: true,
          detail: {
            ops: proposal.ops || [],
            respond({ ok, error, warnings }) {
              if (!ok) { setBusy(false); say(error || 'Could not apply that — nothing was changed.', 'error'); return; }
              say(warnings && warnings.length ? `Applied. ${warnings.join(' ')}` : 'Applied — see the preview on the Website tab.');
            },
          },
        }));
      }
    });
    return el;
  }
  register('site_words', renderSiteWordsCard);

  // { type: 'booking_setup', summary, settings, section?, serviceLocations? } — hours & booking rules into Business
  // Information, and (optionally) a booking section on a page: sites.ts `booking_setup`, after the
  // owner's click. The settings pass the same checks as Business Information (booking-settings.ts).
  const BK_DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
  function renderBookingSetupCard(ui, esc) {
    const settings = ui.settings && typeof ui.settings === 'object' ? ui.settings : {};
    const section = ui.section && typeof ui.section === 'object' ? ui.section : null;
    const hours = settings.weeklyHours && typeof settings.weeklyHours === 'object' ? settings.weeklyHours : null;
    const hoursList = hours ? BK_DAYS.map(([k, l]) => `<li class="text-xs text-gray-700">${l}: ${Array.isArray(hours[k]) && hours[k].length ? hours[k].map((p) => `${esc(p.start)}–${esc(p.end)}`).join(', ') : 'closed'}</li>`).join('') : '';
    const kinds = { appointment: 'Appointments', consultation: 'Consultations', table: 'Tables' };
    // Where services happen (booking-meeting.ts): [{ serviceId, location, name? }].
    const serviceLocations = Array.isArray(ui.serviceLocations) ? ui.serviceLocations.filter((x) => x && typeof x === 'object').slice(0, 100) : [];
    const LOC = { in_person: 'in person', phone: 'a phone call', video: 'a video call' };
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">${settings.mode || section || serviceLocations.length || settings.meetingUrl ? 'Set up bookings' : 'Hours &amp; location'} · Approval needed</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      ${hoursList ? `<p class="text-xs font-bold text-gray-800 mt-2">Opening hours</p><ul class="mt-1 space-y-0.5">${hoursList}</ul>` : ''}
      ${typeof settings.visitAddress === 'string' && settings.visitAddress.trim() ? `<p class="text-xs font-bold text-gray-800 mt-2">Address customers visit</p><p class="text-xs text-gray-700">${esc(settings.visitAddress).replace(/\n/g, '<br>')}</p>` : ''}
      ${typeof settings.whatsapp === 'string' && settings.whatsapp.trim() ? `<p class="text-xs text-gray-700 mt-1">WhatsApp: ${esc(settings.whatsapp)}</p>` : ''}
      ${serviceLocations.length ? `<p class="text-xs font-bold text-gray-800 mt-2">Where services happen</p><ul class="mt-1 space-y-0.5">${serviceLocations.map((x) => `<li class="text-xs text-gray-700">${esc(x.name || `Service ${x.serviceId}`)}: ${esc(LOC[x.location] || 'in person')}</li>`).join('')}</ul>` : ''}
      ${typeof settings.meetingUrl === 'string' && settings.meetingUrl.trim() ? `<p class="text-xs text-gray-700 mt-1">Video call link: ${esc(settings.meetingUrl)}</p>` : ''}
      ${settings.mode ? `<p class="text-xs text-gray-700 mt-2">${settings.mode === 'instant' ? 'Bookings are confirmed straight away.' : 'You confirm each booking.'}</p>` : ''}
      ${section ? `<p class="text-xs text-gray-700 mt-1">Adds a ${esc(kinds[section.kind] || 'booking')} section to your site.</p>` : ''}
      <p class="text-xs text-gray-600 mt-2">Saved to Business Information (Hours &amp; Location, and Bookings), where you can change it any time. Uses no tasks.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-bs-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Set up bookings</button>
        <button type="button" data-bs-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-bs-status></p>`;
    const status = el.querySelector('[data-bs-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-bs-cancel]')) { setBusy(true); say('Not set up.'); return; }
      if (!e.target.closest('[data-bs-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('site:bookingSetup', {
        bubbles: true,
        detail: {
          settings, section, serviceLocations: serviceLocations.map((x) => ({ serviceId: x.serviceId, location: x.location })),
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved — nothing was changed.', 'error'); return; }
            say('Bookings are set up — see the Website tab, under Bookings.');
          },
        },
      }));
    });
    return el;
  }
  register('booking_setup', renderBookingSetupCard);

  // { type: 'offer_profile', summary, offers } — "What does your business offer?" in Business
  // Information ▸ Products & Services (src/utils/offer-profile.ts), after the owner's click:
  // org-products.ts PATCH { offer }, the same call as the tab's tick boxes.
  // Same wording and order as src/utils/offer-profile.ts OFFER_LABELS.
  const OFFER_LABELS = {
    products: 'We sell products (physical or digital)',
    services: 'We provide services (consulting, trades, coaching, agencies)',
    subscriptions: 'We sell software or subscriptions',
    bookings: 'People book time with us (appointments, classes, tables or events)',
    visits: 'Customers visit us (a shop, venue or studio)',
    menu: 'We serve food or drink',
    stays: 'Guests stay with us (holiday lets, B&B or guest house rooms)',
  };
  function renderOfferProfileCard(ui, esc) {
    const offers = Array.isArray(ui.offers) ? ui.offers.filter((k) => OFFER_LABELS[k]) : [];
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">What your business offers · Approval needed</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <ul class="mt-2 space-y-0.5">${Object.keys(OFFER_LABELS).map((k) => `<li class="text-xs text-gray-700">${offers.includes(k) ? '✓' : '✗'} ${esc(OFFER_LABELS[k])}</li>`).join('')}</ul>
      <p class="text-xs text-gray-600 mt-2">Business Information then shows only the fields that fit. Nothing you've typed is lost. Change it any time under Products &amp; Services.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-op-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Save this</button>
        <button type="button" data-op-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-op-status></p>`;
    const status = el.querySelector('[data-op-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-op-cancel]')) { setBusy(true); say('Not changed.'); return; }
      if (!e.target.closest('[data-op-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('site:offerProfile', {
        bubbles: true,
        detail: {
          offers,
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved — nothing was changed.', 'error'); return; }
            say('Saved — Business Information now shows the fields that fit.');
          },
        },
      }));
    });
    return el;
  }
  register('offer_profile', renderOfferProfileCard);

  // { type: 'intro_offer', summary, offer } — the workspace's free trial / introductory offer
  // (src/utils/intro-offer.ts), checked by the server before it gets here. Any assistant's chat.
  // After the owner's click: org-products.ts PATCH { introOffer }, the same call as the tab's form.
  // Same wording as src/utils/intro-offer.ts INTRO_OFFER_LABELS.
  const INTRO_OFFER_LABELS = {
    free_trial: 'A free trial',
    freemium: 'A free plan',
    free_consultation: 'A free consultation or discovery call',
    first_visit: 'A first-visit or first-booking offer',
    intro_discount: 'An introductory discount',
    free_sample: 'A free sample or taster',
    money_back: 'A money-back guarantee',
    other: 'Something else',
  };
  function renderIntroOfferCard(ui, esc) {
    const o = ui.offer && typeof ui.offer === 'object' ? ui.offer : { has: false };
    const rows = [];
    if (!o.has) rows.push('No free trial or introductory offer — your assistants won\'t mention one.');
    else {
      rows.push(INTRO_OFFER_LABELS[o.kind] || 'An introductory offer');
      if (o.days) rows.push(`${o.days} days`);
      if (o.cardUpFront === false) rows.push('No card needed up front');
      if (o.cardUpFront === true) rows.push('Card taken at sign-up');
      if (o.afterwards === 'stops') rows.push('When it ends, it just stops');
      if (o.afterwards === 'auto_charge') rows.push('When it ends, the paid plan starts');
      if (o.terms) rows.push(`Offer: ${o.terms}`);
      if (o.whoFor) rows.push(`Who can have it: ${o.whoFor}`);
      if (o.appliesTo) rows.push(`Applies to: ${o.appliesTo}`);
      if (o.url) rows.push(`Where to start: ${o.url}`);
    }
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Free trial or introductory offer · Approval needed</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <ul class="mt-2 space-y-0.5">${rows.map((r) => `<li class="text-xs text-gray-700 break-words">${esc(r)}</li>`).join('')}</ul>
      <p class="text-xs text-gray-600 mt-2">Every assistant then uses this, on exactly these terms. Change it any time under Business Information ▸ Products &amp; Services.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-io-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Save this</button>
        <button type="button" data-io-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-io-status></p>`;
    const status = el.querySelector('[data-io-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-io-cancel]')) { setBusy(true); say('Not changed.'); return; }
      if (!e.target.closest('[data-io-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('intro:offer', {
        bubbles: true,
        detail: {
          offer: o,
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved — nothing was changed.', 'error'); return; }
            say('Saved — every assistant now uses this.');
          },
        },
      }));
    });
    return el;
  }
  register('intro_offer', renderIntroOfferCard);

  // ── Business Mentor cards (src/utils/mentor-cards.ts), checked by the server before they get here.
  // Each click goes through chat-session.js to the endpoint the screen itself uses (§14 of
  // docs/business-mentor-plan.md). The "Why?" line is the evidence the suggestion is based on.
  // A suggestion (proposalId set — the server recorded it, mentor-proposals.ts) is answered: the click
  // records "accepted" once it has saved, and "Dismiss…" asks why (§3.13) before recording it. The
  // user's own requests (quiet mode, support) carry no proposalId and keep a plain "Not now".
  const MENTOR_DISMISS_REASONS = [['not_relevant', 'Not relevant'], ['already_done', 'Already done'], ['disagree', 'Disagree'], ['not_now', 'Not now']];
  // `answered` (chat-card-refresh.ts → mentor-proposal-cards.ts): the suggestion was answered somewhere else —
  // this chat, another member's, Inbox "Needs you" or "Review all" — so the card says so instead of offering
  // its buttons again.
  const MENTOR_ANSWERED = { accepted: 'Done — this suggestion was accepted.', dismissed: 'Dismissed — listed under Dismissed on your Mentor’s Suggestions tab.', expired: 'This suggestion has expired.', failed: 'This suggestion couldn’t be applied.' };
  // `cancelLabel` / `cancelText`: the second button's words when "Not now" doesn't fit — the report card's "Don't send" (FR#71).
  function mentorCard(esc, { eyebrow, summary, why, bodyHtml, goLabel, eventName, detail, doneText, note, proposalId, noGo, answered, cancelLabel, cancelText }) {
    const suggestion = Number.isInteger(proposalId) && proposalId > 0;
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-pink-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-pink-700 tracking-wider uppercase">${esc(eyebrow)}${suggestion && answered && MENTOR_ANSWERED[answered] ? '' : ' · Approval needed'}</p>
      ${summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(summary).slice(0, 300))}</p>` : ''}
      ${why ? `<p class="mt-2 text-xs rounded-lg border border-blue-200 bg-blue-50 text-blue-800 px-2.5 py-1.5"><span class="font-bold">Why?</span> ${esc(String(why).slice(0, 400))}</p>` : ''}
      ${bodyHtml}
      ${note ? `<p class="text-xs text-gray-600 mt-2">${note}</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${noGo ? '' : `<button type="button" data-mc-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">${esc(goLabel)}</button>`}
        ${suggestion
          ? '<button type="button" data-mc-dismiss aria-expanded="false" class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Dismiss…</button>'
          : noGo ? '' : `<button type="button" data-mc-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">${esc(cancelLabel || 'Not now')}</button>`}
      </div>
      ${suggestion ? `<div class="hidden flex-wrap items-center gap-2 mt-2" data-mc-reasons style="display:none">
        <span class="text-xs text-gray-500">Why?</span>
        ${MENTOR_DISMISS_REASONS.map(([k, label]) => `<button type="button" data-mc-reason="${k}" class="btn-secondary px-2.5 py-1 border text-xs font-semibold rounded-full transition disabled:opacity-50">${label}</button>`).join('')}
      </div>` : ''}
      <p class="hidden mt-2 text-xs font-semibold text-pink-700" data-mc-status></p>`;
    const status = el.querySelector('[data-mc-status]');
    const reasons = el.querySelector('[data-mc-reasons]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-pink-700'}`; };
    if (suggestion && answered && MENTOR_ANSWERED[answered]) {
      el.querySelectorAll('[data-mc-go], [data-mc-dismiss], [data-mc-cancel]').forEach((b) => b.remove());
      say(MENTOR_ANSWERED[answered]);
      return el;
    }
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    // What the user did with the card, saved on its chat message (chat-session.js → mentor.ts card_outcome)
    // so the Mentor's next turn knows (mentor-card-outcome.ts).
    const outcome = (status, note) => el.dispatchEvent(new CustomEvent('mentor:cardOutcome', { bubbles: true, detail: { outcome: status, note: note || null } }));
    const decide = (decision, reason, respond) => el.dispatchEvent(new CustomEvent('mentor:decide', {
      bubbles: true, detail: { proposalId, decision, reason, respond: respond || (() => {}) },
    }));
    // For a card whose own body acts (the hire list's links): record the suggestion as taken up, once.
    let accepted = false;
    el._mcAccept = () => { if (suggestion && !accepted) { accepted = true; decide('accepted'); } };
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-mc-cancel]')) { setBusy(true); say(cancelText || 'Not changed.'); outcome('not_now', cancelText); return; }
      if (e.target.closest('[data-mc-dismiss]')) {
        const open = reasons.style.display === 'none';
        reasons.style.display = open ? 'flex' : 'none';
        e.target.closest('[data-mc-dismiss]').setAttribute('aria-expanded', open ? 'true' : 'false');
        // The chips open under the buttons, often below the chat's fold (staging, 2026-10-25).
        if (open) reasons.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
      const r = e.target.closest('[data-mc-reason]');
      if (r) {
        const reason = r.getAttribute('data-mc-reason');
        setBusy(true);
        say('Saving…');
        decide('dismissed', reason, ({ ok, error }) => {
          if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved.', 'error'); return; }
          reasons.style.display = 'none';
          outcome('dismissed', reason);
          say(reason === 'not_now' ? 'Dismissed for now — your Mentor may raise it again in two weeks. It\'s listed under Dismissed on its Suggestions tab.'
            : reason === 'already_done' ? 'Dismissed — thanks for letting your Mentor know.'
              : 'Dismissed — your Mentor won\'t suggest this again. Bring it back from its Suggestions tab any time.');
        });
        return;
      }
      if (!e.target.closest('[data-mc-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent(eventName, {
        bubbles: true,
        detail: {
          ...detail,
          respond({ ok, error, message }) {
            if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved — nothing was changed.', 'error'); outcome('failed', error); return; }
            if (reasons) reasons.style.display = 'none';
            say(message || doneText);
            outcome('applied', message || doneText);
            if (suggestion) decide('accepted');
          },
        },
      }));
    });
    return el;
  }

  const MENTOR_PROFILE_LABELS = { businessDescription: 'Business description', targetAudience: 'Who your customers are', industry: 'Industry', websiteUrl: 'Website' };
  register('mentor_business_profile', (ui, esc) => {
    const fields = ui.fields && typeof ui.fields === 'object' ? ui.fields : {};
    const rows = Object.keys(MENTOR_PROFILE_LABELS).filter((k) => fields[k]).map((k) =>
      `<li class="text-xs text-gray-700 break-words"><span class="font-semibold">${esc(MENTOR_PROFILE_LABELS[k])}:</span> ${esc(String(fields[k]))}</li>`).join('');
    return mentorCard(esc, {
      eyebrow: 'Business Information', summary: ui.summary, why: ui.why,
      bodyHtml: `<ul class="mt-2 space-y-1">${rows}</ul>`,
      goLabel: 'Save this', eventName: 'mentor:businessProfile', detail: { fields }, proposalId: ui.proposalId, answered: ui.answered,
      doneText: 'Saved to Business Information — every assistant now uses it.',
      note: 'Only these fields change. You can edit them any time under Business Information.',
    });
  });

  register('mentor_products', (ui, esc) => {
    const products = Array.isArray(ui.products) ? ui.products : [];
    const rows = products.map((p) => `<li class="text-xs text-gray-700 break-words"><span class="font-semibold">${esc(String(p.name || ''))}</span> <span class="text-gray-500">(${esc(p.kind === 'service' ? 'service' : 'product')})</span>${p.description ? ` — ${esc(String(p.description))}` : ''}</li>`).join('');
    return mentorCard(esc, {
      eyebrow: 'Products & Services', summary: ui.summary, why: ui.why,
      bodyHtml: `<ul class="mt-2 space-y-1">${rows}</ul>`,
      goLabel: products.length > 1 ? `Add these ${products.length}` : 'Add this', eventName: 'mentor:products', detail: { products }, proposalId: ui.proposalId, answered: ui.answered,
      doneText: 'Added — add prices under Business Information ▸ Products & Services.',
      note: 'Prices are left for you to add on the Products &amp; Services tab.',
    });
  });

  register('mentor_products_remove', (ui, esc) => {
    const products = Array.isArray(ui.products) ? ui.products : [];
    const ids = products.map((p) => Number(p.id)).filter((n) => Number.isInteger(n) && n > 0);
    const rows = products.map((p) => `<li class="text-xs text-gray-700 break-words"><span class="font-semibold">${esc(String(p.name || ''))}</span></li>`).join('');
    return mentorCard(esc, {
      eyebrow: 'Products & Services', summary: ui.summary, why: null,
      bodyHtml: `<ul class="mt-2 space-y-1">${rows}</ul>`,
      goLabel: ids.length > 1 ? `Remove these ${ids.length}` : 'Remove this', eventName: 'mentor:productsRemove', detail: { ids },
      doneText: 'Removed from Business Information ▸ Products & Services.',
      note: 'They’re deleted for good — your assistants stop mentioning them straight away.',
    });
  });

  register('mentor_products_update', (ui, esc) => {
    const changes = Array.isArray(ui.changes) ? ui.changes : [];
    const fields = ui.fields && typeof ui.fields === 'object' ? ui.fields : {};
    const rows = changes.map((c) => `<li class="text-xs text-gray-700 break-words"><span class="font-semibold">${esc(String(c.label || ''))}:</span> ${esc(String(c.to || ''))}${c.from ? `<span class="block text-gray-500 mt-0.5">Replaces: ${esc(String(c.from))}</span>` : ''}</li>`).join('');
    return mentorCard(esc, {
      eyebrow: 'Products & Services', summary: ui.summary || (ui.productName ? `Update “${ui.productName}”` : ''), why: null,
      bodyHtml: `${ui.productName ? `<p class="mt-2 text-xs font-bold text-gray-900 break-words">${esc(String(ui.productName))}</p>` : ''}<ul class="mt-1 space-y-1.5">${rows}</ul>`,
      goLabel: 'Save this change', eventName: 'mentor:productsUpdate', detail: { id: Number(ui.productId), fields },
      doneText: 'Saved to Business Information ▸ Products & Services — every assistant now uses it.',
      note: 'Only these fields change. The price and everything else stay as they are.',
    });
  });

  // Clients, projects, tasks and invoices (src/config/client-chat.ts), rebuilt by the server from the rows.
  register('client_work_proposal', (ui, esc) => {
    const items = Array.isArray(ui.items) ? ui.items : [];
    if (!items.length) return null;
    const rows = items.map((i) => `<li class="break-words"><p class="text-xs font-bold text-gray-900">${esc(String(i.head || `${i.op === 'change' ? 'Change' : 'Add'} ${i.kind}: ${i.title || ''}`))}</p>${
      (Array.isArray(i.lines) ? i.lines : []).map((l) => `<p class="text-xs text-gray-700 mt-0.5"><span class="font-semibold">${esc(String(l.label))}:</span> ${esc(String(l.to))}${l.from ? ` <span class="text-gray-500">(was ${esc(String(l.from))})</span>` : ''}</p>`).join('')}</li>`).join('');
    const gone = items.filter((i) => i.op === 'delete').length;
    const cancel = items.some((i) => i.fields?.status === 'cancelled');
    return mentorCard(esc, {
      eyebrow: 'Clients', summary: ui.summary, why: null, bodyHtml: `<ul class="mt-2 space-y-2">${rows}</ul>`,
      goLabel: cancel ? 'Cancel the invoice' : gone === items.length ? (gone > 1 ? `Delete these ${gone}` : 'Delete this') : items.length > 1 ? `Save these ${items.length}` : 'Save this', eventName: 'mentor:clientWork',
      detail: { items: items.map(({ op, kind, id, fields }) => ({ op, kind, id, fields })) },
      doneText: 'Saved to your Clients page.',
      note: [gone ? 'Deleting can’t be undone.' : '', !cancel && items.some((i) => i.kind === 'invoice' && i.op !== 'delete') ? 'No invoice or email is sent to your client by this.' : items.some((i) => i.kind === 'quote' && i.op !== 'delete') ? 'The quote isn’t sent by this. You check it and send it from your Clients page.' : ''].filter(Boolean).join(' '),
      ...(cancel ? { cancelLabel: 'Keep it' } : {}),
    });
  });

  // The Clients page, opened on a tab or in one of its own boxes (client-chat.ts clientOpenFrom). Changes nothing.
  register('client_work_open', (ui, esc) => {
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-200 rounded-xl shadow-sm p-4 max-w-md';
    el.innerHTML = `<p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Clients</p>
      ${ui.summary ? `<p class="text-sm text-gray-800 mt-1">${esc(String(ui.summary))}</p>` : ''}
      ${ui.title ? `<p class="text-xs font-bold text-gray-900 mt-1 break-words">${esc(String(ui.title))}</p>` : ''}
      <button type="button" data-clients-open class="btn-primary mt-3 px-4 py-2 text-sm font-bold rounded-lg transition">${esc(String(ui.label || 'Open Clients'))}</button>`;
    el.querySelector('[data-clients-open]').addEventListener('click', () => {
      closeChatWindows();
      const to = { place: ui.place, id: ui.id };
      // Already on the page: open it there, so the chat beside it stays.
      if (document.getElementById('cw-root') && window.openClientsAt) window.openClientsAt(to);
      else { window._clientsInitial = to; window.loadView?.('clients'); }
    });
    return el;
  });

  // Both chat windows a card can sit in: workspace.html's #chat-modal and assistant-chat-modal.js.
  function closeChatWindows() {
    window.closeAssistantChatModal?.();
    window.closeAssistantChat?.();
  }

  // "Take Me There" (src/config/take-me-there.ts): where the user asked about, one click away. The
  // server built the destination from a closed list; this only follows it. Changes nothing.
  register('mentor_take_me_there', (ui, esc) => {
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-200 rounded-xl shadow-sm p-4 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(String(ui.label || 'Where to find it'))}</p>
      ${ui.summary ? `<p class="text-sm text-gray-800 mt-1">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <button type="button" data-take-me-there class="btn-primary mt-3 px-4 py-2 text-sm font-bold rounded-lg transition">Take Me There</button>`;
    el.querySelector('[data-take-me-there]').addEventListener('click', () => {
      // A chat opened over the page is closed first, so the page is what they see — either chat window:
      // the older #chat-modal or the newer one (assistant-chat-modal.js), which stayed open over the
      // destination (staging, 2026-11-11).
      closeChatWindows();
      // A new Top list article (Top lists Phase 3): Blog Studio opens over the page, "Top list" chosen.
      if (ui.studio === 'top_list' && ui.assistantId && typeof window.openBlogStudio === 'function') {
        window.openBlogStudio({ assistantId: ui.assistantId, articleType: 'list' });
        return;
      }
      if (ui.assistantId && typeof window.routeToAssistantDetail === 'function') {
        if (ui.assistantTab) window._assistantDetailInitialTab = ui.assistantTab;
        window.routeToAssistantDetail(ui.assistantId);
        return;
      }
      if (ui.bizTab) window._bizinfoInitialTab = ui.bizTab;
      if (ui.view && window.loadView) window.loadView(ui.view, ui.notificationsTab ? { tab: ui.notificationsTab } : null);
    });
    return el;
  });

  register('mentor_quiet_mode', (ui, esc) => mentorCard(esc, {
    eyebrow: 'Quiet mode', summary: ui.summary, why: null,
    bodyHtml: `<p class="mt-2 text-xs text-gray-700">${ui.on ? 'Your Mentor will answer your questions but stop making suggestions until you ask.' : 'Your Mentor will point out what to fix and suggest next steps again.'}</p>`,
    goLabel: ui.on ? 'Turn on Quiet mode' : 'Turn off Quiet mode', eventName: 'mentor:quietMode', detail: { on: !!ui.on, assistantId: ui.assistantId },
    doneText: ui.on ? 'Quiet mode is on.' : 'Quiet mode is off.',
    note: 'Also on your Mentor’s profile, under how it works.',
  }));

  register('mentor_support_request', (ui, esc) => {
    const issue = ui.destination === 'issue';
    const feature = ui.destination === 'feature';
    const destination = issue ? 'issue' : feature ? 'feature' : 'support';
    return mentorCard(esc, {
      eyebrow: issue ? 'Report a problem to Be More Swan' : feature ? 'Suggest a feature to Be More Swan' : 'Message Be More Swan support', summary: ui.summary, why: null,
      bodyHtml: `<div class="mt-2 rounded-lg bg-gray-50 border border-dashed border-gray-300 px-3 py-2"><p class="text-xs font-bold text-gray-900">${esc(String(ui.subject || ''))}</p><p class="text-xs text-gray-700 mt-1 whitespace-pre-line break-words">${esc(String(ui.description || ''))}</p></div>`,
      goLabel: issue ? 'Send report' : feature ? 'Send idea' : 'Send', eventName: 'mentor:support',
      detail: { destination, subject: ui.subject, description: ui.description, from: typeof ui.from === 'string' ? ui.from : undefined, topic: ui.topic === 'billing' || ui.topic === 'security' ? ui.topic : undefined },
      doneText: issue ? 'Sent — follow it under Help & Support ▸ Contact us, where it shows as an issue.'
        : feature ? 'Sent — follow it under Help & Support ▸ Feature Requests ▸ Your requests.'
        : 'Sent — the team will reply by email and in Help & Support.',
      note: 'Only what’s written here is sent, with the page you were on. Nothing else from your workspace.',
      // FR#71 (owner, 2026-11-29): a clear yes / no — "Send report" or "Don't send".
      cancelLabel: 'Don’t send', cancelText: 'Not sent — nothing went to Be More Swan.',
    });
  });

  // "Established business or new idea?" (§3.1): both answers are buttons; the click saves the Mentor's
  // businessStage set-up answer (mentor-apply.js → update-assistant-context.ts patchContext).
  register('mentor_business_stage', (ui, esc) => {
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-pink-200 rounded-xl shadow-sm p-5 max-w-md';
    const choice = (stage, label, sub) => `<button type="button" data-mbs-stage="${stage}" class="btn-secondary w-full text-left border rounded-lg px-3 py-2.5 transition disabled:opacity-50">
        <span class="block text-sm font-bold text-gray-900">${label}</span><span class="block text-xs text-gray-600 mt-0.5">${sub}</span></button>`;
    el.innerHTML = `
      <p class="text-xs font-bold text-pink-700 tracking-wider uppercase">Where is your business today?</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <div class="mt-3 space-y-2">
        ${choice('existing', 'I run an established business', 'Start from what is already set up here.')}
        ${choice('new_idea', 'I’m starting something new', 'Start by testing the idea.')}
      </div>
      <p class="text-xs text-gray-600 mt-2">You can change this later on your Mentor’s profile.</p>
      <p class="hidden mt-2 text-xs font-semibold text-pink-700" data-mc-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-mc-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-pink-700'}`; };
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mbs-stage]');
      if (!b) return;
      const stage = b.getAttribute('data-mbs-stage');
      el.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      say('Saving…');
      el.dispatchEvent(new CustomEvent('mentor:businessStage', {
        bubbles: true,
        detail: { stage, assistantId: ui.assistantId, respond({ ok, error }) {
          if (!ok) { el.querySelectorAll('button').forEach((x) => { x.disabled = false; }); say(error || 'That couldn’t be saved.', 'error'); return; }
          b.style.boxShadow = '0 0 0 2px #f9a8d4';
          say(stage === 'new_idea' ? 'Saved — tell me about the idea and I’ll help you test it.' : 'Saved — I’ll start from what’s already set up here.');
        } },
      }));
    });
    return el;
  });

  // One set-up answer on an active assistant (src/utils/chat-setup-field.ts) — the server rebuilt it from
  // the row, so the labels and the current answer are real. Any route can draw it; from the Mentor it is
  // a suggestion (proposalId) with Dismiss…. The click → mentor-apply.js setupAnswer (patchContext).
  // A multi-line answer (an email signature) keeps its lines: `whitespace-pre-line`, or the card showed
  // a three-line signature on one line.
  register('setup_field_proposal', (ui, esc) => retireOlderSetupCards(mentorCard(esc, {
    eyebrow: `Set-up answer · ${String(ui.assistantName || 'Assistant')}`, summary: ui.summary, why: ui.why,
    bodyHtml: `<dl class="mt-2 text-xs text-gray-700 space-y-1">
        <div><dt class="inline font-semibold">${esc(String(ui.label || ui.key || ''))}</dt></div>
        <div class="break-words"><dt class="inline text-gray-500">Now:</dt> <dd class="inline whitespace-pre-line">${esc(String(ui.currentLabel || 'Not answered'))}</dd></div>
        <div class="break-words"><dt class="block text-gray-500">Change to:</dt> <dd class="font-semibold text-gray-900 whitespace-pre-line">${esc(String(ui.valueLabel ?? ui.value ?? ''))}</dd></div>
      </dl>`,
    goLabel: 'Save this', eventName: 'setupField:apply',
    detail: { assistantId: ui.assistantId, key: ui.key, value: ui.value }, proposalId: ui.proposalId, answered: ui.answered,
    doneText: `Saved — ${String(ui.assistantName || 'the assistant')} uses it from now on.`,
    note: `Only this answer changes. It’s also on ${esc(String(ui.assistantName || 'the assistant'))}’s profile.`,
  }), ui));

  // Two open suggestions for the SAME answer on the same assistant (the owner corrected the draft: "change
  // the signature to Catherine…"): only the newest (highest proposalId) stays clickable, or the old one
  // could still be saved over the new. The server expires the older row too (mentor-proposals.ts
  // supersedeSetupFieldProposals); this handles cards already on screen. Order-independent, because
  // Review all lists newest first and chat oldest first.
  function retireOlderSetupCards(el, ui) {
    const id = Number(ui.proposalId);
    if (!Number.isInteger(id) || id <= 0 || ui.answered) return el;
    const sig = `${ui.assistantId}:${ui.key}`;
    el.dataset.mcSetupSig = sig;
    el.dataset.mcProposalId = String(id);
    const retire = (card) => {
      card.querySelectorAll('[data-mc-go], [data-mc-dismiss], [data-mc-cancel], [data-mc-reasons]').forEach((b) => b.remove());
      const eyebrow = card.querySelector('p');
      if (eyebrow) eyebrow.textContent = eyebrow.textContent.replace(' · Approval needed', '');
      const status = card.querySelector('[data-mc-status]');
      if (status) { status.textContent = 'Replaced by a newer suggestion — use that one.'; status.className = 'mt-2 text-xs font-semibold text-gray-500'; }
      delete card.dataset.mcSetupSig;
    };
    let newest = id;
    document.querySelectorAll('[data-mc-setup-sig]').forEach((other) => {
      if (other.dataset.mcSetupSig !== sig) return;
      const otherId = Number(other.dataset.mcProposalId);
      if (otherId < id) retire(other);
      else if (otherId > newest) newest = otherId;
    });
    if (newest > id) retire(el);
    return el;
  }

  // A post asked of an ACTIVE Social Media assistant (src/utils/mentor-draft-request.ts, Phase 3). The click
  // is "Create a Post" on that assistant's Posts tab (generate-post.ts), carrying the suggestion's id so the
  // draft shows "Requested by" the Mentor.
  register('mentor_draft_request', (ui, esc) => mentorCard(esc, {
    eyebrow: `Post request · ${String(ui.assistantName || 'Social Media assistant')}`, summary: ui.summary, why: ui.why,
    bodyHtml: `<p class="mt-2 text-xs text-gray-700 break-words"><span class="font-semibold">What the post should say:</span> ${esc(String(ui.brief || '').slice(0, 500))}</p>`,
    goLabel: 'Ask for this post', eventName: 'mentor:draftRequest',
    detail: { assistantId: ui.assistantId, brief: ui.brief, proposalId: ui.proposalId }, proposalId: ui.proposalId, answered: ui.answered,
    doneText: `Asked — ${String(ui.assistantName || 'the assistant')} is drafting it. It’ll be in its Posts tab for you to review.`,
    note: `Nothing is posted: the draft waits in ${esc(String(ui.assistantName || 'the assistant'))}’s Posts tab for your review.`,
  }));

  // Commitments (src/utils/mentor-commitments.ts, Phase 3 §5.1). "set" saves 1–3 things for this week; "close"
  // is the end-of-week check on one: Done, Missed (pick why from the fixed list) or Drop it. Both call the same
  // mentor.ts actions as the Commitments list on the Mentor's Results tab.
  const MENTOR_MISS_REASONS = [['no_time', 'No time'], ['didnt_know_how', 'Didn’t know how'], ['priorities_changed', 'Priorities changed'], ['waiting_on_someone', 'Waiting on someone else'], ['decided_against', 'Decided against it'], ['other', 'Other']];
  register('mentor_commitments', (ui, esc) => {
    if (ui.op !== 'close') {
      const texts = Array.isArray(ui.texts) ? ui.texts.slice(0, 3) : [];
      return mentorCard(esc, {
        eyebrow: 'Commitments this week', summary: ui.summary,
        bodyHtml: `<ol class="mt-2 list-decimal pl-5 space-y-1">${texts.map((t) => `<li class="text-sm text-gray-800 break-words">${esc(String(t))}</li>`).join('')}</ol>`,
        goLabel: texts.length > 1 ? 'Save these' : 'Save this', eventName: 'mentor:commitmentsAdd', detail: { texts },
        doneText: 'Saved — they’re on the Commitments list on my Results tab. I’ll ask how they went at the end of the week.',
      });
    }
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-pink-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-pink-700 tracking-wider uppercase">End-of-week check</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <p class="mt-2 text-sm text-gray-800 break-words">“${esc(String(ui.text || ''))}”</p>
      <p class="text-xs text-gray-500 mt-0.5">${ui.mine ? 'Yours' : esc(String(ui.ownerName || ''))} · week of ${esc(String(ui.weekStart || ''))}</p>
      ${ui.closed ? `<p class="mt-2 text-xs font-semibold text-pink-700">Already marked ${esc(String(ui.closed))} — it’s on the Commitments list on your Mentor’s Results tab.</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3" ${ui.closed ? 'style="display:none"' : ''}>
        <button type="button" data-mcc="done" class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Done</button>
        <button type="button" data-mcc="missed" aria-expanded="false" class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Missed…</button>
        <button type="button" data-mcc="dropped" class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Drop it</button>
      </div>
      <div data-mcc-reasons class="flex-wrap items-center gap-2 mt-2" style="display:none">
        <span class="text-xs text-gray-500">Why?</span>
        ${MENTOR_MISS_REASONS.map(([k, label]) => `<button type="button" data-mcc-reason="${k}" class="btn-secondary px-2.5 py-1 border text-xs font-semibold rounded-full transition disabled:opacity-50">${label}</button>`).join('')}
        <label class="sr-only" for="mcc-note-${Number(ui.commitmentId)}">A few words (needed for Other)</label>
        <input id="mcc-note-${Number(ui.commitmentId)}" data-mcc-note type="text" maxlength="500" placeholder="A few words (needed for Other)" class="w-full mt-1 rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs">
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-pink-700" data-mc-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-mc-status]');
    const reasons = el.querySelector('[data-mcc-reasons]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-pink-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button, input').forEach((x) => { x.disabled = b; });
    const send = (st, missReason) => {
      setBusy(true); say('Saving…');
      el.dispatchEvent(new CustomEvent('mentor:commitmentClose', {
        bubbles: true,
        detail: { id: ui.commitmentId, status: st, missReason, note: el.querySelector('[data-mcc-note]').value.trim(), respond({ ok, error }) {
          if (!ok) { setBusy(false); say(error || 'That couldn’t be saved.', 'error'); return; }
          reasons.style.display = 'none';
          say(st === 'done' ? 'Marked done — well done.' : st === 'dropped' ? 'Dropped.' : 'Saved — thanks for saying why. I’ll take it into account.');
        } },
      }));
    };
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mcc]');
      if (b) {
        const st = b.getAttribute('data-mcc');
        if (st === 'missed') {
          const open = reasons.style.display === 'none';
          reasons.style.display = open ? 'flex' : 'none';
          b.setAttribute('aria-expanded', open ? 'true' : 'false');
          if (open) reasons.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          return;
        }
        send(st);
        return;
      }
      const r = e.target.closest('[data-mcc-reason]');
      if (r) send('missed', r.getAttribute('data-mcc-reason'));
    });
    return el;
  });

  // Who to hire next (src/utils/mentor-hire.ts — the same list as "Recommended next" on the Mentor's
  // Overview tab and the catalogue's "Recommended" badge). Hires nothing: each pick opens the catalogue.
  function openCatalogue(roleKey) {
    try { sessionStorage.setItem('intended_role', roleKey); } catch (e) { /* the badge still marks it */ }
    closeChatWindows();
    if (typeof window.loadView === 'function') window.loadView('catalog');
    else window.location.href = '/workspace.html';
  }
  window.MentorOpenCatalogue = openCatalogue;
  register('mentor_hire_recommendation', (ui, esc) => {
    const picks = Array.isArray(ui.picks) ? ui.picks.slice(0, 3) : [];
    const cap = ui.capacity && typeof ui.capacity === 'object' ? ui.capacity : {};
    const rows = picks.map((p, i) => `<li class="py-2 border-b border-gray-100 last:border-0">
        <p class="text-sm font-bold text-gray-900">${i + 1}. ${esc(String(p.name || ''))}</p>
        <p class="text-xs text-gray-700 mt-0.5 break-words">${esc(String(p.reason || ''))}</p>
        <button type="button" data-mhr-open="${esc(String(p.roleKey || ''))}" class="btn-swan-link mt-1 px-0 py-1 text-xs font-bold">See this assistant</button>
      </li>`).join('');
    const el = mentorCard(esc, {
      eyebrow: 'Who to hire next', summary: ui.summary, why: ui.why, noGo: true, proposalId: ui.proposalId, answered: ui.answered,
      bodyHtml: `<ol class="mt-2">${rows}</ol>
        ${cap.note ? `<p class="mt-2 text-xs rounded-lg px-2.5 py-1.5 ${cap.needsUpgrade ? 'border border-amber-200 bg-amber-50 text-amber-900' : 'bg-gray-50 text-gray-700'}">${esc(String(cap.note))}</p>` : ''}`,
      note: 'Nothing is hired from here. The same list is under "Recommended next" on your Mentor’s Plan tab.',
    });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mhr-open]');
      if (!b) return;
      el._mcAccept?.();
      openCatalogue(b.getAttribute('data-mhr-open'));
    });
    return el;
  });

  // Review all (§3.13): every suggestion still waiting, each with its preview and its own tick, inline in
  // the chat. The list and the apply are src/components/mentor-review-all.js — the same component as on
  // the Overview tab and in Inbox "Needs you".
  register('mentor_review_all', (ui, esc) => {
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-pink-200 rounded-xl shadow-sm p-5 max-w-md w-full';
    el.innerHTML = `<p class="text-xs font-bold text-pink-700 tracking-wider uppercase">Review all suggestions</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <div class="mt-2" data-mra-host></div>`;
    const host = el.querySelector('[data-mra-host]');
    if (window.MentorReviewAll) window.MentorReviewAll.mount(host);
    else host.innerHTML = '<p class="text-xs text-gray-600">Open your Mentor’s Suggestions tab to review them.</p>';
    return el;
  });

  // ── Business Mentor Phase 2 (src/utils/mentor-plan-cards.ts): its plans, research and break-even. ──
  // strategy_proposal — the server rebuilt it from the documents, so "Now" is the real saved text.
  //   revise  → mentor:strategySave    (mentor.ts strategy_save — the Plan tab's Save draft)
  //   approve → mentor:strategyApprove (mentor.ts strategy_approve — the Plan tab's Approve)
  //   draft   → mentor:strategyDraft   (mentor.ts strategy_draft — "Draft it for me", 1 task)
  const clipText = (t, n) => { const v = String(t || ''); return v.length > n ? `${v.slice(0, n - 1)}…` : v; };
  register('strategy_proposal', (ui, esc) => {
    const label = String(ui.kindLabel || 'Plan');
    const lower = label.toLowerCase();
    if (ui.op === 'approve') {
      const changed = Array.isArray(ui.changed) ? ui.changed : [];
      return mentorCard(esc, {
        eyebrow: `Approve your ${lower}`, summary: ui.summary, why: null,
        bodyHtml: `<p class="mt-2 text-xs text-gray-700">Draft v${Number(ui.version) || ''}${ui.approvedVersion ? ` replaces approved v${Number(ui.approvedVersion)}` : ' becomes your first approved version'}. What changes:</p>
          <ul class="mt-1 space-y-0.5">${changed.map((c) => `<li class="text-xs text-gray-700"><span class="font-semibold">${esc(String(c.label || ''))}</span> <span class="text-gray-500">(${esc(String(c.change || ''))})</span></li>`).join('')}</ul>`,
        goLabel: 'Approve', eventName: 'mentor:strategyApprove', detail: { kind: ui.kind, draftId: ui.draftId, updatedAt: ui.draftUpdatedAt },
        // Only the business and marketing plans reach other assistants (strategy-documents.ts feedsDrafts).
        doneText: ui.kind === 'idea_check' ? 'Approved — it’s on your Mentor’s Plan tab. The old version is kept there.'
          : 'Approved — every assistant writes from it from their next draft. The old version is kept on the Plan tab.',
        note: ui.kind === 'idea_check' ? 'Your idea check is your Mentor’s record of the idea. It doesn’t change what your other assistants write.'
          : 'Every assistant will write from it. See the full changes on your Mentor’s Plan tab first if you like.',
      });
    }
    if (ui.op === 'draft') {
      return mentorCard(esc, {
        eyebrow: `Draft your ${lower}`, summary: ui.summary, why: null,
        bodyHtml: '<p class="mt-2 text-xs text-gray-700">Uses ' + window.taskCost('mentor_strategy') + '. Ready in about a minute — it’s posted into this chat and on the Plan tab, and you’ll get a notification. Nothing is saved until you choose “Use this draft”.</p>',
        goLabel: 'Draft it · ' + window.taskCost('mentor_strategy') + '', eventName: 'mentor:strategyDraft', detail: { kind: ui.kind },
        doneText: 'Drafting — I’ll post it here when it’s ready (about a minute). Reopen this chat or check the Plan tab.',
      });
    }
    const changes = Array.isArray(ui.changes) ? ui.changes : [];
    const rows = changes.map((c) => `<li class="py-1.5 border-b border-gray-100 last:border-0">
        <p class="text-xs font-bold text-gray-900">${esc(String(c.label || c.key || ''))}</p>
        ${c.now ? `<p class="text-[11px] text-gray-500 break-words"><span class="font-semibold">Now:</span> ${esc(clipText(c.now, 160))}</p>` : ''}
        <p class="text-xs text-gray-800 whitespace-pre-line break-words">${esc(String(c.next || ''))}</p></li>`).join('');
    const ass = Array.isArray(ui.assumptions) ? ui.assumptions : null;
    const assHtml = ass ? `<p class="text-xs font-bold text-gray-900 mt-2">Riskiest assumptions</p><ul class="mt-1 space-y-1 list-disc pl-4">${ass.map((a) => `<li class="text-xs text-gray-800 break-words">${esc(String(a.assumption || ''))}${a.test ? ` <span class="text-gray-500">→ ${esc(String(a.test))}</span>` : ''}</li>`).join('')}</ul>` : '';
    return mentorCard(esc, {
      eyebrow: label, summary: ui.summary, why: ui.why, proposalId: ui.proposalId, answered: ui.answered,
      bodyHtml: `<ul class="mt-2">${rows}</ul>${assHtml}`,
      goLabel: ui.jobId ? 'Use this draft' : ui.kind === 'idea_check' ? 'Save to my idea check' : 'Save to my draft',
      eventName: 'mentor:strategySave', detail: { kind: ui.kind, sections: ui.sections || {}, assumptions: ass || undefined },
      doneText: 'Saved to your draft on the Plan tab. Nothing changes for your assistants until you approve it.',
      note: 'Saved as a draft, not approved. Edit or approve it on your Mentor’s Plan tab.',
    });
  });

  // mentor_research — "Look this up" (mentor.ts research, 1 task). The answer is posted into this chat
  // when ready (about two minutes); the card also polls (mentor.ts ?job=) and shows it here.
  register('mentor_research', (ui, esc) => {
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-pink-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `<p class="text-xs font-bold text-pink-700 tracking-wider uppercase">Look this up</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <p class="mt-2 text-xs rounded-lg bg-gray-50 border border-dashed border-gray-300 px-3 py-2 text-gray-800 break-words">${esc(String(ui.question || ''))}</p>
      <p class="text-xs text-gray-600 mt-2">Searches the web and answers with its sources: about two minutes, ${window.taskCost('mentor_research')}. If it can’t find a source, it says so rather than guess.</p>
      <div class="flex flex-wrap gap-2 mt-3">
        <button type="button" data-mr-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Look it up · ${window.taskCost('mentor_research')}</button>
        <button type="button" data-mr-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-pink-700" data-mc-status role="status" aria-live="polite"></p>
      <div data-mr-answer></div>`;
    const status = el.querySelector('[data-mc-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-pink-700'}`; };
    const buttons = () => el.querySelectorAll('[data-mr-go],[data-mr-cancel]');
    const showAnswer = (job) => {
      const r = job.result || {};
      const src = Array.isArray(r.sources) ? r.sources : [];
      el.querySelector('[data-mr-answer]').innerHTML = `<div class="mt-2 rounded-lg border border-pink-200 bg-pink-50 p-3">
        <p class="text-xs text-gray-800 whitespace-pre-line break-words">${esc(String(r.answer || ''))}</p>
        ${src.length ? `<ul class="mt-2 space-y-0.5">${src.map((x) => `<li class="text-[11px] break-words"><a href="${esc(String(x.url || ''))}" target="_blank" rel="noopener noreferrer" class="text-pink-700 underline">${esc(String(x.title || x.url || ''))}</a></li>`).join('')}</ul>` : ''}
      </div>`;
    };
    let tries = 0;
    const poll = (jobId) => {
      if (!el.isConnected) return; // the chat closed: the answer is still posted into it
      if (++tries > 45) { say('Still working — the answer will be posted in this chat and on the Plan tab.'); return; }
      window.MentorApply?.jobStatus(jobId).then((job) => {
        if (!job || job.status === 'queued' || job.status === 'running') { setTimeout(() => poll(jobId), 8000); return; }
        if (job.status === 'failed') { say(job.error || 'It couldn’t be finished. Nothing was charged.', 'error'); return; }
        say(job.result && job.result.outcome === 'answered' ? 'Here’s what I found — it’s also on the Plan tab.' : 'Done — nothing I could source.');
        showAnswer(job);
      }, () => setTimeout(() => poll(jobId), 8000));
    };
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-mr-cancel]')) { buttons().forEach((b) => { b.disabled = true; }); say('Not looked up.'); return; }
      if (!e.target.closest('[data-mr-go]')) return;
      buttons().forEach((b) => { b.disabled = true; });
      say('Starting…');
      el.dispatchEvent(new CustomEvent('mentor:research', {
        bubbles: true,
        detail: { question: ui.question, respond({ ok, error, jobId }) {
          if (!ok) { buttons().forEach((b) => { b.disabled = false; }); say(error || 'That couldn’t be started — nothing was charged.', 'error'); return; }
          say('Looking it up — about two minutes. You can carry on chatting.');
          if (jobId) setTimeout(() => poll(jobId), 8000);
        } },
      }));
    });
    return el;
  });

  // mentor_break_even — worked out in code on the server (break-even.ts); nothing is saved. "Open in the
  // calculator" fills the Plan tab's calculator (assistant-mentor-plan.js listens for mentor:openCalculator).
  register('mentor_break_even', (ui, esc) => {
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-pink-200 rounded-xl shadow-sm p-5 max-w-md';
    const inputs = ui.inputs && typeof ui.inputs === 'object' ? ui.inputs : {};
    const labels = ui.labels && typeof ui.labels === 'object' ? ui.labels : {};
    const r = ui.result || {};
    const n = (v) => Number(v).toLocaleString('en-GB');
    const rows = Object.keys(labels).filter((k) => inputs[k]).map((k) => {
      const i = inputs[k];
      const src = i.source === 'assumption' ? '<span class="text-amber-700 font-semibold">assumption</span>' : i.source === 'plan' ? 'from your plan' : 'from you';
      const val = k === 'conversionRate' ? `${n(i.value)}%` : `£${n(i.value)}`;
      return `<li class="text-xs text-gray-700 break-words"><span class="font-semibold">${esc(String(labels[k]))}:</span> ${esc(val)} <span class="text-gray-500">(${src}${i.note ? ` — ${esc(String(i.note))}` : ''})</span></li>`;
    }).join('');
    el.innerHTML = `<p class="text-xs font-bold text-pink-700 tracking-wider uppercase">Break-even · worked out in code</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <ul class="mt-2 space-y-0.5">${rows}</ul>
      <dl class="mt-3 grid grid-cols-2 gap-2 rounded-lg bg-pink-50 border border-pink-200 p-3">
        <div><dt class="text-[11px] text-gray-600">Sales to break even</dt><dd class="text-sm font-bold text-gray-900">${esc(n(r.salesToBreakEven))}</dd></div>
        ${r.leadsToBreakEven != null ? `<div><dt class="text-[11px] text-gray-600">Leads needed</dt><dd class="text-sm font-bold text-gray-900">${esc(n(r.leadsToBreakEven))}</dd></div>` : ''}
        <div><dt class="text-[11px] text-gray-600">Each sale brings in</dt><dd class="text-sm font-bold text-gray-900">£${esc(n(r.marginPerSale))}</dd></div>
      </dl>
      ${(r.assumed || []).length ? `<p class="text-[11px] text-amber-800 mt-2">Assumed, not from you: ${esc(r.assumed.join(', '))}. Change them in the calculator.</p>` : ''}
      <button type="button" data-mbe-open class="btn-secondary mt-3 px-4 py-2 border text-sm font-bold rounded-lg transition">Open in the calculator</button>
      <p class="hidden mt-2 text-xs font-semibold text-pink-700" data-mc-status></p>`;
    el.addEventListener('click', (e) => {
      if (!e.target.closest('[data-mbe-open]')) return;
      if (!window.AssistantMentorPlan) {
        const st = el.querySelector('[data-mc-status]');
        st.textContent = 'Open your Mentor’s Plan tab to use the calculator.'; st.className = 'mt-2 text-xs font-semibold text-pink-700';
        return;
      }
      document.dispatchEvent(new CustomEvent('mentor:openCalculator', { detail: { inputs } }));
    });
    return el;
  });

  // { type: 'outreach_offer', summary, offer, offerLabel, formId, formName, giftLabel } — what a Lead
  // Generator's first emails offer (src/config/outreach-offer.ts), rebuilt by the server against the
  // workspace's real gift forms (src/utils/chat-outreach-offer.ts). The click → lead-generation.ts
  // set_outreach_offer, the same action as the Outreach tab's offer strip.
  function renderOutreachOfferCard(ui, esc) {
    const what = ui.offer === 'gift' && ui.giftLabel
      ? `A free "${ui.giftLabel}" from your "${ui.formName || 'sign-up'}" form`
      : (ui.offerLabel || 'No offer — just ask a question');
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Outreach offer · Approval needed</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <p class="text-xs text-gray-700 mt-2 break-words">First emails will offer: <span class="font-semibold">${esc(what)}</span></p>
      <p class="text-xs text-gray-600 mt-2">Emails already drafted keep their words. Change it any time in this assistant’s settings.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-oo-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Save this</button>
        <button type="button" data-oo-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-oo-status></p>`;
    const status = el.querySelector('[data-oo-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-oo-cancel]')) { setBusy(true); say('Not changed.'); return; }
      if (!e.target.closest('[data-oo-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('lead:outreachOffer', {
        bubbles: true,
        detail: {
          offer: ui.offer, formId: ui.formId ?? null,
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved — nothing was changed.', 'error'); return; }
            say('Saved — your next first emails use this offer.');
          },
        },
      }));
    });
    return el;
  }
  register('outreach_offer', renderOutreachOfferCard);

  // { type: 'follow_up_plan', summary, enabled, steps:[{stepNumber, delayDays, brief}]|null, current,
  // proposed, running, blocked } — a Lead Generator's chasers after a first email, rebuilt by the
  // server against the stored plan (src/utils/chat-follow-up-plan.ts). The click → lead-generation.ts
  // save_follow_up_plan, the same action as the Outreach tab's Follow-up plan panel.
  function renderFollowUpPlanCard(ui, esc) {
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    const steps = Array.isArray(ui.steps) ? ui.steps : [];
    const days = (d) => `${d} day${d === 1 ? '' : 's'}`;
    const list = ui.enabled && steps.length
      ? `<ol class="mt-2 flex flex-col gap-1.5">${steps.map((s, i) => `
          <li class="text-xs text-gray-700"><span class="font-semibold">${i + 1}. After ${esc(days(s.delayDays))}${i === steps.length - 1 ? ' · the last one' : ''}:</span> ${esc(String(s.brief).slice(0, 600))}</li>`).join('')}</ol>`
      : '';
    const running = Number(ui.running) || 0;
    const stopChoice = !ui.enabled && running && !ui.blocked
      ? `<label class="flex items-start gap-2 mt-2 text-xs text-gray-700"><input type="checkbox" data-fp-card-stop class="mt-0.5 rounded border-gray-300">
           <span>Also stop the ${running} lead${running === 1 ? '' : 's'} being followed up now. Otherwise only leads approved from here on are affected.</span></label>`
      : '';
    const live = !ui.blocked && !ui.settled;
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Follow-up plan · Approval needed</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <p class="text-xs text-gray-600 mt-2 break-words">Now: ${esc(ui.current || '')}</p>
      <p class="text-xs text-gray-900 mt-1 break-words"><span class="font-semibold">New:</span> ${esc(ui.proposed || '')}</p>
      ${list}
      ${stopChoice}
      ${ui.blocked ? `<p class="text-xs font-semibold text-amber-800 mt-2">${esc(ui.blocked)}</p>` : ''}
      ${live ? `<div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-fp-card-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Save this plan</button>
        <button type="button" data-fp-card-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>` : ''}
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-fp-card-status></p>`;
    const status = el.querySelector('[data-fp-card-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button, input').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-fp-card-cancel]')) { setBusy(true); say('Not changed.'); return; }
      if (!e.target.closest('[data-fp-card-go]')) return;
      const stopRunning = !!el.querySelector('[data-fp-card-stop]')?.checked;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('lead:followUpPlan', {
        bubbles: true,
        detail: {
          enabled: !!ui.enabled, steps: ui.enabled ? steps : null, stopRunning,
          respond({ ok, error, summary, stopped }) {
            if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved — nothing was changed.', 'error'); return; }
            say(`Saved — ${String(summary || ui.proposed).replace(/^No /, 'no ')}.${stopped ? ` Stopped follow-ups for ${stopped} lead${stopped === 1 ? '' : 's'}.` : ''}`);
          },
        },
      }));
    });
    return el;
  }
  register('follow_up_plan', renderFollowUpPlanCard);

  // { type: 'follow_up_preview', recordId, threadId, leadTitle, position|null, blocked } — "what would
  // the next follow-up to Acme say?" (src/utils/chat-follow-up-plan.ts). The button drafts it through
  // lead-generation.ts preview_follow_up — the same action as Preview on the Outreach tab — and the
  // card shows it. Nothing is sent or saved; it is metered as an editing helper.
  function renderFollowUpPreviewCard(ui, esc) {
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-gray-200 rounded-xl shadow-sm p-5 max-w-lg';
    const which = ui.position ? `Follow-up ${ui.position}` : 'Their next follow-up';
    el.innerHTML = `
      <p class="text-xs font-bold text-gray-500 tracking-wider uppercase">Follow-up preview · nothing is sent</p>
      <p class="text-sm font-bold text-gray-900 mt-2">${esc(which)} to ${esc(ui.leadTitle || 'this lead')}</p>
      ${ui.blocked ? `<p class="text-xs font-semibold text-amber-800 mt-2">${esc(ui.blocked)}</p>` : `
      <p class="text-xs text-gray-600 mt-1">Written the way your assistant writes the real one — from the conversation so far and your follow-up plan.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-fpv-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Write the preview</button>
      </div>`}
      <div data-fpv-out></div>`;
    const out = el.querySelector('[data-fpv-out]');
    el.addEventListener('click', (e) => {
      const go = e.target.closest('[data-fpv-go]');
      if (!go) return;
      go.disabled = true;
      go.textContent = 'Writing…';
      el.dispatchEvent(new CustomEvent('lead:followUpPreview', {
        bubbles: true,
        detail: {
          threadId: ui.threadId, position: ui.position ?? null,
          respond({ ok, error, result }) {
            go.disabled = false;
            go.textContent = 'Write it again';
            if (!ok) { out.innerHTML = `<p class="mt-2 text-xs font-semibold text-red-600">${esc(error || 'The preview couldn\'t be written.')}</p>`; return; }
            out.innerHTML = `
              <div class="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
                <p class="text-[11px] font-bold text-gray-500 uppercase tracking-wide">Follow-up ${esc(result.position)}${result.isLast ? ' · the last one' : ''} · not sent</p>
                <p class="text-sm font-semibold text-gray-900 mt-1">${esc(result.subject)}</p>
                <p class="text-sm text-gray-700 mt-1 whitespace-pre-wrap">${esc(result.body)}</p>
                <p class="text-[11px] text-gray-500 mt-2">${esc(result.note || '')}</p>
              </div>`;
          },
        },
      }));
    });
    return el;
  }
  register('follow_up_preview', renderFollowUpPreviewCard);

  // { type: 'call_to_action', summary, kind, kindLabel, formId, formName, giftLabel } — what a Social,
  // Blog or Email assistant's work invites people to do (src/config/call-to-action.ts), rebuilt by the
  // server against the real gift forms. The click → org-products.ts PATCH { callToAction }, the same
  // save as Business Information ▸ Products & Services ▸ Calls to action.
  function renderCallToActionCard(ui, esc) {
    const what = ui.kind === 'gift' && ui.giftLabel
      ? `The free "${ui.giftLabel}" from your "${ui.formName || 'sign-up'}" form`
      : (ui.kindLabel || 'Its own call to action');
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Call to action · Approval needed</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <p class="text-xs text-gray-700 mt-2 break-words">My work will invite people to: <span class="font-semibold">${esc(what)}</span></p>
      <p class="text-xs text-gray-600 mt-2">Drafts already written keep their words. Change it any time on Business Information ▸ Products &amp; Services.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-cta-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Save this</button>
        <button type="button" data-cta-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-cta-status></p>`;
    const status = el.querySelector('[data-cta-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-cta-cancel]')) { setBusy(true); say('Not changed.'); return; }
      if (!e.target.closest('[data-cta-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('cta:change', {
        bubbles: true,
        detail: {
          kind: ui.kind, formId: ui.formId ?? null,
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved — nothing was changed.', 'error'); return; }
            say('Saved — my next drafts use this.');
          },
        },
      }));
    });
    return el;
  }
  register('call_to_action', renderCallToActionCard);

  // ── Request a call back (src/utils/callback-request.ts) ───────────────────────────────────────
  // Shown when the customer asks the chat for a call or a person. It only OPENS the Help & Support
  // form — the chat never books a call. No time is promised (owner, 2026-10-19).
  function renderCallbackOfferCard() {
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-gray-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-gray-500 tracking-wider uppercase">📞 Talk to a person</p>
      <p class="text-sm text-gray-800 mt-2">A person from the Be More Swan team can call you back. Leave your number and we'll be in touch.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-cb-open class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition">Request a call back</button>
      </div>`;
    el.addEventListener('click', (e) => {
      if (!e.target.closest('[data-cb-open]')) return;
      // In the workspace, help.js is loaded and opens the form in place; anywhere else (the
      // stand-alone chat page) go to the workspace with ?help=contact&callback=1, which does the same.
      if (typeof window.openCallbackForm === 'function') window.openCallbackForm();
      else window.location.href = '/workspace.html?help=contact&callback=1';
    });
    return el;
  }
  register('callback_offer', renderCallbackOfferCard);

  // { type: 'reviews_add', summary, reviews: [{ authorName, authorDetail, rating, body, source, reviewedOn }] }
  // Reviews the owner pasted, set out for them to check WORD FOR WORD before they are saved to
  // Audience ▸ Reviews (org-reviews.ts, the same checks as the form there).
  const RV_SOURCES = { google: 'Google', facebook: 'Facebook', trustpilot: 'Trustpilot', tripadvisor: 'Tripadvisor', checkatrade: 'Checkatrade', yell: 'Yell', direct: 'Sent directly', website: 'Their website', other: 'Elsewhere' };
  function renderReviewsAddCard(ui, esc) {
    const reviews = (Array.isArray(ui.reviews) ? ui.reviews : []).filter((r) => r && typeof r === 'object' && typeof r.body === 'string' && r.body.trim()).slice(0, 50)
      .map((r) => ({ authorName: String(r.authorName || ''), authorDetail: r.authorDetail ? String(r.authorDetail) : null, rating: Number.isInteger(r.rating) ? r.rating : null, body: String(r.body), source: RV_SOURCES[r.source] ? r.source : 'other', reviewedOn: typeof r.reviewedOn === 'string' ? r.reviewedOn : null }));
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Add reviews · Check them first</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <div class="space-y-2 mt-2 max-h-80 overflow-y-auto">${reviews.map((r) => `
        <div class="bg-white border border-gray-200 rounded-lg p-3">
          <p class="text-xs"><span class="text-amber-500">${r.rating ? '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating) : 'No stars'}</span> <strong>${esc(r.authorName || '(no name)')}</strong>${r.authorDetail ? ` · ${esc(r.authorDetail)}` : ''} <span class="text-gray-500">· ${esc(RV_SOURCES[r.source])}${r.reviewedOn ? ` · ${esc(r.reviewedOn)}` : ''}</span></p>
          <p class="text-xs text-gray-700 mt-1 whitespace-pre-line">${esc(r.body)}</p></div>`).join('')}</div>
      <p class="text-xs text-gray-600 mt-2">Check each one matches what the customer wrote, word for word. They're saved to Audience ▸ Reviews, where you can edit or hide them.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-rv-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${reviews.length ? '' : 'disabled'}>Add ${reviews.length} review${reviews.length === 1 ? '' : 's'}</button>
        <button type="button" data-rv-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-rv-status></p>`;
    const status = el.querySelector('[data-rv-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-rv-cancel]')) { setBusy(true); say('Not added.'); return; }
      if (!e.target.closest('[data-rv-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('site:reviewsAdd', {
        bubbles: true,
        detail: {
          reviews,
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'They couldn\'t be saved — nothing was added.', 'error'); return; }
            say('Added to Audience ▸ Reviews.');
          },
        },
      }));
    });
    return el;
  }
  register('reviews_add', renderReviewsAddCard);

  // { type: 'class_sessions', summary, session: { serviceId, date, start, end, capacity, resourceId, repeatWeeks, notes } }
  // Dates for a class or event on the timetable (sites.ts `session_add`, the same checks as the
  // Website tab's Timetable), after the owner's click.
  function renderClassSessionsCard(ui, esc) {
    const s = ui.session && typeof ui.session === 'object' ? ui.session : {};
    const weeks = Number.isInteger(s.repeatWeeks) ? s.repeatWeeks : 0;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Add to your timetable · Approval needed</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <ul class="text-xs text-gray-700 mt-2 space-y-0.5">
        <li><strong>${esc(String(s.date || ''))}</strong>, ${esc(String(s.start || ''))}–${esc(String(s.end || ''))}</li>
        <li>${esc(String(s.capacity || ''))} places</li>
        <li>${weeks ? `Then weekly for ${weeks} more week${weeks === 1 ? '' : 's'} (${weeks + 1} dates)` : 'Just this date'}</li>
        ${s.notes ? `<li>${esc(String(s.notes).slice(0, 300))}</li>` : ''}
      </ul>
      <p class="text-xs text-gray-600 mt-2">You can see and cancel dates on the Bookings tab, under Availability. Uses no tasks.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-cs-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Add ${weeks ? `${weeks + 1} dates` : 'it'}</button>
        <button type="button" data-cs-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-cs-status></p>`;
    const status = el.querySelector('[data-cs-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-cs-cancel]')) { setBusy(true); say('Not added.'); return; }
      if (!e.target.closest('[data-cs-go]')) return;
      setBusy(true);
      say('Adding…');
      el.dispatchEvent(new CustomEvent('site:classSessions', {
        bubbles: true,
        detail: {
          session: s,
          respond({ ok, error, added }) {
            if (!ok) { setBusy(false); say(error || 'That couldn\'t be added — nothing was changed.', 'error'); return; }
            say(added === 1 ? 'Added to your timetable.' : `${added} dates added to your timetable.`);
          },
        },
      }));
    });
    return el;
  }
  register('class_sessions', renderClassSessionsCard);

  // { type: 'qr_code', summary, url | "suggested", label? } — a QR code for a link the user chooses (qr-link.ts,
  // qr-code.ts). The chat suggests a link; the card shows it with the link in a box to change, and draws the code
  // on the server. Downloading costs nothing, so nothing needs approving.
  function renderQrCodeCard(ui, esc) {
    const el = document.createElement('div');
    el.className = 'bg-white border border-gray-200 rounded-xl shadow-sm p-5 max-w-md';
    const start = typeof ui.url === 'string' && !/^suggested$/i.test(ui.url.trim()) ? ui.url.trim().slice(0, 500) : '';
    el.innerHTML = `
      <p class="text-xs font-bold text-gray-500 tracking-wider uppercase">QR code</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <label class="block text-xs font-bold text-gray-700 mt-3">Link the QR code opens
        <span class="flex flex-wrap items-center gap-2 mt-1"><input data-qr-url type="url" maxlength="500" class="flex-1 min-w-0 border border-gray-300 rounded-lg px-3 py-2 text-sm" value="${esc(start)}" placeholder="yourshop.co.uk">
        <button type="button" data-qr-make class="btn-primary px-3 py-2 text-xs font-bold rounded-lg disabled:opacity-50">Make QR code</button></span></label>
      <p class="text-xs text-gray-500 mt-1" data-qr-note></p>
      <div class="hidden mt-3" data-qr-out>
        <img data-qr-img alt="QR code" width="160" height="160" class="border border-gray-200 rounded">
        <p class="text-xs text-gray-500 mt-1 break-all" data-qr-opens></p>
        <div class="flex flex-wrap gap-2 mt-2"><a data-qr-svg class="btn-secondary border px-3 py-1.5 text-xs font-bold rounded-lg inline-block" download="qr-code.svg">Download for print (SVG)</a>
          <a data-qr-png class="btn-secondary border px-3 py-1.5 text-xs font-bold rounded-lg inline-block" download="qr-code.png">Download as a picture (PNG)</a></div>
      </div>`;
    const input = el.querySelector('[data-qr-url]');
    const note = el.querySelector('[data-qr-note]');
    const say = (t, bad) => { note.textContent = t || ''; note.className = `text-xs mt-1 ${bad ? 'text-red-600 font-semibold' : 'text-gray-500'}`; };
    async function make() {
      const url = input.value.trim();
      if (!url) { say('Type the link the QR code should open.', true); return; }
      const btn = el.querySelector('[data-qr-make]');
      btn.disabled = true;
      try {
        const res = await fetch('/.netlify/functions/qr-code', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || 'The QR code couldn\'t be made.');
        const svgHref = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(d.svg)}`;
        el.querySelector('[data-qr-img]').src = svgHref;
        el.querySelector('[data-qr-svg]').href = svgHref;
        el.querySelector('[data-qr-png]').href = d.png;
        el.querySelector('[data-qr-opens]').textContent = `Opens ${d.url}`;
        el.querySelector('[data-qr-out]').classList.remove('hidden');
        input.value = d.url;
        say('Change the link and press Make QR code again to point it somewhere else.');
      } catch (err) { say(err.message, true); }
      btn.disabled = false;
    }
    el.addEventListener('click', (e) => { if (e.target.closest('[data-qr-make]')) make(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); make(); } });
    // The suggested link when the chat didn't give one: the business's own, read on the server.
    (async () => {
      if (!start) {
        try {
          const d = await fetch('/.netlify/functions/qr-code', { credentials: 'same-origin' }).then((r) => r.json());
          if (d && d.suggestion) { input.value = d.suggestion.url; say(`Suggested: ${d.suggestion.label}. Change it if you want it to open something else.`); }
          else { say('Type the link the QR code should open.'); return; }
        } catch { say('Type the link the QR code should open.'); return; }
      }
      make();
    })();
    return el;
  }
  register('qr_code', renderQrCodeCard);

  // { type: 'review_decisions', summary, decisions: [{ reviewId, decision: approve|decline, reason }] }
  // Approve / decline reviews customers sent in — org-reviews.ts PATCH { id, decision }, the same as
  // Audience ▸ Reviews. Decline is only for a review that isn't genuine, is offensive or
  // isn't about the business; the server refuses one already dealt with.
  const RD_REASON = { not_genuine: 'not genuine', offensive: 'offensive', not_about_us: 'not about you' };
  function renderReviewDecisionsCard(ui, esc) {
    const decisions = (Array.isArray(ui.decisions) ? ui.decisions : [])
      .map((d) => ({ reviewId: Number(d && d.reviewId), decision: d && d.decision === 'decline' ? 'decline' : d && d.decision === 'approve' ? 'approve' : null, reason: d && RD_REASON[d.reason] ? d.reason : null }))
      .filter((d) => Number.isInteger(d.reviewId) && d.reviewId > 0 && d.decision && (d.decision === 'approve' || d.reason)).slice(0, 20);
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Waiting reviews · Approval needed</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <ul class="text-xs text-gray-700 mt-2 space-y-0.5">${decisions.map((d) => `<li>Review ${esc(d.reviewId)}: <strong>${d.decision === 'approve' ? 'approve it' : `decline — ${esc(RD_REASON[d.reason])}`}</strong></li>`).join('')}</ul>
      <p class="text-xs text-gray-600 mt-2">Declined reviews aren't shown or counted. A genuine bad review should be approved — you can hide it later, and it still counts in your average.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-rd-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${decisions.length ? '' : 'disabled'}>Do it</button>
        <button type="button" data-rd-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-rd-status></p>`;
    const status = el.querySelector('[data-rd-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-rd-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-rd-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('site:reviewDecisions', {
        bubbles: true,
        detail: {
          decisions,
          respond({ ok, error, done }) {
            if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved.', 'error'); return; }
            say(`Done — ${done} review${done === 1 ? '' : 's'} updated in Audience ▸ Reviews.`);
          },
        },
      }));
    });
    return el;
  }
  register('review_decisions', renderReviewDecisionsCard);

  // { type: 'listings_add', summary, listings: [{ kind, title, category, summary, body, startsOn, startTime, endsOn, endTime, location, linkUrl, linkLabel }] }
  // The owner's own events or entries, from what they told the chat (site-listings.ts POST { listings },
  // the Listings tab's "Add a listing"). Shown before anything is saved; one click adds them.
  function renderListingsAddCard(ui, esc) {
    const str = (v, n) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, n) : null);
    const list = (Array.isArray(ui.listings) ? ui.listings : []).slice(0, 30).map((x) => ({
      kind: x && x.kind === 'entry' ? 'entry' : 'event', title: str(x && x.title, 120), category: str(x && x.category, 40),
      summary: str(x && x.summary, 300), body: typeof (x && x.body) === 'string' ? x.body.slice(0, 5000) : null,
      startsOn: str(x && x.startsOn, 10), startTime: str(x && x.startTime, 5), endsOn: str(x && x.endsOn, 10), endTime: str(x && x.endTime, 5),
      location: str(x && x.location, 160), linkUrl: str(x && x.linkUrl, 500), linkLabel: str(x && x.linkLabel, 40),
    })).filter((x) => x.title);
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    const when = (x) => [x.startsOn, x.startTime && `${x.startTime}${x.endTime ? `–${x.endTime}` : ''}`, x.endsOn && x.endsOn !== x.startsOn && `to ${x.endsOn}`].filter(Boolean).join(' ');
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Add to your listings</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <ul class="mt-2 space-y-2">${list.map((x) => `<li class="text-xs text-gray-700 bg-white border border-gray-200 rounded-lg p-2">
        <strong class="text-gray-900">${esc(x.title)}</strong>${x.category ? ` <span class="text-gray-500">· ${esc(x.category)}</span>` : ''}
        ${x.kind === 'event' ? `<br>${esc(when(x) || 'no date yet')}` : ''}${x.location ? `<br>${esc(x.location)}` : ''}${x.summary ? `<br><span class="text-gray-600">${esc(x.summary)}</span>` : ''}</li>`).join('')}</ul>
      <p class="text-xs text-gray-600 mt-2">They go on your Listings tab and show on your site wherever you have a listings section. You can edit or remove them there.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-la-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${list.length ? '' : 'disabled'}>Add ${list.length === 1 ? 'it' : `these ${list.length}`}</button>
        <button type="button" data-la-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-la-status></p>`;
    const status = el.querySelector('[data-la-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-la-cancel]')) { setBusy(true); say('Nothing added.'); return; }
      if (!e.target.closest('[data-la-go]')) return;
      setBusy(true);
      say('Adding…');
      el.dispatchEvent(new CustomEvent('site:listingsAdd', {
        bubbles: true,
        detail: {
          listings: list,
          respond({ ok, error }) {
            if (!ok) { setBusy(false); say(error || 'They couldn\'t be added.', 'error'); return; }
            say(`Added — ${list.length === 1 ? 'it\'s' : 'they\'re'} on your Listings tab.`);
          },
        },
      }));
    });
    return el;
  }
  register('listings_add', renderListingsAddCard);

  // ── Holiday lets and B&B rooms (docs/holiday-lets-plan.md) ─────────────────────────────────────
  // Shared look for the three stay cards: a heading, lines, a primary button and "Not now". The click
  // dispatches `eventName` with { ...detail, respond } — chat-session.js calls the same server action
  // as Business Information ▸ Stays (stays.ts) or the Website tab ▸ Bookings (sites.ts).
  function stayCard(ui, esc, { kicker, lines, note, go, eventName, detail, done }) {
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">${esc(kicker)}</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <ul class="mt-2 space-y-1">${lines.map((l) => `<li class="text-xs text-gray-700">${esc(l)}</li>`).join('')}</ul>
      ${note ? `<p class="text-xs text-gray-600 mt-2">${esc(note)}</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-st-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${lines.length ? '' : 'disabled'}>${esc(go)}</button>
        <button type="button" data-st-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-st-status></p>`;
    const status = el.querySelector('[data-st-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-st-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-st-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent(eventName, { bubbles: true, detail: { ...detail, respond(r) {
        if (!r || !r.ok) { setBusy(false); say((r && r.error) || 'That couldn\'t be saved.', 'error'); return; }
        say(done(r));
      } } }));
    });
    return el;
  }

  // { type: 'stay_setup', summary, stayId: number | null, stay: { …only the fields that change } }
  // A new holiday let / room type, or a change to one — what the owner told the chat. Nothing is saved
  // until the click; stays.ts runs the same checks as the Stays tab (and a change is laid over what's saved).
  const STAY_PER = { stay: 'per stay', night: 'a night', guest_night: 'per guest per night' };
  const STAY_DAYS = { mon: 'Mondays', tue: 'Tuesdays', wed: 'Wednesdays', thu: 'Thursdays', fri: 'Fridays', sat: 'Saturdays', sun: 'Sundays' };
  /** "2027-05-10" → "10 May 2027" (a calendar date: no timezone). */
  const stayDay = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : String(d || '?'));
  function renderStaySetupCard(ui, esc) {
    const st = ui.stay && typeof ui.stay === 'object' ? ui.stay : {};
    const stayId = Number.isInteger(ui.stayId) && ui.stayId > 0 ? ui.stayId : null;
    const cur = { GBP: '£', EUR: '€', USD: '$', AUD: 'A$', CAD: 'C$' }[st.currency] || '';
    const money = (v) => (v === null || v === undefined || v === '' ? null : `${cur}${v}`);
    const lines = [];
    if (st.name) lines.push(`${st.stayType === 'room' ? 'Room type' : st.stayType === 'whole' ? 'Whole property' : 'Name'}: ${st.name}`);
    if (st.maxGuests) lines.push(`Sleeps ${st.maxGuests}${st.stayType === 'room' ? ' per room' : ''}${st.bedrooms != null ? ` · ${st.bedrooms} bedrooms` : ''}${st.bathrooms != null ? ` · ${st.bathrooms} bathrooms` : ''}${st.beds ? ` · ${st.beds}` : ''}`);
    if (Array.isArray(st.rooms) && st.rooms.length) lines.push(`Rooms: ${st.rooms.slice(0, 30).join(', ')}`);
    if (st.checkInTime || st.checkOutTime) lines.push(`Check-in ${st.checkInTime || '—'}, check-out ${st.checkOutTime || '—'}`);
    for (const r of (Array.isArray(st.rates) ? st.rates : []).slice(0, 12)) {
      lines.push(`${r.name || (r.startsOn ? 'Season' : 'Standard')}${r.startsOn ? ` (${stayDay(r.startsOn)} to ${stayDay(r.endsOn)})` : ''}: ${money(r.nightly) || '?'} a night${r.weekendNightly ? `, Fri–Sat ${money(r.weekendNightly)}` : ''}${r.weeklyNightly ? `, 7+ nights ${money(r.weeklyNightly)}` : ''}${r.minNights ? `, at least ${r.minNights} night${r.minNights === 1 ? '' : 's'}` : ''}${Array.isArray(r.changeoverDays) && r.changeoverDays.length ? `, starting on ${r.changeoverDays.map((d) => STAY_DAYS[d] || d).join(' or ')}` : ''}`);
    }
    for (const f of (Array.isArray(st.fees) ? st.fees : []).slice(0, 12)) lines.push(`${f.label || f.kind}: ${money(f.amount) || '?'} ${STAY_PER[f.per] || ''}`);
    if (st.depositPercent != null) lines.push(Number(st.depositPercent) ? `${st.depositPercent}% deposit when booking; the rest ${st.balanceDays != null ? `${st.balanceDays} days before arrival` : 'before arrival'}${st.balanceCollection ? ` (${st.balanceCollection === 'auto' ? 'card charged automatically' : 'payment link emailed'})` : ''}` : 'Paid in full when booking');
    if (st.damageDeposit !== undefined) lines.push(st.damageDeposit ? `Refundable damage deposit: ${money(st.damageDeposit)}` : 'No damage deposit');
    if (Array.isArray(st.cancellation)) lines.push(`Cancellation: ${st.cancellation.map((c) => `${c.refund}% back ${c.days}+ days before`).join('; ') || 'no refund'}`);
    if (st.mode) lines.push(st.mode === 'instant' ? 'Bookings confirmed straight away' : 'You confirm each booking');
    if (Array.isArray(st.amenities)) lines.push(`Amenities: ${st.amenities.join(', ') || 'none'}`);
    if (st.houseRules) lines.push(`House rules: ${String(st.houseRules).slice(0, 160)}`);
    if (st.arrivalDetails) lines.push('Arrival details: as you gave them (private — emailed to guests only)');
    if (st.licenceNumber) lines.push(`Licence number: ${st.licenceNumber}`);
    if (st.summary) lines.push(`About it: ${String(st.summary).slice(0, 200)}`);
    return stayCard(ui, esc, {
      kicker: stayId ? 'Change a stay' : 'New stay', lines,
      note: stayId ? 'Only these change; everything else stays as it is. You can edit it all in Business Information ▸ Stays.' : 'Saved in Business Information ▸ Stays, where you can add photos and edit everything. Add a "Stays" section to your website to show it.',
      go: stayId ? 'Save the change' : 'Add it', eventName: 'site:staySetup', detail: { stayId, stay: st },
      done: () => (stayId ? 'Saved.' : 'Added — it\'s in Business Information ▸ Stays.'),
    });
  }
  register('stay_setup', renderStaySetupCard);

  // { type: 'stay_block', summary, blocks: [{ unitId, startsOn, endsOn, note }] } — close dates (stays.ts POST { block }).
  function renderStayBlockCard(ui, esc) {
    const blocks = (Array.isArray(ui.blocks) ? ui.blocks : []).slice(0, 20).filter((b) => b && Number.isInteger(b.unitId) && /^\d{4}-\d{2}-\d{2}$/.test(b.startsOn) && /^\d{4}-\d{2}-\d{2}$/.test(b.endsOn));
    return stayCard(ui, esc, {
      kicker: 'Close dates', lines: blocks.map((b) => `Closed from the night of ${stayDay(b.startsOn)}, open again on ${stayDay(b.endsOn)}${b.note ? ` — ${b.note}` : ''}`),
      note: 'Nobody can book these nights on your website. Open them again in Business Information ▸ Stays.',
      go: blocks.length === 1 ? 'Close these dates' : `Close all ${blocks.length}`, eventName: 'site:stayBlock', detail: { blocks },
      done: (r) => `Closed${r.done > 1 ? ` (${r.done})` : ''}.`,
    });
  }
  register('stay_block', renderStayBlockCard);

  // { type: 'stay_damage', summary, bookingId, decision: 'return' | 'keep', keep, reason } — sites.ts damage_return / damage_keep.
  function renderStayDamageCard(ui, esc) {
    const keep = ui.decision === 'keep';
    const lines = Number.isInteger(ui.bookingId) ? (keep
      ? [`Keep ${ui.keep || '?'} of the damage deposit and return the rest`, `Reason the guest is sent: ${ui.reason || '(none given)'}`]
      : ['Return all of the damage deposit to the guest now']) : [];
    return stayCard(ui, esc, {
      kicker: 'Damage deposit', lines, note: 'It goes back to the card they paid with, and they\'re emailed.',
      go: keep ? 'Keep it and return the rest' : 'Return it now', eventName: 'site:stayDamage',
      detail: { bookingId: ui.bookingId, decision: keep ? 'keep' : 'return', keep: ui.keep || null, reason: ui.reason || null },
      done: () => (keep ? 'Done — the rest is on its way back to them.' : 'Returned — it\'s on its way back to them.'),
    });
  }
  register('stay_damage', renderStayDamageCard);

  // { type: 'site_picture', pageId, sectionId, sectionLabel, place: 'in' | 'after', kind: 'picture' | 'video', source: 'library' | 'ai' | 'stock', description, alt }
  // A picture for one section, found or made RIGHT HERE (owner, 2026-11-05: the chat said "I'm generating
  // it now" and nothing ever came back — a reply can't make a picture; this card does, on a click).
  // Stock (pexels-search.ts, free) or AI (generate-ai-image.ts, charges as it says; blank = the business
  // decides). The chosen one is saved to the library, then placed IN the section (its picture) or AFTER
  // it (a new picture section) by site:picturePlace → sites.ts apply. While it works the Website tab's
  // preview shows a placeholder where it will go (site:pictureWorking).
  function renderSitePictureCard(ui, esc) {
    const str = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
    // Several sections on one card (FR#9, site-picture-card.ts): a picker per section, each on its own,
    // worked through in any order. Same kind and source to start with; each can switch.
    if (Array.isArray(ui.sections) && ui.sections.length > 1) {
      const items = ui.sections.slice(0, 6)
        .map((s) => (s && typeof s === 'object' ? renderSitePictureCard({ type: 'site_picture', kind: ui.kind, source: ui.source, ...s, sections: null }, esc) : null))
        .filter(Boolean);
      if (items.length > 1) {
        const wrap = document.createElement('div');
        wrap.className = 'w-full max-w-md space-y-3';
        wrap.setAttribute('data-sp-multi', '');
        wrap.innerHTML = `<p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">${esc(`${ui.kind === 'video' ? 'Videos' : 'Pictures'} for ${items.length} sections`)}</p>
          <p class="text-xs text-gray-600">Each one has its own options below — do them in any order. Nothing is added until you choose one.</p>`;
        items.forEach((it) => wrap.appendChild(it));
        return wrap;
      }
      if (items.length === 1) return items[0];
    }
    const pageId = str(ui.pageId, 80);
    const sectionId = str(ui.sectionId, 80);
    if (!pageId || !sectionId) return null;
    const label = str(ui.sectionLabel, 120) || 'this section';
    // FR#18: one card of a features / steps section — the picture becomes that card's picture (never a video).
    const itemIndex = Number.isInteger(ui.itemIndex) && ui.itemIndex >= 0 ? ui.itemIndex : null;
    const place = itemIndex !== null ? 'in' : ui.place === 'after' ? 'after' : 'in';
    // 'library': one of their own, from My Content (owner, 2026-11-10: the chat couldn't open it).
    let source = ui.source === 'stock' ? 'stock' : ui.source === 'library' ? 'library' : 'ai';
    // Picture or video (owner, 2026-11-05: "do the same for videos"). A video plays silently on a loop
    // with a pause button, in a hero, a text section or a gallery (site-definition.ts markVideos).
    let kind = ui.kind === 'video' ? 'video' : 'picture';
    let caps = null;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
    el.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase" data-sp-title></p>
        <div class="inline-flex gap-1" role="group" aria-label="Picture or video">
          <button type="button" data-sp-kind="picture" class="px-2.5 py-1 text-xs font-bold rounded-lg border">Picture</button>
          <button type="button" data-sp-kind="video" class="px-2.5 py-1 text-xs font-bold rounded-lg border">Video</button></div>
      </div>
      <label class="block text-xs font-bold text-gray-700 mt-2"><span data-sp-desc-label></span>
        <textarea data-sp-desc rows="2" maxlength="600" class="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mt-1">${esc(str(ui.description, 600))}</textarea></label>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-sp-go="library" class="px-3 py-2 text-xs font-bold rounded-lg border disabled:opacity-50">Choose from My Content</button>
        <button type="button" data-sp-go="ai" class="px-3 py-2 text-xs font-bold rounded-lg border disabled:opacity-50">Create with AI</button>
        <button type="button" data-sp-go="stock" class="px-3 py-2 text-xs font-bold rounded-lg border disabled:opacity-50" data-sp-stock-label></button>
      </div>
      <p data-sp-cost class="text-xs text-gray-500 mt-1"></p>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-sp-status role="status"></p>
      <div data-sp-grid class="grid gap-2 mt-2" style="grid-template-columns:repeat(2,minmax(0,1fr))"></div>
      <div data-sp-more class="mt-2"></div>`;
    const $ = (q) => el.querySelector(q);
    const status = $('[data-sp-status]');
    const grid = $('[data-sp-grid]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const unit = (n) => (caps && caps.unit === 'tasks' ? `${n} ${n === 1 ? 'task' : 'tasks'}` : `${n} ${n === 1 ? 'credit' : 'credits'}`);
    function paint() {
      const video = kind === 'video';
      $('[data-sp-title]').textContent = `A ${video ? 'video' : 'picture'} ${place === 'after' ? 'after' : 'for'} “${label}”`;
      $('[data-sp-desc-label]').innerHTML = video ? 'What should it show?' : 'What should it show? <span class="font-normal text-gray-500">(optional)</span>';
      $('[data-sp-desc]').placeholder = video ? 'Describe it, e.g. steam rising from a fresh cup of coffee, slow and calm' : 'Leave blank and your assistant decides from your business';
      $('[data-sp-stock-label]').textContent = video ? 'Find stock videos (free)' : 'Find stock photos (free)';
      el.querySelectorAll('[data-sp-kind]').forEach((b) => { b.className = `${b.dataset.spKind === kind ? 'btn-primary' : 'btn-secondary'} px-2.5 py-1 text-xs font-bold rounded-lg border`; b.setAttribute('aria-pressed', String(b.dataset.spKind === kind)); });
      const aiBtn = el.querySelector('[data-sp-go="ai"]');
      const canAi = !caps ? true : video ? !!(caps.assistantCanVideo && caps.tierCanVideo) : !!caps.canImage;
      aiBtn.disabled = !canAi;
      aiBtn.title = canAi ? '' : video ? (caps && caps.assistantCanVideo ? 'AI video is on the Busywork Buster and Digital Employee plans' : 'None of your assistants can create videos') : 'None of your assistants can create pictures';
      if (!canAi && source === 'ai') source = 'stock';
      // My Content needs the picture window (media-picker.js) on the page.
      const libBtn = el.querySelector('[data-sp-go="library"]');
      libBtn.hidden = !(window.MediaPicker && typeof window.MediaPicker.open === 'function');
      if (libBtn.hidden && source === 'library') source = 'stock';
      el.querySelectorAll('[data-sp-go]').forEach((b) => { b.className = `${b.dataset.spGo === source ? 'btn-primary' : 'btn-secondary'} px-3 py-2 text-xs font-bold rounded-lg border disabled:opacity-50`; });
      const cost = caps && (video ? caps.videoCost : caps.imageCost);
      $('[data-sp-cost]').textContent = !caps || !canAi || !cost ? (video ? 'Stock videos are free.' : 'Stock photos are free.')
        : video ? `Creating uses ${unit(cost)} for a 6-second clip, ready in a few minutes. Stock videos are free.`
        : `Creating uses ${unit(cost)} and gives four to choose from. Stock photos are free.`;
    }
    // Re-enabling repaints, so a "Create with AI" this plan can't use stays switched off.
    const setBusy = (b) => { el.querySelectorAll('button, textarea').forEach((x) => { x.disabled = b; }); if (!b) paint(); };
    const working = (on, what) => document.dispatchEvent(new CustomEvent('site:pictureWorking', { detail: { pageId, sectionId, place, on, label: what || '' } }));
    const call = async (name, body, method = 'POST') => {
      const r = await fetch(`/.netlify/functions/${name}`, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { ok: r.ok, body: await r.json().catch(() => ({})) };
    };
    // What AI pictures and videos cost here, said before the click (the endpoints are the real gate).
    fetch('/.netlify/functions/get-ai-credit-balance', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((c) => { caps = c; if (el.isConnected) paint(); }).catch(() => {});
    paint();
    const tile = (url, i, key, aria) => `<button type="button" data-sp-pick="${key}" class="border border-gray-200 rounded-lg overflow-hidden hover:border-gray-400 bg-white" aria-label="${esc(aria)}">${kind === 'video'
      ? `<video src="${esc(url)}" muted loop playsinline preload="metadata" style="width:100%;height:96px;object-fit:cover;display:block;background:#111"></video>`
      : `<img src="${esc(url)}" alt="" style="width:100%;height:96px;object-fit:cover;display:block">`}</button>`;
    el.addEventListener('mouseover', (e) => { const v = e.target.closest && e.target.closest('video'); if (v) v.play().catch(() => {}); });
    el.addEventListener('mouseout', (e) => { const v = e.target.closest && e.target.closest('video'); if (v) v.pause(); });
    let stock = { keywords: '', shown: [], candidates: [] };
    let job = null;
    let made = null;   // an AI video, once ready: { assetId, url }
    let run = 0;       // a newer search or a kind switch abandons an older one
    async function find(again) {
      const desc = $('[data-sp-desc]').value.trim();
      const video = kind === 'video';
      if (video && source === 'ai' && !desc) { say('Describe what the video should show first.', 'error'); return; }
      const mine = ++run;
      setBusy(true); grid.innerHTML = ''; $('[data-sp-more]').innerHTML = ''; made = null;
      working(true, source === 'ai' ? (video ? 'Creating a video — a few minutes' : 'Creating a picture') : (video ? 'Finding a video' : 'Finding a picture'));
      try {
        if (source === 'stock') {
          const topic = desc || label;
          const mediaType = video ? 'video' : 'image';
          say(video ? 'Looking for videos…' : 'Looking for photos…');
          const res = await call('pexels-search', again && stock.keywords ? { topic, mediaType, dedup: false, keywords: stock.keywords, exclude: stock.shown } : { topic, mediaType, dedup: false });
          if (mine !== run) return;
          if (!res.ok) throw new Error((res.body && res.body.error) || 'The search didn\'t work.');
          stock = { keywords: res.body.keywords || '', candidates: (res.body.candidates || []).slice(0, 6), shown: [...new Set([...(again ? stock.shown : []), ...(res.body.candidates || []).map((c) => c.providerAssetId)])] };
          if (!stock.candidates.length) { say('Nothing matched — try different words.'); working(false); setBusy(false); return; }
          say(`Choose one — ${video ? 'videos' : 'photos'} by Pexels creators.`);
          grid.innerHTML = stock.candidates.map((c, i) => tile(c.url, i, `s${i}`, `Use ${video ? 'video' : 'photo'} ${i + 1}${c.photographer ? ` by ${c.photographer}` : ''}`)).join('');
          $('[data-sp-more]').innerHTML = '<button type="button" data-sp-again class="btn-secondary border px-3 py-1.5 text-xs font-bold rounded-lg">Show different ones</button>';
        } else if (!video) {
          say('Creating four for you to choose from — about half a minute…');
          const res = await call('generate-ai-image', { prompt: desc, aspectRatio: '16:9', assistantId: window._currentAssistantId || undefined });
          if (mine !== run) return;
          if (!res.ok) throw new Error(res.body && res.body.error === 'insufficient_credits' ? 'Your monthly tasks are used up — they reset on the 1st.' : (res.body && (res.body.message || res.body.error)) || 'It couldn\'t be created.');
          job = res.body.jobId;
          say('Choose the one you like.');
          grid.innerHTML = (res.body.images || []).map((im, i) => tile(im.url, i, `a${im.index}`, `Use picture ${i + 1}`)).join('');
          $('[data-sp-more]').innerHTML = '<button type="button" data-sp-again class="btn-secondary border px-3 py-1.5 text-xs font-bold rounded-lg">Try again</button>';
        } else {
          // AI video: started now, ready in a few minutes — this card keeps checking while it is open.
          say('Your video has started — this takes a few minutes. You can keep chatting; it lands in your library either way.');
          const res = await call('generate-ai-video', { prompt: desc, aspectRatio: '16:9', durationSeconds: 6 });
          if (mine !== run) return;
          if (!res.ok) throw new Error(res.body && res.body.error === 'insufficient_credits' ? 'Your monthly tasks are used up — they reset on the 1st.' : (res.body && (res.body.message || res.body.error)) || 'It couldn\'t be started.');
          const jobId = res.body.jobId;
          for (;;) {
            await new Promise((r) => setTimeout(r, 5000));
            if (mine !== run || !el.isConnected) return;
            const st = await call(`generate-ai-video?jobId=${encodeURIComponent(jobId)}`, null, 'GET');
            if (mine !== run) return;
            if (!st.ok) throw new Error((st.body && st.body.error) || 'Lost track of the video — it will be in your library when it\'s ready.');
            if (st.body.status === 'completed' && st.body.assetId) {
              made = { assetId: st.body.assetId, url: st.body.videoUrl || '' };
              say('Ready — choose it to put it on your page.');
              grid.innerHTML = tile(made.url, 0, 'v0', 'Use this video');
              break;
            }
            if (st.body.status === 'failed' || st.body.status === 'flagged') throw new Error(st.body.errorMessage || 'The video couldn\'t be made. Nothing was charged.');
          }
        }
      } catch (err) { if (mine === run) { say(err.message, 'error'); working(false); } }
      if (mine === run) setBusy(false);
    }
    // My Content: the same picture window as "Choose picture" on the Website tab — their library, or upload one.
    function fromLibrary() {
      if (!window.MediaPicker || typeof window.MediaPicker.open !== 'function') { say('Your content can\'t be opened on this page — use "Choose picture" on the section instead.', 'error'); return; }
      run++; grid.innerHTML = ''; $('[data-sp-more]').innerHTML = ''; status.className = 'hidden';
      // A sign-up form holds a picture, never a video (markVideos).
      const videoOk = !(place === 'in' && /sign.?up/i.test(label));
      window.MediaPicker.open({
        title: `Choose from My Content for “${label}”`, video: videoOk, topic: $('[data-sp-desc]').value.trim() || label,
        onPick: (asset) => { if (asset && asset.id) choose(asset); },
      });
    }
    async function choose(key) {
      setBusy(true);
      say('Saving it and putting it on your page…');
      const video = typeof key === 'object' && key ? !!key.video : kind === 'video';
      try {
        let assetId; let alt = str(ui.alt, 150) || $('[data-sp-desc]').value.trim().slice(0, 150);
        if (typeof key === 'object' && key) {
          // From My Content: already in the library.
          assetId = Number(key.id); alt = alt || key.name || label;
        } else if (key[0] === 's') {
          const c = stock.candidates[Number(key.slice(1))];
          const res = await call('pexels-search', { action: 'save', candidate: c, mediaType: video ? 'video' : 'image' });
          if (!res.ok || !res.body.assetId) throw new Error((res.body && res.body.error) || 'It couldn\'t be saved.');
          assetId = res.body.assetId; alt = alt || c.title || label;
        } else if (key[0] === 'v') {
          assetId = made.assetId; alt = alt || `A video for ${label}`;
        } else {
          const res = await call('generate-ai-image', { action: 'select', jobId: Number(job), index: Number(key.slice(1)), words: false });
          if (!res.ok || !res.body.assetId) throw new Error((res.body && res.body.error) || 'It couldn\'t be saved.');
          assetId = res.body.assetId; alt = alt || `A picture for ${label}`;
        }
        await new Promise((resolve, reject) => el.dispatchEvent(new CustomEvent('site:picturePlace', {
          bubbles: true, detail: { pageId, sectionId, place, itemIndex, assetId, alt, video, respond: ({ ok, error }) => (ok ? resolve() : reject(new Error(error || 'It couldn\'t be placed.'))) },
        })));
        grid.innerHTML = ''; $('[data-sp-more]').innerHTML = '';
        say(`Done — it's ${place === 'after' ? 'after' : 'in'} “${label}” in your draft. Nothing is live until you publish.`);
        el.querySelectorAll('button, textarea').forEach((x) => { x.disabled = true; });
        working(false);
        return;
      } catch (err) { say(err.message, 'error'); }
      setBusy(false);
    }
    el.addEventListener('click', (e) => {
      const k = e.target.closest('[data-sp-kind]');
      if (k) { if (k.dataset.spKind !== kind) { kind = k.dataset.spKind; run++; grid.innerHTML = ''; $('[data-sp-more]').innerHTML = ''; status.className = 'hidden'; working(false); setBusy(false); paint(); } return; }
      const go = e.target.closest('[data-sp-go]');
      if (go && go.dataset.spGo === 'library') { source = 'library'; paint(); fromLibrary(); return; }
      if (go) { source = go.dataset.spGo; paint(); find(false); return; }
      if (e.target.closest('[data-sp-again]')) { find(true); return; }
      const pick = e.target.closest('[data-sp-pick]');
      if (pick) choose(pick.dataset.spPick);
    });
    return el;
  }
  register('site_picture', renderSitePictureCard);

  // { type: 'blog_block_edit', postId, find, replace, summary }
  // ONE part of an article — the paragraph, heading or list the author selected in the Blog Studio
  // ("Select") — rewritten, shown before and after. "Use this" swaps exactly that part (the Blog
  // Studio's editor when the article is open there, else blog-block-edit.ts); the rest is untouched.
  function renderBlogBlockEditCard(ui, esc) {
    const postId = Number(ui.postId);
    const find = typeof ui.find === 'string' ? ui.find.trim().slice(0, 6000) : '';
    const replace = typeof ui.replace === 'string' ? ui.replace.trim().slice(0, 6000) : '';
    if (!Number.isInteger(postId) || postId <= 0 || !find || !replace) return null;
    const md = (t) => (window.marked && window.DOMPurify ? window.DOMPurify.sanitize(window.marked.parse(t)) : `<p>${esc(t).replace(/\n/g, '<br>')}</p>`);
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Change to article #${esc(postId)}</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <p class="text-xs font-bold text-gray-500 mt-3">Now</p>
      <div class="text-sm text-gray-500 bg-white border border-gray-200 rounded-lg px-3 py-2 mt-1 line-through decoration-gray-300" style="max-height:160px;overflow:auto">${md(find)}</div>
      <p class="text-xs font-bold text-gray-700 mt-3">Instead</p>
      <div class="text-sm text-gray-900 bg-white border border-indigo-200 rounded-lg px-3 py-2 mt-1" style="max-height:220px;overflow:auto">${md(replace)}</div>
      <p class="text-xs text-gray-600 mt-2">Only this part changes — the rest of the article stays word for word.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-bb-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Use this</button>
        <button type="button" data-bb-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-bb-status></p>`;
    const status = el.querySelector('[data-bb-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-bb-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-bb-go]')) return;
      setBusy(true);
      say('Changing it…');
      el.dispatchEvent(new CustomEvent('blog:blockEdit', {
        bubbles: true,
        detail: { postId, find, replace, respond({ ok, error, message }) {
          if (!ok) { setBusy(false); say(error || 'That couldn\'t be changed.', 'error'); return; }
          say(message || 'Done — it\'s changed in your article.');
        } },
      }));
    });
    return el;
  }
  register('blog_block_edit', renderBlogBlockEditCard);

  // { type: 'listing_decisions', summary, decisions: [{ listingId, decision: 'approve' | 'decline' }] }
  // Visitors' entries waiting for the owner (site-listings.ts PATCH { id, decision }, the Listings tab's buttons).
  function renderListingDecisionsCard(ui, esc) {
    const decisions = (Array.isArray(ui.decisions) ? ui.decisions : [])
      .map((d) => ({ listingId: Number(d && d.listingId), decision: d && d.decision === 'decline' ? 'decline' : d && d.decision === 'approve' ? 'approve' : null }))
      .filter((d) => Number.isInteger(d.listingId) && d.listingId > 0 && d.decision).slice(0, 30);
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Visitors' listings · Approval needed</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <ul class="text-xs text-gray-700 mt-2 space-y-0.5">${decisions.map((d) => `<li>Listing ${esc(d.listingId)}: <strong>${d.decision === 'approve' ? 'approve — it goes on your website' : 'decline — never shown'}</strong></li>`).join('')}</ul>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-ld-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${decisions.length ? '' : 'disabled'}>Do it</button>
        <button type="button" data-ld-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-ld-status></p>`;
    const status = el.querySelector('[data-ld-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-ld-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-ld-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('site:listingDecisions', {
        bubbles: true,
        detail: {
          decisions,
          respond({ ok, error, done }) {
            if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved.', 'error'); return; }
            say(`Done — ${done} listing${done === 1 ? '' : 's'} updated.`);
          },
        },
      }));
    });
    return el;
  }
  register('listing_decisions', renderListingDecisionsCard);

  // ── Built-in: Visual Option Review Card (Brand Designer) ───────────────────
  // { type: 'visual_option_review', briefId, decisions: [{ optionId, decision, reason?, note? }], remake? }
  //
  // The chat twin of "Use this" / "Not this" on the Briefs tab — the same brand-briefs.ts `decide`.
  // Option ids come from the per-turn snapshot; a stale or invented one is refused by the server and
  // the card says which, rather than claiming it was done.
  function renderVisualOptionReviewCard(ui, esc) {
    const decisions = (Array.isArray(ui.decisions) ? ui.decisions : [])
      .map((d) => ({
        optionId: Number(d && d.optionId),
        decision: d && d.decision === 'approve' ? 'approve' : d && d.decision === 'reject' ? 'reject' : null,
        reason: typeof (d && d.reason) === 'string' ? d.reason : 'other',
        note: typeof (d && d.note) === 'string' ? d.note.slice(0, 300) : '',
      }))
      .filter((d) => Number.isInteger(d.optionId) && d.optionId > 0 && d.decision)
      .slice(0, 12);
    const label = (r) => String(r || 'other').replace(/_/g, ' ');
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Choose options · Approval needed</p>
      ${decisions.length ? `<ul class="mt-2 space-y-1">${decisions.map((d) => `
        <li class="text-sm text-gray-900">${d.decision === 'approve' ? '✓ Use' : '✗ Turn down'} option ${esc(d.optionId)}${d.decision === 'reject' ? ` <span class="text-xs text-gray-600">— ${esc(label(d.reason))}${d.note ? `: ${esc(d.note)}` : ''}</span>` : ''}</li>`).join('')}</ul>`
        : '<p class="text-sm text-amber-700 mt-2">No options were named.</p>'}
      <p class="text-xs text-gray-600 mt-2">Approved pictures go into your library for every assistant to use. Turned-down ones are deleted, and the next round reads why.${ui.remake === true ? ' For a new round, ask for more options on the brief in your Briefs tab.' : ''}</p>
      <div class="flex items-center gap-2 mt-3">
        <button type="button" data-vor-confirm ${decisions.length ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Confirm</button>
        <button type="button" data-vor-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-vor-status></p>`;
    const status = el.querySelector('[data-vor-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-vor-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-vor-confirm]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('brief:review', {
        bubbles: true,
        detail: {
          decisions,
          respond({ results }) {
            const failed = (results || []).filter((r) => !r.ok);
            const done = (results || []).length - failed.length;
            // A brief raised for a post (Phase 5) says what happened to that post.
            const notes = (results || []).map((r) => r.postNote).filter(Boolean);
            if (!failed.length) { say(`Done — ${done} ${done === 1 ? 'option' : 'options'} decided.${notes.length ? ` ${notes[0]}` : ''}`); return; }
            say(`${done} done. Not done: ${failed.map((r) => `option ${r.optionId} (${r.error})`).join('; ')}`, 'error');
          },
        },
      }));
    });
    return el;
  }

  register('visual_option_review', renderVisualOptionReviewCard);

  // ── Built-in: Brand Guideline Proposal Card (Brand Designer) ───────────────
  // { type: 'brand_guideline_proposal', photoStyle?, mustInclude?, mustAvoid?, secondaryColors? }
  //
  // The chat twin of "Save picture guidelines" on Business Information ▸ Brand Assets — the same
  // brand-kit.ts `save_guidelines`. Each field present REPLACES that guideline, so the card shows the
  // whole new text, and says plainly that every assistant's AI images read it.
  function renderBrandGuidelineProposalCard(ui, esc) {
    const clean = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : undefined);
    const changes = {};
    const p = clean(ui.photoStyle, 500); if (p !== undefined) changes.photoStyle = p || null;
    const i = clean(ui.mustInclude, 300); if (i !== undefined) changes.mustInclude = i || null;
    const a = clean(ui.mustAvoid, 300); if (a !== undefined) changes.mustAvoid = a || null;
    if (Array.isArray(ui.secondaryColors)) changes.secondaryColors = ui.secondaryColors.map((c) => String(c).trim()).filter(Boolean).slice(0, 4);
    const LABEL = { photoStyle: 'Photo style', mustInclude: 'Include where it fits', mustAvoid: 'Never show', secondaryColors: 'Extra colours' };
    const keys = Object.keys(changes);
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Picture guidelines · Approval needed</p>
      ${keys.length ? keys.map((k) => {
        const v = changes[k];
        const shown = Array.isArray(v) ? (v.length ? v.join(', ') : '(none)') : (v || '(cleared)');
        return `<p class="text-xs text-gray-700 mt-2"><span class="font-bold">${esc(LABEL[k])}:</span> ${esc(shown)}</p>`;
      }).join('') : '<p class="text-sm text-amber-700 mt-2">No change was written.</p>'}
      <p class="text-xs text-gray-600 mt-2">Replaces what is there now. Every AI image your assistants make reads these — not only your Brand Designer's. You can change them any time on Business Information ▸ Brand Assets.</p>
      <div class="flex items-center gap-2 mt-3">
        <button type="button" data-bgp-save ${keys.length ? '' : 'disabled'} class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Save guidelines</button>
        <button type="button" data-bgp-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-bgp-status></p>`;
    const status = el.querySelector('[data-bgp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-bgp-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-bgp-save]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('brand:saveGuidelines', {
        bubbles: true,
        detail: {
          guidelines: changes,
          respond({ ok, error }) {
            if (ok) { say('Saved. New AI images will follow these.'); return; }
            setBusy(false);
            say(error || 'Could not save that — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('brand_guideline_proposal', renderBrandGuidelineProposalCard);

  // { type: 'brand_style_proposal', primaryColor?, backgroundColor?, textColor?, fontFamily?, summary? }
  // The chat twin of Save in the brand style pop-up (src/utils/chat-brand-style.ts). Shown as colours and the
  // font written in itself, because a code means nothing to most people. chat-session.js → brand-kit.ts PATCH.
  function renderBrandStyleCard(ui, esc) {
    const hex = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : null);
    const rows = [['primaryColor', 'Main colour'], ['backgroundColor', 'Background'], ['textColor', 'Text']].filter(([k]) => hex(ui[k]));
    const font = typeof ui.fontFamily === 'string' && /^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*$/.test(ui.fontFamily) ? ui.fontFamily : null;
    if (!rows.length && !font) return null;
    if (font) window.FontPicker?.loadFamily(font);
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Your brand style</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      ${rows.length ? `<div class="flex flex-wrap gap-3 mt-3">${rows.map(([k, label]) => `<span class="inline-flex items-center gap-2 text-xs font-bold text-gray-700"><span class="inline-block w-7 h-7 rounded-full border border-gray-300" style="background:${esc(ui[k])}"></span>${esc(label)}</span>`).join('')}</div>` : ''}
      ${font ? `<div class="bg-white border border-indigo-200 rounded-lg px-3 py-2 mt-3" style="font-family:'${esc(font)}', system-ui, sans-serif"><p class="text-lg font-bold text-gray-900 break-words">${esc(font)}</p><p class="text-sm text-gray-700">Your words, in this font.</p></div>` : ''}
      <p class="text-xs text-gray-600 mt-3">Everything your assistants design from now on uses this. What is already made stays as it is.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-bss-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Save my brand style</button>
        <button type="button" data-bss-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-bss-status></p>`;
    const status = el.querySelector('[data-bss-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-bss-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-bss-go]')) return;
      setBusy(true);
      say('Saving…');
      const fields = Object.fromEntries(rows.map(([k]) => [k, ui[k]]));
      if (font) fields.fontFamily = font;
      el.dispatchEvent(new CustomEvent('brand:saveStyle', {
        bubbles: true,
        detail: { fields, respond({ ok, error }) {
          if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved.', 'error'); return; }
          say('Saved. New designs will use this.');
        } },
      }));
    });
    return el;
  }
  register('brand_style_proposal', renderBrandStyleCard);

  // { type: 'design_started', briefId, title, note } — the questions are done and the design is being made
  // (src/utils/brief-from-chat.ts). The studio opens by itself on the turn it happens; this button is for afterwards.
  function renderDesignStartedCard(ui, esc) {
    const briefId = Number(ui.briefId);
    if (!Number.isInteger(briefId) || briefId <= 0) return null;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Your design</p>
      <p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.title || 'Your design').slice(0, 120))}</p>
      ${ui.note ? `<p class="text-xs text-gray-700 mt-1">${esc(String(ui.note).slice(0, 700))}</p>` : ''}
      <button type="button" data-ds-open class="btn-primary px-4 py-2 mt-3 text-sm font-bold rounded-lg">Open in editor</button>`;
    el.addEventListener('click', (e) => {
      if (!e.target.closest('[data-ds-open]')) return;
      document.dispatchEvent(new CustomEvent('brief:openStudioAny', { detail: { briefId } }));
    });
    return el;
  }
  register('design_started', renderDesignStartedCard);

  // { type: 'design_edit', briefId, optionId, summary, pageColor?, pageOpacity?, photoOpacity?, photoCrop?, font?, putBack?, shapes?, changes: [...], add: [...] }
  // A change to a design, asked for in chat (src/utils/design-doc.ts). Costs nothing. chat-session.js → brand-briefs.ts.
  function renderDesignEditCard(ui, esc) {
    // A different picture: the user chooses it in the editor's picture window, so nothing changes on this click.
    if (ui.findPicture && ui.findPicture.shows && Number.isInteger(Number(ui.optionId))) {
      const card = document.createElement('div');
      card.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
      card.innerHTML = `
        <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Change the picture</p>
        <p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary || `A picture of ${ui.findPicture.shows}`).slice(0, 300))}</p>
        <p class="text-xs text-gray-600 mt-2">Nothing changes until you choose one.</p>
        <div class="flex flex-wrap items-center gap-2 mt-3">
          <button type="button" data-de-find class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition">Choose a picture</button>
        </div>
        <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-de-status></p>`;
      card.querySelector('[data-de-find]').addEventListener('click', () => {
        const detail = { briefId: Number(ui.briefId), optionId: Number(ui.optionId), target: ui.findPicture.target, shows: ui.findPicture.shows, handled: false };
        document.dispatchEvent(new CustomEvent('design:findPicture', { detail }));
        const status = card.querySelector('[data-de-status]');
        status.classList.remove('hidden');
        status.textContent = detail.handled ? 'Choose one in the window. Undo in the editor takes it back.' : 'Open this design in the editor on your Briefs tab, then press this again.';
      });
      return card;
    }
    if (!Number.isInteger(Number(ui.optionId)) || !(Array.isArray(ui.changes) || Array.isArray(ui.shapes) || Array.isArray(ui.putBack) || Array.isArray(ui.group) || Array.isArray(ui.ungroup) || ui.setBackground || ui.detachBackground || ui.saveTemplate || ui.useTemplate || ui.addBack || ui.removeBack || ui.removeBackground || ui.resizeCopy || ui.pageColor || ui.font || ui.pageOpacity !== undefined || ui.photoOpacity !== undefined || ui.photoCrop !== undefined)) return null;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Change this design</p>
      <p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary || 'A change to your design').slice(0, 300))}</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-de-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Change it</button>
        <button type="button" data-de-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-de-status></p>`;
    const status = el.querySelector('[data-de-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-de-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-de-go]')) return;
      setBusy(true);
      say('Changing it…');
      el.dispatchEvent(new CustomEvent('design:apply', {
        bubbles: true,
        detail: { card: ui, respond({ ok, error }) {
          if (!ok) { setBusy(false); say(error || 'That couldn\'t be changed.', 'error'); return; }
          say('Done. Undo in the editor takes it back.');
        } },
      }));
    });
    return el;
  }
  register('design_edit', renderDesignEditCard);

  // ── Built-in: Action Item Assignment Card ───────────────────────────────────
  // Renderer for the meeting-note-taker route's wire shape (chat-orchestrator.ts):
  // { type: 'action_item_assignment', meetingSummary, decisionsMade?: string[],
  //   identifiedRisks?: string[], targetDestination, channel?,
  //   attendees?: [{ name, email: string|null }, ...],
  //   followupEmail?: { subject, body } | null,
  //   tasks: [{ description, assignee, dueDate: string|null }, ...],
  //   recordId?: number }   // the saved meeting record (chat-orchestrator stamps it)
  // Nothing is sent from this card (finish plan step 3, owner 2026-11-15): Approve is the Inbox's own
  // PATCH on assistant-records, so the approval fires the same hand-offs (follow-up email, Slack,
  // Notion, Jira/Asana tickets) as approving in the Inbox, and only then. It used to post the
  // UNAPPROVED summary straight to Slack or Notion. No recordId (an older transcript) = no button;
  // the Inbox link under the card is the way in.
  // Where a meeting's minutes came from (data.pickedUpFrom, server-owned: src/utils/meeting-pickup.ts pickedUpFrom()).
  // via 'bot' = the Note Taker joined the call itself; otherwise it read the platform's own transcript. '' when the
  // minutes came from a pasted or uploaded transcript. Shared by this card (Inbox + chat) and the Meeting Notes tab
  // (assistant-data-hub.js meetingDetail) so both say the same thing. Pure.
  function meetingSourceLabel(data) {
    const p = data && typeof data === 'object' ? data.pickedUpFrom : null;
    if (!p || typeof p !== 'object') return '';
    const platform = typeof p.label === 'string' ? p.label.trim().slice(0, 40) : '';
    if (p.via === 'bot') return platform ? `Joined by the Note Taker · ${platform}` : 'Joined by the Note Taker';
    return platform ? `Picked up from ${platform}` : '';
  }
  function meetingSourcePillHtml(data, esc) {
    const label = meetingSourceLabel(data);
    return label
      ? `<span data-meeting-source class="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-800">${esc(label)}</span>`
      : '';
  }

  function renderActionItemAssignmentCard(ui, esc) {
    const tasks = (Array.isArray(ui.tasks) ? ui.tasks : [])
      .filter((t) => t && typeof t === 'object' && t.description);
    const decisions = (Array.isArray(ui.decisionsMade) ? ui.decisionsMade : [])
      .filter((d) => typeof d === 'string' && d.trim());
    const risks = (Array.isArray(ui.identifiedRisks) ? ui.identifiedRisks : [])
      .filter((r) => typeof r === 'string' && r.trim());
    const attendees = (Array.isArray(ui.attendees) ? ui.attendees : [])
      .map((a) => (a && typeof a === 'object'
        ? { name: typeof a.name === 'string' ? a.name : '', email: typeof a.email === 'string' ? a.email : '' }
        : null))
      .filter((a) => a && (a.name || a.email));
    const followup = (ui.followupEmail && typeof ui.followupEmail === 'object') ? ui.followupEmail : null;
    if (!ui.meetingSummary && !decisions.length && !risks.length && tasks.length === 0) return null; // nothing extracted — fall back to text-only

    const recordId = Number.isInteger(Number(ui.recordId)) && Number(ui.recordId) > 0 ? Number(ui.recordId) : null;
    const missingEmails = attendees.filter((a) => !a.email).length;

    // Summary / Decisions / Risks stack above the action-item table. Each section
    // carries a bottom divider unless it is the last thing before the footer (the
    // footer already draws its own top border), so the borders never double up.
    const bodySections = [];
    if (ui.meetingSummary) {
      bodySections.push(`<p class="text-sm text-gray-700 whitespace-pre-line">${esc(ui.meetingSummary)}</p>`);
    }
    if (decisions.length) {
      bodySections.push(`
        <p class="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">Decisions</p>
        <ul class="space-y-1">
          ${decisions.map((d) => `<li class="text-sm text-gray-700 flex gap-2"><span class="text-emerald-600 shrink-0">✓</span><span>${esc(d)}</span></li>`).join('')}
        </ul>`);
    }
    if (risks.length) {
      bodySections.push(`
        <p class="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">Risks &amp; blockers</p>
        <ul class="space-y-1">
          ${risks.map((r) => `<li class="text-sm text-gray-700 flex gap-2"><span class="text-amber-500 shrink-0">⚠</span><span>${esc(r)}</span></li>`).join('')}
        </ul>`);
    }
    if (attendees.length) {
      bodySections.push(`
        <p class="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">Attendees</p>
        <div class="flex flex-wrap gap-2">
          ${attendees.map((a) => {
            const nameHtml = a.name ? `<span class="font-semibold text-gray-700">${esc(a.name)}</span>` : '';
            const emailHtml = a.email
              ? `<span class="text-gray-500">${esc(a.email)}</span>`
              : `<span class="text-gray-400 italic">email needed</span>`;
            const sep = a.name ? `<span class="text-gray-300">·</span>` : '';
            return `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 bg-gray-50 border border-gray-200 rounded-full text-xs">${nameHtml}${sep}${emailHtml}</span>`;
          }).join('')}
        </div>`);
    }
    if (followup && (followup.subject || followup.body)) {
      bodySections.push(`
        <p class="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">Follow-up email <span class="font-normal normal-case text-gray-400">— review &amp; edit in your inbox before it sends</span></p>
        <div class="rounded-lg border border-gray-200 bg-gray-50 overflow-hidden">
          ${followup.subject ? `<p class="px-3 py-2 text-sm font-semibold text-gray-800 border-b border-gray-200">${esc(followup.subject)}</p>` : ''}
          ${followup.body ? `<p class="px-3 py-2 text-sm text-gray-600 whitespace-pre-line">${esc(followup.body)}</p>` : ''}
        </div>`);
    }
    const bodyHtml = bodySections.map((section, i) => {
      const needsBorder = tasks.length > 0 || i < bodySections.length - 1;
      return `<div class="px-5 py-4 ${needsBorder ? 'border-b border-gray-100' : ''}">${section}</div>`;
    }).join('');

    const el = document.createElement('div');
    el.className = 'bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden max-w-2xl';
    el.innerHTML = `
      <div class="flex items-center gap-3 px-5 py-4 border-b border-gray-100">
        <div class="w-10 h-10 bg-emerald-100 rounded-lg flex items-center justify-center text-xl shrink-0">📝</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-emerald-700 tracking-wider uppercase">Meeting Minutes</p>
          <p class="font-bold text-gray-900 truncate">Summary &amp; action items</p>
          ${meetingSourceLabel(ui) ? `<div class="mt-1">${meetingSourcePillHtml(ui, esc)}</div>` : ''}
        </div>
      </div>

      ${bodyHtml}

      ${tasks.length ? `
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs font-bold text-gray-500 uppercase tracking-wider border-b border-gray-100">
              <th class="px-5 py-3">Action item</th>
              <th class="px-3 py-3">Owner</th>
              <th class="px-5 py-3">Due</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            ${tasks.map((t) => {
              const hasDue = t.dueDate !== null && t.dueDate !== undefined && String(t.dueDate).trim() !== '';
              return `
              <tr>
                <td class="px-5 py-3 text-gray-900">${esc(t.description)}</td>
                <td class="px-3 py-3 font-semibold text-gray-700 whitespace-nowrap">${esc(t.assignee) || 'Unassigned'}</td>
                <td class="px-5 py-3 whitespace-nowrap ${hasDue ? 'text-gray-700' : 'text-gray-400 italic'}">${hasDue ? esc(t.dueDate) : 'No due date'}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>` : ''}

      <div class="flex items-center justify-between gap-3 px-5 py-4 border-t border-gray-100">
        <p class="text-xs text-gray-500" data-approve-status>Nothing is sent until you approve. Approving sends it to the connections switched on for this assistant.${missingEmails
          ? ` ${missingEmails} attendee${missingEmails === 1 ? ' has' : 's have'} no email address and won't get the follow-up — add ${missingEmails === 1 ? 'it' : 'them'} in the Inbox first.`
          : ''}</p>
        ${recordId ? `<button type="button" data-approve-meeting
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-60 disabled:cursor-not-allowed shrink-0 whitespace-nowrap">Approve</button>` : ''}
      </div>
    `;

    // Approve = the Inbox's PATCH (assistants.js _detailRqRecordAct), never a send of its own.
    const statusLine = el.querySelector('[data-approve-status]');
    el.addEventListener('click', async (e) => {
      const button = e.target.closest('[data-approve-meeting]');
      if (!button || button.disabled || !recordId) return;

      button.disabled = true;
      button.textContent = 'Approving…';
      try {
        const res = await fetch('/.netlify/functions/assistant-records', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: recordId, approvalStatus: 'approved' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'That didn\u2019t work. Nothing was sent.');
        button.textContent = 'Approved ✓';
        button.className = 'px-4 py-2 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-bold rounded-lg cursor-default shrink-0 whitespace-nowrap';
        statusLine.textContent = 'Approved. It goes to your switched-on connections now; the Inbox shows what synced.';
        statusLine.className = 'text-xs font-semibold text-emerald-700';
      } catch (err) {
        button.disabled = false;
        button.textContent = 'Try again';
        statusLine.textContent = err.message || 'That didn\u2019t work. Nothing was sent.';
        statusLine.className = 'text-xs font-semibold text-red-600';
      }
    });

    return el;
  }

  register('action_item_assignment', renderActionItemAssignmentCard);
  // Alias for callers/routes that use the PascalCase component name as the type key.
  register('ActionItemAssignmentCard', renderActionItemAssignmentCard);

  // ── Built-in: Meeting Action Proposal Card (Meeting Note Taker chat) ─────────
  // { type: 'meeting_action_proposal', action: 'approve'|'add_email'|'edit_followup'|'reject'|'send_to', recordId, target?, targetLabel?, targetWhat?, tasksLeft?,
  //   assistantId, title, approvalStatus, blocked, settled?, dataHash, to?, noMailbox?, taskTool?, missing?, tasks?,
  //   attendeeName?, email?, attendees?, before?, followupEmail?, note? }
  //
  // The Inbox's buttons on a meeting, from chat (finish plan step 6). Every fact comes from the meeting's
  // row (src/utils/chat-meeting-action.ts), and the click is the Inbox's own PATCH on assistant-records:
  // approve fires the same hand-offs as approving in the Inbox; add_email and edit_followup merge the
  // same keys the Inbox editor writes (attendees[i].email, followupEmail); reject saves the note as a rule.
  const MEETING_ACTION_COPY = {
    approve: { head: 'Approve this meeting', button: 'Approve', busy: 'Approving…', done: 'Approved. It goes to your switched-on connections now; the Inbox shows what synced.' },
    add_email: { head: 'Add an attendee’s email', button: 'Save the address', busy: 'Saving…', done: 'Saved. They’ll get the follow-up when the meeting is approved.' },
    edit_followup: { head: 'Change the follow-up email', button: 'Save the new email', busy: 'Saving…', done: 'Saved. This is the email attendees get when the meeting is approved.' },
    reject: { head: 'Reject this meeting', button: 'Reject', busy: 'Rejecting…', done: 'Rejected. Nothing was sent.' },
    // Fix pipeline #73: one approved meeting to one switched-on tool, through the same runner as approval.
    send_to: { head: 'Send this meeting', button: 'Send', busy: 'Sending…', done: 'Queued — it goes within a few minutes. The Inbox card says when it has.' },
  };

  function meetingActionPatch(ui) {
    const id = Number(ui.recordId);
    if (ui.action === 'approve') return { id, approvalStatus: 'approved' };
    if (ui.action === 'add_email') return { id, dataMerge: { attendees: Array.isArray(ui.attendees) ? ui.attendees : [] } };
    if (ui.action === 'edit_followup') return { id, dataMerge: { followupEmail: ui.followupEmail } };
    if (ui.action === 'reject') return { id, approvalStatus: 'rejected', ...(ui.note ? { feedback: ui.note } : {}) };
    if (ui.action === 'send_to' && typeof ui.target === 'string') return { id, sendTo: ui.target };
    return null;
  }

  function renderMeetingActionProposalCard(ui, esc) {
    const copy = MEETING_ACTION_COPY[ui.action];
    if (!copy || !Number(ui.recordId)) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const emailBox = (fe, label) => fe && (fe.subject || fe.body) ? `
      <p class="text-xs font-bold text-gray-500 uppercase tracking-wider mt-3 mb-1">${label}</p>
      <div class="rounded-lg border border-gray-200 bg-gray-50 overflow-hidden">
        ${fe.subject ? `<p class="px-3 py-2 text-sm font-semibold text-gray-800 border-b border-gray-200 break-words">${esc(fe.subject)}</p>` : ''}
        ${fe.body ? `<p class="px-3 py-2 text-sm text-gray-700 whitespace-pre-wrap break-words">${esc(fe.body)}</p>` : ''}
      </div>` : '';
    let detail = '';
    if (ui.action === 'approve' && !blocked) {
      const to = Array.isArray(ui.to) ? ui.to : [];
      const missing = Array.isArray(ui.missing) ? ui.missing : [];
      detail = `
        <p class="text-sm text-gray-700 mt-2">Approving sends it to the connections switched on for this assistant${!Number(ui.tasks) || ui.taskTool === null ? ''
          // The task tool by name when the server said which; "your task tracker" on a card made before it did.
          : `, including ${esc(String(ui.tasks))} action item${Number(ui.tasks) === 1 ? '' : 's'} for ${typeof ui.taskTool === 'string' ? esc(ui.taskTool) : 'your task tracker'}`}.</p>
        ${Number(ui.tasks) && ui.taskTool === null ? `<p class="text-xs text-gray-600 mt-1">No task tool is switched on, so the ${esc(String(ui.tasks))} action item${Number(ui.tasks) === 1 ? ' stays' : 's stay'} in the Inbox.</p>` : ''}
        ${ui.noMailbox
          ? `<p class="text-xs text-amber-800 mt-2">The follow-up email won’t be sent: no Gmail or Outlook is connected, and follow-ups only go from your own inbox. Connect one on the Connections tab first — or approve now and use “Send the follow-up now” in the Inbox once it’s connected.</p>`
          : to.length ? `<p class="text-xs text-gray-600 mt-2 break-words">Follow-up email to: ${to.map((x) => esc(x)).join(', ')}</p>` : ''}
        ${missing.length && !ui.noMailbox ? `<p class="text-xs text-amber-800 mt-2">No email address for ${missing.map((x) => esc(x)).join(', ')} — they won’t get the follow-up. Ask me to add ${missing.length === 1 ? 'it' : 'them'} first, or add ${missing.length === 1 ? 'it' : 'them'} in the Inbox.</p>` : ''}`;
    } else if (ui.action === 'add_email') {
      detail = `<p class="text-sm text-gray-700 mt-2"><span class="font-bold">${esc(ui.attendeeName || 'Attendee')}</span> · <span class="break-all">${esc(ui.email || '')}</span></p>`;
    } else if (ui.action === 'edit_followup') {
      detail = `${emailBox(ui.before, 'Now')}${emailBox(ui.followupEmail, 'Will be')}`;
    } else if (ui.action === 'send_to' && !blocked) {
      const left = Number(ui.tasksLeft);
      detail = `<p class="text-sm text-gray-700 mt-2">Sends ${esc(ui.targetWhat || `it to ${ui.targetLabel || 'that tool'}`)} now${Number.isFinite(left) && left > 0 ? ` — ${esc(String(left))} action item${left === 1 ? '' : 's'} not already there` : ''}.</p>
        <p class="text-xs text-gray-600 mt-1">Only what hasn’t gone already is sent, so nothing arrives twice.</p>`;
    } else if (ui.action === 'reject') {
      detail = `<p class="text-sm text-gray-700 mt-2">Nothing from this meeting is sent.${ui.note ? ' What was wrong is kept as a rule for future minutes:' : ''}</p>
        ${ui.note ? `<p class="text-sm text-gray-900 mt-1 italic break-words">“${esc(ui.note)}”</p>` : ''}`;
    }
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-lg';
    el.setAttribute('data-meeting-action', ui.action);
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(ui.action === 'send_to' && ui.targetLabel ? `Send to ${ui.targetLabel}` : copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="font-bold text-gray-900 mt-1 break-words">${esc(ui.title || `Meeting #${ui.recordId}`)}</p>
      ${detail}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : `
      <div class="flex flex-wrap items-center gap-2 mt-4">
        <button type="button" data-mac-go class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(copy.button)}</button>
        <button type="button" data-mac-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>`}
      <p class="hidden mt-2 text-xs font-semibold" data-mac-status role="status" aria-live="polite"></p>`;
    if (blocked) return el;
    const status = el.querySelector('[data-mac-status]');
    const go = el.querySelector('[data-mac-go]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-mac-go], [data-mac-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-mac-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-mac-go]') || go.disabled) return;
      const body = meetingActionPatch(ui);
      if (!body) return;
      setBusy(true);
      go.textContent = copy.busy;
      try {
        const res = await fetch('/.netlify/functions/assistant-records', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'That didn’t work. Nothing was changed.');
        go.textContent = 'Done ✓';
        say(ui.action === 'reject' && ui.note && data.feedbackSaved === false ? 'Rejected, but the note couldn’t be kept as a rule.' : copy.done);
      } catch (err) {
        setBusy(false);
        go.textContent = 'Try again';
        say(err.message || 'That didn’t work. Nothing was changed.', 'error');
      }
    });
    return el;
  }

  register('meeting_action_proposal', renderMeetingActionProposalCard);

  // ── Note Taker: send it into a call, or take one out (docs/note-taker-bot-plan.md step 3) ──────
  // { type: 'meeting_bot_proposal', action: 'send', assistantId, meetingUrl, platformLabel, title, joinAt|null,
  //   tasksPer5Min, blocked? }  |  { action: 'remove', assistantId, botId, platformLabel, title, joinAt, live,
  //   statusWords, blocked? }. Rebuilt from facts by src/utils/chat-meeting-bot.ts; the click is the SAME server
  //   action as the Inbox's "Send to a call" (netlify/functions/meeting-bots.ts), source 'chat'.
  function renderMeetingBotProposalCard(ui, esc) {
    if (ui.action !== 'send' && ui.action !== 'remove') return null;
    if (ui.action === 'remove' && !Number(ui.botId)) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const when = ui.joinAt ? new Date(ui.joinAt) : null;
    const whenWords = when && !Number.isNaN(when.getTime())
      ? when.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
      : 'Now';
    const send = ui.action === 'send';
    const w = Number(ui.tasksPer5Min) || 0;
    const head = send ? 'Send the Note Taker' : (ui.live ? 'Remove from the call' : 'Cancel the booking');
    const button = send ? (ui.joinAt ? 'Book it' : 'Send it now') : (ui.live ? 'Remove from call' : 'Cancel booking');
    const detail = send ? `
      <p class="text-sm text-gray-700 mt-2 break-all">${esc(ui.meetingUrl || '')}</p>
      <p class="text-sm text-gray-700 mt-1">${ui.platformLabel ? `${esc(ui.platformLabel)} · ` : ''}${esc(whenWords)}</p>
      ${blocked ? '' : `<p class="text-xs text-gray-600 mt-2">${w > 0 ? `Uses ${w} task${w === 1 ? '' : 's'} for each started 5 minutes it’s in the call (about ${w * 12} an hour). Nothing if it isn’t let in.` : 'Nothing is charged for this yet.'}</p>
      <p class="text-xs text-gray-600 mt-1"><strong>Tell everyone in the meeting</strong> that the Note Taker is recording. In some places you need their consent.</p>`}`
      : `<p class="text-sm text-gray-700 mt-2">${ui.platformLabel ? `${esc(ui.platformLabel)} · ` : ''}${esc(ui.statusWords || '')}</p>
      ${ui.live && !blocked ? '<p class="text-xs text-gray-600 mt-1">It leaves the call. What it heard so far is still written up.</p>' : ''}`;
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-lg';
    el.setAttribute('data-meeting-bot', ui.action);
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="font-bold text-gray-900 mt-1 break-words">${esc(ui.title || 'Meeting')}</p>
      ${detail}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : `
      <div class="flex flex-wrap items-center gap-2 mt-4">
        <button type="button" data-mbp-go class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(button)}</button>
        <button type="button" data-mbp-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>`}
      <p class="hidden mt-2 text-xs font-semibold" data-mbp-status role="status" aria-live="polite"></p>`;
    if (blocked) return el;
    const shownAt = performance.now();
    const status = el.querySelector('[data-mbp-status]');
    const go = el.querySelector('[data-mbp-go]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-mbp-go], [data-mbp-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-mbp-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-mbp-go]') || go.disabled) return;
      // A send card left open on screen expires like a stored one (chat-meeting-bot.ts SEND_CARD_FRESH_MS): days later the
      // same recurring link is a different call, and sending would charge for it. Timed from when the card APPEARED here
      // (performance.now), using the server's relative freshForMs, so a device clock that runs fast can't expire a new card
      // (review of #774). No freshForMs (a card from before this rule) = expired.
      const fresh = Number(ui.freshForMs);
      if (send && (!Number.isFinite(fresh) || performance.now() - shownAt > fresh)) {
        setBusy(true);
        go.textContent = 'Expired';
        say('An earlier request, so it isn’t sent now. Ask me again, or use “Send to a call” on the Inbox tab.', 'error');
        return;
      }
      const body = send
        ? { action: 'send', assistantId: Number(ui.assistantId), meetingUrl: ui.meetingUrl, title: ui.title || '', joinAt: ui.joinAt || null, source: 'chat' }
        : { action: 'remove', botId: Number(ui.botId) };
      setBusy(true);
      go.textContent = send ? 'Sending…' : 'Working…';
      try {
        const res = await fetch('/.netlify/functions/meeting-bots', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'That didn’t work. Nothing was changed.');
        go.textContent = 'Done ✓';
        say(!send ? (ui.live ? 'It’s leaving the call.' : 'Booking cancelled.')
          : data.alreadySent ? 'It’s already on its way to that meeting.'
          : data.bot && data.bot.status === 'scheduled' ? 'Booked. It joins at that time.' : 'On its way. Let it in when it asks to join.');
        window.MeetingBots?.refresh?.();
      } catch (err) {
        setBusy(false);
        go.textContent = 'Try again';
        say(err.message || 'That didn’t work. Nothing was changed.', 'error');
      }
    });
    return el;
  }

  register('meeting_bot_proposal', renderMeetingBotProposalCard);

  // ── Built-in: Social Publish Card ───────────────────────────────────────────
  // Renderer for the social-media-manager publish wire shape:
  // { type: 'social_publish_card', platform, caption?, hashtags?, mediaUrl?,
  //   title?, description?, tags?, format?, conversational? }
  // Valid targets are all seven social platforms. threads/tiktok/youtube publish ON
  // DEMAND here via /api/actions/sync (threads_create_post / tiktok_upload_video /
  // youtube_upload_video — workspace OAuth token injected server-side); facebook/
  // instagram/linkedin/x drafts are published by the scheduled publisher pipeline at
  // the approved slot, so their card is informational (no direct-publish button).
  const SOCIAL_PUBLISH_TARGETS = {
    threads: {
      label: 'Threads', emoji: '🧵',
      action: 'threads_create_post',
      payload: (ui) => ({
        caption: ui.caption ?? null,
        hashtags: ui.hashtags ?? null,
        mediaUrl: ui.mediaUrl ?? null,
        conversational: ui.conversational ?? null,
      }),
    },
    tiktok: {
      label: 'TikTok', emoji: '🎵',
      action: 'tiktok_upload_video',
      payload: (ui) => ({
        videoUrl: ui.mediaUrl ?? null,
        caption: ui.caption ?? null,
        hashtags: ui.hashtags ?? null,
      }),
    },
    youtube: {
      label: 'YouTube', emoji: '▶️',
      action: 'youtube_upload_video',
      payload: (ui) => ({
        videoUrl: ui.mediaUrl ?? null,
        title: ui.title ?? null,
        caption: ui.caption ?? null,
        description: ui.description ?? null,
        tags: ui.tags ?? null,
        format: ui.format ?? null,
      }),
    },
  };
  const SOCIAL_SCHEDULED_PLATFORMS = { facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn', x: 'X (Twitter)', twitter: 'X (Twitter)' };

  function renderSocialPublishCard(ui, esc) {
    const platform = String(ui.platform || '').trim().toLowerCase();
    const target = SOCIAL_PUBLISH_TARGETS[platform];
    const scheduledLabel = SOCIAL_SCHEDULED_PLATFORMS[platform];
    if (!target && !scheduledLabel) return null; // unknown platform — fall back to text-only

    const label = target ? target.label : scheduledLabel;
    const caption = typeof ui.caption === 'string' ? ui.caption : '';
    const hashtags = typeof ui.hashtags === 'string' ? ui.hashtags : '';
    const title = typeof ui.title === 'string' ? ui.title : '';
    if (!caption && !title) return null; // nothing to publish — fall back to text-only

    const el = document.createElement('div');
    el.className = 'bg-white border border-gray-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <div class="flex items-start justify-between gap-3 mb-3">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 bg-emerald-100 rounded-lg flex items-center justify-center text-xl shrink-0">${target ? target.emoji : '📣'}</div>
          <div class="min-w-0">
            <p class="text-xs font-bold text-emerald-700 tracking-wider uppercase">Ready to publish</p>
            <p class="font-bold text-gray-900 truncate">${esc(title) || `${esc(label)} post`}</p>
          </div>
        </div>
        <span class="text-xs font-bold px-2 py-0.5 rounded-full border shrink-0 bg-gray-50 text-gray-600 border-gray-200">${esc(label)}</span>
      </div>

      ${caption ? `<p class="text-sm text-gray-700 whitespace-pre-line mb-2">${esc(caption)}</p>` : ''}
      ${hashtags ? `<p class="text-xs font-semibold text-emerald-700 mb-2">${esc(hashtags)}</p>` : ''}
      ${ui.mediaUrl ? `<p class="text-xs text-gray-400 mb-2">📎 Media attached</p>` : ''}

      ${target ? `
      <div class="flex items-center justify-between gap-3 mt-3 pt-3 border-t border-gray-100">
        <p class="text-xs text-gray-400" data-publish-status>Publishes this draft to ${esc(label)} now.</p>
        <button type="button" data-publish-social
          class="btn-golive px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-60 disabled:cursor-not-allowed shrink-0 whitespace-nowrap">
          Publish to ${esc(label)}
        </button>
      </div>` : `
      <div class="mt-3 pt-3 border-t border-gray-100">
        <p class="text-xs text-gray-400">${esc(label)} posts go out automatically at their approved slot via the scheduled publisher.</p>
      </div>`}
    `;

    // Live behaviour (threads/tiktok/youtube): dispatch the matching sync action.
    if (target) {
      const statusLine = el.querySelector('[data-publish-status]');
      el.addEventListener('click', async (e) => {
        const button = e.target.closest('[data-publish-social]');
        if (!button || button.disabled) return;

        button.disabled = true;
        button.textContent = 'Publishing…';
        statusLine.className = 'text-xs text-gray-400';
        try {
          const data = await postSyncAction(target.action, target.payload(ui));
          button.textContent = 'Published ✓';
          button.className = 'px-4 py-2 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-bold rounded-lg cursor-default shrink-0 whitespace-nowrap';
          statusLine.textContent = data.message || `Published to ${label}.`;
          statusLine.className = 'text-xs font-semibold text-emerald-700';
        } catch (err) {
          button.disabled = false;
          button.textContent = 'Retry publish';
          button.className = 'px-4 py-2 bg-red-50 border border-red-200 text-red-700 hover:border-red-300 text-sm font-bold rounded-lg transition shrink-0 whitespace-nowrap';
          statusLine.textContent = err.message || `Could not publish to ${label}.`;
          statusLine.className = 'text-xs font-semibold text-red-600';
        }
      });
    }

    return el;
  }

  register('social_publish_card', renderSocialPublishCard);
  // Alias for callers/routes that use the PascalCase component name as the type key.
  register('SocialPublishCard', renderSocialPublishCard);

  // ── Built-in: Social Post Draft Card ────────────────────────────────────────
  // Renderer for the social_media_manager route's wire shape (chat-orchestrator.ts):
  // { type: 'social_post_draft', platforms: [...], caption, hashtags, forPostId? }
  //
  // Two situations, one card:
  //
  //   No forPostId — the orchestrator already saved this as a new post, and appendMessage's
  //   hubLink renders "review & approve" underneath. The card just shows the copy, so the
  //   caption is legible instead of buried in prose.
  //
  //   forPostId — the chat was opened FROM the post editor about a post the user is editing, and
  //   NOTHING was saved. The card is where the offer is made: press the button and the caption is
  //   written into that post. It is a button and not a "yes" typed into the chat because the
  //   caption is already a structured field here — reading intent back out of prose would be the
  //   one step in this flow that could get it wrong.
  //
  // The target itself (which post, and how to write to it) belongs to whoever opened the chat, not
  // to this registry: window.ChatDraftTarget = { postId, apply({caption, hashtags}), done() }.
  function socialPlatformLabel(p) {
    const key = String(p || '').trim().toLowerCase();
    return SOCIAL_SCHEDULED_PLATFORMS[key] || (key ? key.charAt(0).toUpperCase() + key.slice(1) : '');
  }

  function renderSocialPostDraftCard(ui, esc) {
    const caption = typeof ui.caption === 'string' ? ui.caption.trim() : '';
    if (!caption) return null;                     // nothing drafted — fall back to text-only
    const hashtags = typeof ui.hashtags === 'string' ? ui.hashtags.trim() : '';
    const labels = (Array.isArray(ui.platforms) ? ui.platforms : []).map(socialPlatformLabel).filter(Boolean);
    // The wording of the branded text card the orchestrator drew for this post. Shown because it is
    // frequently the thing that was ASKED for ("give me words for a colour block") and it is
    // otherwise invisible until the post is opened. Only on a saved draft: with forPostId nothing was
    // persisted, so no card was made and showing a line of card copy would promise one.
    const cardHeadline = ui.forPostId == null && typeof ui.cardHeadline === 'string' ? ui.cardHeadline.trim() : '';

    // The offer stands only while the editor that opened this chat is still pointed at this post.
    // A reloaded transcript has the forPostId but no live target, so it shows the copy alone.
    // The docked pane's target (workspace.html) answers only for a card it was the target of: a pop-up
    // chat over the editor saves its drafts as new posts, and those must not offer to go into this one.
    const docked = window.ChatDockedDraftTarget;
    const target = window.ChatDraftTarget
      || (docked && ui.forPostId != null && docked.covers(ui.forPostId) ? docked : null);
    const canApply = !!(target && typeof target.apply === 'function'
      && (ui.forPostId == null || Number(ui.forPostId) === Number(target.postId) || (target.covers && target.covers(ui.forPostId))));
    // FR#92: the post's other platforms this caption can also go to, each re-written for its platform.
    // Only the docked editor's target knows them; elsewhere the card offers this post alone, as before (#83).
    const others = canApply && typeof target.otherPlatforms === 'function' ? target.otherPlatforms(ui.forPostId == null ? null : Number(ui.forPostId)).map(socialPlatformLabel).filter(Boolean) : [];

    const el = document.createElement('div');
    el.className = 'bg-white border border-gray-200 rounded-xl shadow-sm p-4 max-w-md space-y-2';
    el.innerHTML = `
      <div class="flex items-center justify-between gap-3">
        <p class="text-[11px] font-bold text-emerald-700 tracking-wider uppercase">Suggested caption</p>
        ${labels.length ? `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-50 text-gray-600 border-gray-200 shrink-0">${esc(labels.join(' · '))}</span>` : ''}
      </div>
      <p class="text-sm text-gray-800 whitespace-pre-line">${esc(caption)}</p>
      ${hashtags ? `<p class="text-xs font-semibold text-emerald-700">${esc(hashtags)}</p>` : ''}
      ${cardHeadline ? `
      <div class="pt-2 mt-1 border-t border-gray-100">
        <p class="text-[11px] font-bold text-gray-400 tracking-wider uppercase">On the branded card</p>
        <p class="text-sm font-bold text-gray-800">${esc(cardHeadline)}</p>
      </div>` : ''}
      ${canApply ? `
      <div class="pt-2.5 mt-1 border-t border-gray-100 space-y-2" data-offer>
        <p class="text-xs text-gray-500" data-offer-status>${others.length
          ? `Want me to put this in the post you're editing? “All platforms” also rewrites it to suit ${esc(others.join(' and '))}, with the same message.`
          : 'Want me to put this in the post you\'re editing?'}</p>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" data-apply-draft
            class="btn-primary px-3 py-2 text-xs font-bold rounded-lg transition disabled:opacity-60 disabled:cursor-not-allowed">
            ${others.length ? `Add to ${esc(labels[0] || 'this post')} only` : 'Yes, add it to my draft'}
          </button>
          ${others.length ? `<button type="button" data-apply-draft data-all-platforms
            class="btn-primary px-3 py-2 text-xs font-bold rounded-lg transition disabled:opacity-60 disabled:cursor-not-allowed">
            Add to all ${others.length + 1} platforms
          </button>` : ''}
          <button type="button" data-dismiss-draft
            class="btn-secondary px-3 py-2 border text-xs font-bold rounded-lg transition">
            No thanks
          </button>
        </div>
      </div>` : ''}
    `;

    if (!canApply) return el;

    const offer = el.querySelector('[data-offer]');
    const status = el.querySelector('[data-offer-status]');
    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-dismiss-draft]')) {
        // The copy stays on screen — only the question goes away. Asking again would make "no"
        // feel unheard, and the user can still ask for another version in the conversation.
        offer.remove();
        return;
      }
      const button = e.target.closest('[data-apply-draft]');
      if (!button || button.disabled) return;
      const all = button.hasAttribute('data-all-platforms');
      const original = button.textContent;

      offer.querySelectorAll('[data-apply-draft]').forEach((b) => { b.disabled = true; });
      button.textContent = all ? 'Rewriting for each platform…' : 'Adding…';
      status.className = 'text-xs text-gray-500';
      try {
        const r = await target.apply({ caption, hashtags: hashtags || null, forPostId: ui.forPostId == null ? null : Number(ui.forPostId), allPlatforms: all });
        const failed = r && Array.isArray(r.failed) ? r.failed : [];
        const longOnes = r && Array.isArray(r.overLimit) ? r.overLimit : [];
        const done = all
          ? (failed.length
            ? `✓ Added to ${r && r.platforms ? r.platforms : 1} of ${others.length + 1} platforms — ${esc(failed.join(' and '))} couldn’t be rewritten; edit ${failed.length > 1 ? 'them' : 'it'} in ${failed.length > 1 ? 'their tabs' : 'its tab'}`
            : `✓ Added to all ${others.length + 1} platforms, each suited to its platform`)
            + (longOnes.length ? ` — ${esc(longOnes.join(' and '))} is still over ${longOnes.length > 1 ? 'their' : 'its'} length limit; shorten ${longOnes.length > 1 ? 'them' : 'it'} in ${longOnes.length > 1 ? 'their tabs' : 'its tab'}` : '')
          : '✓ Added to your draft';
        // Beside the post there is nothing to go back to.
        offer.innerHTML = `
          <p class="text-xs font-bold text-emerald-700">${done}</p>
          ${target.done ? `<button type="button" data-back-to-draft
            class="btn-secondary mt-2 px-3 py-2 border text-xs font-bold rounded-lg transition">
            Back to the post
          </button>` : ''}`;
        offer.querySelector('[data-back-to-draft]')?.addEventListener('click', () => {
          try { target.done?.(); } catch { /* the chat is already closing */ }
        });
      } catch (err) {
        offer.querySelectorAll('[data-apply-draft]').forEach((b) => { b.disabled = false; });
        button.textContent = all ? original : 'Try again';
        status.textContent = (err && err.message) || 'Could not add that to your draft.';
        status.className = 'text-xs font-semibold text-red-600';
      }
    });

    return el;
  }

  register('social_post_draft', renderSocialPostDraftCard);

  // { type: 'post_text_edit', postId, find, replace?, style?, summary }
  // One text box on a post's picture, shown before and after: its words, how it looks (style: font
  // colour, font, outline, background — issue #95), or both. "Use this" goes to the open editor
  // (post:textEdit, workspace.html); nothing else can apply it. The server checks the same shape
  // (src/utils/chat-post-parts.ts); this re-checks because uiElementJson is redrawn on every reload.
  const PT_HEX = /^#[0-9a-f]{6}$/i;
  function postTextEditStyle(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    if (PT_HEX.test(String(raw.color || ''))) out.color = raw.color.toLowerCase();
    if (typeof raw.fontFamily === 'string' && raw.fontFamily.trim()) out.fontFamily = raw.fontFamily.trim().slice(0, 40);
    for (const k of ['boxStroke', 'boxFill']) {
      if (!(k in raw)) continue;
      if (raw[k] === null) out[k] = null;
      else if (PT_HEX.test(String(raw[k] || ''))) out[k] = raw[k].toLowerCase();
    }
    if (typeof raw.boxOpacity === 'number' && Number.isFinite(raw.boxOpacity)) out.boxOpacity = Math.min(1, Math.max(0, raw.boxOpacity));
    return Object.keys(out).length ? out : null;
  }
  function renderPostTextEditCard(ui, esc) {
    const postId = Number(ui.postId);
    const find = typeof ui.find === 'string' ? ui.find.trim() : '';
    const replace = typeof ui.replace === 'string' ? ui.replace.trim() : '';
    const style = postTextEditStyle(ui.style);
    if (!Number.isInteger(postId) || postId <= 0 || !find || (!replace && !style)) return null;
    const swatch = (hex) => `<span class="inline-block w-3.5 h-3.5 rounded border border-gray-300 align-middle mr-1" style="background:${hex}"></span>`;
    const looks = [];
    if (style) {
      if (style.color) looks.push(`Font colour: ${swatch(style.color)}${esc(style.color)}`);
      if (style.fontFamily) looks.push(`Font: ${esc(style.fontFamily)}`);
      if ('boxStroke' in style) looks.push(style.boxStroke ? `Outline: ${swatch(style.boxStroke)}${esc(style.boxStroke)}` : 'Outline: none');
      if ('boxFill' in style) looks.push(style.boxFill ? `Background: ${swatch(style.boxFill)}${esc(style.boxFill)}` : 'Background: none');
      if ('boxOpacity' in style) looks.push(`Background transparency: ${Math.round((1 - style.boxOpacity) * 100)}%`);
    }
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">${replace ? 'Change to the words on the picture' : 'Change to how the text box looks'}</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      ${replace ? `
      <p class="text-xs font-bold text-gray-500 mt-3">Now</p>
      <p class="text-sm text-gray-500 bg-white border border-gray-200 rounded-lg px-3 py-2 mt-1 line-through decoration-gray-300 whitespace-pre-line">${esc(find)}</p>
      <p class="text-xs font-bold text-gray-700 mt-3">Instead</p>
      <p class="text-sm text-gray-900 bg-white border border-indigo-200 rounded-lg px-3 py-2 mt-1 whitespace-pre-line">${esc(replace)}</p>` : `
      <p class="text-xs font-bold text-gray-500 mt-3">Text box</p>
      <p class="text-sm text-gray-900 bg-white border border-gray-200 rounded-lg px-3 py-2 mt-1 whitespace-pre-line">${esc(find)}</p>`}
      ${looks.length ? `<ul class="mt-3 space-y-1 text-sm text-gray-800" data-pt-looks>${looks.map((l) => `<li>${l}</li>`).join('')}</ul>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-pt-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Use this</button>
        <button type="button" data-pt-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-pt-status></p>`;
    const status = el.querySelector('[data-pt-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-pt-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-pt-go]')) return;
      setBusy(true);
      say('Changing it…');
      const detail = { postId, find, replace: replace || null, style, handled: false, respond({ ok, error, message }) {
        if (!ok) { setBusy(false); say(error || 'That couldn\'t be changed.', 'error'); return; }
        say(message || 'Done — the text box is changed.');
      } };
      document.dispatchEvent(new CustomEvent('post:textEdit', { detail }));
      if (!detail.handled) detail.respond({ ok: false, error: 'Open the post to use this.' });
    });
    return el;
  }
  register('post_text_edit', renderPostTextEditCard);

  // { type: 'post_picture', postId, kind: 'image' | 'video', description, source?: 'library' }
  // "Choose from My Content" opens the same step on "Use my own" — their library (owner, 2026-11-10).
  // A new picture or video for a post. Opens the post editor's own picture step with the description
  // filled in (post:pictureAsk, workspace.html): its search, its Generate button, its charge.
  function renderPostPictureCard(ui, esc) {
    const postId = Number(ui.postId);
    if (!Number.isInteger(postId) || postId <= 0) return null;
    const noun = ui.kind === 'video' ? 'video' : 'picture';
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">A new ${noun} for this post</p>
      <label class="block text-xs font-bold text-gray-700 mt-3">What should it show?
        <input type="text" data-pp-desc maxlength="300" value="${esc(typeof ui.description === 'string' ? ui.description : '')}" placeholder="Leave blank and your assistant decides"
          class="block w-full mt-1 px-3 py-2 text-sm font-normal bg-white border border-gray-200 rounded-lg">
      </label>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-pp-go="library" class="${ui.source === 'library' ? 'btn-primary' : 'btn-secondary border'} px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Choose from My Content</button>
        <button type="button" data-pp-go="stock" class="${ui.source === 'library' ? 'btn-secondary border' : 'btn-primary'} px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Find stock ${noun === 'video' ? 'videos' : 'photos'}</button>
        <button type="button" data-pp-go="ai" class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Create with AI</button>
      </div>
      <p class="text-xs text-gray-600 mt-2">Stock is free. AI uses tasks when you press Generate in the picture window.</p>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-pp-status></p>`;
    const status = el.querySelector('[data-pp-status]');
    el.addEventListener('click', (e) => {
      const go = e.target.closest('[data-pp-go]');
      if (!go) return;
      const detail = { postId, kind: ui.kind === 'video' ? 'video' : 'image', source: go.getAttribute('data-pp-go'),
        description: el.querySelector('[data-pp-desc]').value.trim(), handled: false, respond({ ok, error, message }) {
          status.textContent = ok ? (message || 'It\'s open beside this chat.') : (error || 'That couldn\'t be opened.');
          status.className = `mt-2 text-xs font-semibold ${ok ? 'text-indigo-700' : 'text-red-600'}`;
        } };
      document.dispatchEvent(new CustomEvent('post:pictureAsk', { detail }));
      if (!detail.handled) detail.respond({ ok: false, error: 'Open the post to use this.' });
    });
    return el;
  }
  register('post_picture', renderPostPictureCard);

  // { type: 'video_scene_edit', projectId, scene, sceneId, summary, patch, now } (src/utils/chat-video-scene.ts)
  // One scene of a storyboard. It only changes the plan: making the video stays the button on the video,
  // which states its cost. chat-session.js → video-projects.ts `edit_scene`, as "Change" on the scene.
  const VIDEO_SCENE_SOURCES = { stock_video: 'Stock footage', stock_photo: 'Stock photo', brand_card: 'Branded card', ai_image: 'AI picture', ai_video: 'AI clip', ai_presenter: 'AI presenter' };
  // The words' place, timing, look and entrance (src/lib/scene-text.ts labels).
  const VIDEO_TEXT_LABELS = {
    textPos: ['Where the words sit', { top: 'Top', middle: 'Middle', bottom: 'Bottom' }],
    textWhen: ['When they show', { scene: 'The whole scene', first: 'The first 3 seconds', last: 'The last 3 seconds', words: 'While its words are said' }],
    textStyle: ['How they look', { dark: 'Dark box', plain: 'Plain (light backing)', brand: 'Brand-colour box' }],
    textAnim: ['How they appear', { none: 'Cut', fade: 'Fade', rise: 'Rise', pop: 'Pop' }],
  };
  // Walkthrough layouts (src/lib/scene-cover.ts labels).
  const VIDEO_COVER_LAYOUTS = { bubble: 'Screen + bubble', cover: 'Screen only', window: 'Presenter + window' };
  const VIDEO_CORNERS = { br: 'bottom right', bl: 'bottom left', tr: 'top right', tl: 'top left' };
  function videoCoverText(c) {
    if (!c) return 'Presenter, full frame';
    const what = c.source === 'own_video' ? `your video ${c.assetId}${c.inS ? ` from ${Math.floor(c.inS / 60)}:${String(Math.floor(c.inS % 60)).padStart(2, '0')}` : ''}`
      : c.source === 'product_photo' ? 'your picture' : `${c.source === 'stock_photo' ? 'a stock photo' : 'stock footage'}${c.keywords ? ` of “${c.keywords}”` : ''}`;
    const corner = c.layout === 'cover' ? '' : `, ${VIDEO_CORNERS[c.corner || (c.layout === 'window' ? 'bl' : 'br')]}`;
    return `${VIDEO_COVER_LAYOUTS[c.layout] || c.layout}: ${what}${corner}${c.size === 'small' ? ', small bubble' : ''}`;
  }
  function renderVideoSceneEditCard(ui, esc) {
    const patch = ui.patch && typeof ui.patch === 'object' ? ui.patch : null;
    if (!patch || !Number.isInteger(Number(ui.projectId)) || !ui.sceneId || !Object.keys(patch).length) return null;
    const now = ui.now || {};
    const box = (t, cls) => `<p class="text-sm bg-white border rounded-lg px-3 py-2 mt-1 whitespace-pre-line ${cls}">${esc(t)}</p>`;
    const change = (label, before, after) => `<p class="text-xs font-bold text-gray-700 mt-3">${esc(label)}</p>
      ${before ? box(before, 'text-gray-500 border-gray-200 line-through decoration-gray-300') : ''}${box(after || '(none)', 'text-gray-900 border-indigo-200')}`;
    const words = patch.prompt != null ? patch.prompt : patch.keywords;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Change scene ${esc(Number(ui.scene))}</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      ${patch.voiceover != null ? change('Voiceover', now.voiceover, patch.voiceover) : ''}
      ${patch.onScreenText != null ? change('On-screen text', now.onScreenText, patch.onScreenText) : ''}
      ${patch.source != null ? change('Picture from', '', VIDEO_SCENE_SOURCES[patch.source] || patch.source) : ''}
      ${words != null ? change('What to show', '', words) : ''}
      ${Object.entries(VIDEO_TEXT_LABELS).filter(([k]) => patch[k] && VIDEO_TEXT_LABELS[k][1][patch[k]]).map(([k, [label, names]]) => change(label, '', names[patch[k]])).join('')}
      ${'nameCaption' in patch ? change('Name caption', '', patch.nameCaption ? `${patch.nameCaption.name}${patch.nameCaption.role ? ` · ${patch.nameCaption.role}` : ''}` : '(none)') : ''}
      ${typeof patch.cutPhrase === 'string' && patch.cutPhrase ? change('Cut from your clip', patch.cutPhrase, '(cut)') : ''}
      ${'cover' in patch ? change('Layout', '', videoCoverText(patch.cover)) : ''}
      <p class="text-xs text-gray-600 mt-2">This only changes the plan. Nothing is made until you press “Make the video”, which says what it uses.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-vse-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Change the scene</button>
        <button type="button" data-vse-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-vse-status></p>`;
    const status = el.querySelector('[data-vse-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-vse-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-vse-go]')) return;
      setBusy(true);
      say('Changing it…');
      el.dispatchEvent(new CustomEvent('video:sceneEdit', {
        bubbles: true,
        detail: { projectId: Number(ui.projectId), sceneId: ui.sceneId, patch, respond({ ok, error }) {
          if (!ok) { setBusy(false); say(error || 'That couldn\'t be changed.', 'error'); return; }
          say('Done. The scene is changed in your storyboard.');
        } },
      }));
    });
    return el;
  }
  register('video_scene_edit', renderVideoSceneEditCard);

  // { type: 'visual_brief_edit', briefId, message?, mood?, mustInclude?, mustAvoid?, summary }
  // A change to what a brief asks for (src/utils/chat-brief-edit.ts). It only saves: making options, the
  // part that can cost, stays the button on the brief. chat-session.js → brand-briefs.ts `edit`.
  function renderVisualBriefEditCard(ui, esc) {
    const briefId = Number(ui.briefId);
    const rows = [['message', 'What it should show'], ['mood', 'The look'], ['mustInclude', 'Must include'], ['mustAvoid', 'Must avoid']]
      .filter(([k]) => typeof ui[k] === 'string' && ui[k].trim());
    // A flyer's words: the server merged the change into its saved words, so this is the whole set.
    const fw = ui.flyerContent && typeof ui.flyerContent === 'object' && typeof ui.flyerContent.headline === 'string' ? ui.flyerContent : null;
    const fwRows = fw ? [['Headline', fw.headline], ['Subheading', fw.subheading], ...(Array.isArray(fw.points) ? fw.points.map((p, i) => [i ? '' : 'Points', p]) : []), ['Introduction', fw.intro], ...flyerSections(fw).flatMap((s) => [['Section', s.heading || 'No heading'], ...s.questions.map((q) => ['', q])]), ['Closing words', fw.closing], ['Call to action', fw.callToAction], ['Date or times', fw.dateLine]].filter(([, v]) => typeof v === 'string' && v.trim()) : [];
    if (!Number.isInteger(briefId) || briefId <= 0 || (!rows.length && !fw)) return null;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">Change this brief</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      ${rows.map(([k, label]) => `<p class="text-xs font-bold text-gray-700 mt-3">${esc(label)}</p>
        <p class="text-sm text-gray-900 bg-white border border-indigo-200 rounded-lg px-3 py-2 mt-1 whitespace-pre-line">${esc(ui[k].trim())}</p>`).join('')}
      ${fw ? `<p class="text-xs font-bold text-gray-700 mt-3">The words on the flyer</p><div class="text-sm text-gray-900 bg-white border border-indigo-200 rounded-lg px-3 py-2 mt-1">${fwRows.map(([l, v]) => `<p>${l ? `<span class="text-xs font-bold text-gray-600">${esc(l)}:</span> ` : ''}${esc(v)}</p>`).join('')}</div>` : ''}
      <p class="text-xs text-gray-600 mt-2">This only saves the brief. Nothing is made until you ask for more options on it.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-vbe-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Save the change</button>
        <button type="button" data-vbe-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-vbe-status></p>`;
    const status = el.querySelector('[data-vbe-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-vbe-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-vbe-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('brief:edit', {
        bubbles: true,
        detail: { briefId, fields: { ...Object.fromEntries(rows.map(([k]) => [k, ui[k].trim()])), ...(fw ? { flyerContent: fw } : {}) }, respond({ ok, error }) {
          if (!ok) { setBusy(false); say(error || 'That couldn\'t be saved.', 'error'); return; }
          say('Saved. Ask for more options on the brief when you\'re ready; it says there what that costs.');
        } },
      }));
    });
    return el;
  }
  register('visual_brief_edit', renderVisualBriefEditCard);

  // The Email Studio's cards (src/utils/chat-email-parts.ts). Each one asks the open Studio to act
  // (newsletter.js), which says what happened; with the email not open, nothing can happen.
  function emailStudioCard(ui, esc, opts) {
    const issueId = Number(ui.issueId);
    if (!Number.isInteger(issueId) || issueId <= 0) return null;
    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 w-full max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase">${esc(opts.head)}</p>
      ${ui.summary ? `<p class="text-sm font-bold text-gray-900 mt-2">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      ${opts.body || ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-es-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">${esc(opts.go)}</button>
        <button type="button" data-es-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>
      <p class="hidden mt-2 text-xs font-semibold text-indigo-700" data-es-status></p>`;
    const status = el.querySelector('[data-es-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-es-cancel]')) { setBusy(true); say('Nothing changed.'); return; }
      if (!e.target.closest('[data-es-go]')) return;
      setBusy(true);
      const detail = { ...opts.detail, issueId, handled: false, respond({ ok, error, message }) {
        if (!ok) { setBusy(false); say(error || 'That couldn\'t be done.', 'error'); return; }
        say(message || 'Done.');
      } };
      document.dispatchEvent(new CustomEvent(opts.event, { detail }));
      if (!detail.handled) detail.respond({ ok: false, error: 'Open this email in the Email Studio to use this.' });
    });
    return el;
  }
  register('email_edit', (ui, esc) => {
    const find = typeof ui.find === 'string' ? ui.find.trim() : '';
    const replace = typeof ui.replace === 'string' ? ui.replace.trim() : '';
    if (!find || !replace) return null;
    const box = (t, cls) => `<p class="text-sm bg-white border rounded-lg px-3 py-2 mt-1 whitespace-pre-line ${cls}" style="max-height:200px;overflow:auto">${esc(t)}</p>`;
    return emailStudioCard(ui, esc, {
      head: ui.part === 'subject' ? 'Change to the subject line' : ui.part === 'preheader' ? 'Change to the preview line' : 'Change to this email',
      go: 'Use this', event: 'email:partEdit', detail: { part: ui.part, find, replace },
      body: `<p class="text-xs font-bold text-gray-500 mt-3">Now</p>${box(find, 'text-gray-500 border-gray-200 line-through decoration-gray-300')}
        <p class="text-xs font-bold text-gray-700 mt-3">Instead</p>${box(replace, 'text-gray-900 border-indigo-200')}`,
    });
  });
  register('email_block_add', (ui, esc) => {
    const text = typeof ui.text === 'string' ? ui.text.trim() : '';
    if (!text) return null;
    const noun = ui.kind === 'button' ? 'button' : ui.kind === 'heading' ? 'heading' : 'paragraph';
    return emailStudioCard(ui, esc, {
      head: `Add a ${noun}`, go: `Add the ${noun}`, event: 'email:blockAdd', detail: { kind: ui.kind, text },
      body: `<p class="text-sm text-gray-900 bg-white border border-indigo-200 rounded-lg px-3 py-2 mt-3 whitespace-pre-line">${esc(text)}</p>
        ${ui.kind === 'button' ? '<p class="text-xs text-gray-600 mt-2">It goes in with no link: add where it should go, in the panel beside the email.</p>' : ''}`,
    });
  });
  register('email_picture', (ui, esc) => emailStudioCard(ui, esc, {
    head: 'Choose a picture', go: 'Choose a picture', event: 'email:pictureAsk', detail: {},
    body: '<p class="text-sm text-gray-700 mt-2">Opens your library, where you can pick one or upload your own.</p>',
  }));
  register('email_refine', (ui, esc) => {
    const instruction = typeof ui.instruction === 'string' ? ui.instruction.trim() : '';
    if (!instruction) return null;
    return emailStudioCard(ui, esc, {
      head: 'Rewrite this email', go: 'Write the new version', event: 'email:refineAsk', detail: { instruction },
      body: `<p class="text-sm text-gray-700 mt-2">${esc(instruction)}</p><p class="text-xs text-gray-600 mt-2">Uses ${window.taskCost('email_issue')}. You read the new version before anything changes.</p>`,
    });
  });

  // ── Built-in: Post Action Proposal Card (Social Media chat) ────────────────
  // { type: 'post_action_proposal', action: 'approve'|'reject'|'retry'|'reschedule'|'remove'|'shorter'|'longer'|'video_version'
  //   |'voiceover'|'captions'|'time_text'|'carousel', postId, postIds, platforms, status, publishDate, timezone, text, reason, when, blocked,
  //   script?, voice?, voiceName?, captions?, captionStyle?, timeText? }
  //
  // The chat's hands on a post that already exists — the twin of the Posts tab's Approve, Reject,
  // "Try again" and Reschedule. Every fact on it was read from the database by the orchestrator
  // (src/utils/chat-post-action.ts), not written by the model. The click dispatches `post:action`;
  // chat-session.js calls the same endpoints the tab does, so the tab's gates (a disconnected
  // account, an open compliance warning, a time in the past) stop it here too — and when one does,
  // the card says so and offers the post itself, where that is settled.
  const POST_ACTION_COPY = {
    approve: { head: 'Approve this post', button: 'Approve', busy: 'Approving…' },
    // "Reject and redraft": the same words as the editor (reject-post always queues a replacement;
    // the checkbox below only decides whether the reason is also kept as a rule).
    reject: { head: 'Reject and redraft', button: 'Reject and redraft', busy: 'Rejecting…' },
    retry: { head: 'Try this post again', button: 'Try again now', busy: 'Putting it back in the queue…' },
    reschedule: { head: 'Move this post', button: 'Move it', busy: 'Moving…' },
    // "Remove": the editor's and the Review tab's word — no rule, no replacement.
    remove: { head: 'Remove this post', button: 'Remove', busy: 'Removing…' },
    // The post editor's "Make it shorter" / "Make it longer", every platform of the post.
    shorter: { head: 'Make this post shorter', button: 'Make it shorter', busy: 'Rewriting…' },
    longer: { head: 'Make this post longer', button: 'Make it longer', busy: 'Rewriting…' },
    // The Review Queue's "Make a video version" (Video Producer, Phase 7) — a free storyboard.
    video_version: { head: 'Make a video version', button: 'Plan the video', busy: 'Starting the storyboard…' },
    // The post editor's "Add a voiceover", its captions settings and "Time the text to the voice".
    voiceover: { head: 'Add a voiceover', button: 'Make the voiceover', busy: 'Recording the voiceover…' },
    captions: { head: 'Change the captions', button: 'Save the captions', busy: 'Saving…' },
    time_text: { head: 'Time the text to the voice', button: 'Time the text', busy: 'Listening for the words…' },
    // The post editor's "Bring back" on a removed or rejected post (restore-post.ts).
    restore: { head: 'Bring this post back', button: 'Bring it back', busy: 'Bringing it back…' },
    // The post editor's "Make it a carousel" on a Top list post (make-carousel.ts, Top lists Phase 2).
    carousel: { head: 'Make it a carousel', button: 'Make the slides', busy: 'Making the slides…' },
  };

  function renderPostActionProposalCard(ui, esc) {
    const copy = POST_ACTION_COPY[ui.action];
    const postId = Number(ui.postId);
    if (!copy || !Number.isInteger(postId)) return null;
    const ids = (Array.isArray(ui.postIds) ? ui.postIds : []).map(Number).filter(Number.isInteger);
    const labels = (Array.isArray(ui.platforms) ? ui.platforms : []).map(socialPlatformLabel).filter(Boolean);
    let when = '';
    if (ui.publishDate) {
      const opts = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
      try { when = new Date(ui.publishDate).toLocaleString('en-GB', ui.timezone ? { ...opts, timeZone: ui.timezone } : opts); }
      catch { when = new Date(ui.publishDate).toLocaleString('en-GB', opts); }
    }
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    // Remove of some platforms only (prod #132): `only` / `keeps` come from chat-post-action.ts.
    const scoped = ui.action === 'remove' && Array.isArray(ui.only) && ui.only.length > 0;
    const canOpen = typeof window.openPostReview === 'function';
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(scoped ? `Stop posting to ${labels.join(', ')}` : copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-xs text-gray-500 mt-2">#${postId}${labels.length ? ` · ${esc(labels.join(', '))}` : ''}${when ? ` · ${esc(when)}` : ''}</p>
      ${ui.text ? `<p class="text-sm text-gray-900 mt-1 break-words">“${esc(ui.text)}”</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${!blocked && ui.action === 'reschedule' ? `<p class="text-sm text-gray-700 mt-3"><span class="font-bold">New time:</span> ${esc(ui.when || '')}</p>
        <p class="text-xs text-gray-500 mt-1">The exact time is worked out when you press ${esc(copy.button)}, and said back to you here.</p>` : ''}
      ${!blocked && ui.action === 'reject' ? `
        <label class="block text-xs font-bold text-gray-700 mt-3" for="pap-reason-${postId}">What’s wrong with it</label>
        <textarea id="pap-reason-${postId}" data-pap-reason rows="2" maxlength="500" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-2 focus:ring-emerald-700 focus:border-emerald-700">${esc(ui.reason || '')}</textarea>
        <label class="flex items-start gap-2 text-xs text-gray-700 mt-2">
          <input type="checkbox" data-pap-rule checked class="mt-0.5">
          <span>Also keep this as a rule for future posts. A replacement is written either way.</span>
        </label>` : ''}
      ${!blocked && ui.action === 'approve' ? '<p class="text-xs text-gray-600 mt-3">It’s booked into a free slot in your posting schedule.</p>' : ''}
      ${!blocked && ui.action === 'remove' ? (() => {
        // Prod #132: say exactly which platforms go and which stay, so the card never relies on the reply's prose.
        const keeps = (Array.isArray(ui.keeps) ? ui.keeps : []).map(socialPlatformLabel).filter(Boolean);
        const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0] || '');
        const keepWords = keeps.length
          ? ` ${esc(list(keeps))} ${ui.keepsBooked ? (keeps.length > 1 ? 'keep going out as booked' : 'keeps going out as booked') : (keeps.length > 1 ? 'stay as they are' : 'stays as it is')}.`
          : '';
        const scope = scoped && keeps.length
          ? `Only the ${esc(list(labels))} version${labels.length > 1 ? 's are' : ' is'} removed.${keepWords} `
          : labels.length > 1 ? `<span class="font-bold">This removes the whole post — all ${labels.length} platforms: ${esc(list(labels))}.</span> ` : '';
        return `<p class="text-xs text-gray-600 mt-3">${scope}It moves to Archived, where you can bring it back. Nothing is learned from it and no replacement is written.</p>`;
      })() : ''}
      ${!blocked && ui.action === 'restore' ? '<p class="text-xs text-gray-600 mt-3">It goes back to Review for you to check and approve again. Nothing is posted until you approve it.</p>' : ''}
      ${!blocked && ui.action === 'voiceover' ? `
        <p class="text-xs font-bold text-gray-700 mt-3">What it says</p>
        <p class="text-sm text-gray-900 mt-0.5 break-words">“${esc(ui.script || '')}”</p>
        <div class="flex items-center gap-2 mt-2 text-sm text-gray-700"><span class="font-bold">Voice:</span><span class="flex-1 min-w-0 truncate">${esc(ui.voiceName || ui.voice || '')}</span>
          ${window.VoicePicker && ui.voice ? '<button type="button" data-pap-listen class="text-xs font-bold text-gray-600 hover:text-gray-900 cursor-pointer" aria-pressed="false">&#9654; Listen</button>' : ''}</div>
        <p class="text-sm text-gray-700 mt-1"><span class="font-bold">Captions:</span> ${ui.captions === false ? 'off' : esc(`on — ${window.CaptionStyle ? window.CaptionStyle.describe(ui.captionStyle).toLowerCase() : 'following the voice'}`)}</p>
        ${ui.timeText ? '<p class="text-sm text-gray-700 mt-1"><span class="font-bold">Text:</span> each text box is timed to when its words are said</p>' : ''}
        <p class="text-xs text-gray-600 mt-2">Uses ${window.taskCost('ai_voiceover')}${ids.length > 1 ? `, for all ${ids.length} platforms` : ''}. Any music on the post is turned down under the voice. Open the post to change any of it.</p>` : ''}
      ${!blocked && ui.action === 'captions' ? `<p class="text-sm text-gray-700 mt-3"><span class="font-bold">Captions:</span> ${ui.captions === false ? 'off' : esc(`on${ui.captionStyle && window.CaptionStyle ? ` — ${window.CaptionStyle.describe(ui.captionStyle).toLowerCase()}` : ''}`)}</p>
        ${ui.timeText ? '<p class="text-sm text-gray-700 mt-1"><span class="font-bold">Text:</span> each text box is timed to when its words are said</p>' : ''}
        <p class="text-xs text-gray-600 mt-2">Free. Captions are added when the video is made.</p>` : ''}
      ${!blocked && ui.action === 'time_text' ? '<p class="text-xs text-gray-600 mt-3">Each text box on the post shows while its words are being said. A box whose words are never said keeps its timing. Free.</p>' : ''}
      ${!blocked && ui.action === 'carousel' && ui.photos === true ? `<p class="text-xs text-gray-600 mt-3">Pick one of your own photos from My Content for each numbered point, in order — each point's words go over its photo; the cover${ui.closingSlide === false ? '' : ' and the closing slide'} stay branded. Pressing this opens your photos in the post editor; nothing is made or charged until you press “Make the carousel” there (${window.taskCost('carousel')}).</p>` : ''}
      ${!blocked && ui.action === 'carousel' && ui.photos !== true ? `<p class="text-xs text-gray-600 mt-3">Your opening line as the cover, one branded slide per numbered item (its point plus a line on why it matters) and ${ui.closingSlide === false ? 'no closing slide: it ends on your last numbered point' : 'a closing slide with your call to action'} — written from what the post already says, nothing added. Its caption stays as it is${labels.length ? ` and it becomes a ${esc(labels.join(' and '))} carousel` : ''}; any picture on it is replaced by the slides. Uses ${window.taskCost('carousel')}.</p>` : ''}
      ${!blocked && ui.action === 'video_version' ? '<p class="text-xs text-gray-600 mt-3">Your Video Producer plans a short video saying what this post says — free. You check the storyboard on its Videos tab before anything is made; the cost of making it is shown there first. This post stays as it is.</p>' : ''}
      ${!blocked && (ui.action === 'shorter' || ui.action === 'longer') ? `<p class="text-xs text-gray-600 mt-3">${ui.action === 'shorter' ? 'About half the length — same message, nothing new added.' : 'About half as long again — it develops what the post already says, with no invented facts.'} Each platform’s caption is rewritten and saved. It stays where it is in your queue.</p>` : ''}
      ${!blocked && ui.action === 'retry' && ui.when ? `<p class="text-sm text-gray-700 mt-3"><span class="font-bold">Try again at:</span> ${esc(ui.when)}</p>
        <p class="text-xs text-gray-500 mt-1">The exact time is worked out when you press the button, and said back to you here. If the same problem is still there, it will fail again.</p>` : ''}
      ${!blocked && ui.action === 'retry' && !ui.when ? '<p class="text-xs text-gray-600 mt-3">It goes back in the queue and publishes on the next run. If the same problem is still there, it will fail again — open the post to see why it stopped.</p>' : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-pap-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(ui.action === 'retry' && ui.when ? 'Try again then' : copy.button)}</button>
        <button type="button" data-pap-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
        ${canOpen ? `<button type="button" data-pap-open class="btn-swan-link px-1 py-2 text-sm font-bold">Open the post</button>` : ''}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-pap-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-pap-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-pap-go], [data-pap-cancel], [data-pap-reason], [data-pap-rule]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-pap-open]')) { window.openPostReview?.(postId); return; }
      const listen = e.target.closest('[data-pap-listen]');
      if (listen) { window.VoicePicker?.load().then(() => window.VoicePicker.play(ui.voice, listen)).catch(() => {}); return; }
      if (e.target.closest('[data-pap-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-pap-go]')) return;
      const reason = el.querySelector('[data-pap-reason]')?.value.trim() || '';
      if (ui.action === 'reject' && !reason) { say('Say what’s wrong with it first — it steers the replacement.', 'error'); return; }
      setBusy(true);
      say(copy.busy);
      el.dispatchEvent(new CustomEvent('post:action', {
        bubbles: true,
        detail: {
          action: ui.action, postId, postIds: ids.length ? ids : [postId], when: ui.when || null,
          reason, applyAsRule: !!el.querySelector('[data-pap-rule]')?.checked,
          script: ui.script || null, voice: ui.voice || null, captions: typeof ui.captions === 'boolean' ? ui.captions : null,
          captionStyle: ui.captionStyle || null, timeText: !!ui.timeText,
          closingSlide: ui.closingSlide === false ? false : undefined,
          photos: ui.action === 'carousel' && ui.photos === true,
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('post_action_proposal', renderPostActionProposalCard);

  // { type: 'carousel_slides', postId, slides: [{ assetId?, was?, kind, before?, headline?, subline? }],
  //   removed: [{ was, kind, headline }], summary, blocked } — a carousel's whole new slide list
  // (src/utils/carousel-slides.ts, FR#89/#91). The server built it against the post's slides; "Use these
  // slides" sends it to edit-carousel-slides.ts, the same action as the editor's "+ Text slide". The open
  // editor saves first and reloads after (post:actionStarting / post:actionFinished, workspace.html).
  function renderCarouselSlidesCard(ui, esc) {
    const postId = Number(ui.postId);
    if (!Number.isInteger(postId)) return null;
    const slides = Array.isArray(ui.slides) ? ui.slides : [];
    const removed = Array.isArray(ui.removed) ? ui.removed : [];
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const kindWord = (k) => (k === 'video' ? 'Video' : k === 'image' ? 'Photo' : 'Text slide');
    const words = (h, s) => `<span class="font-semibold text-gray-900">${esc(h || '')}</span>${s ? `<span class="block text-xs text-gray-600">${esc(s)}</span>` : ''}`;
    const rows = slides.map((r, i) => {
      const isNew = r.assetId == null;
      // A picture from My Content going in as a slide (issue #133): named, with its # number.
      const lib = !isNew && r.fromLibrary ? r.fromLibrary : null;
      const changed = !isNew && !lib && typeof r.headline === 'string';
      const moved = !isNew && !lib && Number(r.was) !== i + 1;
      const tag = lib ? '<span class="text-[10px] font-bold uppercase text-emerald-700">From My Content</span>'
        : isNew ? '<span class="text-[10px] font-bold uppercase text-emerald-700">New</span>'
        : changed ? '<span class="text-[10px] font-bold uppercase text-emerald-700">New words</span>'
        : moved ? `<span class="text-[10px] font-bold uppercase text-gray-500">Was ${esc(String(r.was))}</span>` : '';
      const body = lib
        ? `<span class="text-gray-900">${esc(kindWord(r.kind))} #${esc(String(r.assetId))}</span>${lib.name ? `<span class="block text-xs text-gray-600">${esc(lib.name)}</span>` : ''}`
        : isNew || changed
        ? `${changed && r.before ? `<span class="block text-xs text-gray-400 line-through">${esc(r.before.headline || '')}${r.before.subline ? ` — ${esc(r.before.subline)}` : ''}</span>` : ''}${words(r.headline, r.subline)}`
        : r.kind === 'card' && r.before ? words(r.before.headline, r.before.subline) : `<span class="text-gray-600">${esc(kindWord(r.kind))}</span>`;
      return `<li class="flex gap-2 py-1.5 border-t border-gray-100 first:border-t-0">
        <span class="shrink-0 w-5 text-xs font-bold text-gray-500">${i + 1}.</span>
        <span class="flex-1 min-w-0 text-sm break-words">${body}</span>${tag ? `<span class="shrink-0">${tag}</span>` : ''}</li>`;
    }).join('');
    const gone = removed.map((r) => `<li class="text-xs text-gray-500"><span class="line-through">${esc(String(r.was))}. ${esc(r.headline || kindWord(r.kind))}</span> — taken off</li>`).join('');
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Change the slides · ${blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-xs text-gray-500 mt-1">#${postId}${ui.summary ? ` · ${esc(ui.summary)}` : ''}</p>
      ${blocked ? `<p class="text-sm text-amber-800 mt-3">${esc(blocked)}</p>` : `
      <ol class="mt-2">${rows}</ol>
      ${gone ? `<ul class="mt-2 space-y-0.5">${gone}</ul>` : ''}
      <p class="text-xs text-gray-600 mt-2">Free. Every platform this carousel goes to gets the same slides; the caption stays as it is.</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-cs-go class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Use these slides</button>
        <button type="button" data-cs-cancel class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>
      </div>`}
      <p class="hidden mt-2 text-xs font-semibold" data-cs-status role="status" aria-live="polite"></p>`;
    if (blocked) return el;
    const status = el.querySelector('[data-cs-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-cs-go], [data-cs-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-cs-cancel]')) { setBusy(true); say('Left as they are.'); return; }
      if (!e.target.closest('[data-cs-go]')) return;
      setBusy(true);
      say('Changing the slides…');
      const editor = { postIds: [postId], open: false, ready: null };
      let ok = false;
      let message = '';
      try {
        document.dispatchEvent(new CustomEvent('post:actionStarting', { detail: editor }));
        if (editor.ready) await editor.ready;
        const body = {
          postId,
          // The slides this card was made from: the server refuses if they have changed since, so the card
          // can't be applied twice or over slides added in the editor (review of #1095).
          ...(Array.isArray(ui.basedOn) ? { basedOn: ui.basedOn } : {}),
          slides: slides.map((r) => (r.assetId != null
            ? { assetId: r.assetId, ...(!r.fromLibrary && typeof r.headline === 'string' ? { headline: r.headline, subline: r.subline || '' } : {}) }
            : { headline: r.headline || '', subline: r.subline || '' })),
        };
        const res = await fetch('/.netlify/functions/edit-carousel-slides', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || `That didn’t work (HTTP ${res.status}).`);
        ok = true;
        message = `Done — the carousel now has ${d.slides ? d.slides.length : slides.length} slides.`;
        say(message);
      } catch (err) {
        setBusy(false);
        say((err && err.message) || 'The slides couldn’t be changed.', 'error');
      }
      document.dispatchEvent(new CustomEvent('post:actionFinished', { detail: { postIds: editor.postIds, action: 'carousel_slides', ok, message } }));
    });
    return el;
  }
  register('carousel_slides', renderCarouselSlidesCard);

  // "Redraft upcoming posts" (src/utils/redraft-upcoming.ts) — the Social Media chat's card. Its button
  // asks the server what would be redrafted; the panel that opens (src/components/redraft-upcoming.js)
  // states the count, dates and tasks, and only its "Redraft" click spends.
  register('redraft_upcoming_proposal', (ui, esc) => {
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-200 rounded-xl shadow-sm p-4 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Upcoming drafts</p>
      ${ui.summary ? `<p class="text-sm text-gray-800 mt-1">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <button type="button" data-redraft-preview class="btn-primary mt-3 px-4 py-2 text-sm font-bold rounded-lg transition">See which posts would be redrafted</button>
      <p class="text-[11px] text-gray-500 mt-2">Nothing changes until you press Redraft.</p>`;
    el.querySelector('[data-redraft-preview]').addEventListener('click', () => window.offerRedraftUpcoming?.(ui.assistantId, { now: true }));
    return el;
  });

  // One content pillar (src/utils/chat-pillar-card.ts) — the Social Media chat's card. The orchestrator
  // rebuilt it from the rows; the click applies it through netlify/functions/content-pillars.ts, the same
  // path as the profile's pillar list (src/components/pillar-list.js), which then reloads if it is open.
  register('pillar_proposal', (ui, esc) => {
    const action = String(ui.action || '');
    if (!['add', 'update', 'archive', 'restore'].includes(action)) return null;
    const before = ui.before || null;
    const change = ui.change || {};
    const onOff = (v) => (v ? 'switched on' : 'switched off');
    // "pillar" on a Social assistant, "topic" on a Blog or Email one (src/utils/pillar-profiles.ts).
    const isTopic = ui.noun === 'topic';
    const thing = isTopic ? 'topic' : 'content pillar';
    const eyebrow = { add: `New ${thing}`, update: `Change a ${thing}`, archive: `Archive a ${thing}`, restore: `Bring back a ${thing}` }[action];
    const goLabel = { add: `Add this ${isTopic ? 'topic' : 'pillar'}`, update: 'Save this change', archive: 'Archive it', restore: 'Bring it back' }[action];
    const row = (label, value) => `<div class="break-words"><dt class="inline text-gray-500">${label}</dt> <dd class="inline">${value}</dd></div>`;
    let body = '';
    if (action === 'add') {
      body = row('Name:', `<span class="font-semibold text-gray-900">${esc(change.name || '')}</span>`)
        + (change.description ? row('What goes under it:', esc(change.description)) : '')
        + (change.isActive === false ? row('Starts:', 'switched off') : '');
    } else if (before) {
      body = row('Now:', `<span class="font-semibold">${esc(before.name)}</span>${before.description ? ` — ${esc(before.description)}` : ''} (${action === 'restore' ? 'archived' : onOff(before.isActive)})`);
      if (action === 'update') {
        if (change.name !== undefined) body += row('New name:', `<span class="font-semibold text-gray-900">${esc(change.name)}</span>`);
        if (change.description !== undefined) body += row('What goes under it:', change.description ? esc(change.description) : '<em>no description</em>');
        if (change.isActive !== undefined) body += row('After:', onOff(change.isActive));
      }
    }
    const maxOn = Number(ui.maxActive) || (isTopic ? 8 : 5);
    const note = action === 'archive' ? (isTopic ? 'New drafts stop using it. Anything already written under it keeps it, and you can bring it back.' : 'New posts stop using it. Posts already written under it keep it, and you can bring it back.')
      : action === 'restore' ? (ui.landsOff ? `${maxOn} ${isTopic ? 'topics' : 'pillars'} are already on, so it comes back switched off.` : `It comes back with its description and ${isTopic ? 'history' : 'post history'}.`)
      : isTopic ? 'Only this topic changes. It’s also on “Topics & themes” under “When and how I work” in my settings.'
      : 'Only this pillar changes. It’s also on “What I post about” in my settings.';
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-200 rounded-xl shadow-sm p-4 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${eyebrow}</p>
      ${ui.summary ? `<p class="text-sm text-gray-800 mt-1">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <dl class="mt-2 text-xs text-gray-700 space-y-1">${body}</dl>
      <button type="button" data-pillar-go class="btn-primary mt-3 px-4 py-2 text-sm font-bold rounded-lg transition">${goLabel}</button>
      <p data-pillar-status class="text-[11px] text-gray-500 mt-2">${note}</p>`;
    const go = el.querySelector('[data-pillar-go]');
    const status = el.querySelector('[data-pillar-status]');
    go.addEventListener('click', async () => {
      go.disabled = true; go.textContent = 'Saving…';
      const body = { action, assistantId: ui.assistantId };
      if (ui.pillarId) body.pillarId = ui.pillarId;
      if (action === 'add' || action === 'update') Object.assign(body, change);
      try {
        const res = await fetch('/.netlify/functions/content-pillars', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `That didn’t save (HTTP ${res.status}).`);
        go.remove();
        status.className = 'text-xs font-semibold text-emerald-800 mt-2';
        status.textContent = { add: 'Added.', update: 'Saved.', archive: 'Archived.', restore: data.switchedOff ? 'Brought back, switched off.' : 'Brought back.' }[action];
        window.PillarList?.reload();
        // What the posts are about changed: offer to redraft the upcoming drafts (redraft-upcoming.js) —
        // a Social assistant's scheduled posts only; a Blog or Email topic reaches the next draft.
        if (!isTopic && (action !== 'restore' || !data.switchedOff)) window.offerRedraftUpcoming?.(Number(ui.assistantId));
      } catch (err) {
        go.disabled = false; go.textContent = goLabel;
        status.className = 'text-xs text-red-700 mt-2';
        status.textContent = err.message;
      }
    });
    return el;
  });

  // ── Built-in: Share for review (Social Media Assistant chat) ──────────────
  // { type: 'share_for_review_proposal', summary, postId, postLabel }. The orchestrator checked the
  // post is this assistant's. Nothing is made or sent until the click (src/components/review-links.js).
  register('share_for_review_proposal', (ui, esc) => {
    const postId = Number(ui.postId);
    if (!Number.isInteger(postId)) return null;
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-200 rounded-xl shadow-sm p-4 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Share for review</p>
      ${ui.postLabel ? `<p class="text-sm font-semibold text-gray-900 mt-1">${esc(String(ui.postLabel).slice(0, 200))}</p>` : ''}
      ${ui.summary ? `<p class="text-sm text-gray-800 mt-1">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <div data-rl-card-form class="mt-3 space-y-2 text-xs">
        <label class="block font-semibold text-gray-700">Who's it for? <span class="font-normal text-gray-500">(optional, only you see this)</span>
          <input type="text" data-rl-label maxlength="80" value="${esc(String(ui.label || '').slice(0, 80))}" class="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 font-normal">
        </label>
        <label class="block font-semibold text-gray-700">Email it to <span class="font-normal text-gray-500">(optional)</span>
          <input type="email" data-rl-email maxlength="200" class="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 font-normal">
        </label>
        <button type="button" data-rl-card-create class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition">Create link</button>
        <p class="text-[11px] text-gray-500">Anyone with the link can see this post and respond. Nothing is posted until you approve it.</p>
      </div>
      <div data-rl-card-result class="hidden mt-3 text-xs"></div>`;
    el.querySelector('[data-rl-card-create]').addEventListener('click', () => window.ReviewLinks?.shareCard(postId, el));
    return el;
  });

  // { type: 'video_share_review_proposal', projectId, title?, summary? } — the Video Producer's twin of the
  // card above: a private link for a finished video, where a guest comments on moments and approves it or
  // asks for changes (video-review-links.ts). Free; nothing is made or sent until the click.
  register('video_share_review_proposal', (ui, esc) => {
    const projectId = Number(ui.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) return null;
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-200 rounded-xl shadow-sm p-4 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Share a video for review</p>
      ${ui.title ? `<p class="text-sm font-semibold text-gray-900 mt-1">${esc(String(ui.title).slice(0, 200))}</p>` : ''}
      ${ui.summary ? `<p class="text-sm text-gray-800 mt-1">${esc(String(ui.summary).slice(0, 300))}</p>` : ''}
      <div data-rl-card-form class="mt-3 space-y-2 text-xs">
        <label class="block font-semibold text-gray-700">Who's it for? <span class="font-normal text-gray-500">(optional, only you see this)</span>
          <input type="text" data-rl-label maxlength="80" value="${esc(String(ui.label || '').slice(0, 80))}" class="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 font-normal">
        </label>
        <label class="block font-semibold text-gray-700">Email it to <span class="font-normal text-gray-500">(optional)</span>
          <input type="email" data-rl-email maxlength="200" class="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 font-normal">
        </label>
        <button type="button" data-rl-card-create class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition">Create link</button>
        <p class="text-[11px] text-gray-500">Anyone with the link can watch this video, comment on moments and approve it or ask for changes, for 30 days. Nothing they do changes the video.</p>
      </div>
      <div data-rl-card-result class="hidden mt-3 text-xs"></div>`;
    el.querySelector('[data-rl-card-create]').addEventListener('click', () => window.ReviewLinks?.shareCard({ videoProjectId: projectId }, el));
    return el;
  });

  // ── Built-in: Blog Action Proposal Card (Blog Writer chat) ─────────────────
  // { type: 'blog_action_proposal', action: 'approve'|'schedule'|'unschedule'|'reject', postId,
  //   title, status, publishDate, scheduleAt, timezone, reason, when, blocked, settled? }
  //
  // The blog twin of the card above: Blog Studio's Approve, "Pick a time myself", Unschedule and
  // Reject. Every fact on it was read from blog_posts by the orchestrator (src/utils/chat-blog-action.ts)
  // — including `scheduleAt`, the exact instant a "schedule" books, worked out before the card was
  // shown so the user agrees to a real time. The click dispatches `blog:action`; chat-session.js
  // calls schedule-blog / reject-blog-post, the same endpoints Blog Studio uses.
  const BLOG_ACTION_COPY = {
    approve: { head: 'Approve this article', button: 'Approve', busy: 'Approving…' },
    schedule: { head: 'Book this article', button: 'Book it', busy: 'Booking…' },
    unschedule: { head: 'Take this article off the schedule', button: 'Unschedule', busy: 'Clearing the schedule…' },
    // Same two words as the post editor: "Reject and redraft", or — with the replacement box
    // unticked — a reject that writes nothing new (the button follows the box, below).
    reject: { head: 'Reject and redraft', button: 'Reject and redraft', busy: 'Rejecting…' },
    // "Remove": the Blogs tab's word — archived, no rule, no replacement.
    remove: { head: 'Remove this article', button: 'Remove', busy: 'Removing…' },
    // Blog Studio's "Make it shorter" / "Make it longer".
    shorter: { head: 'Make this article shorter', button: 'Make it shorter', busy: 'Rewriting — about a minute…' },
    longer: { head: 'Make this article longer', button: 'Make it longer', busy: 'Rewriting — about a minute…' },
    // The same background rewrite, to the user's own words ("improve it", "bring it up to date").
    revise: { head: 'Revise this article', button: 'Rewrite it', busy: 'Rewriting — about a minute…' },
    // Blog Studio's "Add pictures".
    pictures: { head: 'Add pictures to this article', button: 'Add pictures', busy: 'Finding pictures — about a minute…' },
    // Blog Studio's keyword box (save-blog-draft { tags }).
    keywords: { head: 'Change this article’s keywords', button: 'Use these keywords', busy: 'Saving…' },
    // FR#80: Blog Studio's "Make a video of this article" — the Video Producer plans a storyboard (free).
    video: { head: 'Make a video of this article', button: 'Plan the video', busy: 'Starting the video…' },
  };

  function renderBlogActionProposalCard(ui, esc) {
    // A picture the user selected, to be swapped in the same place (issue 35).
    const replaceAsset = ui.action === 'pictures' && Number.isInteger(Number(ui.replaceAsset)) && Number(ui.replaceAsset) > 0 ? Number(ui.replaceAsset) : null;
    const copy = replaceAsset
      ? { head: 'Replace this picture', button: 'Replace the picture', busy: 'Finding the new picture — about a minute…' }
      : BLOG_ACTION_COPY[ui.action];
    const postId = Number(ui.postId);
    if (!copy || !Number.isInteger(postId)) return null;
    const fmt = (iso) => {
      if (!iso) return '';
      const opts = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
      try { return new Date(iso).toLocaleString('en-GB', ui.timezone ? { ...opts, timeZone: ui.timezone } : opts); }
      catch { return new Date(iso).toLocaleString('en-GB', opts); }
    };
    const booked = fmt(ui.publishDate);
    const at = fmt(ui.scheduleAt);
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const canOpen = typeof window.openBlogStudio === 'function';
    const kwChips = (list) => (Array.isArray(list) && list.length ? list.map((k) => `<span class="inline-block bg-emerald-50 text-emerald-900 border border-emerald-200 rounded-full px-2 py-0.5 text-xs mr-1 mb-1">${esc(String(k))}</span>`).join('') : '<span class="text-xs text-gray-500">none</span>');
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-xs text-gray-500 mt-2">#${postId}${booked ? ` · booked for ${esc(booked)}` : ''}</p>
      ${ui.title ? `<p class="text-sm font-bold text-gray-900 mt-1 break-words">${esc(ui.title)}</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${!blocked && ui.action === 'schedule' ? `<p class="text-sm text-gray-700 mt-3"><span class="font-bold">Goes live:</span> ${esc(at)}</p>
        ${ui.when ? `<p class="text-xs text-gray-500 mt-1">From “${esc(ui.when)}”. If that’s not the time you meant, press Not now and say it again.</p>` : ''}` : ''}
      ${!blocked && ui.action === 'approve' ? '<p class="text-xs text-gray-600 mt-3">Your assistant books it into the next free slot in its posting schedule. It goes live on your blog then, and to any platforms you’ve connected.</p>' : ''}
      ${!blocked && ui.action === 'unschedule' ? '<p class="text-xs text-gray-600 mt-3">It goes back to a draft in the "Review" column and won’t publish until it’s approved again.</p>' : ''}
      ${!blocked && (ui.action === 'shorter' || ui.action === 'longer') ? `<p class="text-xs text-gray-600 mt-3">${ui.action === 'shorter' ? 'About a third shorter — same message, nothing new added.' : 'About half as long again — it develops what the article already says, with no invented facts.'} Pictures and links stay. The title, SEO and schedule don’t change.</p>` : ''}
      ${!blocked && ui.action === 'revise' ? `
        <label class="block text-xs font-bold text-gray-700 mt-3" for="bap-instruction-${postId}">What to change</label>
        <textarea id="bap-instruction-${postId}" data-bap-instruction rows="3" maxlength="500" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-2 focus:ring-emerald-700 focus:border-emerald-700">${esc(ui.instruction || '')}</textarea>
        <p class="text-xs text-gray-600 mt-2">The article is rewritten and saved in place, using your Business Knowledge for anything new — no invented facts. Pictures and links stay. The title, SEO and schedule don’t change.</p>` : ''}
      ${!blocked && ui.action === 'pictures' ? `
        <label class="block text-xs font-bold text-gray-700 mt-3" for="bap-instruction-${postId}">${replaceAsset ? 'What the new picture should show' : 'Anything in particular? (optional)'}</label>
        <textarea id="bap-instruction-${postId}" data-bap-instruction rows="2" maxlength="500" placeholder="${replaceAsset ? 'e.g. a woman listening, happily engaged' : 'Leave blank and your assistant decides'}" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-2 focus:ring-emerald-700 focus:border-emerald-700">${esc(ui.instruction || '')}</textarea>
        <div class="flex flex-wrap gap-3 mt-2 text-xs text-gray-700">
          <label class="flex items-center gap-1.5"><input type="radio" name="bap-source-${postId}" data-bap-source value="stock" ${ui.source === 'ai' ? '' : 'checked'}> Stock photos (free)</label>
          <label class="flex items-center gap-1.5"><input type="radio" name="bap-source-${postId}" data-bap-source value="ai" ${ui.source === 'ai' ? 'checked' : ''}> AI images (uses tasks for each)</label>
        </div>
        <p class="text-xs text-gray-600 mt-2">${replaceAsset
          ? 'The picture you selected is swapped for the new one, in the same place. The words aren’t changed, and the old picture stays in your library.'
          : 'Up to 3 pictures, placed where they help the reader. The words aren’t changed; move or remove any picture in Blog Studio.'}</p>` : ''}
      ${!blocked && ui.action === 'video' ? '<p class="text-xs text-gray-600 mt-3">Your Video Producer reads the whole article and plans a short video from it. You check the storyboard on its Videos tab before anything is made or any task is used. The article isn’t changed.</p>' : ''}
      ${!blocked && ui.action === 'remove' ? '<p class="text-xs text-gray-600 mt-3">It moves to Archived. Nothing is learned from it and no replacement is written.</p>' : ''}
      ${!blocked && ui.action === 'keywords' ? `
        <p class="text-xs font-bold text-gray-700 mt-3">Keywords now</p><div class="mt-1">${kwChips(ui.currentKeywords)}</div>
        <p class="text-xs font-bold text-gray-700 mt-2">New keywords</p><div class="mt-1">${kwChips(ui.keywords)}</div>
        <p class="text-xs text-gray-600 mt-2">${ui.status === 'published' ? 'This article is live, so readers see the new keywords straight away. ' : ''}Readers browse your blog by these, and search engines read them. Change them any time in Blog Studio.</p>` : ''}
      ${!blocked && ui.action === 'reject' ? `
        <label class="block text-xs font-bold text-gray-700 mt-3" for="bap-reason-${postId}">What’s wrong with it</label>
        <textarea id="bap-reason-${postId}" data-bap-reason rows="2" maxlength="500" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-2 focus:ring-emerald-700 focus:border-emerald-700">${esc(ui.reason || '')}</textarea>
        <label class="flex items-start gap-2 text-xs text-gray-700 mt-2">
          <input type="checkbox" data-bap-rule checked class="mt-0.5">
          <span>Keep this as a rule for future articles</span>
        </label>
        <label class="flex items-start gap-2 text-xs text-gray-700 mt-1">
          <input type="checkbox" data-bap-redraft checked class="mt-0.5">
          <span>Write a replacement for this slot</span>
        </label>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-bap-go class="${ui.action === 'reject' || ui.action === 'unschedule' || ui.action === 'remove' ? 'btn-destructive' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(copy.button)}</button>
        <button type="button" data-bap-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
        ${canOpen ? '<button type="button" data-bap-open class="btn-swan-link px-1 py-2 text-sm font-bold">Open in Blog Studio</button>' : ''}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-bap-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-bap-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-bap-go], [data-bap-cancel], [data-bap-reason], [data-bap-instruction], [data-bap-rule], [data-bap-redraft], [data-bap-source]').forEach((x) => { x.disabled = b; });
    el.addEventListener('change', (e) => {
      if (!e.target.matches('[data-bap-redraft]')) return;
      const go = el.querySelector('[data-bap-go]');
      if (go) go.textContent = e.target.checked ? 'Reject and redraft' : 'Reject (no redraft)';
    });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-bap-open]')) { window.openBlogStudio?.({ postId, intent: 'review' }); return; }
      if (e.target.closest('[data-bap-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-bap-go]')) return;
      const reason = el.querySelector('[data-bap-reason]')?.value.trim() || '';
      if (ui.action === 'reject' && !reason) { say('Say what’s wrong with it first — that is what your assistant learns from.', 'error'); return; }
      const instruction = el.querySelector('[data-bap-instruction]')?.value.trim() || '';
      if (ui.action === 'revise' && !instruction) { say('Say what should change first.', 'error'); return; }
      setBusy(true);
      say(copy.busy);
      el.dispatchEvent(new CustomEvent('blog:action', {
        bubbles: true,
        detail: {
          action: ui.action, postId, scheduleAt: ui.scheduleAt || null, timezone: ui.timezone || null, reason, instruction,
          source: el.querySelector('[data-bap-source]:checked')?.value === 'ai' ? 'ai' : 'stock',
          replaceAsset,
          keywords: ui.action === 'keywords' && Array.isArray(ui.keywords) ? ui.keywords : null,
          applyAsRule: !!el.querySelector('[data-bap-rule]')?.checked,
          redraft: !!el.querySelector('[data-bap-redraft]')?.checked,
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('blog_action_proposal', renderBlogActionProposalCard);

  // ── Built-in: Blog Keyword Proposal Card (Blog Writer chat) ────────────────
  // { type: 'blog_keyword_proposal', op: 'rename'|'remove', from, to, merge, articles, published, blocked, settled? }
  //
  // A keyword on EVERY article — Blog setup ▸ Keywords from the chat. The counts were read from the
  // blog by the orchestrator (src/utils/chat-blog-keywords.ts), never taken from the model. The click
  // dispatches `blog:keywords`; chat-session.js POSTs to blog-keywords, the endpoint that list uses.
  function renderBlogKeywordProposalCard(ui, esc) {
    const op = ui.op === 'rename' || ui.op === 'remove' ? ui.op : null;
    const from = String(ui.from || '');
    if (!op || !from || (op === 'rename' && !ui.to)) return null;
    const to = String(ui.to || '');
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const n = Number(ui.articles) || 0, live = Number(ui.published) || 0;
    const onWhat = `${n} article${n === 1 ? '' : 's'}${live ? ` (${live} live)` : ''}`;
    const head = op === 'remove' ? 'Remove a keyword everywhere' : ui.merge ? 'Merge two keywords' : 'Rename a keyword everywhere';
    const button = op === 'remove' ? 'Remove keyword' : ui.merge ? 'Merge them' : 'Rename it';
    const chipOf = (k) => `<span class="inline-block bg-emerald-50 text-emerald-900 border border-emerald-200 rounded-full px-2 py-0.5 text-xs">${esc(k)}</span>`;
    const what = op === 'remove'
      ? `Takes ${chipOf(from)} off ${esc(onWhat)}. The articles stay; only the keyword goes.`
      : ui.merge
        ? `${chipOf(from)} becomes ${chipOf(to)}, a keyword you already use, on ${esc(onWhat)}. Articles that had both keep one.`
        : `${chipOf(from)} becomes ${chipOf(to)} on ${esc(onWhat)}.`;
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>`
        : `<p class="text-sm text-gray-800 mt-3 leading-7">${what}</p>
           <p class="text-xs text-gray-600 mt-2">${live ? 'Live articles change straight away. ' : ''}You can also do this in Blog setup ▸ Keywords on the Blogs tab.</p>`}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-bkp-go class="${op === 'remove' ? 'btn-destructive' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(button)}</button>
        <button type="button" data-bkp-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-bkp-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-bkp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-bkp-go], [data-bkp-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-bkp-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-bkp-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('blog:keywords', {
        bubbles: true,
        detail: {
          op, from, to: op === 'rename' ? to : null, merge: !!ui.merge,
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('blog_keyword_proposal', renderBlogKeywordProposalCard);

  // ── Built-in: Blog Default Feature Image Card (Blog Writer chat, FR#83) ────
  // { type: 'blog_default_picture_proposal', op: 'set'|'clear', assetId, name, url, current, articles, published, blocked, settled? }
  //
  // Blog setup ▸ Default feature image from the chat. Name, thumbnail and counts were read by the
  // orchestrator (src/utils/chat-blog-default-picture.ts), never taken from the model. The click
  // dispatches `blog:defaultPicture`; chat-session.js POSTs to blog-default-picture, the endpoint Blog setup uses.
  function renderBlogDefaultPictureProposalCard(ui, esc) {
    const op = ui.op === 'set' || ui.op === 'clear' ? ui.op : null;
    const assetId = Number(ui.assetId) || null;
    if (!op || (op === 'set' && !assetId)) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const n = Number(ui.articles) || 0, live = Number(ui.published) || 0;
    const onWhat = `${n} article${n === 1 ? '' : 's'}${live ? ` (${live} live)` : ''}`;
    const current = ui.current && ui.current.assetId ? ui.current : null;
    const safeUrl = typeof ui.url === 'string' && /^https?:\/\//.test(ui.url) ? ui.url : '';
    const head = op === 'clear' ? 'Remove the default feature image' : 'Default feature image';
    const what = op === 'clear'
      ? `Articles without their own feature image (${esc(onWhat)}) go back to a plain placeholder. Articles with their own keep it.`
      : `Picture #${esc(String(assetId))}${ui.name ? ` “${esc(ui.name)}”` : ''} becomes the banner on every article without its own feature image — ${esc(onWhat)} today, and new ones too. Articles with their own keep it.${current ? ` It replaces picture #${esc(String(current.assetId))} “${esc(current.name || '')}”.` : ''}`;
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>`
        : `${op === 'set' && safeUrl ? `<img src="${esc(safeUrl)}" alt="" class="mt-3 w-full max-h-48 object-cover rounded-lg border border-gray-100">` : ''}
           <p class="text-sm text-gray-800 mt-3 leading-6">${what}</p>
           <p class="text-xs text-gray-600 mt-2">${live ? 'Live articles change within about 5 minutes. ' : ''}You can also do this in Blog setup ▸ Default feature image on the Blogs tab.</p>`}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-bdp-go class="${op === 'clear' ? 'btn-destructive' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${op === 'clear' ? 'Remove default' : 'Use this picture'}</button>
        <button type="button" data-bdp-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-bdp-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-bdp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-bdp-go], [data-bdp-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-bdp-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-bdp-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('blog:defaultPicture', {
        bubbles: true,
        detail: {
          op, assetId: op === 'set' ? assetId : null,
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('blog_default_picture_proposal', renderBlogDefaultPictureProposalCard);

  // ── Built-in: Email Action Proposal Card (Email Marketing chat) ────────────
  // { type: 'email_action_proposal', action: 'approve'|'schedule'|'reject', issueId, subject, status,
  //   scheduledFor, scheduleAt, timezone, when, blocked, settled? }
  //
  // The Email Studio's Approve, Approve-for-a-time and Reject, from chat. Facts from newsletter_issues
  // (src/utils/chat-email-action.ts); `scheduleAt` is the exact send instant, worked out before the
  // card was shown. The click dispatches `email:action`; chat-session.js calls newsletter-issues —
  // the Studio's own endpoint, so its owner/admin rule and empty-email check apply here too.
  const EMAIL_ACTION_COPY = {
    approve: { head: 'Approve this email', button: 'Approve', busy: 'Approving…' },
    schedule: { head: 'Approve and book this email', button: 'Approve and book', busy: 'Booking…' },
    reject: { head: 'Send this email back to draft', button: 'Back to draft', busy: 'Sending it back…' },
  };

  function renderEmailActionProposalCard(ui, esc) {
    const copy = EMAIL_ACTION_COPY[ui.action];
    const issueId = Number(ui.issueId);
    if (!copy || !Number.isInteger(issueId)) return null;
    const fmt = (iso) => {
      if (!iso) return '';
      const opts = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
      try { return new Date(iso).toLocaleString('en-GB', ui.timezone ? { ...opts, timeZone: ui.timezone } : opts); }
      catch { return new Date(iso).toLocaleString('en-GB', opts); }
    };
    const booked = fmt(ui.scheduledFor);
    const at = fmt(ui.scheduleAt);
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const canOpen = typeof window.loadView === 'function';
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-xs text-gray-500 mt-2">#${issueId}${booked ? ` · booked for ${esc(booked)}` : ''}</p>
      ${ui.subject ? `<p class="text-sm font-bold text-gray-900 mt-1 break-words">${esc(ui.subject)}</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${!blocked && ui.action === 'schedule' ? `<p class="text-sm text-gray-700 mt-3"><span class="font-bold">Sends:</span> ${esc(at)}</p>
        ${ui.when ? `<p class="text-xs text-gray-500 mt-1">From “${esc(ui.when)}”. If that’s not the time you meant, press Not now and say it again.</p>` : ''}
        <p class="text-xs text-gray-600 mt-2">It goes to the list chosen in the Email Studio. Open it there first if you want to check who gets it.</p>` : ''}
      ${!blocked && ui.action === 'approve' ? '<p class="text-xs text-gray-600 mt-3">It moves to the "Approved" column and waits there. Nothing is sent until you send or schedule it.</p>' : ''}
      ${!blocked && ui.action === 'reject' ? '<p class="text-xs text-gray-600 mt-3">It goes back to a draft in "Review" and won’t be sent. Any send time it had is dropped.</p>' : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-eap-go class="${ui.action === 'reject' ? 'btn-destructive' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(copy.button)}</button>
        <button type="button" data-eap-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
        ${canOpen ? '<button type="button" data-eap-open class="btn-swan-link px-1 py-2 text-sm font-bold">Open in the Email Studio</button>' : ''}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-eap-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-eap-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-eap-go], [data-eap-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-eap-open]')) {
        window._newsletterInitialIssueId = issueId;
        window._newsletterAssistantId = window._currentAssistantId || null;
        window.loadView?.('newsletter');
        return;
      }
      if (e.target.closest('[data-eap-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-eap-go]')) return;
      // The time was checked when the card was made; it may have passed while the card sat here.
      if (ui.action === 'schedule' && (!ui.scheduleAt || new Date(ui.scheduleAt).getTime() <= Date.now())) {
        say('That time has passed. Ask again with a new one.', 'error');
        return;
      }
      setBusy(true);
      say(copy.busy);
      el.dispatchEvent(new CustomEvent('email:action', {
        bubbles: true,
        detail: {
          action: ui.action, issueId, scheduleAt: ui.scheduleAt || null, timezone: ui.timezone || null,
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('email_action_proposal', renderEmailActionProposalCard);

  // ── Built-in: Audience cards (Email Marketing chat) ───────────────────────
  // { type: 'audience_segment_proposal', name, rules, description, matches, blocked, settled? }
  // { type: 'audience_contact_proposal', email, firstName, lastName, company, segmentId, segmentName,
  //   blocked, settled? }
  //
  // The Audience page's "Rule-based segment" and "Add contact", from chat. Facts from the
  // organisation's rows (src/utils/chat-audience.ts): the segment's description and count come from
  // the rule builder's own preview, and a contact who is already in the audience or opted out never
  // gets a button. The click dispatches `audience:action`; chat-session.js calls audience-segments /
  // audience-contacts — the page's own endpoints. A contact also needs the consent box ticked.
  function renderAudienceProposalCard(ui, esc) {
    const isSegment = ui.type === 'audience_segment_proposal';
    if (isSegment ? !ui.name : !ui.email) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const head = isSegment ? 'New segment' : 'Add to your audience';
    const person = [ui.firstName, ui.lastName].filter(Boolean).join(' ');
    const matches = Number(ui.matches);
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${isSegment
        ? `<p class="text-sm font-bold text-gray-900 mt-2 break-words">${esc(ui.name)}</p>
           ${ui.description ? `<p class="text-sm text-gray-700 mt-1">${esc(ui.description)}</p>` : ''}
           ${!blocked && Number.isFinite(matches) ? `<p class="text-sm text-gray-900 mt-3"><span class="font-bold">${matches.toLocaleString()}</span> subscribed ${matches === 1 ? 'person matches' : 'people match'} right now.</p>
             <p class="text-xs text-gray-600 mt-1">Members are worked out from the rule every time you send, so it never goes stale.</p>` : ''}`
        : `<p class="text-sm font-bold text-gray-900 mt-2 break-words">${esc(ui.email)}</p>
           ${person || ui.company ? `<p class="text-sm text-gray-700 mt-1">${esc([person, ui.company].filter(Boolean).join(' · '))}</p>` : ''}
           ${ui.segmentName ? `<p class="text-xs text-gray-600 mt-1">Also added to “${esc(ui.segmentName)}”.</p>` : ''}`}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${!blocked && !isSegment ? `<label class="flex items-start gap-2 mt-3 text-sm text-gray-800 cursor-pointer">
          <input type="checkbox" data-aud-consent class="mt-0.5 rounded border-gray-300 text-emerald-700 focus:ring-emerald-700">
          <span>They agreed to hear from me. This is recorded against my account.</span>
        </label>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-aud-go class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${isSegment ? 'Save segment' : 'Add contact'}</button>
        <button type="button" data-aud-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
        ${typeof window.loadView === 'function' ? '<button type="button" data-aud-open class="btn-swan-link px-1 py-2 text-sm font-bold">Open the Audience page</button>' : ''}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-aud-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-aud-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-aud-go], [data-aud-cancel], [data-aud-consent]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-aud-open]')) { window.loadView?.('audience'); return; }
      if (e.target.closest('[data-aud-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-aud-go]')) return;
      const consent = el.querySelector('[data-aud-consent]');
      if (!isSegment && !consent?.checked) { say('Tick the box first — only add people who agreed to hear from you.', 'error'); consent?.focus(); return; }
      setBusy(true);
      say(isSegment ? 'Saving…' : 'Adding…');
      el.dispatchEvent(new CustomEvent('audience:action', {
        bubbles: true,
        detail: {
          kind: isSegment ? 'segment' : 'contact',
          name: ui.name, rules: ui.rules,
          email: ui.email, firstName: ui.firstName || null, lastName: ui.lastName || null, company: ui.company || null,
          segmentId: ui.segmentId || null, segmentName: ui.segmentName || null, consented: !!consent?.checked,
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('audience_segment_proposal', renderAudienceProposalCard);
  register('audience_contact_proposal', renderAudienceProposalCard);

  // ── Built-in: Lead Action Proposal Card (Lead Generation chat) ─────────────
  // { type: 'lead_action_proposal', action: 'send'|'move_to_outreach'|'reject'|'set_outcome'|'edit_details', recordId,
  //   assistantId, title, rating, approvalStatus, to, subject, body, signature, footerName,
  //   footerAddress, personalInbox, approveFirst, draftHash, followUps, hasEmail, outcome,
  //   outcomeLabel, lossReason, lossReasonLabel, valueGbp, currentOutcome, blocked, settled? }
  //
  // The Enrichment, Outreach and Conversations buttons, from chat. Every fact comes from the lead's
  // row (src/utils/chat-lead-action.ts) — for "send", the stored email word for word, which is the
  // owner's condition for letting the chat send at all: nothing reaches a stranger that was not on
  // this card. The click dispatches `lead:action`; chat-session.js calls the tabs' own endpoints.
  const LEAD_ACTION_COPY = {
    send: { head: 'Send this outreach email', busy: 'Sending…' },
    improve: { head: 'Improve this outreach email', button: 'Rewrite it', busy: 'Rewriting…' },
    move_to_outreach: { head: 'Move this lead to To approve', button: 'Move to To approve', busy: 'Moving…' },
    reject: { head: 'Turn this lead down', button: 'Turn it down', busy: 'Turning it down…' },
    try_again: { head: 'Try this lead again', button: 'Write a new email', busy: 'Writing…' },
    set_outcome: { head: 'Record how this deal ended', busy: 'Recording…' },
    edit_details: { head: 'Change this lead’s details', button: 'Save changes', busy: 'Saving…' },
  };

  // "Approve all" (send_all): every email on the card, word for word, and ONE button. The click
  // dispatches `lead:action` with the items; chat-session.js runs them through LeadBulkSend
  // (src/components/lead-bulk-send.js), the same run as the Outreach tab's bulk bar.
  function renderLeadBulkSendCard(ui, esc) {
    const items = Array.isArray(ui.items) ? ui.items : [];
    const skipped = Array.isArray(ui.skipped) ? ui.skipped : [];
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const n = items.length;
    const emails = items.map((it, i) => `
      <details class="rounded-lg border border-gray-200 bg-gray-50" ${i === 0 ? 'open' : ''}>
        <summary class="cursor-pointer px-3 py-2 text-sm">
          <span class="font-bold text-gray-900 break-words">${esc(it.title || `#${it.recordId}`)}</span>
          <span class="block text-xs text-gray-600 break-all">To ${esc(it.to || 'no address')} · ${esc(it.subject || '')}</span>
        </summary>
        <div class="px-3 pb-3">
          <p class="text-sm text-gray-900 whitespace-pre-wrap break-words">${esc(it.body || '')}</p>
          ${ui.signature ? `<p class="text-sm text-gray-700 whitespace-pre-wrap break-words mt-3">${esc(ui.signature)}</p>` : ''}
        </div>
      </details>`).join('');
    const skippedHtml = skipped.length ? `
      <div class="mt-3">
        <p class="text-sm font-bold text-gray-900">Not on this card (${skipped.length})</p>
        <ul class="mt-1 space-y-1">${skipped.map((x) => `<li class="text-xs text-gray-700"><span class="font-bold">${esc(x.title || `#${x.recordId}`)}</span> — ${esc(x.why || '')}</li>`).join('')}</ul>
      </div>` : '';
    const f = ui.followUps;
    const followHtml = blocked || !n ? ''
      : f && f.enabled && Array.isArray(f.steps) && f.steps.length
        ? `<p class="mt-3 text-xs text-gray-700">If a lead doesn’t reply, up to ${f.steps.length} follow-up${f.steps.length === 1 ? '' : 's'} go automatically (day ${f.steps.map((st) => esc(String(st.daysAfterOpener))).join(', ')}), each written when it’s due and stopped the moment they reply.</p>`
        : f && !f.enabled ? '<p class="mt-3 text-xs text-gray-600">No follow-ups: this assistant is set to send one email only.</p>'
        : '<p class="mt-3 text-xs text-amber-800">I couldn’t check whether follow-ups would start. If this assistant chases automatically, more emails follow unless they reply.</p>';
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-lg';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Approve &amp; send ${n === 1 ? '1 email' : `${n} emails`} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${n ? `<p class="text-xs text-gray-600 mt-2">Each email below goes exactly as shown — tap one to read it. Added at the bottom of each: ${ui.signature ? (ui.signatureSource === 'business_info' ? 'your business name and website (from Business Information), then ' : 'your signature, then ') : ''}a one-click unsubscribe line and ${esc(ui.footerName || 'your business name')}${ui.footerAddress ? `, ${esc(ui.footerAddress)}` : ' and postal address'}.</p>
      <div class="mt-3 space-y-2 max-h-96 overflow-y-auto" tabindex="0" aria-label="The emails that will be sent">${emails}</div>` : ''}
      ${ui.more ? `<p class="mt-2 text-xs text-gray-600">${esc(String(ui.more))} more are waiting — ask again once these have gone.</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${skippedHtml}
      ${followHtml}
      ${blocked ? '' : `<p class="text-xs text-gray-600 mt-3">Pressing the button approves ${n === 1 ? 'this lead' : `these ${n} leads`} and sends ${n === 1 ? 'its email' : 'their emails'} now from your connected inbox, one after another.</p>`}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-lap-go class="btn-golive min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${n === 1 ? 'Approve &amp; send email' : `Approve &amp; send ${n} emails`}</button>
        <button type="button" data-lap-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-lap-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-lap-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-lap-go], [data-lap-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-lap-cancel]')) { setBusy(true); say('Left as they are.'); return; }
      if (!e.target.closest('[data-lap-go]')) return;
      setBusy(true);
      say(`Sending 1 of ${n}…`);
      el.dispatchEvent(new CustomEvent('lead:action', {
        bubbles: true,
        detail: {
          action: 'send_all', assistantId: Number(ui.assistantId) || null,
          items: items.map((it) => ({ recordId: Number(it.recordId), title: it.title, draftHash: it.draftHash, approveFirst: true })),
          progress(done) { say(`Sending ${Math.min(done + 1, n)} of ${n}…`); },
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); return; }
            say(error || 'That didn’t work.', 'error');
          },
        },
      }));
    });
    return el;
  }

  // "Do the next step" (next_step): what the assistant will do to each lead — research it, or move
  // it to Outreach — by the rule the lead panel and the All leads bulk bar read
  // (src/config/lead-recipient.ts leadAssistantStep), and which leads are left for the user and why.
  // The click dispatches `lead:action`; chat-session.js runs each step through the tabs' own calls.
  function renderLeadNextStepCard(ui, esc) {
    const steps = Array.isArray(ui.steps) ? ui.steps : [];
    const skipped = Array.isArray(ui.skipped) ? ui.skipped : [];
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const n = steps.length;
    const STEP_WORDS = { research: 'Research it', move_to_outreach: 'Move it to To approve' };
    const research = steps.filter((x) => x.step === 'research').length;
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-lg';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Do the next step${n > 1 ? ` on ${n} leads` : ''} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${n ? `<ul class="mt-3 space-y-1.5">${steps.map((x) => `
        <li class="text-sm"><span class="font-bold text-gray-900 break-words">${esc(x.title || `#${x.recordId}`)}</span>
          <span class="text-xs text-gray-500">#${esc(String(x.recordId))}${x.rating ? ` · ${esc(x.rating)}` : ''}</span>
          <span class="block text-xs text-emerald-800">${esc(STEP_WORDS[x.step] || x.step)}</span></li>`).join('')}</ul>` : ''}
      ${ui.more ? `<p class="mt-2 text-xs text-gray-600">${esc(String(ui.more))} more need researching — I do up to ${esc(String((window.LeadAssistantStep && window.LeadAssistantStep.BULK_MAX) || 10))} at a time because each one spends searches. Ask again once these are done.</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${skipped.length ? `
        <div class="mt-3">
          <p class="text-sm font-bold text-gray-900">Left for you (${skipped.length})</p>
          <ul class="mt-1 space-y-1">${skipped.map((x) => `<li class="text-xs text-gray-700"><span class="font-bold">${esc(x.title || `#${x.recordId}`)}</span> — ${esc(x.why || '')}</li>`).join('')}</ul>
        </div>` : ''}
      ${blocked || !n ? '' : `<p class="text-xs text-gray-600 mt-3">${research ? 'Researching reads each company’s site and recent news, re-scores it, names the person to write to and looks for their address. ' : ''}${steps.some((x) => x.step === 'move_to_outreach') ? 'Moved leads wait under To approve on the Leads tab for you to read their email. ' : ''}Nothing is emailed.</p>`}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-lap-go class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${n === 1 ? esc(STEP_WORDS[steps[0].step] || 'Do it') : `Do all ${n}`}</button>
        <button type="button" data-lap-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-lap-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-lap-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold whitespace-pre-line ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-lap-go], [data-lap-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-lap-cancel]')) { setBusy(true); say('Left as they are.'); return; }
      if (!e.target.closest('[data-lap-go]')) return;
      setBusy(true);
      say(n === 1 ? 'Working on it…' : `Working on 1 of ${n}…`);
      el.dispatchEvent(new CustomEvent('lead:action', {
        bubbles: true,
        detail: {
          action: 'next_step', assistantId: Number(ui.assistantId) || null,
          steps: steps.map((x) => ({ recordId: Number(x.recordId), title: x.title, step: x.step })),
          progress(done, title) { if (n > 1) say(`Working on ${Math.min(done + 1, n)} of ${n}${title ? ` — ${title}` : ''}…`); },
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); return; }
            say(error || 'That didn’t work.', 'error');
          },
        },
      }));
    });
    return el;
  }

  function renderLeadActionProposalCard(ui, esc) {
    if (ui.action === 'send_all') return renderLeadBulkSendCard(ui, esc);
    if (ui.action === 'next_step') return renderLeadNextStepCard(ui, esc);
    const copy = LEAD_ACTION_COPY[ui.action];
    const recordId = Number(ui.recordId);
    if (!copy || !Number.isInteger(recordId)) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const isSend = ui.action === 'send';
    const gbp = (n) => `£${Number(n).toLocaleString('en-GB', { maximumFractionDigits: 0 })}`;
    const buttonLabel = isSend ? (ui.approveFirst ? 'Approve & send email' : 'Send email now')
      : ui.action === 'set_outcome' ? `Mark as ${ui.outcomeLabel || ui.outcome}`
      : copy.button;
    const buttonCls = ui.action === 'reject' ? 'btn-destructive' : isSend ? 'btn-golive' : 'btn-primary';

    // The email, exactly as send_outreach will send it: the stored draft, then the signature, then
    // the footer the server appends. Shown even when blocked — it is what the user asked about.
    const isImprove = ui.action === 'improve';
    const improveHtml = isImprove && ui.body ? `
      <p class="text-xs text-gray-600 mt-3">The email as it is now — to ${esc(ui.to || 'no address')}:</p>
      <div class="mt-1 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 max-h-56 overflow-y-auto" tabindex="0">
        <p class="text-xs font-bold text-gray-900 break-words">${esc(ui.subject || '')}</p>
        <p class="text-sm text-gray-900 whitespace-pre-wrap break-words mt-1">${esc(ui.body)}</p>
      </div>
      <p class="text-sm text-gray-800 mt-2"><span class="font-bold">What to change:</span> ${esc(ui.instruction || 'improve it generally')}</p>` : '';
    // edit_details: each field that changes, worked out from the lead's row (src/config/lead-detail-edit.ts).
    const changes = ui.action === 'edit_details' && Array.isArray(ui.changes) ? ui.changes : [];
    const editHtml = changes.length ? `
      <dl class="mt-3 text-sm space-y-2">
        ${changes.map((c) => `<div><dt class="font-bold text-gray-700">${esc(c.label || c.field || '')}</dt>
          <dd class="text-gray-900 break-words">${c.to ? esc(c.to) : '<span class="text-gray-500">Removed</span>'}</dd>
          ${c.from ? `<dd class="text-xs text-gray-500 break-words">Now: ${esc(c.from)}</dd>` : ''}</div>`).join('')}
      </dl>` : '';
    const emailHtml = isSend && ui.body ? `
      <dl class="mt-3 text-sm space-y-1">
        <div class="flex gap-2"><dt class="font-bold text-gray-700 shrink-0">To:</dt><dd class="text-gray-900 break-all">${esc(ui.to || 'no address')}</dd></div>
        <div class="flex gap-2"><dt class="font-bold text-gray-700 shrink-0">Subject:</dt><dd class="text-gray-900 break-words">${esc(ui.subject || '')}</dd></div>
      </dl>
      ${ui.personalInbox && !blocked ? `<p class="mt-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">This address looks like one person’s work address rather than a shared one like info@ — it was found for this company, not given to you by them. Pressing the button below confirms you’re happy to email this person.</p>` : ''}
      <div class="mt-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 max-h-72 overflow-y-auto" tabindex="0" aria-label="The email that will be sent">
        <p class="text-sm text-gray-900 whitespace-pre-wrap break-words">${esc(ui.body)}</p>
        ${ui.signature ? `<p class="text-sm text-gray-700 whitespace-pre-wrap break-words mt-3">${esc(ui.signature)}</p>` : ''}
        <p class="text-xs text-gray-500 mt-3">Added at the very bottom, as the law requires: a one-click unsubscribe line and ${esc(ui.footerName || 'your business name')}${ui.footerAddress ? `, ${esc(ui.footerAddress)}` : ' and postal address'}.</p>
      </div>` : '';

    let followHtml = '';
    if (isSend && !blocked) {
      const f = ui.followUps;
      if (f && f.enabled && Array.isArray(f.steps) && f.steps.length) {
        followHtml = `
          <div class="mt-3">
            <p class="text-sm font-bold text-gray-900">If they don’t reply: ${f.steps.length} follow-up${f.steps.length === 1 ? '' : 's'}, sent automatically</p>
            <ol class="mt-1 space-y-1.5">
              ${f.steps.map((st) => `<li class="text-xs text-gray-700"><span class="font-bold text-gray-900">Day ${esc(String(st.daysAfterOpener))}:</span> ${esc(st.brief)}</li>`).join('')}
            </ol>
            <p class="text-xs text-gray-500 mt-1.5">These aren’t written yet — each one is written when it’s due, from the brief above, and they stop the moment they reply. To send one email only, change “Chase leads who do not reply?” in Assistant Settings.</p>
          </div>`;
      } else if (f && !f.enabled) {
        followHtml = '<p class="mt-3 text-xs text-gray-600">No follow-ups: this assistant is set to send one email only.</p>';
      } else {
        followHtml = '<p class="mt-3 text-xs text-amber-800">I couldn’t check whether follow-ups would start. If this assistant chases automatically, its follow-up plan sends more emails unless they reply.</p>';
      }
    }

    let actionHtml = '';
    if (!blocked) {
      if (isSend) actionHtml = `<p class="text-xs text-gray-600 mt-3">${ui.approveFirst ? 'Pressing the button approves the lead and sends this email now' : 'Pressing the button sends this email now'} from your connected inbox, then sets a reminder to chase.</p>`;
      if (isImprove) actionHtml = '<p class="text-xs text-gray-600 mt-3">Pressing the button rewrites this email and saves it on the lead. Nothing is sent — read the new version in its panel on the Leads tab, or ask me to send it.</p>';
      if (ui.action === 'move_to_outreach') actionHtml = `<p class="text-xs text-gray-600 mt-3">It moves to To approve on the Leads tab. ${ui.hasEmail ? 'Its drafted email waits there for you to read.' : 'It has no email written or no address yet, so there will be nothing to send until it does.'} Nothing is sent.</p>`;
      if (ui.action === 'reject') actionHtml = '<p class="text-xs text-gray-600 mt-3">It’s turned down and nothing is sent. Turned-down leads teach your searches what to skip.</p>';
      if (ui.action === 'edit_details') actionHtml = `<p class="text-xs text-gray-600 mt-3">Saves these on the lead, as Edit lead would. Nothing is sent.${changes.some((c) => c.field === 'contactEmail') ? ' A drafted email not yet sent will go to the new address.' : ''}${changes.some((c) => (c.field === 'phone' || c.field === 'website') && !c.to) ? ' A removed phone or website won’t be filled in again by a search.' : ''}</p>`;
      if (ui.action === 'set_outcome') {
        actionHtml = `<p class="text-sm text-gray-700 mt-3"><span class="font-bold">${esc(ui.outcomeLabel || ui.outcome || '')}</span>${ui.lossReasonLabel ? ` — ${esc(ui.lossReasonLabel)}` : ''}${ui.valueGbp != null ? ` · ${esc(gbp(ui.valueGbp))}` : ''}</p>
          ${ui.currentOutcome ? `<p class="text-xs text-amber-800 mt-1">It’s marked ${esc(ui.currentOutcome)} now — this changes it.</p>` : ''}
          <p class="text-xs text-gray-600 mt-1">Any follow-ups still running for this lead stop.</p>`;
      }
    }

    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-lg';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-xs text-gray-500 mt-2">#${recordId}${ui.rating ? ` · ${esc(ui.rating)}` : ''}</p>
      ${ui.title ? `<p class="text-sm font-bold text-gray-900 mt-1 break-words">${esc(ui.title)}</p>` : ''}
      ${emailHtml}${improveHtml}${editHtml}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${followHtml}
      ${actionHtml}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-lap-go class="${buttonCls} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(buttonLabel)}</button>
        <button type="button" data-lap-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-lap-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-lap-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-lap-go], [data-lap-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-lap-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-lap-go]')) return;
      setBusy(true);
      say(copy.busy);
      el.dispatchEvent(new CustomEvent('lead:action', {
        bubbles: true,
        detail: {
          action: ui.action, recordId, assistantId: Number(ui.assistantId) || null,
          draftHash: ui.draftHash || null, personalInbox: !!ui.personalInbox, approveFirst: !!ui.approveFirst,
          outcome: ui.outcome || null, lossReason: ui.lossReason || null, valueGbp: ui.valueGbp ?? null,
          instruction: ui.instruction || null,
          fields: ui.action === 'edit_details' && ui.fields && typeof ui.fields === 'object' ? ui.fields : null,
          basis: ui.action === 'edit_details' && typeof ui.basis === 'string' ? ui.basis : null,
          confirmChange: !!ui.currentOutcome,
          respond({ ok, message, error, final }) {
            if (ok) { say(message || 'Done.'); return; }
            // A refusal that settles the matter (the draft changed, it was already sent) keeps the
            // button off; a failure worth retrying gives it back.
            if (!final) setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('lead_action_proposal', renderLeadActionProposalCard);

  // ── Built-in: Discussion Action Proposal Card (Lead Generation chat) ───────
  // { type: 'discussion_action_proposal', action: 'set_watch'|'improve_topics'|'scan_now'|'redraft'|'mark_replied'|'dismiss',
  //   assistantId, current?, proposed?, topics?, discussionId?, title?, url?, siteLabel?, draftReply?, instruction?,
  //   blocked, settled? }
  //
  // The Discussions tab's buttons, from chat. Every fact comes from the rows
  // (src/utils/chat-discussion-action.ts). The click dispatches `discussion:action`; chat-session.js
  // calls discussions.ts, the endpoint the tab uses. Nothing here posts to any site.
  const DISCUSSION_ACTION_COPY = {
    set_watch: { head: 'Change what Discussions watches', button: 'Save', busy: 'Saving…' },
    improve_topics: { head: 'Better wording for your topics', button: 'Suggest wording', busy: 'Thinking…' },
    scan_now: { head: 'Scan for discussions now', button: 'Scan now', busy: 'Starting…' },
    redraft: { head: 'Rewrite this reply', button: 'Rewrite it', busy: 'Rewriting…' },
    mark_replied: { head: 'Mark this thread replied', button: 'Mark replied', busy: 'Saving…' },
    dismiss: { head: 'Dismiss this thread', button: 'Dismiss', busy: 'Dismissing…' },
  };

  function renderDiscussionActionProposalCard(ui, esc) {
    const copy = DISCUSSION_ACTION_COPY[ui.action];
    if (!copy) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const list = (xs) => (Array.isArray(xs) && xs.length ? xs.map((x) => esc(String(x))).join(', ') : 'none');
    let bodyHtml = '';
    if (ui.action === 'set_watch' && ui.proposed) {
      const p = ui.proposed;
      const c = ui.current || {};
      bodyHtml = `
        <dl class="mt-3 text-sm space-y-2">
          <div><dt class="font-bold text-gray-700">Topics</dt><dd class="text-gray-900 break-words">${list(p.topics)}</dd>
            ${c.topics && c.topics.length ? `<dd class="text-xs text-gray-500 break-words">Now: ${list(c.topics)}</dd>` : ''}</div>
          <div><dt class="font-bold text-gray-700">Sites</dt><dd class="text-gray-900">${list(p.siteLabels)}</dd></div>
          <div><dt class="font-bold text-gray-700">Daily scan</dt><dd class="text-gray-900">${p.enabled ? 'On' : 'Off'}</dd></div>
        </dl>
        <p class="text-xs text-gray-600 mt-3">Saving changes what the daily scan looks for. It posts nothing — you reply to threads yourself.</p>`;
    } else if (ui.action === 'improve_topics') {
      bodyHtml = `<p class="text-sm text-gray-800 mt-3">Rewords your topics the way people post in forums, so the scan finds more of the right threads:</p>
        <ul class="mt-1 list-disc pl-5 text-sm text-gray-900">${(Array.isArray(ui.topics) ? ui.topics : []).map((t) => `<li class="break-words">${esc(String(t))}</li>`).join('')}</ul>
        <p class="text-xs text-gray-600 mt-2">You see the suggestions here first — nothing changes unless you choose “Use these topics”.</p>
        <div data-dap-suggestions></div>`;
    } else if (ui.action === 'scan_now') {
      const c = ui.current || {};
      bodyHtml = `<p class="text-sm text-gray-800 mt-3">Searches ${list(c.sites)} for the last week of threads about ${list(c.topics)}.</p>
        <p class="text-xs text-gray-600 mt-2">Costs one task. New threads land on the Discussions tab in a minute or two, each with a drafted reply. Nothing is posted.</p>`;
    } else if (ui.title) {
      bodyHtml = `
        <p class="text-xs text-gray-500 mt-2">#${esc(String(ui.discussionId))} · ${esc(ui.siteLabel || '')}</p>
        <p class="text-sm font-bold text-gray-900 mt-1 break-words">${ui.url ? `<a href="${esc(ui.url)}" target="_blank" rel="noopener noreferrer" class="underline">${esc(ui.title)}</a>` : esc(ui.title)}</p>
        ${ui.draftReply ? `<p class="text-xs text-gray-600 mt-3">${ui.action === 'redraft' ? 'The reply as it is now:' : 'The drafted reply:'}</p>
        <div class="mt-1 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 max-h-56 overflow-y-auto" tabindex="0"><p class="text-sm text-gray-900 whitespace-pre-wrap break-words">${esc(ui.draftReply)}</p></div>` : ''}
        ${ui.action === 'redraft' ? `<p class="text-sm text-gray-800 mt-2"><span class="font-bold">What to change:</span> ${esc(ui.instruction || 'improve it generally')}</p>
        <p class="text-xs text-gray-600 mt-2">Pressing the button rewrites the reply on the Discussions tab — it still says you work at the business. Nothing is posted.</p>` : ''}
        ${ui.action === 'mark_replied' ? '<p class="text-xs text-gray-600 mt-2">Only mark it once you’ve posted the reply yourself — this just files the thread under Replied.</p>' : ''}
        ${ui.action === 'dismiss' ? '<p class="text-xs text-gray-600 mt-2">It moves to Dismissed and won’t be suggested again. You can put it back from there.</p>' : ''}`;
    }
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-lg';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${bodyHtml}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-dap-go class="${ui.action === 'dismiss' ? 'btn-secondary border' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(copy.button)}</button>
        <button type="button" data-dap-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-dap-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-dap-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-dap-go], [data-dap-cancel]').forEach((x) => { x.disabled = b; });
    // improve_topics: the suggestions come back on the card, then "Use these topics" saves them through
    // the set_watch action — the saved list with each reworded topic swapped in place.
    let suggested = null;
    function showSuggestions(list) {
      const box = el.querySelector('[data-dap-suggestions]');
      const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
      const changed = (list || []).filter((x) => !same(x.to, x.from));
      if (!box) return;
      if (!changed.length) { say('Your topics are already well worded — nothing to change.'); return; }
      const saved = (ui.current && Array.isArray(ui.current.topics)) ? ui.current.topics.slice() : [];
      const topics = saved.length ? saved : list.map((x) => x.from);
      for (const x of changed) {
        const at = topics.findIndex((t) => same(t, x.from));
        if (at >= 0) topics[at] = x.to; else topics.push(x.to);
      }
      suggested = topics;
      box.innerHTML = `<ul class="mt-3 space-y-2">${list.map((x) => same(x.to, x.from)
        ? `<li class="text-sm text-gray-700 break-words">“${esc(x.from)}” — already well worded.</li>`
        : `<li><p class="text-sm font-bold text-gray-900 break-words">${esc(x.to)}</p><p class="text-xs text-gray-600 break-words">Yours: “${esc(x.from)}”${x.why ? ` · ${esc(x.why)}` : ''}</p></li>`).join('')}</ul>
        <div class="flex flex-wrap items-center gap-2 mt-3">
          <button type="button" data-dap-use class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Use these topics</button>
          <button type="button" data-dap-keep class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Keep mine</button>
        </div>`;
      status.className = 'hidden';
    }
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-dap-keep]')) { el.querySelectorAll('[data-dap-use], [data-dap-keep]').forEach((x) => { x.disabled = true; }); say('Kept your own wording.'); return; }
      if (e.target.closest('[data-dap-use]') && suggested) {
        const btns = el.querySelectorAll('[data-dap-use], [data-dap-keep]');
        btns.forEach((x) => { x.disabled = true; });
        say('Saving…');
        el.dispatchEvent(new CustomEvent('discussion:action', {
          bubbles: true,
          detail: {
            action: 'set_watch', assistantId: Number(ui.assistantId) || null, proposed: { topics: suggested },
            respond({ ok, message, error }) {
              if (ok) { say(message || 'Saved.'); return; }
              btns.forEach((x) => { x.disabled = false; });
              say(error || 'That didn’t work — please try again.', 'error');
            },
          },
        }));
        return;
      }
      if (e.target.closest('[data-dap-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-dap-go]')) return;
      setBusy(true);
      say(copy.busy);
      el.dispatchEvent(new CustomEvent('discussion:action', {
        bubbles: true,
        detail: {
          action: ui.action, assistantId: Number(ui.assistantId) || null,
          discussionId: Number(ui.discussionId) || null, instruction: ui.instruction || null,
          proposed: ui.proposed || null, topics: ui.topics || null,
          respond({ ok, message, error, suggestions }) {
            if (ok && Array.isArray(suggestions)) { showSuggestions(suggestions); return; }
            if (ok) { say(message || 'Done.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('discussion_action_proposal', renderDiscussionActionProposalCard);

  // ── Built-in: Comment Action Proposal Card (Social Media chat) ──────────────
  // { type: 'comment_action_proposal', action: 'draft'|'post_reply'|'dismiss', assistantId, commentId,
  //   authorLabel, body, postExcerpt, linkedInUrl, draftReply, instruction, maxReplyChars, blocked, settled? }
  //
  // The Comments tab's buttons, from chat. Every fact comes from the page_comments row
  // (src/utils/chat-comment-action.ts). The click dispatches `comment:action`; chat-session.js calls
  // page-comments.ts, the endpoint the tab uses. Only "Post reply" posts — as the Company Page, after
  // the person has read (and can edit) the reply on this card.
  const COMMENT_ACTION_COPY = {
    draft: { head: 'Draft a reply', button: 'Draft reply', busy: 'Drafting…' },
    post_reply: { head: 'Reply as your Page', button: 'Post reply', busy: 'Posting…' },
    dismiss: { head: 'Dismiss this comment', button: 'Dismiss', busy: 'Dismissing…' },
  };

  function renderCommentActionProposalCard(ui, esc) {
    const copy = COMMENT_ACTION_COPY[ui.action];
    if (!copy) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const max = Number(ui.maxReplyChars) || 1250;
    const replyBox = (text) => `
        <label class="block text-xs font-bold text-gray-700 mt-3">The reply — you can edit it</label>
        <textarea data-cap-reply rows="4" maxlength="${max}" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm">${esc(text || '')}</textarea>
        <p class="text-xs text-gray-600 mt-1">“Post reply” posts it under the post, as your Company Page, where everyone can see it.</p>`;
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-lg';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-xs text-gray-500 mt-2">#${esc(String(ui.commentId))} · LinkedIn · ${esc(ui.authorLabel || 'Someone')} commented</p>
      <div class="mt-1 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2"><p class="text-sm text-gray-900 whitespace-pre-wrap break-words">${esc(ui.body || '')}</p></div>
      ${ui.postExcerpt ? `<p class="text-xs text-gray-500 mt-1 break-words">On your post: “${esc(ui.postExcerpt)}”</p>` : ''}
      ${ui.linkedInUrl ? `<a href="${esc(ui.linkedInUrl)}" target="_blank" rel="noopener noreferrer" class="text-xs underline text-gray-700">Open on LinkedIn</a>` : ''}
      ${ui.action === 'draft' ? `<p class="text-sm text-gray-800 mt-3">${ui.instruction ? `<span class="font-bold">What to change:</span> ${esc(ui.instruction)}` : 'I’ll write a reply in your brand’s voice. Nothing is posted until you press Post reply.'}</p>` : ''}
      ${ui.action === 'post_reply' && !blocked ? replyBox(ui.draftReply) : ''}
      ${ui.action === 'dismiss' ? '<p class="text-xs text-gray-600 mt-3">It moves to Dismissed in Replies, on the Engagement tab, and nothing is posted. You can put it back from there.</p>' : ''}
      <div data-cap-drafted></div>
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3" data-cap-buttons>
        ${blocked ? '' : `<button type="button" data-cap-go class="${ui.action === 'dismiss' ? 'btn-secondary border' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(copy.button)}</button>
        <button type="button" data-cap-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-cap-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-cap-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-cap-go], [data-cap-cancel], [data-cap-post]').forEach((x) => { x.disabled = b; });
    const dispatch = (action, extra, onOk) => el.dispatchEvent(new CustomEvent('comment:action', {
      bubbles: true,
      detail: {
        action, assistantId: Number(ui.assistantId) || null, commentId: Number(ui.commentId) || null, ...extra,
        respond({ ok, message, error, comment }) {
          if (ok) { onOk ? onOk(comment, message) : say(message || 'Done.'); return; }
          setBusy(false);
          say(error || 'That didn’t work — please try again.', 'error');
        },
      },
    }));
    const postFromBox = () => {
      const text = (el.querySelector('[data-cap-reply]')?.value || '').trim();
      if (!text) { say('Write a reply first.', 'error'); return; }
      setBusy(true);
      say('Posting…');
      dispatch('post_reply', { text }, (c, message) => {
        el.querySelectorAll('[data-cap-reply]').forEach((x) => { x.readOnly = true; });
        say(message || 'Posted on LinkedIn as your Page.');
      });
    };
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-cap-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (e.target.closest('[data-cap-post]')) { postFromBox(); return; }
      if (!e.target.closest('[data-cap-go]')) return;
      if (ui.action === 'post_reply') { postFromBox(); return; }
      setBusy(true);
      say(copy.busy);
      if (ui.action === 'draft') {
        dispatch('draft', { instruction: ui.instruction || null }, (c) => {
          // The draft comes back on the card, ready to edit and post — or to leave on the Comments tab.
          el.querySelector('[data-cap-drafted]').innerHTML = `${replyBox(c && c.draftReply)}
            <div class="flex flex-wrap items-center gap-2 mt-3">
              <button type="button" data-cap-post class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Post reply</button>
            </div>`;
          el.querySelector('[data-cap-buttons]').innerHTML = '';
          say('Drafted — nothing has been posted. Edit it here or in Replies, on the Engagement tab.');
        });
        return;
      }
      dispatch(ui.action, {});
    });
    return el;
  }

  register('comment_action_proposal', renderCommentActionProposalCard);

  // ── Built-in: Message Action Proposal Card (Social Media chat) ──────────────
  // { type: 'message_action_proposal', action: 'draft'|'send'|'dismiss', assistantId, conversationId,
  //   platform, personLabel, messages[], windowClosesAt, draftReply, instruction, maxReplyChars, blocked, settled? }
  //
  // The Messages tab's buttons, from chat (Facebook Page + Instagram messages). Every fact comes from
  // the social_conversations row (src/utils/chat-message-action.ts). The click dispatches
  // `message:action`; chat-session.js calls social-messages.ts, the endpoint the tab uses. Only "Send"
  // sends — privately, to that one person, as the business — and the server checks Meta's 24-hour
  // window again right before it does.
  const MESSAGE_ACTION_COPY = {
    draft: { head: 'Draft a reply', button: 'Draft reply', busy: 'Drafting…' },
    send: { head: 'Send a reply', button: 'Send', busy: 'Sending…' },
    dismiss: { head: 'Dismiss this conversation', button: 'Dismiss', busy: 'Dismissing…' },
  };

  function renderMessageActionProposalCard(ui, esc) {
    const copy = MESSAGE_ACTION_COPY[ui.action];
    if (!copy) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const max = Number(ui.maxReplyChars) || 1000;
    const where = esc(ui.platform || 'Facebook');
    const replyBox = (text) => `
        <label class="block text-xs font-bold text-gray-700 mt-3">The reply — you can edit it</label>
        <textarea data-map-reply rows="3" maxlength="${max}" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm">${esc(text || '')}</textarea>
        <p class="text-xs text-gray-600 mt-1">“Send” sends it to ${esc(ui.personLabel || 'them')} as a private ${where} message from your business.</p>`;
    const thread = (Array.isArray(ui.messages) ? ui.messages : []).map((m) => `
        <div class="flex ${m.direction === 'out' ? 'justify-end' : 'justify-start'}">
          <p class="max-w-[85%] rounded-2xl px-3 py-1.5 text-sm whitespace-pre-wrap break-words ${m.direction === 'out' ? 'bg-emerald-50 border border-emerald-100' : 'bg-gray-100'}">${m.body ? esc(m.body) : `<span class="italic">${esc(m.attachmentType || 'attachment')}</span>`}</p>
        </div>`).join('');
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-lg';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-xs text-gray-500 mt-2">#${esc(String(ui.conversationId))} · ${where} · ${esc(ui.personLabel || 'Someone')}</p>
      <div class="mt-2 space-y-1.5">${thread}</div>
      ${ui.action === 'draft' ? `<p class="text-sm text-gray-800 mt-3">${ui.instruction ? `<span class="font-bold">What to change:</span> ${esc(ui.instruction)}` : 'I’ll write a reply in your brand’s voice. Nothing is sent until you press Send.'}</p>` : ''}
      ${ui.action === 'send' && !blocked ? replyBox(ui.draftReply) : ''}
      ${ui.action === 'dismiss' ? '<p class="text-xs text-gray-600 mt-3">It moves to Dismissed in Replies, on the Engagement tab, and nothing is sent. You can put it back from there.</p>' : ''}
      <div data-map-drafted></div>
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3" data-map-buttons>
        ${blocked ? '' : `<button type="button" data-map-go class="${ui.action === 'dismiss' ? 'btn-secondary border' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(copy.button)}</button>
        <button type="button" data-map-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-map-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-map-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-map-go], [data-map-cancel], [data-map-send]').forEach((x) => { x.disabled = b; });
    const dispatch = (action, extra, onOk) => el.dispatchEvent(new CustomEvent('message:action', {
      bubbles: true,
      detail: {
        action, assistantId: Number(ui.assistantId) || null, conversationId: Number(ui.conversationId) || null, ...extra,
        respond({ ok, message, error, conversation }) {
          if (ok) { onOk ? onOk(conversation, message) : say(message || 'Done.'); return; }
          setBusy(false);
          say(error || 'That didn’t work — please try again.', 'error');
        },
      },
    }));
    const sendFromBox = () => {
      const text = (el.querySelector('[data-map-reply]')?.value || '').trim();
      if (!text) { say('Write a reply first.', 'error'); return; }
      setBusy(true);
      say('Sending…');
      dispatch('send', { text }, (c, message) => {
        el.querySelectorAll('[data-map-reply]').forEach((x) => { x.readOnly = true; });
        say(message || `Sent on ${ui.platform || 'Facebook'}.`);
      });
    };
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-map-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (e.target.closest('[data-map-send]')) { sendFromBox(); return; }
      if (!e.target.closest('[data-map-go]')) return;
      if (ui.action === 'send') { sendFromBox(); return; }
      setBusy(true);
      say(copy.busy);
      if (ui.action === 'draft') {
        dispatch('draft', { instruction: ui.instruction || null }, (c) => {
          // The draft comes back on the card, ready to edit and send — or to leave on the Messages tab.
          el.querySelector('[data-map-drafted]').innerHTML = `${replyBox(c && c.draftReply)}
            <div class="flex flex-wrap items-center gap-2 mt-3">
              <button type="button" data-map-send class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">Send</button>
            </div>`;
          el.querySelector('[data-map-buttons]').innerHTML = '';
          say('Drafted — nothing has been sent. Edit it here or in Replies, on the Engagement tab.');
        });
        return;
      }
      dispatch(ui.action, {});
    });
    return el;
  }

  register('message_action_proposal', renderMessageActionProposalCard);

  // ── Built-in: Watch list Action Proposal Card (Lead Generator chat) ─────────
  // { type: 'watch_action_proposal', action: 'add'|'remove'|'resume'|'set_enabled', assistantId,
  //   watchId?, companyName?, number?, kind?, candidates?, enabled?, blocked, settled? }
  // Rebuilt by src/utils/chat-watch-action.ts from the rows (or Companies House). The click dispatches
  // `watch:action`; chat-session.js onWatchAction posts to lead-watch.ts, the Watch list tab's endpoint.
  const WATCH_ACTION_COPY = {
    add: { head: 'Watch a company', button: 'Watch it', busy: 'Adding…' },
    remove: { head: 'Stop watching', button: 'Stop watching', busy: 'Stopping…' },
    resume: { head: 'Watch again', button: 'Watch again', busy: 'Starting…' },
    set_enabled: { head: 'Watch list', button: 'Confirm', busy: 'Saving…' },
  };

  function renderWatchActionProposalCard(ui, esc) {
    const copy = WATCH_ACTION_COPY[ui.action];
    if (!copy) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const candidates = Array.isArray(ui.candidates) ? ui.candidates : null;
    const who = ui.companyName ? `${esc(ui.companyName)}${ui.number ? ` <span class="text-xs text-gray-500">${esc(ui.number)}</span>` : ''}` : esc(ui.number || '');
    let bodyHtml = '';
    if (ui.action === 'set_enabled') {
      bodyHtml = `<p class="text-sm text-gray-800 mt-3">${ui.enabled
        ? 'Switch the Watch list on: your customers, your leads matched to Companies House and companies you add are checked every few days, with one note a day when there is news.'
        : 'Switch the Watch list off: nothing is checked and no notes are sent until you switch it on again.'}</p>`;
    } else if (ui.action === 'add' && candidates) {
      bodyHtml = `<p class="text-sm text-gray-800 mt-3">Companies House companies matching “${esc(ui.companyName || '')}”. Pick the right one:</p>
        <ul class="mt-2 divide-y divide-gray-100 border border-gray-100 rounded-lg">${candidates.map((c) => `
          <li class="flex items-center justify-between gap-3 px-3 py-2">
            <span class="text-sm text-gray-900">${esc(c.name)} <span class="text-xs text-gray-500">${esc(c.number)}${c.postcode ? ` · ${esc(c.postcode)}` : ''}${c.status && c.status !== 'active' ? ` · ${esc(c.status)}` : ''}</span></span>
            <button type="button" data-wap-pick="${esc(c.number)}" class="btn-secondary border px-3 py-1 text-xs font-bold rounded-lg disabled:opacity-50">Watch</button>
          </li>`).join('')}</ul>`;
    } else if (ui.action === 'add') {
      bodyHtml = `<p class="text-sm font-bold text-gray-900 mt-3">${who}</p>
        <p class="text-xs text-gray-600 mt-2">Checked on Companies House every few days. The first check records where it stands; news is reported from then on. Nothing is sent to anyone.</p>`;
    } else {
      bodyHtml = `<p class="text-sm font-bold text-gray-900 mt-3">${who}</p>
        ${ui.action === 'remove' ? `<p class="text-xs text-gray-600 mt-2">${ui.kind === 'manual' ? 'Removes it from your Watch list.' : 'Stops the Companies House checks. It stays on your leads; you can watch it again from the Watch list tab.'}</p>` : ''}`;
    }
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-lg';
    const showGo = !blocked && !(ui.action === 'add' && candidates);
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${bodyHtml}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${showGo ? `<button type="button" data-wap-go class="${ui.action === 'remove' ? 'btn-secondary border' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(ui.action === 'set_enabled' ? (ui.enabled ? 'Switch on' : 'Switch off') : copy.button)}</button>` : ''}
        ${blocked ? '' : '<button type="button" data-wap-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>'}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-wap-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-wap-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    function go(number) {
      setBusy(true);
      say(copy.busy);
      el.dispatchEvent(new CustomEvent('watch:action', {
        bubbles: true,
        detail: {
          action: ui.action, assistantId: Number(ui.assistantId) || null, watchId: Number(ui.watchId) || null,
          number: number || ui.number || null, enabled: ui.enabled === true,
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    }
    el.addEventListener('click', (e) => {
      const pick = e.target.closest('[data-wap-pick]');
      if (pick) { go(pick.getAttribute('data-wap-pick')); return; }
      if (e.target.closest('[data-wap-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (e.target.closest('[data-wap-go]')) go(null);
    });
    return el;
  }

  register('watch_action_proposal', renderWatchActionProposalCard);

  // ── Built-in: Assistant Settings Proposal Card (every structured chat) ─────
  // { type: 'assistant_settings_proposal', setting: 'pause'|'resume'|'draft_horizon'|'review_alerts'|
  //   'content_suggestions', assistantId, assistantName, current, proposed, days, value, enabled,
  //   monthlyCap, blocked, settled? }
  // A change to the assistant's OWN settings. Every fact on it was read from its row by the
  // orchestrator (src/utils/chat-assistant-settings.ts). The click dispatches `settings:change`;
  // chat-session.js calls the endpoint the Assistant Settings uses for that setting.
  const SETTINGS_COPY = {
    pause: { head: 'Pause this assistant', button: 'Yes, pause', busy: 'Pausing…', danger: true },
    resume: { head: 'Start this assistant', button: 'Start it', busy: 'Starting…' },
    draft_horizon: { head: 'Generate posts ahead', button: 'Save', busy: 'Saving…' },
    review_alerts: { head: 'Review alerts', button: 'Save', busy: 'Saving…' },
    content_suggestions: { head: 'Autonomous Content Suggestions', button: 'Save', busy: 'Saving…' },
    trend_angles: { head: 'Timely angles from search trends', button: 'Save', busy: 'Saving…' },
  };

  function renderAssistantSettingsProposalCard(ui, esc) {
    const copy = SETTINGS_COPY[ui.setting];
    const assistantId = Number(ui.assistantId);
    if (!copy || !Number.isInteger(assistantId)) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${ui.assistantName ? `<p class="text-xs text-gray-500 mt-2">${esc(ui.assistantName)}</p>` : ''}
      ${ui.current ? `<p class="text-sm text-gray-700 mt-2"><span class="font-bold">Now:</span> ${esc(ui.current)}</p>` : ''}
      ${!blocked && ui.proposed ? `<p class="text-sm text-gray-900 mt-1"><span class="font-bold">After:</span> ${esc(ui.proposed)}</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${!blocked && ui.setting === 'pause' ? '<p class="text-xs text-gray-600 mt-3">It stops all actions until you start it again. Nothing it has already scheduled is deleted.</p>' : ''}
      ${!blocked && ui.setting === 'draft_horizon' ? '<p class="text-xs text-gray-600 mt-3">Further ahead: it drafts more straight away. Shorter: unreviewed drafts beyond the new window are archived.</p>' : ''}
      ${!blocked && ui.setting === 'content_suggestions' ? '<p class="text-xs text-gray-600 mt-3">It stops when your monthly tasks run out — you are never charged extra.</p>' : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-asp-go class="${copy.danger ? 'btn-destructive' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(copy.button)}</button>
        <button type="button" data-asp-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-asp-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-asp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-asp-go], [data-asp-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-asp-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-asp-go]')) return;
      setBusy(true);
      say(copy.busy);
      el.dispatchEvent(new CustomEvent('settings:change', {
        bubbles: true,
        detail: {
          setting: ui.setting, assistantId,
          days: ui.days ?? null, value: ui.value ?? null, enabled: ui.enabled ?? null, monthlyCap: ui.monthlyCap ?? null, frequency: ui.frequency ?? null,
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('assistant_settings_proposal', renderAssistantSettingsProposalCard);

  // ── Built-in: Rule Proposal Card (every structured chat) ──────────────────
  // { type: 'rule_proposal', action: 'add'|'edit'|'turn_off'|'turn_on'|'delete', assistantId, ruleId,
  //   currentText, ruleText, platform, platformLabel, isActive, scope: 'assistant'|'workspace', blocked, settled? }
  // scope 'workspace' (FR#10) = every assistant follows the rule; the card says so on every line.
  // A change to the assistant's Do's and don'ts, checked against content_rules by the orchestrator
  // (src/utils/chat-rules.ts). The click dispatches `rule:change`; chat-session.js calls
  // content-rules.ts — the endpoint the Do's and don'ts card uses.
  const RULE_COPY = {
    add: { head: 'Add a rule', button: 'Save rule', busy: 'Saving…' },
    edit: { head: 'Reword a rule', button: 'Save', busy: 'Saving…' },
    turn_off: { head: 'Switch a rule off', button: 'Switch off', busy: 'Switching off…' },
    turn_on: { head: 'Switch a rule back on', button: 'Switch on', busy: 'Switching on…' },
    delete: { head: 'Delete a rule', button: 'Delete rule', busy: 'Deleting…', danger: true },
  };

  // What the user did with a rule or goal card, saved on its chat message (chat-session.js → mentor.ts
  // card_outcome), so a later turn knows the card is settled (mentor-card-outcome.ts). Without it the
  // Business Mentor read a saved rule card as unanswered and said "you don't need to confirm the
  // earlier card" after it had been saved (staging, 2026-11-11). Fire-and-forget.
  const sendCardOutcome = (el, status, note) => el.dispatchEvent(new CustomEvent('mentor:cardOutcome', { bubbles: true, detail: { outcome: status, note: note || null } }));

  function renderRuleProposalCard(ui, esc) {
    const copy = RULE_COPY[ui.action];
    const assistantId = Number(ui.assistantId);
    if (!copy || !Number.isInteger(assistantId)) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const ruleNo = Number.isInteger(Number(ui.ruleId)) && ui.ruleId ? `#${Number(ui.ruleId)}` : '';
    const everyone = ui.scope === 'workspace';
    const afterNote = {
      add: everyone ? 'Every one of your assistants follows it from your next message.' : 'Your assistant follows it in everything it does from your next message.',
      edit: everyone ? 'This changes it for every assistant, from your next message.' : 'Your assistant follows it in everything it does from your next message.',
      turn_off: everyone ? 'It switches off for every assistant. It is kept, and can be switched back on any time.' : 'It is kept, and can be switched back on any time.',
      turn_on: everyone ? 'Every one of your assistants follows it again.' : '',
      delete: everyone ? 'This removes it for good, for every assistant. To stop it for now instead, switch it off.' : 'This removes it for good. To stop it for now instead, switch it off.',
    }[ui.action] || '';
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-xs text-gray-500 mt-2">Do’s and don’ts${ruleNo ? ` · rule ${ruleNo}` : ''}${everyone ? ' · <span class="font-bold text-sky-800">every assistant</span>' : ''}${ui.platformLabel ? ` · only for ${esc(ui.platformLabel)}` : ''}</p>
      ${ui.currentText ? `<p class="text-sm text-gray-700 mt-2 break-words"><span class="font-bold">${ui.action === 'edit' ? 'Now:' : 'Rule:'}</span> ${esc(ui.currentText)}</p>` : ''}
      ${ui.ruleText && (ui.action === 'add' || ui.action === 'edit') ? `<p class="text-sm text-gray-900 mt-1 break-words"><span class="font-bold">${ui.action === 'edit' ? 'After:' : 'Rule:'}</span> ${esc(ui.ruleText)}</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${!blocked && afterNote ? `<p class="text-xs text-gray-600 mt-3">${esc(afterNote)}</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-rp-go class="${copy.danger ? 'btn-destructive' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(copy.button)}</button>
        <button type="button" data-rp-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-rp-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-rp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-rp-go], [data-rp-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-rp-cancel]')) { setBusy(true); say('Left as it is.'); sendCardOutcome(el, 'not_now'); return; }
      if (!e.target.closest('[data-rp-go]')) return;
      setBusy(true);
      say(copy.busy);
      el.dispatchEvent(new CustomEvent('rule:change', {
        bubbles: true,
        detail: {
          action: ui.action, assistantId, ruleId: ui.ruleId ?? null, ruleText: ui.ruleText ?? null, platform: ui.platform ?? null,
          scope: everyone ? 'workspace' : 'assistant',
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); sendCardOutcome(el, 'applied', message); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
            sendCardOutcome(el, 'failed', error);
          },
        },
      }));
    });
    return el;
  }

  register('rule_proposal', renderRuleProposalCard);

  // ── Built-in: Goal Proposal Card (every structured chat) ──────────────────
  // { type: 'goal_proposal', action: 'create'|'update'|'delete', assistantId, goalId, metricKey,
  //   metricLabel, unit, current, proposed, targetValue, targetDate, title?, isPrimary?, blocked, settled? }
  // Checked with manage-goals.ts's own rules (src/utils/chat-goals.ts), realism included. The click
  // dispatches `goal:change`; chat-session.js calls manage-goals.ts as the Results tab does.
  const GOAL_COPY = {
    create: { head: 'Set a goal', button: 'Set goal', busy: 'Saving…' },
    update: { head: 'Change a goal', button: 'Save', busy: 'Saving…' },
    delete: { head: 'Delete a goal', button: 'Delete goal', busy: 'Deleting…', danger: true },
  };

  function renderGoalProposalCard(ui, esc) {
    const copy = GOAL_COPY[ui.action];
    const assistantId = Number(ui.assistantId);
    if (!copy || !Number.isInteger(assistantId)) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    // Set when the Business Mentor proposes it for another assistant (chat-goals.ts resolveTeamGoalProposal).
    const who = typeof ui.assistantName === 'string' && ui.assistantName.trim() ? ui.assistantName.trim() : '';
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${esc(copy.head)} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-xs text-gray-500 mt-2">${who ? `${esc(who)}’s ` : ''}Results tab${ui.goalId ? ` · goal #${Number(ui.goalId)}` : ''}${ui.metricLabel ? ` · ${esc(ui.metricLabel)}` : ''}</p>
      ${ui.current ? `<p class="text-sm text-gray-700 mt-2 break-words"><span class="font-bold">${ui.action === 'delete' ? 'Goal:' : 'Now:'}</span> ${esc(ui.current)}</p>` : ''}
      ${ui.proposed && ui.action !== 'delete' ? `<p class="text-sm text-gray-900 mt-1 break-words"><span class="font-bold">${ui.action === 'create' ? 'Goal:' : 'After:'}</span> ${esc(ui.proposed)}</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${!blocked && ui.action !== 'delete' ? `<p class="text-xs text-gray-600 mt-3">${who ? esc(who) : 'Your assistant'} steers what it drafts toward this from now on.</p>` : ''}
      ${!blocked && ui.action === 'delete' ? '<p class="text-xs text-gray-600 mt-3">This removes the goal and its progress for good.</p>' : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-gp-go class="${copy.danger ? 'btn-destructive' : 'btn-primary'} min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(copy.button)}</button>
        <button type="button" data-gp-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-gp-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-gp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-gp-go], [data-gp-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-gp-cancel]')) { setBusy(true); say('Left as it is.'); sendCardOutcome(el, 'not_now'); return; }
      if (!e.target.closest('[data-gp-go]')) return;
      setBusy(true);
      say(copy.busy);
      el.dispatchEvent(new CustomEvent('goal:change', {
        bubbles: true,
        detail: {
          action: ui.action, assistantId, goalId: ui.goalId ?? null, metricKey: ui.metricKey ?? null,
          targetValue: ui.targetValue ?? null, targetDate: ui.targetDate ?? null,
          // Stored cards drop undefined: absent = unchanged, null = clear the name.
          title: Object.prototype.hasOwnProperty.call(ui, 'title') ? ui.title : undefined,
          isPrimary: typeof ui.isPrimary === 'boolean' ? ui.isPrimary : undefined,
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Done.'); sendCardOutcome(el, 'applied', message); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
            sendCardOutcome(el, 'failed', error);
          },
        },
      }));
    });
    return el;
  }

  register('goal_proposal', renderGoalProposalCard);

  // ── Built-in: Schedule Proposal Card (Social Media / Blog Writer chats) ────
  // { type: 'schedule_proposal', assistantId, current, proposed, set, blocked, settled? }
  // `set` holds only the onboarding_context keys that change (src/utils/chat-schedule.ts). The click
  // dispatches `schedule:change`; chat-session.js reads the current context and saves it through
  // update-assistant-context.ts, as the Posting Schedule card does.
  function renderScheduleProposalCard(ui, esc) {
    const assistantId = Number(ui.assistantId);
    if (!Number.isInteger(assistantId) || !ui.set || typeof ui.set !== 'object') return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Posting schedule · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${ui.current ? `<p class="text-sm text-gray-700 mt-2 break-words"><span class="font-bold">Now:</span> ${esc(ui.current)}</p>` : ''}
      ${!blocked && ui.proposed ? `<p class="text-sm text-gray-900 mt-1 break-words"><span class="font-bold">After:</span> ${esc(ui.proposed)}</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${!blocked ? '<p class="text-xs text-gray-600 mt-3">New drafts follow it from now on. Posts already booked keep their times.</p>' : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-sp-go class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Save schedule</button>
        <button type="button" data-sp-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-sp-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-sp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-sp-go], [data-sp-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-sp-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-sp-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('schedule:change', {
        bubbles: true,
        detail: {
          assistantId, set: ui.set,
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Saved.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('schedule_proposal', renderScheduleProposalCard);

  // ── Built-in: Platforms Proposal Card (chats whose Connections card has the switches) ────
  // { type: 'platforms_proposal', assistantId, nowOn, afterOn, changes, before, linked, codes, blocked, settled? }
  // Built by src/utils/chat-platforms.ts. The click dispatches `platforms:change`; chat-session.js
  // saves the lists through update-assistant-context.ts, as the "Use for this assistant" switch does.
  function renderPlatformsProposalCard(ui, esc) {
    const assistantId = Number(ui.assistantId);
    if (!Number.isInteger(assistantId) || !Array.isArray(ui.linked)) return null;
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const list = (a) => (Array.isArray(a) && a.length ? a.map((x) => esc(String(x))).join(', ') : 'none');
    const changes = Array.isArray(ui.changes) ? ui.changes : [];
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Where I post · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${!blocked && changes.length ? `<ul class="mt-2 space-y-1">${changes.map((c) => `<li class="text-sm text-gray-900 break-words"><span class="font-bold">${c.on ? 'Turn on' : 'Turn off'}:</span> ${esc(String(c.platform))}</li>`).join('')}</ul>` : ''}
      <p class="text-sm text-gray-700 mt-2 break-words"><span class="font-bold">On now:</span> ${list(ui.nowOn)}</p>
      ${!blocked ? `<p class="text-sm text-gray-900 mt-1 break-words"><span class="font-bold">After:</span> ${list(ui.afterOn)}</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${!blocked ? '<p class="text-xs text-gray-600 mt-3">New drafts follow this from now on. Posts already drafted or booked keep their place.</p>' : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-pp-go class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Save</button>
        <button type="button" data-pp-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-pp-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-pp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-pp-go], [data-pp-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-pp-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-pp-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('platforms:change', {
        bubbles: true,
        detail: {
          assistantId, before: ui.before || [], linked: ui.linked, codes: ui.codes || [],
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Saved.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('platforms_proposal', renderPlatformsProposalCard);

  // ── Built-in: Site Directory Card (every structured chat) ────────────────────────────────
  // { type: 'site_directory', action: 'refresh'|'exclude'|'include', path, pageTitle, sourceUrl, blocked, settled? }
  // Built by src/utils/chat-site-directory.ts. The click POSTs to site-directory.ts — the same action
  // as Business Information ▸ Website Pages (docs/site-directory-plan.md §7).
  function renderSiteDirectoryCard(ui, esc) {
    const action = ui.action === 'exclude' || ui.action === 'include' ? ui.action : 'refresh';
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const page = ui.pageTitle ? `${esc(String(ui.pageTitle))} <span class="text-gray-500">(${esc(String(ui.path || ''))})</span>` : esc(String(ui.path || ''));
    const what = action === 'refresh'
      ? `Re-read ${ui.sourceUrl ? esc(String(ui.sourceUrl)) : 'your website'} so every assistant has its current pages.`
      : action === 'exclude' ? `Leave out ${page} — no assistant will link to it or read it.` : `Put back ${page} — assistants can link to it again.`;
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Website pages · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-sm text-gray-900 mt-2 break-words">${what}</p>
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked || ui.settled ? '' : `<button type="button" data-sd-go class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${action === 'refresh' ? 'Re-read my site' : action === 'exclude' ? 'Leave it out' : 'Put it back'}</button>
        <button type="button" data-sd-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-sd-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-sd-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-sd-go], [data-sd-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-sd-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-sd-go]')) return;
      setBusy(true);
      say(action === 'refresh' ? 'Starting…' : 'Saving…');
      try {
        const res = await fetch('/.netlify/functions/site-directory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(action === 'refresh' ? { action } : { action, path: ui.path }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'That didn’t work — please try again.');
        say(action === 'refresh'
          ? (data.status === 'reading' ? 'Reading your site now — it takes a minute or two. See Business Information ▸ Website Pages.' : `Done — ${Array.isArray(data.pages) ? data.pages.length : 0} pages read.`)
          : action === 'exclude' ? 'Left out. Assistants won’t use that page.' : 'Put back.');
      } catch (err) {
        setBusy(false);
        say(err && err.message ? err.message : 'That didn’t work — please try again.', 'error');
      }
    });
    return el;
  }

  register('site_directory', renderSiteDirectoryCard);

  // ── Built-in: Search Terms Card (Business Mentor + Blog Writer) ────────────────────────────
  // { type: 'search_terms', action: 'add'|'approve'|'approve_all'|'remove'|'suggest', term, termId, region,
  //   regionName, count, blocked, settled? }
  // Built by src/utils/chat-search-terms-card.ts. The click POSTs to search-trends.ts — the same action as
  // Business Information ▸ What People Search (docs/google-trends-plan.md Phase 2).
  function renderSearchTermsCard(ui, esc) {
    const actions = ['add', 'approve', 'approve_all', 'remove', 'suggest', 'lookup'];
    const action = actions.indexOf(ui.action) >= 0 ? ui.action : 'add';
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const term = `“${esc(String(ui.term || ''))}”`;
    const where = ui.regionName ? ` in ${esc(String(ui.regionName))}` : '';
    const what = action === 'add' ? `Track ${term}${where} on Google Trends, so your assistants can plan for its busy months.`
      : action === 'approve' ? `Approve ${term}${where} — tracking starts and its first data arrives within a day.`
      : action === 'approve_all' ? `Approve all ${Number(ui.count) || 0} suggested search terms.`
      : action === 'remove' ? `Stop tracking ${term}${where}.`
      : action === 'lookup' ? `Check ${term}${where} on Google Trends now, without adding it to your list.`
      : 'Suggest search terms from your business details. They’re saved as suggestions for you to approve.';
    const label = { add: 'Track it', approve: 'Approve', approve_all: 'Approve all', remove: 'Stop tracking', suggest: 'Suggest terms', lookup: 'Look it up' }[action];
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">Search terms · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      <p class="text-sm text-gray-900 mt-2 break-words">${what}</p>
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked || ui.settled ? '' : `<button type="button" data-st-go class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${label}</button>
        <button type="button" data-st-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-st-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-st-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-st-go], [data-st-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-st-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-st-go]')) return;
      setBusy(true);
      say(action === 'suggest' ? 'Thinking…' : 'Saving…');
      const body = action === 'add' || action === 'lookup' ? { action, term: ui.term, region: ui.region || undefined }
        : action === 'approve' || action === 'remove' ? { action, termId: ui.termId }
        : { action };
      try {
        const res = await fetch('/.netlify/functions/search-trends', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'That didn’t work — please try again.');
        say(action === 'suggest'
          ? (data.added && data.added.length ? `Suggested: ${data.added.join(', ')}. Approve them in Business Information ▸ What People Search.` : 'Nothing new to suggest.')
          : action === 'lookup'
            ? (data.deferred ? (data.message || 'Added as a suggestion.') : (data.summary ? `${data.summary} (Relative interest from Google Trends — never a number of searches.)` : 'No data came back for that term.'))
            : (data.message || 'Done.'));
      } catch (err) {
        setBusy(false);
        say(err && err.message ? err.message : 'That didn’t work — please try again.', 'error');
      }
    });
    return el;
  }

  register('search_terms', renderSearchTermsCard);

  // ── Built-in: Library Proposal Cards (Support Agent's Knowledge Base; Social / Blog Inspo) ────
  // { type: 'kb_article_proposal', assistantId, title, content, blocked, settled? }
  // { type: 'inspo_proposal', assistantId, kind: 'text'|'url', title, body, url, note, blocked, settled? }
  // Built by src/utils/chat-library.ts. The card shows EXACTLY what will be saved; the click dispatches
  // `library:add` and chat-session.js POSTs it to kb-articles.ts / inspo-items.ts as the tab's Save does.
  function renderLibraryProposalCard(ui, esc) {
    const assistantId = Number(ui.assistantId);
    if (!Number.isInteger(assistantId)) return null;
    const isKb = ui.type === 'kb_article_proposal';
    const blocked = typeof ui.blocked === 'string' && ui.blocked ? ui.blocked : '';
    const text = isKb ? String(ui.content || '') : String(ui.body || '');
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${isKb ? 'Knowledge Base' : 'Inspo'} · ${ui.settled ? 'Earlier request' : blocked ? 'Can’t be done' : 'Needs your OK'}</p>
      ${ui.title ? `<p class="text-sm font-bold text-gray-900 mt-2 break-words">${esc(String(ui.title))}</p>` : ''}
      ${!isKb && ui.kind === 'url' && ui.url ? `<p class="text-sm text-gray-700 mt-1 break-all">${esc(String(ui.url))}</p>` : ''}
      ${text ? `<div class="mt-2 max-h-48 overflow-y-auto rounded-lg bg-gray-50 border border-gray-100 p-3 text-sm text-gray-800 whitespace-pre-wrap break-words">${esc(text)}</div>` : ''}
      ${!isKb && ui.note ? `<p class="text-sm text-gray-700 mt-2 break-words"><span class="font-bold">What you like about it:</span> ${esc(String(ui.note))}</p>` : ''}
      ${blocked ? `<p class="text-sm ${ui.settled ? 'text-gray-600' : 'text-amber-800'} mt-3">${esc(blocked)}</p>` : ''}
      ${!blocked ? `<p class="text-xs text-gray-600 mt-3">${isKb ? 'I answer from this once it’s saved. You can edit or remove it in the Knowledge Base tab.' : (ui.kind === 'url' ? 'I read the page once it’s saved, then apply what I learn to every draft. You can edit or remove it in the Inspo tab.' : 'I apply this to every draft once it’s saved. You can edit or remove it in the Inspo tab.')}</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${blocked ? '' : `<button type="button" data-lp-go class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${isKb ? 'Add article' : 'Add to Inspo'}</button>
        <button type="button" data-lp-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-lp-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-lp-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-lp-go], [data-lp-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-lp-cancel]')) { setBusy(true); say('Left as it is.'); return; }
      if (!e.target.closest('[data-lp-go]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('library:add', {
        bubbles: true,
        detail: {
          assistantId, which: isKb ? 'kb' : 'inspo', title: ui.title || '', content: ui.content || '',
          kind: ui.kind, body: ui.body || '', url: ui.url || '', note: ui.note || '',
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Saved.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('kb_article_proposal', renderLibraryProposalCard);
  register('inspo_proposal', renderLibraryProposalCard);
  register('SocialPostDraftCard', renderSocialPostDraftCard);

  // ── Built-in: Blog Post Draft Card ──────────────────────────────────────────
  // Renderer for the blog_writer route's wire shape (chat-orchestrator.ts, normalised by
  // src/utils/blog-chat-draft.ts): { type: 'blog_post_draft', title, bodyMarkdown, tags }.
  //
  // The ONE drafting card whose content is not already saved when it appears. The social draft
  // card shows a post the orchestrator has already written to scheduled_posts; this one holds the
  // only copy of a whole article, and pressing "Save this draft" is what creates the row. So the
  // card has to say that plainly BEFORE the buttons — a user who assumes it is filed and closes
  // the chat loses the piece — and the wording after a save has to name where it went.
  //
  // Indigo, like the two proposal cards: in this transcript's visual language indigo means "your
  // decision", emerald means "done". Discarding is a real choice here, not a dismissal of a card.
  //
  // Save dispatches a bubbling 'blog:createDraft' CustomEvent — chat-session.js owns the call
  // because it is what holds the assistantId the post must belong to; the renderer only ever
  // receives `ui`. detail.respond carries the outcome back, because a create can fail and a card
  // that always claims success is worse than no card at all.
  function renderBlogPostDraftCard(ui, esc) {
    const bodyMarkdown = typeof ui.bodyMarkdown === 'string' ? ui.bodyMarkdown.trim() : '';
    if (!bodyMarkdown) return null;                 // nothing written — fall back to text-only
    const title = typeof ui.title === 'string' && ui.title.trim() ? ui.title.trim() : 'Untitled draft';
    // Strip a leading hash for display: the normaliser (src/utils/blog-chat-draft.ts) already does
    // it server-side, but the same rendering path also has to survive whatever a transcript
    // stored before that normaliser existed.
    const tags = (Array.isArray(ui.tags) ? ui.tags : [])
      .filter((t) => typeof t === 'string' && t.trim())
      .map((t) => t.trim().replace(/^#/, ''))
      .filter((t, i, all) => t && all.indexOf(t) === i);
    const words = bodyMarkdown.split(/\s+/).filter(Boolean).length;

    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <div class="flex items-start gap-3 mb-3">
        <div class="w-10 h-10 bg-indigo-100 rounded-lg flex items-center justify-center text-xl shrink-0">📝</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase" data-bpd-eyebrow>Blog draft · Not saved yet</p>
          <p class="font-bold text-gray-900 break-words">${esc(title)}</p>
        </div>
      </div>

      <div class="bg-white border border-indigo-100 rounded-lg p-3 mb-3 max-h-64 overflow-y-auto">
        <p class="text-sm text-gray-700 whitespace-pre-wrap break-words">${esc(bodyMarkdown)}</p>
      </div>

      <div class="flex flex-wrap items-center gap-1.5 mb-3">
        <span class="text-[11px] font-semibold text-gray-500">${esc(String(words))} words</span>
        ${tags.map((t) => `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white text-indigo-700 border border-indigo-200">${esc(t)}</span>`).join('')}
      </div>

      <div class="flex items-center gap-2" data-bpd-actions>
        <button type="button" data-bpd-save
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Save this draft
        </button>
        <button type="button" data-bpd-discard
          class="btn-destructive px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Discard
        </button>
      </div>
      <p class="mt-2 text-xs font-semibold text-indigo-700" data-bpd-status>Saving keeps it as a draft you can edit, schedule or publish. Discarding throws it away.</p>
    `;

    const status = el.querySelector('[data-bpd-status]');
    function say(text, tone) {
      status.textContent = text;
      status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`;
    }
    function setBusy(busy) {
      el.querySelectorAll('[data-bpd-save], [data-bpd-discard]').forEach((b) => { b.disabled = busy; });
    }

    // The eyebrow is a claim about where this article is, and it is the first thing read. Leaving
    // it on "Not saved yet" above a line saying it saved is the same contradiction this card
    // exists to prevent, one paragraph higher up.
    function setEyebrow(text) {
      const eyebrow = el.querySelector('[data-bpd-eyebrow]');
      if (eyebrow) eyebrow.textContent = text;
    }

    el.addEventListener('click', (e) => {
      const save = e.target.closest('[data-bpd-save]');
      const discard = e.target.closest('[data-bpd-discard]');
      if (!save && !discard) return;

      if (discard) {
        // The article stays on screen — only the choice goes away. It is still in the transcript,
        // and "discard" here means "don't file it", not "delete the conversation".
        setBusy(true);
        setEyebrow('Blog draft · Discarded');
        say('Discarded — nothing was saved. Ask me for another angle any time.');
        return;
      }

      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('blog:createDraft', {
        bubbles: true,
        detail: {
          title,
          bodyMarkdown,
          tags: tags.map((t) => t.trim()),
          // Re-enabling on failure is the point: this card holds the only copy of the article, so
          // a transient error must never strand it behind two dead buttons.
          respond({ ok, deduped, error }) {
            if (ok) {
              setEyebrow('Blog draft · Saved');
              // "Blogs" and "Blog Studio" are the REAL names of those surfaces
              // (assistant-dashboard-registry.js blog_writer.reviewQueue.label, and the detail
              // page's primary button). Pinned by tests/chat-blog-draft.test.ts so this sentence
              // cannot drift off the tab it names.
              say(deduped
                ? 'Already saved — it is in your Blogs tab.'
                : 'Saved to your Blogs tab — open it in Blog Studio to edit, schedule or publish it.');
              return;
            }
            setBusy(false);
            setEyebrow('Blog draft · Not saved yet');
            say(error || 'Could not save that draft — please try again.', 'error');
          },
        },
      }));
    });

    return el;
  }

  // ── Built-in: Newsletter Issue Draft Card ───────────────────────────────────
  // Renderer for the newsletter_editor route's wire shape (chat-orchestrator.ts, normalised by
  // src/utils/newsletter-chat-draft.ts): { type: 'newsletter_issue_draft', subject, preheader,
  // bodyMarkdown, warnings }.
  //
  // Same contract as the blog card and for the same reason — it holds the only copy of the issue
  // until Save is pressed — with one addition: `warnings`. The normaliser strips personalisation
  // tags the send worker could not resolve, and a card that edited someone's copy silently would
  // be worse than one that refused it.
  function renderNewsletterIssueDraftCard(ui, esc) {
    const bodyMarkdown = typeof ui.bodyMarkdown === 'string' ? ui.bodyMarkdown.trim() : '';
    if (!bodyMarkdown) return null;
    const subject = typeof ui.subject === 'string' && ui.subject.trim() ? ui.subject.trim() : 'Untitled email';
    const preheader = typeof ui.preheader === 'string' ? ui.preheader.trim() : '';
    const warnings = (Array.isArray(ui.warnings) ? ui.warnings : []).filter((w) => typeof w === 'string' && w.trim());
    const words = bodyMarkdown.split(/\s+/).filter(Boolean).length;
    // A send time the assistant has PROPOSED (src/utils/newsletter-chat-draft.ts validated the
    // shape). It adds a button; it does not schedule anything. The bare wall-clock is shown back
    // verbatim and never reformatted through Date(), which would silently re-read it in whatever
    // timezone this browser happens to be set to — the exact bug newsletter-send-time.sql fixed.
    const sendAt = typeof ui.sendAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(ui.sendAt) ? ui.sendAt : '';
    const sendAtLabel = sendAt ? sendAt.replace('T', ' at ') : '';

    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-md';
    el.innerHTML = `
      <div class="flex items-start gap-3 mb-3">
        <div class="w-10 h-10 bg-indigo-100 rounded-lg flex items-center justify-center text-xl shrink-0">✉️</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase" data-nid-eyebrow>Email draft · Not saved yet</p>
          <p class="font-bold text-gray-900 break-words">${esc(subject)}</p>
          ${preheader ? `<p class="text-xs text-gray-500 break-words">${esc(preheader)}</p>` : ''}
        </div>
      </div>

      <div class="bg-white border border-indigo-100 rounded-lg p-3 mb-3 max-h-64 overflow-y-auto">
        <p class="text-sm text-gray-700 whitespace-pre-wrap break-words">${esc(bodyMarkdown)}</p>
      </div>

      <div class="flex flex-wrap items-center gap-1.5 mb-3">
        <span class="text-[11px] font-semibold text-gray-500">${esc(String(words))} words</span>
      </div>

      ${warnings.length ? `<div class="bg-amber-50 border border-amber-200 rounded-lg p-2.5 mb-3">
        <p class="text-[11px] font-bold text-amber-900 mb-0.5">We tidied this before showing it</p>
        <ul class="text-[11px] text-amber-900 list-disc pl-4">${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
      </div>` : ''}

      <div class="flex flex-wrap items-center gap-2" data-nid-actions>
        <button type="button" data-nid-save
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Save this draft
        </button>
        ${sendAt ? `<button type="button" data-nid-schedule
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Save and schedule
        </button>` : ''}
        <button type="button" data-nid-discard
          class="btn-destructive px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
          Discard
        </button>
      </div>
      <p class="mt-2 text-xs font-semibold text-indigo-700" data-nid-status>${sendAt
        ? `Saving keeps it as a draft. <span class="font-bold">Save and schedule</span> also approves it and sets it to go out on ${esc(sendAtLabel)}, your time — approving records that you have read it.`
        : 'Saving keeps it as a draft you can edit and send later. Nothing is sent to anyone until you approve it in the Studio.'}</p>
    `;

    const status = el.querySelector('[data-nid-status]');
    function say(text, tone) {
      status.textContent = text;
      status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`;
    }
    function setBusy(busy) {
      el.querySelectorAll('[data-nid-save], [data-nid-discard]').forEach((b) => { b.disabled = busy; });
    }
    function setEyebrow(text) {
      const eyebrow = el.querySelector('[data-nid-eyebrow]');
      if (eyebrow) eyebrow.textContent = text;
    }

    el.addEventListener('click', async (e) => {
      const save = e.target.closest('[data-nid-save]');
      const schedule = e.target.closest('[data-nid-schedule]');
      const discard = e.target.closest('[data-nid-discard]');
      if (!save && !discard && !schedule) return;

      if (discard) {
        setBusy(true);
        setEyebrow('Email draft · Discarded');
        say('Discarded — nothing was saved. Ask me for another angle any time.');
        return;
      }

      // ⚠️ Scheduling is the decision to email real people on a date, so it is confirmed even
      // though the whole issue is on screen above the button. Saving is not — a draft harms nobody.
      if (schedule && typeof window.confirmModal === 'function') {
        const ok = await window.confirmModal(
          `This approves the email and sets it to send on ${sendAtLabel}, in your business's timezone. It goes to everyone subscribed unless you change that in the Studio first. Approving records that you have read it.`,
          { title: 'Approve and schedule?', confirmLabel: 'Approve and schedule', confirmColor: '#059669' });
        if (!ok) return;
      }

      setBusy(true);
      say(schedule ? 'Saving and scheduling…' : 'Saving…');
      el.dispatchEvent(new CustomEvent('newsletter:createDraft', {
        bubbles: true,
        detail: {
          subject,
          preheader,
          bodyMarkdown,
          // Only present when the SCHEDULE button was the one pressed: saving from the plain button
          // must never schedule, even on a card that carries a proposed time.
          scheduleFor: schedule ? sendAt : null,
          // Re-enabling on failure is the point: this card holds the only copy of the issue, so a
          // transient error must never strand it behind two dead buttons.
          respond({ ok, deduped, error, scheduled, scheduleError }) {
            if (ok) {
              setEyebrow(scheduled ? 'Email draft · Scheduled' : 'Email draft · Saved');
              // "Issues" and "Email Studio" are the REAL names of those surfaces
              // (assistant-dashboard-registry.js newsletter_editor.hubTab.label and the detail
              // page's primary button), pinned by tests so this sentence cannot drift off them.
              if (scheduled) {
                say(`Approved and scheduled for ${sendAtLabel}, your time. You can still change or cancel it in the Email Studio until it starts sending.`);
                return;
              }
              // ⚠️ A half-success is reported as one. The issue IS saved; only the scheduling was
              // refused (almost always because approving needs an owner or an admin), and a card
              // that said "could not save" would send them looking for a draft that is right there.
              if (scheduleError) {
                say(`Saved to your Emails tab, but not scheduled: ${scheduleError}`, 'error');
                return;
              }
              say(deduped
                ? 'Already saved — it is in your Emails tab.'
                : 'Saved to your Emails tab — open it in the Email Studio to edit, choose who it goes to, and send it.');
              return;
            }
            setBusy(false);
            setEyebrow('Email draft · Not saved yet');
            say(error || 'Could not save that draft — please try again.', 'error');
          },
        },
      }));
    });

    return el;
  }

  register('newsletter_issue_draft', renderNewsletterIssueDraftCard);
  register('NewsletterIssueDraftCard', renderNewsletterIssueDraftCard);

  // ── Built-in: Newsletter Campaign Draft Card ────────────────────────────────
  // Renderer for a campaign — an ordered series of emails — from the same route, normalised by
  // src/utils/newsletter-campaign-chat-draft.ts: { type: 'newsletter_campaign_draft', stage, name,
  // campaignType, goal, audience, trigger, tone, newsletters[], warnings }.
  //
  // TWO STAGES, ONE CARD. A 'plan' is the outline the assistant proposes before writing anything,
  // and it has NO buttons: there is nothing to keep yet, and a Save on an outline would file five
  // empty emails. A 'draft' has every email written and offers Save / Discard.
  //
  // WHERE SAVE GOES depends on the trigger, and the card says which before it is pressed:
  //  • 'subscribed' → the welcome sequence (newsletter-sequences importCampaign). Stays OFF.
  //  • anything else → one draft issue per email (newsletter-issues createCampaign), because the
  //    platform cannot see a renewal date or a cancellation, so nothing could start it.
  const CAMPAIGN_TYPE_LABELS = {
    onboarding: 'Onboarding', renewal: 'Renewal', upgrade: 'Upgrade', winback: 'Win-back',
    reengagement: 'Re-engagement', launch: 'Launch', custom: 'Custom',
  };

  function renderNewsletterCampaignDraftCard(ui, esc) {
    const emails = (Array.isArray(ui.newsletters) ? ui.newsletters : []).filter((n) => n && typeof n === 'object');
    if (!emails.length) return null;
    const isDraft = ui.stage === 'draft' && emails.every((n) => typeof n.bodyMarkdown === 'string' && n.bodyMarkdown.trim());
    const trigger = ui.trigger && typeof ui.trigger === 'object' ? ui.trigger : {};
    // Re-derived rather than trusted, same as the server: 'subscribed' (the welcome sequence) and
    // 'form' (an email flow a sign-up form starts) start by themselves; anything else does not.
    // ⚠️ The model's guess is only the STARTING choice for an automatic series. It once filed a
    // "beta testers" campaign as the welcome sequence — Save then tried to overwrite the LIVE
    // waitlist welcome sequence, and the user had no way to say "no, this is for a form". The card
    // now asks (data-ncd-who), and everything below reads the current answer.
    // 'first_order' (online shop slice 4b): a shop buyer who ticked "Send me news" paying for their first order.
    let event = trigger.event === 'subscribed' || trigger.event === 'form' || trigger.event === 'first_order' || trigger.event === 'segment' ? trigger.event : 'custom';
    const automatic = event !== 'custom';
    let isForm = event === 'form';
    let isFirstOrder = event === 'first_order';
    // 'segment': joining one of their segments or tags starts it. The card asks which, from their real list.
    let isSegment = event === 'segment';
    let segmentId = isSegment ? Number(trigger.segmentId) || null : null;
    const whoName = `ncd-who-${Math.random().toString(36).slice(2, 9)}`;
    const name = typeof ui.name === 'string' && ui.name.trim() ? ui.name.trim() : 'Email sequence';
    const goal = typeof ui.goal === 'string' ? ui.goal.trim() : '';
    const warnings = (Array.isArray(ui.warnings) ? ui.warnings : []).filter((w) => typeof w === 'string' && w.trim());
    const lastDay = Number(emails[emails.length - 1].sendDay) || 1;
    const typeLabel = CAMPAIGN_TYPE_LABELS[ui.campaignType] || 'Custom';
    const n = emails.length;
    const saveLabelFor = () => isForm ? 'Save as form email flow' : isFirstOrder ? 'Save as first-order email flow' : isSegment ? 'Save as segment email flow' : automatic ? 'Save as email flow' : `Save as ${n} draft ${n === 1 ? 'email' : 'emails'}`;
    const startsLabelFor = () => isForm ? 'Starts when someone fills in a form' : isFirstOrder ? 'Starts after a shop buyer’s first order' : isSegment ? 'Starts when someone joins a segment or tag' : 'Starts when someone subscribes';
    const statusFor = () => isForm
      ? 'Saving creates this email flow under Email Flows in the Email Studio, switched off. Link it to a sign-up form in Audience → Sign-up forms, then turn it on — nobody is emailed by saving.'
      : isFirstOrder
        ? 'Saving creates this email flow under Email Flows in the Email Studio, switched off. Once on, it goes to shop buyers who tick “Send me news” at checkout, after their first order — nobody is emailed by saving.'
      : isSegment
        ? 'Saving creates this email flow under Email Flows in the Email Studio, switched off. Once on, it goes to people who join the segment or get the tag you chose — nobody is emailed by saving.'
      : automatic
        ? 'Saving makes this a new email flow for everyone who subscribes, under Email Flows in the Email Studio. It stays switched off until you turn it on there — nobody is emailed by saving.'
        : 'Saving puts each email in your Emails tab as a draft. Nothing is sent to anyone: you send each one to the right people on the right day from the Email Studio.';
    const eyebrow = (s) => `${isDraft ? 'Email flow draft' : 'Email flow plan'} · ${s}`;

    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-lg';
    el.innerHTML = `
      <div class="flex items-start gap-3 mb-3">
        <div class="w-10 h-10 bg-indigo-100 rounded-lg flex items-center justify-center text-xl shrink-0">📬</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase" data-ncd-eyebrow>${esc(eyebrow(isDraft ? 'Not saved yet' : 'Not written yet'))}</p>
          <p class="font-bold text-gray-900 break-words">${esc(name)}</p>
          ${goal ? `<p class="text-xs text-gray-500 break-words">Goal: ${esc(goal)}</p>` : ''}
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-1.5 mb-3">
        <span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white border border-indigo-200 text-indigo-700">${esc(typeLabel)}</span>
        <span class="text-[11px] font-semibold text-gray-500">${esc(`${n} ${n === 1 ? 'email' : 'emails'} over ${lastDay} ${lastDay === 1 ? 'day' : 'days'}`)}</span>
        ${automatic
          ? `<span data-ncd-starts class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-emerald-50 border-emerald-200 text-emerald-800">${esc(startsLabelFor())}</span>`
          : '<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-amber-50 border-amber-200 text-amber-900">Won’t start by itself</span>'}
      </div>
      ${trigger.description ? `<p class="text-xs text-gray-600 mb-3 break-words">Who it’s for: ${esc(trigger.description)}</p>` : ''}
      ${automatic && isDraft ? `<fieldset class="bg-white border border-indigo-100 rounded-lg p-3 mb-3" data-ncd-who>
        <legend class="text-[11px] font-bold text-gray-700 px-1">Who gets these emails?</legend>
        <label class="flex items-start gap-2 text-sm text-gray-800 cursor-pointer mb-1.5">
          <input type="radio" name="${whoName}" value="form" class="mt-1" ${isForm ? 'checked' : ''}>
          <span>Only people who fill in a particular sign-up form <span class="text-gray-500">— e.g. beta testers. You link the form afterwards.</span></span>
        </label>
        <label class="flex items-start gap-2 text-sm text-gray-800 cursor-pointer mb-1.5">
          <input type="radio" name="${whoName}" value="subscribed" class="mt-1" ${isForm || isFirstOrder || isSegment ? '' : 'checked'}>
          <span>Everyone who joins your list <span class="text-gray-500">— saved as a new email flow; your current one is not touched.</span></span>
        </label>
        <label class="flex items-start gap-2 text-sm text-gray-800 cursor-pointer mb-1.5">
          <input type="radio" name="${whoName}" value="segment" class="mt-1" ${isSegment ? 'checked' : ''}>
          <span>People in a segment or tag <span class="text-gray-500">— starts when they join it, as they sign up or later.</span></span>
        </label>
        <select data-ncd-segment aria-label="Segment or tag" class="w-full px-2 py-1.5 mb-1.5 rounded-lg border border-gray-300 text-sm bg-white" ${isSegment ? '' : 'style="display:none"'}><option value="">Loading…</option></select>
        <label class="flex items-start gap-2 text-sm text-gray-800 cursor-pointer">
          <input type="radio" name="${whoName}" value="first_order" class="mt-1" ${isFirstOrder ? 'checked' : ''}>
          <span>Shop buyers, after their first order <span class="text-gray-500">— only those who tick “Send me news” at checkout.</span></span>
        </label>
      </fieldset>` : ''}

      <ol class="space-y-2 mb-3">
        ${emails.map((e, i) => {
          const cta = e.callToAction && typeof e.callToAction === 'object' && e.callToAction.label ? e.callToAction : null;
          const body = typeof e.bodyMarkdown === 'string' ? e.bodyMarkdown.trim() : '';
          return `<li class="bg-white border border-indigo-100 rounded-lg p-3">
            <div class="flex items-start gap-2">
              <span class="shrink-0 text-[11px] font-black px-2 py-0.5 rounded bg-indigo-600 text-white">Day ${esc(String(Number(e.sendDay) || i + 1))}</span>
              <div class="min-w-0">
                <p class="text-[11px] font-bold text-indigo-700 uppercase tracking-wider">Email ${i + 1}${e.role ? ` · ${esc(e.role)}` : ''}</p>
                <p class="text-sm font-bold text-gray-900 break-words">${esc(e.subject || `Email ${i + 1}`)}</p>
                ${e.preheader ? `<p class="text-xs text-gray-500 break-words">${esc(e.preheader)}</p>` : ''}
                ${cta ? `<p class="text-[11px] text-gray-600 mt-1">Asks them to: <span class="font-bold">${esc(cta.label)}</span>${cta.url ? '' : ' <span class="text-amber-700 font-bold">· needs a link</span>'}</p>` : ''}
              </div>
            </div>
            ${body ? `<details class="mt-2">
              <summary class="text-xs font-bold text-indigo-700 cursor-pointer">Read email ${i + 1}</summary>
              <p class="mt-2 text-sm text-gray-700 whitespace-pre-wrap break-words max-h-64 overflow-y-auto">${esc(body)}</p>
            </details>` : ''}
          </li>`;
        }).join('')}
      </ol>

      ${warnings.length ? `<div class="bg-amber-50 border border-amber-200 rounded-lg p-2.5 mb-3">
        <p class="text-[11px] font-bold text-amber-900 mb-0.5">We tidied this before showing it</p>
        <ul class="text-[11px] text-amber-900 list-disc pl-4">${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
      </div>` : ''}

      ${isDraft ? `<div class="flex flex-wrap items-center gap-2" data-ncd-actions>
        <button type="button" data-ncd-save
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(saveLabelFor())}</button>
        <button type="button" data-ncd-discard
          class="btn-destructive px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Discard</button>
      </div>` : ''}
      <p class="mt-2 text-xs font-semibold text-indigo-700" data-ncd-status>${!isDraft
        ? 'This is the plan, not the emails yet. Tell me what to change — more or fewer emails, different days — or say “write it” and I’ll draft every one.'
        : esc(statusFor())}</p>
    `;
    if (!isDraft) return el;

    const status = el.querySelector('[data-ncd-status]');
    function say(text, tone) {
      status.textContent = text;
      status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`;
    }
    function setBusy(busy) {
      el.querySelectorAll('[data-ncd-save], [data-ncd-discard]').forEach((b) => { b.disabled = busy; });
    }
    function setEyebrow(text) {
      const node = el.querySelector('[data-ncd-eyebrow]');
      if (node) node.textContent = eyebrow(text);
    }

    const segSel = el.querySelector('[data-ncd-segment]');
    let segmentsAsked = false;
    async function loadSegments() {
      if (segmentsAsked || !segSel) return;
      segmentsAsked = true;
      try {
        const res = await fetch('/.netlify/functions/audience-segments', { credentials: 'same-origin' });
        if (!res.ok) throw new Error();
        const list = (await res.json()).segments || [];
        const group = (label, items) => items.length ? `<optgroup label="${label}">${items.map((s) => `<option value="${Number(s.id)}">${esc(s.name)}</option>`).join('')}</optgroup>` : '';
        segSel.innerHTML = `<option value="">${list.length ? 'Choose a segment or tag…' : 'No segments or tags yet — make one on the Audience page'}</option>`
          + group('Segments', list.filter((s) => s.kind !== 'tag')) + group('Tags', list.filter((s) => s.kind === 'tag'));
        // The assistant's suggestion counts only when it is really one of theirs.
        segSel.value = list.some((s) => s.id === segmentId) ? String(segmentId) : '';
      } catch {
        segmentsAsked = false;
        segSel.innerHTML = '<option value="">Could not load your segments — choose this option again to retry</option>';
      }
      segmentId = Number(segSel.value) || null;
    }
    if (isSegment) loadSegments();

    function dispatchSave() {
      if (isSegment && !segmentId) { say('Choose the segment or tag that receives these emails.', 'error'); return; }
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('newsletter:createCampaign', {
        bubbles: true,
        detail: {
          name,
          trigger: isSegment ? { event, segmentId } : { event },
          newsletters: emails.map((e) => ({
            subject: e.subject, preheader: e.preheader || '', bodyMarkdown: e.bodyMarkdown,
            delayDaysAfterPrevious: Number(e.delayDaysAfterPrevious) || 0,
          })),
          // Re-enabling on every failure is the point: this card holds the only copy.
          async respond({ ok, deduped, error, stepCount, created }) {
            if (ok) {
              setEyebrow('Saved');
              if (isForm) {
                say(deduped
                  ? 'Already saved — it is under Email Flows in the Email Studio.'
                  : `Saved as an email flow — ${stepCount || n} emails, switched off. Link it to a sign-up form in Audience → Sign-up forms, then turn it on under Email Flows.`);
              } else if (isSegment) {
                say(deduped
                  ? 'Already saved — it is under Email Flows in the Email Studio.'
                  : `Saved as an email flow for that segment or tag — ${stepCount || n} emails, switched off. Turn it on under Email Flows in the Email Studio when you are ready.`);
              } else if (isFirstOrder) {
                say(deduped
                  ? 'Already saved — it is under Email Flows in the Email Studio.'
                  : `Saved as a first-order email flow — ${stepCount || n} emails, switched off. Turn it on under Email Flows in the Email Studio when you are ready.`);
              } else if (automatic) {
                say(deduped
                  ? 'Already saved — it is under Email Flows in the Email Studio.'
                  : `Saved as a new email flow for everyone who subscribes — ${stepCount || n} emails, switched off. Turn it on under Email Flows in the Email Studio when you are ready.`);
              } else {
                say(deduped
                  ? 'Already saved — these are in your Emails tab.'
                  : `Saved ${created || n} draft ${(created || n) === 1 ? 'email' : 'emails'} to your Emails tab. Send each one from the Email Studio on its day.`);
              }
              return;
            }
            setBusy(false);
            setEyebrow('Not saved yet');
            say(error || 'Could not save this email flow — please try again.', 'error');
          },
        },
      }));
    }

    // The "who gets these emails?" answer re-points everything that describes where Save goes.
    el.addEventListener('change', (e) => {
      if (e.target === segSel) { segmentId = Number(segSel.value) || null; say(statusFor()); return; }
      const pick = e.target.closest && e.target.closest(`input[name="${whoName}"]`);
      if (!pick) return;
      event = pick.value === 'form' ? 'form' : pick.value === 'first_order' ? 'first_order' : pick.value === 'segment' ? 'segment' : 'subscribed';
      isForm = event === 'form';
      isFirstOrder = event === 'first_order';
      isSegment = event === 'segment';
      if (segSel) segSel.style.display = isSegment ? '' : 'none';
      if (isSegment) loadSegments();
      const btn = el.querySelector('[data-ncd-save]');
      if (btn) btn.textContent = saveLabelFor();
      const starts = el.querySelector('[data-ncd-starts]');
      if (starts) starts.textContent = startsLabelFor();
      say(statusFor());
    });

    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-ncd-discard]')) {
        setBusy(true);
        setEyebrow('Discarded');
        say('Discarded — nothing was saved. Ask me for a different shape any time.');
        return;
      }
      if (e.target.closest('[data-ncd-save]')) dispatchSave();
    });

    return el;
  }

  // ── Built-in: Sign-up Form Draft Card ───────────────────────────────────────
  // Renderer for a sign-up form the Email Marketing Assistant designed in chat (Mode A of
  // docs/form-builder-plan.md), normalised by src/utils/form-chat-draft.ts:
  //   { type: 'audience_form_draft', form: FormDefinition, warnings }
  //
  // A LIVE PREVIEW drawn by window.BmsForm — the same renderer the customer's website and the hosted
  // page use — then where each answer goes, then Save / Discard. Save creates the form SWITCHED OFF:
  // it is published from the form builder, by someone who has seen it there.
  const TARGET_LABELS = { first_name: 'First name', last_name: 'Last name', company: 'Company', phone: 'Phone', email: 'Email' };

  function renderAudienceFormDraftCard(ui, esc) {
    const def = ui.form && typeof ui.form === 'object' ? ui.form : null;
    if (!def || !Array.isArray(def.fields) || !def.fields.length) return null;
    const warnings = (Array.isArray(ui.warnings) ? ui.warnings : []).filter((w) => typeof w === 'string' && w.trim());
    const where = (f) => {
      const t = f.target || {};
      if (t.kind === 'contact') return TARGET_LABELS[t.column] || t.column;
      if (t.kind === 'tag') return 'tags';
      return `your field "${t.key || ''}"`;
    };
    const hosted = def.delivery && def.delivery.hosted && def.delivery.hosted.enabled;
    const slug = hosted && def.delivery.hosted.slug;

    const el = document.createElement('div');
    el.className = 'bg-indigo-50/60 border-2 border-indigo-200 rounded-xl shadow-sm p-5 max-w-lg';
    el.innerHTML = `
      <div class="flex items-start gap-3 mb-3">
        <div class="w-10 h-10 bg-indigo-100 rounded-lg flex items-center justify-center text-xl shrink-0">📝</div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-indigo-700 tracking-wider uppercase" data-afd-eyebrow>Sign-up form · Not saved yet</p>
          <p class="font-bold text-gray-900 break-words">${esc(def.name || 'Sign-up form')}</p>
          <p class="text-xs text-gray-500">${esc(def.fields.length === 1 ? '1 question' : `${def.fields.length} questions`)} · ${hosted ? esc(slug ? `its own page at /f/${slug}` : 'its own page') : 'for your website'}</p>
        </div>
      </div>
      <div class="bg-white border border-indigo-100 rounded-lg p-3 mb-3" data-afd-preview></div>
      <ul class="text-[11px] text-gray-600 mb-3 space-y-0.5">
        ${def.fields.map((f) => `<li><span class="font-bold">${esc(f.label)}</span>${f.required ? ' (required)' : ''} → ${esc(where(f))}</li>`).join('')}
      </ul>
      ${def.quiz && Array.isArray(def.quiz.results) ? `<div class="bg-white border border-indigo-100 rounded-lg p-3 mb-3" data-afd-quiz>
        <p class="text-[11px] font-bold text-indigo-700 uppercase tracking-wider mb-1">🧩 Quiz results</p>
        <ul class="text-[11px] text-gray-700 space-y-1">${def.quiz.results.map((r) => {
          // How many answers point to this result — a result nothing points to can never be shown.
          const n = def.fields.reduce((a, f) => a + (f.options || []).filter((o) => o.scores && o.scores[r.id]).length, 0);
          return `<li><span class="font-bold">${esc(r.title)}</span> · ${esc(n === 1 ? '1 answer points here' : `${n} answers point here`)}${r.body ? `<span class="block text-gray-500">${esc(r.body)}</span>` : ''}</li>`;
        }).join('')}</ul>
      </div>` : ''}
      ${def.calculator && typeof def.calculator.formula === 'string' ? `<div class="bg-white border border-indigo-100 rounded-lg p-3 mb-3" data-afd-calc>
        <p class="text-[11px] font-bold text-indigo-700 uppercase tracking-wider mb-1">🧮 Calculator</p>
        <p class="text-[11px] text-gray-700"><span class="font-bold">${esc(def.calculator.label || 'Your estimate')}</span> = <span class="font-mono">${esc(def.calculator.formula)}</span></p>
        <ul class="text-[11px] text-gray-500 mt-1 space-y-0.5">${def.fields.filter((f) => (f.options || []).some((o) => typeof o.amount === 'number')).map((f) =>
          `<li>${esc(f.label)}: ${f.options.map((o) => `${esc(o.label)} = ${esc(String(typeof o.amount === 'number' ? o.amount : 0))}`).join(' · ')}</li>`).join('')}</ul>
        <p class="text-[11px] text-gray-500 mt-1">Check the figures on the Calculator tab before you share it.</p>
      </div>` : ''}
      ${warnings.length ? `<div class="bg-amber-50 border border-amber-200 rounded-lg p-2.5 mb-3">
        <p class="text-[11px] font-bold text-amber-900 mb-0.5">We tidied this before showing it</p>
        <ul class="text-[11px] text-amber-900 list-disc pl-4">${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
      </div>` : ''}
      <div class="flex flex-wrap items-center gap-2" data-afd-actions>
        <button type="button" data-afd-save class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Save form</button>
        <button type="button" data-afd-discard class="btn-destructive px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">Discard</button>
      </div>
      <p class="mt-2 text-xs font-semibold text-indigo-700" data-afd-status>Saving keeps it switched off. Open it in the form builder to link an email flow, check it, and publish it — nobody can sign up until you do.</p>
    `;

    // The preview — only when the renderer is on this page (the workspace loads it; a standalone
    // chat page may not, and the summary above still says everything).
    const pv = el.querySelector('[data-afd-preview]');
    if (window.BmsForm && pv) {
      window.BmsForm.render({ content: def.content || {}, fields: def.fields, consent: def.consent || {}, style: Object.assign({}, def.style || {}, { logoUrl: null }), senderName: '' },
        pv, { surface: 'preview', previewAs: 'embed', preview: true });
    } else if (pv) {
      pv.remove();
    }

    const status = el.querySelector('[data-afd-status]');
    const say = (text, tone) => { status.textContent = text; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-indigo-700'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-afd-save], [data-afd-discard]').forEach((x) => { x.disabled = b; });
    const eyebrow = (t) => { const n = el.querySelector('[data-afd-eyebrow]'); if (n) n.textContent = `Sign-up form · ${t}`; };

    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-afd-discard]')) { setBusy(true); eyebrow('Discarded'); say('Discarded — nothing was saved.'); return; }
      const openBtn = e.target.closest('[data-afd-open]');
      if (openBtn && el._savedForm && window.FormBuilder) { window.FormBuilder.open({ form: el._savedForm }); return; }
      if (!e.target.closest('[data-afd-save]')) return;
      setBusy(true);
      say('Saving…');
      el.dispatchEvent(new CustomEvent('audience:createForm', {
        bubbles: true,
        detail: {
          definition: def,
          respond({ ok, form, warnings: more, error }) {
            if (!ok) { setBusy(false); eyebrow('Not saved yet'); say(error || 'Could not save this form — please try again.', 'error'); return; }
            eyebrow('Saved · switched off');
            el._savedForm = form;
            const extra = (more || []).length ? ` (${more.join(' ')})` : '';
            say(`Saved, switched off. Open it in the form builder to link an email flow and publish it.${extra}`);
            const actions = el.querySelector('[data-afd-actions]');
            if (actions && window.FormBuilder) {
              actions.innerHTML = '<button type="button" data-afd-open class="btn-secondary px-4 py-2 text-sm font-bold rounded-lg transition border">Open in the form builder</button>';
            }
          },
        },
      }));
    });

    return el;
  }

  register('audience_form_draft', renderAudienceFormDraftCard);
  register('AudienceFormDraftCard', renderAudienceFormDraftCard);

  register('newsletter_campaign_draft', renderNewsletterCampaignDraftCard);
  register('NewsletterCampaignDraftCard', renderNewsletterCampaignDraftCard);

  register('blog_post_draft', renderBlogPostDraftCard);

  // ── Built-in: several articles at once (Blog Writer chat, owner 2026-10-27) ──
  // { type: 'blog_batch_proposal', topics: [{ title, brief, articleType? }], more, assistantId }
  // articleType 'list' (Top lists, FR#34) shows a "Top list" tag and rides to generate-blog.
  // src/utils/blog-chat-batch.ts. One button queues every article through generate-blog.ts (the
  // background worker); the click dispatches `blog:batch` and chat-session.js makes the call.
  function renderBlogBatchProposalCard(ui, esc) {
    const topics = Array.isArray(ui.topics) ? ui.topics.filter((t) => t && t.title) : [];
    if (!topics.length) return null;
    const n = topics.length;
    const el = document.createElement('div');
    el.className = 'bg-white border-2 border-emerald-100 rounded-xl shadow-sm p-5 max-w-lg';
    el.innerHTML = `
      <p class="text-xs font-bold text-emerald-800 tracking-wider uppercase">${n === 1 ? 'Write this article' : `Write ${n} articles`} · ${ui.queued ? 'Started' : 'Needs your OK'}</p>
      <ol class="mt-3 space-y-2 list-decimal pl-5">
        ${topics.map((t) => `<li class="text-sm text-gray-900"><span class="font-bold">${esc(t.title)}</span>${t.articleType === 'list' ? ' <span class="ml-1 inline-block align-middle text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5">Top list</span>' : ''}${t.brief ? `<span class="block text-xs text-gray-600 mt-0.5">${esc(t.brief)}</span>` : ''}</li>`).join('')}
      </ol>
      ${ui.more ? `<p class="text-xs text-amber-800 mt-2">${esc(String(ui.more))} more were asked for — ask again once these are written.</p>` : ''}
      <p class="text-xs text-gray-600 mt-3">${n === 1 ? 'It’s written in the background — usually a minute or two — and lands in the Review column of the Blogs tab. Nothing is published, and it counts as one task.' : 'Each one is written in the background — a minute or two apiece — and lands in the Review column of the Blogs tab. Nothing is published, and each counts as one task.'}</p>
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${ui.queued ? '' : `<button type="button" data-bb-go class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${n === 1 ? 'Write it' : `Write all ${n}`}</button>
        <button type="button" data-bb-cancel class="btn-secondary min-h-[44px] sm:min-h-0 px-4 py-2 border text-sm font-bold rounded-lg transition disabled:opacity-50">Not now</button>`}
      </div>
      <p class="hidden mt-2 text-xs font-semibold" data-bb-status role="status" aria-live="polite"></p>`;
    const status = el.querySelector('[data-bb-status]');
    const say = (t, tone) => { status.textContent = t; status.className = `mt-2 text-xs font-semibold ${tone === 'error' ? 'text-red-600' : 'text-emerald-800'}`; };
    const setBusy = (b) => el.querySelectorAll('[data-bb-go], [data-bb-cancel]').forEach((x) => { x.disabled = b; });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-bb-cancel]')) { setBusy(true); say('Nothing started.'); return; }
      if (!e.target.closest('[data-bb-go]')) return;
      setBusy(true);
      say('Starting…');
      el.dispatchEvent(new CustomEvent('blog:batch', {
        bubbles: true,
        detail: {
          assistantId: Number(ui.assistantId) || null,
          topics: topics.map((t) => ({ title: t.title, brief: t.brief || null, articleType: t.articleType || undefined })),
          respond({ ok, message, error }) {
            if (ok) { say(message || 'Started.'); return; }
            setBusy(false);
            say(error || 'That didn’t work — please try again.', 'error');
          },
        },
      }));
    });
    return el;
  }

  register('blog_batch_proposal', renderBlogBatchProposalCard);
  register('BlogPostDraftCard', renderBlogPostDraftCard);

  // ── Built-in: Upgrade Required Card (paywall) ───────────────────────────────
  // Renderer for the orchestrator's 403 over-limit wire shape (chat-orchestrator.ts):
  // { type: 'upgrade_required', reason }
  // Amber→purple gradient border marks this as a PLAN BOUNDARY, not an assistant
  // deliverable (emerald) or a routing action (indigo). Rendered by chat-session.js in
  // place of the assistant reply when the orchestrator rejects a turn over the cap;
  // the CTA goes to the pricing page, the app's existing upgrade/checkout entry point.
  function renderUpgradeRequiredCard(ui, esc) {
    const reason = typeof ui.reason === 'string' && ui.reason.trim()
      ? ui.reason.trim() : 'You have reached your monthly AI task limit.';

    const el = document.createElement('div');
    el.className = 'bg-gradient-to-br from-amber-400 via-purple-400 to-purple-600 p-[2px] rounded-xl shadow-sm max-w-md';
    el.innerHTML = `
      <div class="bg-white rounded-[10px] p-5">
        <div class="flex items-start gap-3 mb-3">
          <div class="w-10 h-10 bg-gradient-to-br from-amber-100 to-purple-100 rounded-lg flex items-center justify-center shrink-0">
            <svg class="w-5 h-5 text-purple-700" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z"/>
            </svg>
          </div>
          <div class="min-w-0">
            <p class="text-xs font-bold text-purple-700 tracking-wider uppercase">Plan limit reached</p>
            <p class="font-bold text-gray-900">Upgrade to keep going</p>
          </div>
        </div>
        <p class="text-sm text-gray-700 mb-4">${esc(reason)}</p>
        <a href="/pricing.html"
          class="btn-golive block w-full text-center px-4 py-2.5 text-sm font-bold rounded-lg transition">
          Upgrade to Premium
        </a>
        <p class="mt-2.5 text-xs text-gray-400 text-center">Your conversation is saved — pick up right where you left off.</p>
      </div>`;
    return el;
  }

  register('upgrade_required', renderUpgradeRequiredCard);
  // Alias for callers/routes that use the PascalCase component name as the type key.
  register('UpgradeRequiredCard', renderUpgradeRequiredCard);

  // `nextStepFooterHtml` is exported so the surface that decided the guidance can re-render it
  // when the lead's state moves under it, without a second copy of the markup living there.
  window.DisruptiveUIRegistry = {
    register, has, render, escapeHtml,
    videoBriefFromCard,
    nextStepFooterHtml: (guidance) => nextStepFooter(guidance, escapeHtml),
    meetingSourceLabel,
    meetingSourcePillHtml: (data) => meetingSourcePillHtml(data, escapeHtml),
  };
})();
