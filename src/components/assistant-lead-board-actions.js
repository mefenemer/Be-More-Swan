/**
 * src/components/assistant-lead-board-actions.js
 * What the Leads board's buttons DO — docs/lead-board-plan.md, step 3. Feature request #82.
 * The board itself (assistant-lead-board.js) only lays leads out; every action here goes through a
 * path that already exists, so the board can never disagree with the old tabs about what is allowed:
 *
 *   Approve & send      window.LeadBulkSend.run — the single-lead path with every gate (do-not-contact,
 *                       named inbox, postal address, task allowance); stops on a workspace problem.
 *   Research            lead-generation `enrich_lead`, one lead at a time, at most LeadAssistantStep.BULK_MAX.
 *   Move / Send back    assistant-records PATCH `dataMerge: { outreachStage }` — the chat's own path.
 *   Rating              lead-generation `update_lead_details { rating }` (optimistic write).
 *   Won / Not a fit     lead-generation `set_outcome` (also stops follow-ups), reason asked once.
 *   Delete              assistant-records DELETE `{ ids, reason }`, 25 per request — the All leads path.
 *   Notes / Outcome     window.LeadNotesModal / window.LeadOutcomeModal.
 *   Full details        window.AssistantDataHub.openRecordModal — the All leads panel, unchanged.
 *
 *   Edit email          assistant-records PATCH `dataMerge: { outreachDraft, draftOriginal }` (first edit
 *                       keeps the original, as the Outreach tab does); rewrite = `improve_draft`.
 *   Mark as sent        the Outreach tab's write: scheduled + chase date + outreachSentAt/Via, drafted stamp cleared.
 *   Conversation        lead-threads `get` / `reply` / `stop_follow_ups` on the lead's newest thread.
 *   Export CSV          lead-board POST `export` (formula-safe cells).
 *
 * Still elsewhere: "Try again later" for No reply (needs its own design — see docs/lead-board-plan.md).
 *
 * Vanilla IIFE assigning window.LeadBoardActions. Every server value is escaped.
 */
(function () {
  'use strict';

  const RECORDS = '/.netlify/functions/assistant-records';
  const BOARD = '/.netlify/functions/lead-board';
  const LEADGEN = '/.netlify/functions/lead-generation';
  const THREADS = '/.netlify/functions/lead-threads';
  const DISCOVERY = '/.netlify/functions/discovery-campaigns';
  const SEND_JOBS = '/.netlify/functions/lead-send-jobs';
  /** Try again later (src/config/lead-try-again.ts — copied, pinned by tests/lead-try-again.test.ts). */
  const TRY_AGAIN_GAP_DAYS = 90;
  const TRY_AGAIN_BULK_MAX = 10;
  /** When a No reply lead can be tried again, or null (never emailed / already tried twice). */
  function tryAgainFrom(row) {
    if (!row || row.group !== 'no_reply' || Number(row.round || 1) >= 2 || !row.lastEmailAt) return null;
    const t = new Date(row.lastEmailAt).getTime();
    return Number.isNaN(t) ? null : new Date(t + TRY_AGAIN_GAP_DAYS * 86400000);
  }
  const tryAgainOpen = (row) => { const f = tryAgainFrom(row); return !!f && f.getTime() <= Date.now(); };
  async function tryAgainOne(assistantId, row) {
    const ok = await window.confirmModal?.(`Try ${esc(row.title || 'this lead')} again? A fresh first email is written that mentions your earlier one, and the lead goes back to To approve. Nothing is sent until you approve it. Writing it counts towards your monthly usage.`,
      { title: 'Try again later', confirmLabel: 'Write the new email', tone: 'primary' });
    if (!ok) return { cancelled: true };
    const d = await leadGen(assistantId, 'try_again', { recordId: row.id });
    return { message: d.message || 'Back in To approve with a new email. Nothing was sent.' };
  }
  /** Approve & send over this many runs in the background (lead-send-jobs.ts, plan Phase 1b, owner decision 6). */
  const SEND_MAX = 50;
  /** First emails per workspace per working day (MAX_FIRST_EMAILS_PER_ORG_PER_DAY). */
  const FIRST_EMAILS_PER_DAY = 50;
  const dayLabel = (iso) => {
    const d = iso ? new Date(iso) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }) : 'the next working day';
  };
  const DELETE_CHUNK = 25;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const fmt = (n) => Number(n || 0).toLocaleString('en-GB');
  const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;

  async function send(url, method, body) {
    const res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || data.message || `That didn’t work (HTTP ${res.status}).`);
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }
  const leadGen = (assistantId, action, extra) => send(LEADGEN, 'POST', { action, assistantId, ...extra });

  async function getRecord(assistantId, id) {
    const res = await fetch(`${RECORDS}?assistantId=${encodeURIComponent(assistantId)}&recordId=${encodeURIComponent(id)}`, { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not load that lead.');
    return data.record;
  }

  /** Run `fn` over ids one at a time; a failure is recorded against that lead and the run goes on. */
  async function eachLead(ids, fn, progress) {
    const done = []; const skipped = [];
    for (let i = 0; i < ids.length; i++) {
      try { await fn(ids[i]); done.push(ids[i]); }
      catch (err) { skipped.push({ id: ids[i], why: err.message }); }
      if (typeof progress === 'function') progress(i + 1, ids.length);
    }
    return { done, skipped };
  }

  function summary(verb, out) {
    const bits = [`${verb} ${plural(out.done.length, 'lead', 'leads')}.`];
    if (out.skipped.length) bits.push(`${plural(out.skipped.length, 'was', 'were')} skipped: ${out.skipped[0].why}${out.skipped.length > 1 ? ' (and others)' : ''}`);
    return { ok: !out.skipped.length || out.done.length > 0, message: bits.join(' '), skippedIds: out.skipped.map((s) => s.id) };
  }

  // ── Which bulk actions a selection allows ────────────────────────────────────
  function bulkActionsFor(stages) {
    const only = stages.size === 1 ? [...stages][0] : null;
    // Deleted leads: export only in bulk. Send back for enrichment runs a PAID lookup + model call per
    // lead with no allowance check (lead-generation.ts: "no bulk version" on purpose), so it stays one
    // lead at a time — on the row and in the panel — as it always was in All leads.
    if (stages.has('deleted')) return [{ key: 'export', label: 'Export CSV' }];
    const out = [];
    if (only === 'new') {
      out.push({ key: 'research', label: 'Find contact details', primary: true });
      out.push({ key: 'move', label: 'Move to To approve' });
    }
    if (only === 'to_approve') {
      out.push({ key: 'approve', label: 'Approve & send', primary: true });
      out.push({ key: 'sendback', label: 'Send back to New' });
    }
    // Turn down before anything is sent: kept under Closed, and it teaches the targeting.
    if (only === 'new' || only === 'to_approve') out.push({ key: 'archive', label: 'Turn down' });
    // Bring turned-down leads back (only those; a lost or no-reply lead keeps its outcome).
    if (only === 'closed') out.push({ key: 'unarchive', label: 'Restore to To approve' }, { key: 'tryagain', label: 'Try again later' });
    if (only === 'emailed') out.push({ key: 'stopfollowups', label: 'Stop follow-ups' });
    out.push({ key: 'rating', label: 'Set rating' });
    if (!(only === 'won')) out.push({ key: 'won', label: 'Mark as won' });
    if (!(only === 'closed')) out.push({ key: 'notfit', label: 'Not a fit' });
    out.push({ key: 'export', label: 'Export CSV' });
    out.push({ key: 'delete', label: 'Delete', danger: true });
    return out;
  }

  // ── The pieces each action needs ─────────────────────────────────────────────
  /**
   * ONE lead, the Outreach tab's way (assistants.js _rqSendLeadOutreach): what a bulk run must skip,
   * a single send asks about — overrule a do-not-contact flag (confirm + a reason of 10+ characters,
   * stored as the audit trail), confirm one person's work address, connect an inbox when none is set up.
   * Approves only once the server says the send is ready, then sends.
   */
  async function sendOne(assistantId, id, title) {
    const ok = await window.confirmModal?.(`Send the drafted email to ${esc(title || 'this lead')} from your connected inbox?`,
      { title: 'Approve & send', confirmLabel: 'Send', tone: 'primary' });
    if (!ok) return { cancelled: true };
    const why = (r) => (window.LeadBulkSend?.why ? window.LeadBulkSend.why(r) : (r && (r.detail || r.reason)) || 'not sent');
    let confirmPersonal = false;
    let connectTried = false;
    let ready = false;
    for (let i = 0; i < 4 && !ready; i++) {
      const check = await leadGen(assistantId, 'send_outreach', { recordId: id, checkOnly: true, ...(confirmPersonal ? { confirmPersonal: true } : {}) });
      if (check.ready) { ready = true; break; }
      if (check.reason === 'do_not_contact') {
        const proceed = await window.confirmModal?.(
          `This lead is flagged do-not-contact:<br><br>${esc(check.detail || 'Flagged during qualification.')}<br><br>`
          + 'That usually means an internal account, a competitor or an existing customer, and nothing has been sent.<br><br>Override it and email this lead anyway?',
          { title: 'Overrule the do-not-contact flag?', confirmLabel: 'Override and send', cancelLabel: 'Leave it alone' });
        if (!proceed) return { cancelled: true };
        const reason = await window.promptModal?.('This is recorded against the lead, and it needs at least 10 characters.',
          { title: 'Why is this verdict wrong?', confirmLabel: 'Save and send', required: true, multiline: true });
        if (!reason || reason.trim().length < 10) return { ok: false, message: 'No reason given, so nothing was sent.', changed: false };
        await leadGen(assistantId, 'override_do_not_contact', { recordId: id, reason: reason.trim() });
        continue;
      }
      if (check.reason === 'personal_inbox_unconfirmed') {
        const yes = await window.confirmModal?.(
          `This lead’s only contact address looks like one person’s work address:<br><br><strong>${esc(check.to || '')}</strong><br><br>`
          + 'It was found for this company, not supplied by them, and it looks like it belongs to one person rather than a shared inbox like info@.<br><br>Send the outreach email to this address?',
          { title: 'Email one person’s address?', confirmLabel: 'Yes, send it', cancelLabel: 'No, don’t send' });
        if (!yes) return { cancelled: true };
        confirmPersonal = true;
        continue;
      }
      if ((check.reason === 'no_provider' || check.reason === 'not_connected') && !connectTried && typeof window._rqOfferOutreachConnect === 'function') {
        connectTried = true;
        const o = await window._rqOfferOutreachConnect();
        if (o && o.retry) continue;
        if (o && o.connecting) return { message: 'Nothing sent yet. Finish connecting your inbox, then press Approve & send again.', changed: false };
        // Declined: it is now the user's email to send, exactly as on the Outreach tab — approved and
        // stamped "drafted", so the panel offers Copy and "I've sent it".
        await send(RECORDS, 'PATCH', { id, approvalStatus: 'approved', dataMerge: { outreachDraftedAt: new Date().toISOString() } });
        return { message: 'It’s yours to send now: copy the email from the panel, send it, then press “I’ve sent it”.', openPanel: true };
      }
      return { ok: false, message: `Nothing was sent: ${why(check)}`, changed: false };
    }
    if (!ready) return { ok: false, message: 'Nothing was sent. Try again from the panel.', changed: false };
    await send(RECORDS, 'PATCH', { id, approvalStatus: 'approved' });
    const sendNow = () => leadGen(assistantId, 'send_outreach', { recordId: id, ...(confirmPersonal ? { confirmPersonal: true } : {}) });
    let r = await sendNow();
    // A dead connection shows only on the real send (the check reads the setup answer): offer to
    // reconnect here too, as the Outreach tab does, and send once more if it worked.
    if (!r.sent && (r.reason === 'not_connected' || r.reason === 'no_provider') && !connectTried && typeof window._rqOfferOutreachConnect === 'function') {
      connectTried = true;
      const o = await window._rqOfferOutreachConnect();
      if (o && o.retry) r = await sendNow();
      else if (o && o.connecting) return { message: 'Approved. Nothing sent yet: finish connecting your inbox, then send it from the panel.' };
    }
    // Past today's 50 first emails: approved and waiting — the app sends it, nothing for the user to do.
    if (r.queued) return { message: `Approved. You’ve sent ${FIRST_EMAILS_PER_DAY} first emails today, the most for one day, so this one goes out on ${dayLabel(r.sendsFrom)}. It waits under Emailed › Waiting to send.` };
    if (!r.sent) return { ok: false, message: `Approved, but not sent: ${why(r)} It’s waiting in To approve for you to send.` };
    const d = r.chaseDate ? new Date(r.chaseDate) : null;
    return { message: `Emailed ${r.to}${d ? `. Chase reminder set for ${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}` : ''}${r.followUps === 'started' ? '. Follow-ups will go unless they reply' : ''}.` };
  }

  async function approveAndSend(assistantId, ids, progress, oneTitle) {
    if (ids.length === 1) return sendOne(assistantId, ids[0], oneTitle);
    if (!window.LeadBulkSend) throw new Error('Sending isn’t available on this page. Reload and try again.');
    if (ids.length > SEND_MAX) return backgroundSend(assistantId, ids, progress);
    const ok = await window.confirmModal?.(
      `Send ${plural(ids.length, 'drafted email', 'drafted emails')} from your connected inbox? Each one is checked first. A lead that needs a question answered (one person’s work address, a do-not-contact flag) is skipped; open it to send it on its own.`,
      { title: 'Approve & send', confirmLabel: 'Send', tone: 'primary' },
    );
    if (!ok) return { cancelled: true };
    const result = await window.LeadBulkSend.run({ assistantId, items: ids.map((recordId) => ({ recordId })), onProgress: progress });
    // Queued (past today's cap) counts as done: approved, and the app sends it on the next working day.
    const doneIds = new Set([...(result.sent || []), ...(result.queued || [])].map((s) => s.recordId));
    return {
      ok: doneIds.size > 0 || !result.stopped,
      message: window.LeadBulkSend.summarise(result),
      skippedIds: ids.filter((id) => !doneIds.has(id)),
    };
  }

  /**
   * Over SEND_MAX: a background run (lead-send-jobs.ts → process-lead-sends.ts). The server queues
   * the leads that can go (To approve, never emailed); this page then approves each through the
   * records endpoint — the one approval path, with its ledger event and hand-offs — and the worker
   * sends them on working days, 50 a day, each through send_outreach's own checks. Closing the page
   * mid-approval is safe: a lead left unapproved goes back to To approve within two hours.
   */
  async function backgroundSend(assistantId, ids, progress) {
    let ready = null;
    try { ready = await leadGen(assistantId, 'outreach_readiness', {}); } catch { ready = null; }
    if (ready && ready.provider === 'none') {
      await window.alertModal?.('Connect Gmail or Outlook first: emails go from your own inbox. Open one lead and press Approve & send, and it offers to connect one.', { title: 'No inbox connected' });
      return { cancelled: true };
    }
    if (ready && ready.postalAddress === false) {
      await window.alertModal?.('Add your business postal address in Business Information first. Anti-spam law requires one in every outreach email.', { title: 'No postal address' });
      return { cancelled: true };
    }
    const days = Math.ceil(ids.length / FIRST_EMAILS_PER_DAY);
    const ok = await window.confirmModal?.(
      `Approve and send ${plural(ids.length, 'drafted email', 'drafted emails')} in the background?<br><br>`
      + `At most ${FIRST_EMAILS_PER_DAY} first emails go out each working day, spread between 9am and 5pm, so this takes about ${plural(days, 'working day', 'working days')}. `
      + 'Keep this page open for a moment while they’re approved; after that you can close it. You can stop sending at any time.<br><br>'
      + 'Each email is checked just before it goes. A lead that needs a question answered (one person’s work address, a do-not-contact flag) is skipped and comes back to To approve.',
      { title: 'Send in the background', confirmLabel: 'Approve and send', tone: 'primary' },
    );
    if (!ok) return { cancelled: true };
    let start;
    try { start = await send(SEND_JOBS, 'POST', { action: 'start', assistantId, ids }); }
    catch (err) { return { ok: false, message: err.message, changed: false }; }
    const queued = Array.isArray(start.ids) ? start.ids : [];
    if (!queued.length) return { ok: false, message: 'None of these can go this way: only leads waiting in To approve that haven’t been emailed can.', changed: false };
    // Approve each, four at a time (the records endpoint approves one lead per call, on purpose).
    const failed = [];
    let done = 0;
    for (let i = 0; i < queued.length; i += 4) {
      await Promise.all(queued.slice(i, i + 4).map((id) => send(RECORDS, 'PATCH', { id, approvalStatus: 'approved' })
        .catch(() => { failed.push(id); })
        .finally(() => { done += 1; if (typeof progress === 'function') progress(done, queued.length); })));
    }
    const approved = queued.length - failed.length;
    if (!approved) {
      await send(SEND_JOBS, 'POST', { action: 'stop', assistantId, jobId: start.jobId }).catch(() => {});
      return { ok: false, message: 'Nothing could be approved, so nothing will be sent. Try again in a moment.', changed: true };
    }
    const bits = [`${plural(approved, 'email is', 'emails are')} approved and sending in the background: up to ${FIRST_EMAILS_PER_DAY} each working day, so about ${plural(Math.ceil(approved / FIRST_EMAILS_PER_DAY), 'working day', 'working days')}. Progress shows at the top of Leads.`];
    const notEligible = ids.length - queued.length;
    if (notEligible) bits.push(`${plural(notEligible, 'lead wasn’t', 'leads weren’t')} waiting in To approve, so ${notEligible === 1 ? 'it was' : 'they were'} left out.`);
    if (failed.length) bits.push(`${plural(failed.length, 'lead', 'leads')} couldn’t be approved and will be back in To approve within two hours.`);
    return { ok: true, message: bits.join(' '), skippedIds: failed, changed: true };
  }

  /** The background run's banner buttons (assistant-lead-board.js). */
  async function sendJobAction(assistantId, action, jobId) {
    if (action === 'stop') {
      const ok = await window.confirmModal?.('Stop sending? Nothing more goes out from this batch. Emails not sent yet go back to To approve, so you can send them later.', { title: 'Stop sending', confirmLabel: 'Stop sending', tone: 'primary' });
      if (!ok) return { cancelled: true };
      const r = await send(SEND_JOBS, 'POST', { action: 'stop', assistantId, jobId });
      return { message: `Stopped. ${plural(r.released || 0, 'lead is', 'leads are')} back in To approve.` };
    }
    if (action === 'resume') {
      await send(SEND_JOBS, 'POST', { action: 'resume', assistantId, jobId });
      return { message: 'Sending again. The next emails go out within a few minutes, during working hours.' };
    }
    return { cancelled: true };
  }

  async function chooseRating() {
    return window.choiceModal?.('', [
      { value: 'hot', label: 'Hot', description: 'A strong fit, worth contacting first.' },
      { value: 'warm', label: 'Warm', description: 'A good fit.' },
      { value: 'cold', label: 'Cold', description: 'A weak fit for now.' },
    ], { title: 'Set rating' });
  }

  async function chooseDeleteReason() {
    const RC = window.RevenueConstants;
    const reasons = (RC?.leadRejectReasons || []).map((r) => ({ value: r, label: esc(RC.leadRejectReasonLabel(r)) }));
    const value = await window.choiceModal?.('It moves to Deleted at the foot of your leads, and the reason stops later searches suggesting it again.',
      [...reasons, { value: '__none', label: 'Delete without a reason' }], { title: 'Why delete?' });
    if (value === null || value === undefined) return null;
    return { reason: value === '__none' ? undefined : value };
  }

  async function chooseLossReason() {
    const RC = window.RevenueConstants;
    const reasons = (RC?.lossReasons || ['other']).map((r) => ({ value: r, label: esc(RC?.lossReasonLabel ? RC.lossReasonLabel(r) : r) }));
    return window.choiceModal?.('This closes the lead and stops any follow-ups.', reasons, { title: 'Why is it not a fit?' });
  }

  async function deleteLeads(ids, reason, progress) {
    let deleted = 0;
    for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
      const slice = ids.slice(i, i + DELETE_CHUNK);
      try {
        const data = await send(RECORDS, 'DELETE', reason ? { ids: slice, reason } : { ids: slice });
        deleted += Number(data.count) || 0;
      } catch (err) {
        const left = ids.slice(i);
        return { ok: deleted > 0, message: `${deleted ? `${plural(deleted, 'lead', 'leads')} deleted, then it stopped: ` : ''}${err.status >= 500 ? 'the server took too long. Press Delete again to finish the rest.' : err.message}`, skippedIds: left };
      }
      if (typeof progress === 'function') progress(Math.min(ids.length, i + DELETE_CHUNK), ids.length);
    }
    return { ok: true, message: `${plural(deleted, 'lead', 'leads')} moved to Deleted.`, skippedIds: [] };
  }

  // ── Bulk ─────────────────────────────────────────────────────────────────────
  async function runBulk(key, ids, ctx) {
    const { assistantId, progress } = ctx;
    switch (key) {
      case 'approve':
        return approveAndSend(assistantId, ids, progress);

      case 'research': {
        // Only leads not researched yet — the All leads rule (leadAssistantStep). Research spends a
        // paid lookup and a task on every lead, so a lead already researched is never sent again.
        const max = window.LeadAssistantStep?.BULK_MAX || 10;
        const { ids: due } = await send(BOARD, 'POST', { action: 'eligible', assistantId, ids, step: 'research' });
        if (!due.length) {
          await window.alertModal?.(`None of the ${plural(ids.length, 'lead', 'leads')} you picked ${ids.length === 1 ? 'is' : 'are'} due for research: ${ids.length === 1 ? 'it was' : 'they were'} researched already, or closed. Add an email by hand, or move ${ids.length === 1 ? 'it' : 'them'} on.`, { title: 'Nothing to research' });
          return { cancelled: true };
        }
        const take = due.slice(0, max);
        const left = ids.length - due.length;
        const ok = await window.confirmModal?.(
          `The assistant reads each company’s website and recent news to find the right person and their email. Each one uses a task from your allowance.`
          + (left ? `<br><br>${plural(left, 'lead isn’t', 'leads aren’t')} due for research (researched already, or closed) and will be left alone.` : '')
          + (due.length > max ? `<br><br>It does ${max} at a time, so it will start with the first ${max} of ${fmt(due.length)}.` : ''),
          { title: `Find contact details for ${plural(take.length, 'lead', 'leads')}?`, confirmLabel: 'Start', tone: 'primary' },
        );
        if (!ok) return { cancelled: true };
        const out = await eachLead(take, (id) => leadGen(assistantId, 'enrich_lead', { recordId: id }), progress);
        const res = summary('Researched', out);
        const doneSet = new Set(out.done);
        res.skippedIds = ids.filter((id) => !doneSet.has(id) && !(left && !due.includes(id)));
        if (left) res.message += ` ${plural(left, 'wasn’t', 'weren’t')} due for research.`;
        return res;
      }

      case 'move': {
        // Only leads with an address and nothing left to research — the All leads bulk rule.
        const { ids: due } = await send(BOARD, 'POST', { action: 'eligible', assistantId, ids, step: 'move_to_outreach' });
        if (!due.length) {
          await window.alertModal?.('None of these are ready: a lead needs an email address and its research done first. Use “Find contact details” on them.', { title: 'Nothing to move' });
          return { cancelled: true };
        }
        const out = await eachLead(due, (id) => send(RECORDS, 'PATCH', { id, approvalStatus: 'pending_approval', dataMerge: { outreachStage: 'review' } }), progress);
        const res = summary('Moved to To approve:', out);
        const left = ids.length - due.length;
        if (left) res.message += ` ${plural(left, 'wasn’t', 'weren’t')} ready yet.`;
        return res;
      }

      case 'sendback': {
        const out = await eachLead(ids, (id) => send(RECORDS, 'PATCH', { id, approvalStatus: 'pending_approval', dataMerge: { outreachStage: 'triage', outreachDraftedAt: null } }), progress);
        return summary('Sent back to New:', out);
      }

      case 'rating': {
        const rating = await chooseRating();
        if (!rating) return { cancelled: true };
        const out = await eachLead(ids, (id) => leadGen(assistantId, 'update_lead_details', { recordId: id, fields: { rating } }), progress);
        return summary(`Marked ${rating}:`, out);
      }

      case 'won': {
        const ok = await window.confirmModal?.(`Mark ${plural(ids.length, 'lead', 'leads')} as won? Any follow-ups stop.`, { title: 'Mark as won', confirmLabel: 'Mark as won', tone: 'primary' });
        if (!ok) return { cancelled: true };
        const out = await eachLead(ids, (id) => leadGen(assistantId, 'set_outcome', { recordId: id, outcome: 'won' }).catch((err) => {
          if (err.data?.needsConfirmation) throw new Error('it already had a different outcome; change it from the lead itself');
          throw err;
        }), progress);
        return summary('Marked as won:', out);
      }

      case 'notfit': {
        const lossReason = await chooseLossReason();
        if (!lossReason) return { cancelled: true };
        const out = await eachLead(ids, (id) => leadGen(assistantId, 'set_outcome', { recordId: id, outcome: 'disqualified', lossReason }).catch((err) => {
          if (err.data?.needsConfirmation) throw new Error('it already had a different outcome; change it from the lead itself');
          throw err;
        }), progress);
        return summary('Closed as not a fit:', out);
      }

      case 'stopfollowups': {
        const ok = await window.confirmModal?.(`Stop the follow-up emails for ${plural(ids.length, 'lead', 'leads')}? Nothing more is sent to them unless you write yourself.`, { title: 'Stop follow-ups', confirmLabel: 'Stop follow-ups', tone: 'primary' });
        if (!ok) return { cancelled: true };
        const { threads } = await send(BOARD, 'POST', { action: 'threads', assistantId, ids });
        const out = await eachLead(ids, (id) => {
          const threadId = threads[id];
          if (!threadId) throw new Error('it has no conversation to stop');
          return send(THREADS, 'POST', { action: 'stop_follow_ups', assistantId, threadId }).catch((err) => {
            if (err.status === 409) throw new Error('no follow-ups were running');
            throw err;
          });
        }, progress);
        return summary('Stopped follow-ups for', out);
      }

      case 'export': {
        const { csv } = await send(BOARD, 'POST', { action: 'export', assistantId, ids });
        downloadCsv(csv, `leads-${new Date().toISOString().slice(0, 10)}.csv`);
        return { message: `Exported ${plural(ids.length, 'lead', 'leads')}.`, skippedIds: ids, changed: false, keepSelection: true };
      }

      case 'archive': {
        const ok = await window.confirmModal?.(`Turn down ${plural(ids.length, 'lead', 'leads')}? Nothing is sent. They move to Closed, where you can restore them, and later searches learn to skip companies like them.`,
          { title: 'Turn down', confirmLabel: 'Turn down', tone: 'primary' });
        if (!ok) return { cancelled: true };
        // The bulk REJECT the records endpoint already offers (up to 100 per request).
        let done = 0;
        for (let i = 0; i < ids.length; i += 100) {
          const slice = ids.slice(i, i + 100);
          try { await send(RECORDS, 'PATCH', { ids: slice, approvalStatus: 'rejected' }); done += slice.length; }
          catch (err) { return { ok: done > 0, message: `${done ? `${plural(done, 'lead', 'leads')} turned down, then it stopped: ` : ''}${err.message}`, skippedIds: ids.slice(i) }; }
          if (typeof progress === 'function') progress(Math.min(ids.length, i + 100), ids.length);
        }
        return { ok: true, message: `${plural(done, 'lead', 'leads')} turned down. They’re under Closed.`, skippedIds: [] };
      }

      case 'tryagain': {
        // Each one drafts an email: at most TRY_AGAIN_BULK_MAX per click (owner decision 3). The
        // server checks every lead (No reply, 90 days, one second approach); a refusal skips it.
        if (ids.length > TRY_AGAIN_BULK_MAX) {
          await window.alertModal?.(`Try again later works on up to ${TRY_AGAIN_BULK_MAX} leads at a time, because each one gets a freshly written email. You picked ${fmt(ids.length)}.`, { title: 'Too many at once' });
          return { cancelled: true };
        }
        const ok = await window.confirmModal?.(`Try ${plural(ids.length, 'lead', 'leads')} again? Each gets a fresh first email that mentions your earlier one, and goes back to To approve. Nothing is sent until you approve it. Only No reply leads whose last email was ${TRY_AGAIN_GAP_DAYS} or more days ago can be tried again; the rest are skipped. Writing each email counts towards your monthly usage.`,
          { title: 'Try again later', confirmLabel: 'Write the new emails', tone: 'primary' });
        if (!ok) return { cancelled: true };
        const out = await eachLead(ids, (id) => leadGen(assistantId, 'try_again', { recordId: id }), progress);
        return summary('Back in To approve with a new email:', out);
      }

      case 'unarchive': {   // NOT 'restore' (Send back for enrichment, a paid lookup — never bulk)
        const { ids: due } = await send(BOARD, 'POST', { action: 'eligible', assistantId, ids, step: 'restore' });
        if (!due.length) {
          await window.alertModal?.('Only leads turned down before anything was sent come back this way. A lead that was emailed or has an outcome stays where it is: open it and use Change outcome.', { title: 'Nothing to restore' });
          return { cancelled: true };
        }
        const out = await eachLead(due, (id) => send(RECORDS, 'PATCH', { id, approvalStatus: 'pending_approval', dataMerge: { outreachStage: 'review', outreachDraftedAt: null } }), progress);
        const res = summary('Restored to To approve:', out);
        const left = ids.length - due.length;
        if (left) res.message += ` ${plural(left, 'was', 'were')} emailed or ${left === 1 ? 'has an outcome, so it stays' : 'have an outcome, so they stay'} where ${left === 1 ? 'it is' : 'they are'}.`;
        return res;
      }

      case 'delete': {
        const choice = await chooseDeleteReason();
        if (!choice) return { cancelled: true };
        return deleteLeads(ids, choice.reason, progress);
      }

      default:
        throw new Error('That action isn’t available.');
    }
  }

  /** Save a CSV made here as a file (same-origin Blob, so no cross-origin download rules apply). */
  function downloadCsv(text, name) {
    const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** The Outreach tab's chase date: 3 days out at 09:00, moved off a weekend. */
  function chaseDate() {
    if (typeof window._rqChaseDate === 'function') return window._rqChaseDate();
    const d = new Date(); d.setDate(d.getDate() + 3); d.setHours(9, 0, 0, 0);
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
    return d;
  }

  // ── One row's button ─────────────────────────────────────────────────────────
  // The row's button follows leadAssistantStep, computed on the server for each row (assistantStep):
  // research only while nothing has been researched, move only when the lead is ready.
  function assistantStepFor(row) {
    if (row.assistantStep === 'research') return { label: 'Find contact details', act: 'research' };
    if (row.assistantStep === 'move_to_outreach') return { label: 'Move to To approve', act: 'move' };
    return { label: 'Open', act: 'open' };
  }

  /** Restore only a lead turned down before anything was sent (server-checked, as the bulk does). */
  async function restoreToApprove(assistantId, id) {
    const { ids: due } = await send(BOARD, 'POST', { action: 'eligible', assistantId, ids: [id], step: 'restore' });
    if (!due || !due.length) throw new Error('This lead was emailed or has an outcome, so it can’t go back to To approve. Change it on the lead instead.');
    await send(RECORDS, 'PATCH', { id, approvalStatus: 'pending_approval', dataMerge: { outreachStage: 'review', outreachDraftedAt: null } });
  }

  async function runRow(act, row, ctx) {
    const { assistantId } = ctx;
    if (act === 'approve') return approveAndSend(assistantId, [row.id], null, row.title);
    if (act === 'research') {
      const data = await leadGen(assistantId, 'enrich_lead', { recordId: row.id });
      return { message: data.message || 'Research done.' };
    }
    if (act === 'restore') {
      const data = await leadGen(assistantId, 'send_back_for_enrichment', { recordId: row.id });
      return { message: data.message || 'Back in your leads.' };
    }
    if (act === 'tryagain') return tryAgainOne(assistantId, row);
    if (act === 'unarchive') {
      await restoreToApprove(assistantId, row.id);
      return { message: `${row.title} is back in To approve.` };
    }
    if (act === 'move') {
      await send(RECORDS, 'PATCH', { id: row.id, approvalStatus: 'pending_approval', dataMerge: { outreachStage: 'review' } });
      return { message: `${row.title} moved to To approve.` };
    }
    if (act === 'reconnect') {
      if (typeof window._rqOfferOutreachConnect === 'function') await window._rqOfferOutreachConnect();
      else window._activateMainTab?.('review-queue');
      return { changed: false };
    }
    return { openPanel: true, changed: false };
  }

  // ── The side panel ───────────────────────────────────────────────────────────
  // draftReply / draftEdit hold what the user typed, in STATE, so a redraw (the "Working…" one, a
  // board refresh, a reloaded conversation) or a cancelled confirm never wipes it. Cleared only once
  // the save or send really happened.
  const panel = { id: null, record: null, row: null, loading: false, error: null, busy: null, gen: 0, editing: false, thread: null, threadLoading: false, threadError: null, draftReply: '', draftEdit: null };

  const STAGE_LABEL = { new: 'New', to_approve: 'To approve', emailed: 'Emailed', replied: 'Replied', won: 'Won', closed: 'Closed' };

  function cameFrom(row, record) {
    if (row?.searchName) return `Found by your search “${row.searchName}”`;
    const src = record?.source || row?.source;
    return ({ manual: 'Added by you', csv_import: 'Imported from a list', chat: 'Added in chat', agent: 'Found by the assistant', integration: 'From a connected app' })[src] || '';
  }

  function panelBodyHtml(row, record, ctx) {
    const d = (record && record.data && typeof record.data === 'object') ? record.data : {};
    const stage = row?.stage || 'new';
    const rating = row?.rating;
    const chip = window.LeadRating?.chipFor ? window.LeadRating.chipFor(rating) : { cls: '', label: rating || '' };
    const draft = d.outreachDraft && typeof d.outreachDraft === 'object' ? d.outreachDraft : null;
    const email = window.LeadRecipient?.resolve ? window.LeadRecipient.resolve(d) : row?.contactEmail;
    const reasons = Array.isArray(d.reasons) ? d.reasons.filter((x) => typeof x === 'string').slice(0, 3) : [];
    const outcome = d.dealOutcome && typeof d.dealOutcome === 'object' ? d.dealOutcome.outcome : null;
    const step = window.LeadAssistantStep?.of ? window.LeadAssistantStep.of(record?.approvalStatus, d) : { step: null };
    const busy = panel.busy;

    let primary = '';
    if (stage === 'deleted') primary = btn('restore', 'Send back for enrichment', true);
    else if (row?.needsAttention) primary = btn('reconnect', 'Reconnect your inbox', true);
    else if (stage === 'new' && step.step === 'research') primary = btn('research', 'Find contact details', true);
    else if (stage === 'new' && step.step === 'move_to_outreach') primary = btn('move', 'Move to To approve', true);
    else if (stage === 'to_approve' && row?.group === 'review') primary = btn('approve', 'Approve & send', true);
    else if (stage === 'to_approve' && row?.group === 'send_yourself') primary = btn('marksent', 'I’ve sent it: mark as sent', true);
    else if (stage === 'closed' && row?.group === 'archived') primary = btn('unarchive', 'Restore to To approve', true);
    else if (stage === 'closed' && tryAgainOpen(row)) primary = btn('tryagain', 'Try again later', true);
    // Second-line actions for this lead's situation (the Outreach card's extras).
    const extras = [];
    if (stage === 'to_approve' && row?.group === 'send_yourself') {
      extras.push(btn('sendnow', 'Send email now'), btn('backtoapprove', 'Back to To approve'));
    }
    if ((stage === 'new' || stage === 'to_approve') && !outcome) extras.push(btn('archive', 'Turn down'));
    if (stage === 'emailed' && row?.group === 'outside_app' && record?.approvalStatus === 'scheduled') extras.push(btn('clearchase', 'Clear chase reminder'));
    // They are interested: a quote on the Clients page (clients.js), where this workspace sends them.
    if (window._quotesOn && (stage === 'replied' || stage === 'won')) extras.push(btn('quote', 'Send a quote'));
    // Approved and waiting under the 50-a-day limit: it can still be held back before it goes.
    if (stage === 'emailed' && row?.group === 'queued') extras.push(btn('unqueue', 'Don’t send it: back to To approve'));

    function btn(key, label, main) {
      return `<button type="button" data-lbp="${key}" ${busy ? 'disabled' : ''}
        class="${main ? 'btn-primary w-full min-h-[44px] text-[15px]' : 'btn-secondary border min-h-[40px] text-sm'} px-4 rounded-lg font-bold cursor-pointer transition disabled:opacity-60">${busy === key ? 'Working…' : esc(label)}</button>`;
    }
    const row2 = (label, value) => value ? `<dt class="text-gray-500">${esc(label)}</dt><dd class="m-0 text-gray-900 break-words">${value}</dd>` : '';

    return `
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 id="lbp-title" class="text-xl font-bold text-gray-900 break-words">${esc(row?.title || record?.title || '')}</h2>
          ${d.industry || d.domain ? `<p class="text-sm text-gray-600 mt-0.5">${esc([d.industry, d.domain].filter(Boolean).join(' · '))}</p>` : ''}
        </div>
        <button type="button" data-lbp="close" aria-label="Close" class="w-10 h-10 shrink-0 rounded-lg hover:bg-gray-100 flex items-center justify-center cursor-pointer">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"></path></svg>
        </button>
      </div>
      <div class="flex flex-wrap gap-1.5 mt-3">
        <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-gray-100 text-gray-800">${esc(STAGE_LABEL[stage] || stage)}</span>
        <span class="px-2 py-0.5 rounded-full border text-[11px] font-bold ${esc(chip.cls)}">${esc(chip.label || 'Unrated')}</span>
        ${row?.needsAttention ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800">Needs fixing</span>' : ''}
        ${outcome ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-800">${esc(outcome === 'won' ? 'Won' : outcome === 'lost' ? 'Lost' : 'Not a fit')}</span>` : ''}
      </div>
      ${primary ? `<div class="mt-4">${primary}</div>` : ''}
      ${extras.length ? `<div class="flex flex-wrap gap-2 mt-2">${extras.join('')}</div>` : ''}
      ${panel.error ? `<p class="mt-3 text-sm text-red-700">${esc(panel.error)}</p>` : ''}
      ${stage === 'deleted' ? deletedNoteHtml(row) : ''}
      <dl class="mt-5 grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-sm">
        ${row2('Contact', esc([d.contactName, email].filter(Boolean).join(' · ')) || '<span class="text-gray-500">Not found yet</span>')}
        ${row2('Phone', esc(d.phone || ''))}
        ${row2('Came from', esc(cameFrom(row, record)))}
        ${row2('Why it fits', reasons.length ? `<ul class="list-disc pl-4 space-y-0.5">${reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '')}
        ${row2('Next step', esc(typeof d.suggestedNextStep === 'string' ? d.suggestedNextStep : ''))}
      </dl>
      ${emailSectionHtml(stage, row, draft, sentAlready(d))}
      ${conversationSectionHtml(stage, row)}
      ${d.notes ? `<section class="mt-5"><h3 class="text-sm font-bold text-gray-900 mb-1.5">Notes</h3><p class="text-sm whitespace-pre-line text-gray-800">${esc(d.notes)}</p></section>` : ''}
      <details class="mt-5 text-sm text-gray-600">
        <summary class="cursor-pointer font-semibold text-gray-900">More details</summary>
        <p class="mt-2">${row?.score != null ? `Score ${esc(row.score)} out of 100. ` : ''}${stage === 'new' || stage === 'to_approve' ? `If nothing happens to it for ${esc(window.LeadRetention?.DAYS || 30)} days, it moves to Deleted.` : ''}</p>
      </details>
      ${stage === 'deleted' ? '' : `<div class="flex flex-wrap gap-2 mt-6 pt-4 border-t border-gray-100">
        ${btn('notes', 'Add a note')}
        ${btn('outcome', outcome ? 'Change outcome' : 'Record outcome')}
        ${btn('edit', 'Edit details')}
        ${btn('full', 'Full details')}
        <button type="button" data-lbp="delete" ${busy ? 'disabled' : ''} class="btn-destructive border min-h-[40px] px-4 rounded-lg text-sm font-bold cursor-pointer disabled:opacity-60">Delete</button>
      </div>`}`;
  }

  function deletedNoteHtml(row) {
    const R = window.LeadRetention || {};
    const key = row?.retentionReason;
    const label = (R.REASON_LABELS && R.REASON_LABELS[key]) || 'Deleted';
    const note = (R.REASON_NOTES && R.REASON_NOTES[key]) || 'Kept so a later search does not suggest the same company as though it were new. Sending it back for enrichment returns it to your leads.';
    return `<div class="mt-4 rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm"><p class="font-semibold text-gray-900">${esc(label)}</p><p class="text-gray-700 mt-1">${esc(note)}</p></div>`;
  }

  const sentAlready = (d) => typeof d.outreachSentAt === 'string' && d.outreachSentAt.trim() !== '';

  function emailSectionHtml(stage, row, draft, sent) {
    if (!draft || !draft.body) return '';
    const busy = panel.busy;
    const small = (key, label) => `<button type="button" data-lbp="${key}" ${busy ? 'disabled' : ''} class="btn-secondary border min-h-[36px] px-3 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-60">${busy === key ? 'Working…' : esc(label)}</button>`;
    const editable = !sent && (stage === 'to_approve' || stage === 'new');
    if (panel.editing && editable) {
      return `<section class="mt-5">
        <h3 class="text-sm font-bold text-gray-900 mb-2">Edit the email</h3>
        <label class="block text-xs font-semibold text-gray-700 mb-1" for="lbp-subject">Subject</label>
        <input id="lbp-subject" data-lbp-subject type="text" value="${esc(panel.draftEdit ? panel.draftEdit.subject : (draft.subject || ''))}" class="w-full min-h-[40px] px-3 rounded-lg border border-gray-300 text-sm">
        <label class="block text-xs font-semibold text-gray-700 mt-3 mb-1" for="lbp-body">Email</label>
        <textarea id="lbp-body" data-lbp-body rows="10" class="w-full px-3 py-2 rounded-lg border border-gray-300 text-sm leading-relaxed">${esc(panel.draftEdit ? panel.draftEdit.body : draft.body)}</textarea>
        <div class="flex flex-wrap gap-2 mt-2">
          <button type="button" data-lbp="saveemail" ${busy ? 'disabled' : ''} class="btn-primary min-h-[40px] px-4 rounded-lg text-sm font-bold cursor-pointer disabled:opacity-60">${busy === 'saveemail' ? 'Saving…' : 'Save'}</button>
          ${small('canceledit', 'Cancel')}
        </div>
      </section>`;
    }
    return `<section class="mt-5">
      <h3 class="text-sm font-bold text-gray-900 mb-2">${sent ? 'Email sent' : stage === 'to_approve' && row?.group === 'review' ? 'Email waiting for your OK' : 'Drafted email'}</h3>
      <div class="border border-gray-200 rounded-xl p-3.5 bg-gray-50">
        ${draft.subject ? `<p class="text-xs text-gray-600 mb-2">Subject: <span class="font-semibold text-gray-900">${esc(draft.subject)}</span></p>` : ''}
        <p class="text-sm leading-relaxed whitespace-pre-line text-gray-900">${esc(draft.body)}</p>
      </div>
      <div class="flex flex-wrap gap-2 mt-2">
        ${editable ? small('editemail', 'Edit email') + small('rewrite', 'Ask for a rewrite') : ''}
        ${small('copyemail', 'Copy')}
      </div>
    </section>`;
  }

  function conversationSectionHtml(stage, row) {
    if (!row || !row.threadId || !['emailed', 'replied', 'won', 'closed'].includes(stage)) return '';
    const t = panel.thread;
    if (panel.threadError) return `<section class="mt-5"><h3 class="text-sm font-bold text-gray-900 mb-1.5">Conversation</h3><p class="text-sm text-red-700">${esc(panel.threadError)}</p></section>`;
    if (!t) return `<section class="mt-5"><h3 class="text-sm font-bold text-gray-900 mb-1.5">Conversation</h3><p class="text-sm text-gray-500">Loading…</p></section>`;
    const busy = panel.busy;
    const msgs = (t.messages || []).slice(-6);
    const who = (m) => (m.direction === 'inbound' ? (t.thread?.contactEmail || 'They') : 'You');
    const enrol = t.enrolment;
    const canReply = (stage === 'replied' || stage === 'emailed') && !t.thread?.erasedAt && t.thread?.state !== 'closed';
    return `<section class="mt-5">
      <h3 class="text-sm font-bold text-gray-900 mb-2">Conversation</h3>
      ${enrol && enrol.state === 'active' ? `<div class="flex flex-wrap items-center gap-2 mb-2 text-xs text-gray-700"><span>Follow-ups running${enrol.nextSendAt ? `: next on ${esc(new Date(enrol.nextSendAt).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }))}` : ''}.</span>
        <button type="button" data-lbp="previewnext" ${busy ? 'disabled' : ''} class="btn-secondary border min-h-[32px] px-2.5 rounded-lg font-bold cursor-pointer disabled:opacity-60">${busy === 'previewnext' ? 'Writing…' : 'Preview the next one'}</button>
        <button type="button" data-lbp="nudge" ${busy ? 'disabled' : ''} class="btn-secondary border min-h-[32px] px-2.5 rounded-lg font-bold cursor-pointer disabled:opacity-60">${busy === 'nudge' ? 'Sending…' : 'Send the next one now'}</button>
        <button type="button" data-lbp="stopfollowups" ${busy ? 'disabled' : ''} class="btn-secondary border min-h-[32px] px-2.5 rounded-lg font-bold cursor-pointer disabled:opacity-60">${busy === 'stopfollowups' ? 'Stopping…' : 'Stop follow-ups'}</button></div>`
        : enrol && enrol.haltReasonLabel ? `<p class="text-xs text-gray-600 mb-2">${esc(enrol.haltReasonLabel)}</p>` : ''}
      ${(t.messages || []).length > msgs.length ? `<p class="text-xs text-gray-500 mb-1.5">Showing the last ${msgs.length} of ${fmt(t.messages.length)} emails.</p>` : ''}
      <ol class="flex flex-col gap-2 list-none p-0 m-0">${msgs.map((m) => `<li class="rounded-xl border p-3 ${m.direction === 'inbound' ? 'bg-violet-50 border-violet-200' : 'bg-white border-gray-200'}">
          <p class="text-xs text-gray-600 mb-1"><span class="font-semibold text-gray-900">${esc(who(m))}</span> · ${esc(new Date(m.occurredAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</p>
          <p class="text-sm whitespace-pre-line text-gray-900">${esc(String(m.body || '').slice(0, 1500))}${String(m.body || '').length > 1500 ? '…' : ''}</p>
        </li>`).join('') || '<li class="text-sm text-gray-500">No emails yet.</li>'}</ol>
      ${stage === 'emailed' && t.thread?.state !== 'replied' && t.thread?.state !== 'closed' ? `<div class="mt-2"><button type="button" data-lbp="directreply" ${busy ? 'disabled' : ''} class="btn-secondary border min-h-[36px] px-3 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-60">${busy === 'directreply' ? 'Recording…' : 'They replied to me directly'}</button>
        <span class="block text-xs text-gray-500 mt-1">Use this if they answered by phone or another email: it stops the follow-ups.</span></div>` : ''}
      ${canReply ? `<label class="block text-xs font-semibold text-gray-700 mt-3 mb-1" for="lbp-reply">Your reply</label>
        <textarea id="lbp-reply" data-lbp-reply rows="4" class="w-full px-3 py-2 rounded-lg border border-gray-300 text-sm" placeholder="Write a reply. It goes from your connected inbox.">${esc(panel.draftReply)}</textarea>
        <div class="mt-2"><button type="button" data-lbp="reply" ${busy ? 'disabled' : ''} class="btn-primary min-h-[40px] px-4 rounded-lg text-sm font-bold cursor-pointer disabled:opacity-60">${busy === 'reply' ? 'Sending…' : 'Send reply'}</button></div>` : ''}
    </section>`;
  }

  /**
   * "Why did you change it?" after an email edit — the Outreach tab's optional question, so edits
   * made here feed the template-feedback loop too (lead-generation `record_edit_feedback`).
   */
  async function askEditReason(assistantId, recordId) {
    const RC = window.RevenueConstants;
    if (!RC || !Array.isArray(RC.editReasons)) return;
    const reason = await window.choiceModal?.('Optional. Your edit is already saved; this teaches the drafter for next time.',
      RC.editReasons.map((r) => ({ value: r, label: esc(RC.editReasonLabel(r)) })), { title: 'Why did you change it?', cancelLabel: 'Skip' });
    if (!reason) return;
    let note;
    if (reason === 'other') {
      note = await window.promptModal?.('What was the reason?', { title: 'Why did you change it?', confirmLabel: 'Save', multiline: true });
      if (note === null || note === undefined) return;
      note = String(note).trim().slice(0, Number(RC.editNoteMax) || 500);
    }
    try {
      const r = await leadGen(assistantId, 'record_edit_feedback', { recordId, editReason: reason, ...(note ? { editNote: note } : {}) });
      window.showToast?.(r && r.recorded === false ? 'Your edit is saved, but the reason didn’t save.' : 'Thanks — noted for next time.', { icon: '✅' });
    } catch (err) {
      window.showToast?.(err.message || 'Couldn’t save the reason.', { icon: '⚠️' });
    }
  }

  async function loadThread(id, ctx) {
    const row = ctx.row;
    if (!row || !row.threadId || panel.thread || panel.threadLoading) return;
    panel.threadLoading = true;
    try { panel.thread = await send(THREADS, 'POST', { action: 'get', assistantId: ctx.assistantId, threadId: row.threadId }); }
    catch (err) { panel.threadError = err.message; }
    finally { panel.threadLoading = false; }
    if (panel.id === id) renderPanel(id, ctx);
  }

  function panelShell(inner) {
    return `<div data-lbp-overlay class="fixed inset-0 z-50">
      <button type="button" data-lbp="close" aria-label="Close lead details" class="absolute inset-0 w-full h-full bg-gray-900/30 cursor-pointer"></button>
      <aside role="dialog" aria-modal="true" aria-labelledby="lbp-title" class="absolute top-0 right-0 bottom-0 w-full sm:w-[28rem] max-w-full bg-white shadow-2xl overflow-y-auto p-5 sm:p-6">${inner}</aside>
    </div>`;
  }

  async function renderPanel(id, ctx) {
    const hostEl = document.querySelector('#leadboard-host [data-lb-panel-host]');
    if (!hostEl) return;
    if (panel.id !== id) { panel.id = id; panel.record = null; panel.row = null; panel.error = null; panel.busy = null; panel.focused = false; panel.editing = false; panel.thread = null; panel.threadError = null; panel.draftReply = ''; panel.draftEdit = null; }
    // The row can be missing for a moment while its group reloads after an action: keep the last one.
    if (ctx.row) panel.row = ctx.row;
    ctx = { ...ctx, row: panel.row };
    const paint = () => {
      const h = document.querySelector('#leadboard-host [data-lb-panel-host]');
      if (!h || panel.id !== id) return;
      h.innerHTML = panelShell(panel.record ? panelBodyHtml(ctx.row, panel.record, ctx)
        : panel.error ? `<p class="text-sm text-red-700">${esc(panel.error)}</p><button type="button" data-lbp="close" class="mt-3 underline font-bold">Close</button>`
        : '<p class="text-sm text-gray-500">Loading…</p>');
      wire(h, id, ctx);
      // Focus moves into the panel ONCE, when it opens — never on a later redraw, and never while
      // another dialog (a choice, a confirm, Notes…) is on top of it. A redraw that replaced the
      // element the user was on puts focus back on the same button.
      const otherDialog = document.getElementById('aura-confirm-modal') || [...document.querySelectorAll('[role="dialog"]')].some((d) => !h.contains(d) && d.offsetParent !== null);
      if (!otherDialog) {
        // Counted as done only once there is a Close button to land on (not the "Loading…" frame).
        const closeBtn = h.querySelector('[data-lbp="close"][aria-label="Close"]');
        if (!panel.focused && closeBtn) { panel.focused = true; closeBtn.focus(); }
        else if (ctx.focusKey) h.querySelector(`[data-lbp="${ctx.focusKey}"]`)?.focus();
      }
    };
    paint();
    if (!panel.record && !panel.loading) {
      const gen = ++panel.gen;
      panel.loading = true;
      try { panel.record = await getRecord(ctx.assistantId, id); }
      catch (err) { panel.error = err.message; }
      finally { panel.loading = false; }
      if (gen === panel.gen) paint();
    }
    loadThread(id, ctx);
  }

  function wire(h, id, ctx) {
    // Keyboard handled on the panel's OWN element: it only hears keys while focus is inside the
    // panel, so a dialog opened on top keeps its Tab and Esc, and nothing piles up on document
    // across redraws (each redraw replaces this element and its listener).
    const aside = h.querySelector('[role="dialog"]');
    h.querySelector('[data-lbp-overlay]')?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closePanel(ctx); return; }
      if (e.key !== 'Tab' || !aside) return;
      const f = [...aside.querySelectorAll('button:not([disabled]), [href], summary, input, textarea, select')].filter((x) => x.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    });
    h.querySelectorAll('[data-lbp]').forEach((b) => b.addEventListener('click', () => onPanel(b.getAttribute('data-lbp'), id, ctx)));
    h.querySelector('[data-lbp-reply]')?.addEventListener('input', (e) => { panel.draftReply = e.target.value; });
    const syncEdit = () => {
      panel.draftEdit = { subject: h.querySelector('[data-lbp-subject]')?.value ?? '', body: h.querySelector('[data-lbp-body]')?.value ?? '' };
    };
    h.querySelector('[data-lbp-subject]')?.addEventListener('input', syncEdit);
    h.querySelector('[data-lbp-body]')?.addEventListener('input', syncEdit);
  }

  function closePanel(ctx) {
    panel.id = null; panel.record = null; panel.row = null; panel.busy = null; panel.error = null; panel.focused = false;
    ctx.close();
  }

  async function onPanel(key, id, ctx) {
    const rec = panel.record;
    const row = ctx.row || { id, title: rec?.title };
    const reloadPanel = () => { panel.record = null; ctx.changed(); };
    if (key === 'close') { closePanel(ctx); return; }
    if (key === 'full') { window.AssistantDataHub?.openRecordModal?.(id); return; }
    if (key === 'editemail') {
      const dr = rec?.data?.outreachDraft || {};
      panel.draftEdit = { subject: dr.subject || '', body: dr.body || '' };
      panel.editing = true; renderPanel(id, ctx); setTimeout(() => document.getElementById('lbp-body')?.focus(), 0); return; }
    if (key === 'canceledit') { panel.editing = false; panel.draftEdit = null; renderPanel(id, ctx); return; }
    if (key === 'quote') {
      const d = rec?.data || {};
      window._clientsInitial = { place: 'new_quote', person: { company: row.title, name: d.contactName || '', email: panel.thread?.thread?.contactEmail || (window.LeadRecipient?.resolve ? window.LeadRecipient.resolve(d) : row.contactEmail) || '' } };
      closePanel(ctx); window.loadView?.('clients'); return;
    }
    if (key === 'copyemail') {
      const dr = rec?.data?.outreachDraft || {};
      const text = `${dr.subject ? `Subject: ${dr.subject}\n\n` : ''}${dr.body || ''}`;
      try { await navigator.clipboard.writeText(text); window.showToast?.('Email copied.', { icon: '✅' }); }
      catch { window.showToast?.('Couldn’t copy. Select the text and copy it yourself.', { icon: '⚠️' }); }
      return;
    }
    if (key === 'notes') {
      window.LeadNotesModal?.open({ assistantId: ctx.assistantId, recordId: id, title: row.title, existing: rec?.data?.notes || '', onSaved: reloadPanel });
      return;
    }
    if (key === 'outcome') {
      window.LeadOutcomeModal?.open({ assistantId: ctx.assistantId, recordId: id, title: row.title, existing: rec?.data?.dealOutcome || null, onSaved: reloadPanel });
      return;
    }
    if (key === 'edit') {
      if (rec) window.AssistantDataHub?.editLead?.(rec, { onSaved: reloadPanel });
      return;
    }
    if (key === 'delete') {
      const choice = await chooseDeleteReason();
      if (!choice) return;
      try {
        const del = await send(RECORDS, 'DELETE', choice.reason ? { id, reason: choice.reason } : { id });
        window.showToast?.(`${row.title || 'Lead'} moved to Deleted.`, { icon: '✅' });
        closePanel(ctx);
        ctx.changed();
        // The one follow-up that changes what the next run finds (the All leads offer): block the domain.
        if (del && del.canExcludeDomain && del.domain && del.campaignId) {
          const yes = await window.confirmModal?.(`Stop this search finding <strong>${esc(del.domain)}</strong>? It is added to the search’s exclusions; you can remove it by editing the search.`, { title: 'Noted', confirmLabel: 'Yes, exclude it', cancelLabel: 'No thanks', tone: 'primary' });
          if (yes) {
            try { await send(DISCOVERY, 'POST', { action: 'exclude_domain', campaignId: del.campaignId, domain: del.domain }); window.showToast?.(`${del.domain} won’t be suggested by that search again.`, { icon: '✅' }); }
            catch (err) { window.showToast?.(err.message || 'Could not exclude that domain.', { icon: '⚠️' }); }
          }
        }
      } catch (err) { panel.error = err.message; renderPanel(id, ctx); }
      return;
    }
    // Read what the user typed BEFORE the "Working…" redraw below rebuilds the boxes from the record.
    const typed = {
      subject: String(panel.draftEdit?.subject ?? '').trim(),
      body: String(panel.draftEdit?.body ?? ''),
      reply: String(panel.draftReply || '').trim(),
    };
    // Actions that run and then re-read the lead.
    panel.busy = key; panel.error = null; renderPanel(id, ctx);
    try {
      let out = null;
      if (key === 'approve') out = await approveAndSend(ctx.assistantId, [id], null, row.title);
      else if (key === 'saveemail') {
        const { subject, body } = typed;
        if (!body.trim()) throw new Error('The email can’t be empty.');
        const old = rec?.data?.outreachDraft || {};
        // Same as the Outreach tab's save: subject trimmed, body as typed; the first edit keeps what
        // the assistant wrote (draftOriginal, subject null when it had none).
        const merge = { outreachDraft: { ...old, subject, body } };
        if (!rec?.data?.draftOriginal) merge.draftOriginal = { subject: old.subject ?? null, body: old.body || '', at: new Date().toISOString() };
        await send(RECORDS, 'PATCH', { id, dataMerge: merge });
        panel.editing = false; panel.draftEdit = null;
        out = { message: 'Email saved.' };
        askEditReason(ctx.assistantId, id);
      }
      else if (key === 'rewrite') {
        const instruction = await window.promptModal?.('What should change? Leave it blank for a general improvement.', { title: 'Ask for a rewrite', confirmLabel: 'Rewrite', multiline: true });
        if (instruction === null || instruction === undefined) out = { cancelled: true };
        else { await leadGen(ctx.assistantId, 'improve_draft', { recordId: id, instruction: instruction.trim() || undefined }); out = { message: 'Rewritten. Read it before you send.' }; }
      }
      else if (key === 'marksent') {
        const ok = await window.confirmModal?.('Mark this email as sent? Use this when you sent it yourself. The lead moves to Emailed with a chase reminder.', { title: 'Mark as sent', confirmLabel: 'Mark as sent', tone: 'primary' });
        if (!ok) out = { cancelled: true };
        else {
          await send(RECORDS, 'PATCH', { id, approvalStatus: 'scheduled', scheduledFor: chaseDate().toISOString(), dataMerge: { outreachSentAt: new Date().toISOString(), outreachSentVia: 'manual', outreachDraftedAt: null } });
          out = { message: 'Marked as sent.' };
        }
      }
      else if (key === 'restore') {
        const d = await leadGen(ctx.assistantId, 'send_back_for_enrichment', { recordId: id });
        out = { message: d.message || 'Back in your leads.' };
      }
      else if (key === 'tryagain') {
        out = await tryAgainOne(ctx.assistantId, row);
      }
      else if (key === 'unarchive') {
        await restoreToApprove(ctx.assistantId, id);
        out = { message: 'Back in To approve. Nothing was sent.' };
      }
      else if (key === 'backtoapprove') {
        await send(RECORDS, 'PATCH', { id, approvalStatus: 'pending_approval', dataMerge: { outreachStage: 'review', outreachDraftedAt: null } });
        out = { message: 'Back in To approve. Nothing was sent.' };
      }
      else if (key === 'archive') {
        const ok = await window.confirmModal?.('Turn this lead down? Nothing is sent. It moves to Closed, where you can restore it, and later searches learn to skip companies like it.', { title: 'Turn down', confirmLabel: 'Turn down', tone: 'primary' });
        if (!ok) out = { cancelled: true };
        else { await send(RECORDS, 'PATCH', { id, approvalStatus: 'rejected' }); out = { message: 'Turned down. It’s under Closed.' }; }
      }
      else if (key === 'sendnow') {
        out = await sendOne(ctx.assistantId, id, row.title);
      }
      else if (key === 'unqueue') {
        await send(SEND_JOBS, 'POST', { action: 'unqueue', assistantId: ctx.assistantId, recordId: id });
        out = { message: 'Held back. It’s in To approve, and nothing was sent.' };
      }
      else if (key === 'clearchase') {
        // The Outreach card's "Clear chase reminder": scheduled → approved drops the reminder date.
        await send(RECORDS, 'PATCH', { id, approvalStatus: 'approved' });
        out = { message: 'Chase reminder cleared.' };
      }
      else if (key === 'nudge') {
        const ok = await window.confirmModal?.('Send the next follow-up email now, instead of waiting for its day? It goes from your connected inbox.', { title: 'Send the next one now', confirmLabel: 'Send now', tone: 'primary' });
        if (!ok) out = { cancelled: true };
        else {
          const r = await send(THREADS, 'POST', { action: 'nudge', assistantId: ctx.assistantId, threadId: row.threadId }).catch((err) => {
            if (err.status === 409 && (err.data?.code === 'NOT_ACTIVE' || !(err.data?.error || err.data?.message))) throw new Error('No follow-ups are running for this lead.');
            throw err;
          });
          panel.thread = null;
          out = { message: r && r.sent === false ? (r.message || 'Nothing was sent.') : 'The next follow-up has gone.', ok: !(r && r.sent === false) };
        }
      }
      else if (key === 'previewnext') {
        // lead-generation preview_follow_up writes it the way it would be sent — nothing is sent.
        const ok = await window.confirmModal?.('Write a preview of the next follow-up? Nothing is sent. It counts towards your monthly usage.', { title: 'Preview the next one', confirmLabel: 'Preview', tone: 'primary' });
        if (!ok) out = { cancelled: true };
        else {
          const p = await leadGen(ctx.assistantId, 'preview_follow_up', { threadId: row.threadId });
          await window.alertModal?.(
            `${p.subject ? `<strong>${esc(p.subject)}</strong><br><br>` : ''}<span style="white-space:pre-line">${esc(p.body || p.text || '')}</span><br><br><em>${esc(p.note || 'A preview — nothing was sent.')}</em>`,
            { title: `Follow-up ${esc(p.position || '')}${p.isLast ? ' (the last one)' : ''}` });
          out = { changed: false };
        }
      }
      else if (key === 'directreply') {
        // null is Cancel; an empty string is "record it with no text" (assistant-lead-threads.js).
        const note = await window.promptModal?.('Paste what they said, if you have it. It goes into the conversation so the next person reading it knows what was said. You can leave it empty.',
          { title: 'They replied to you directly', confirmLabel: 'Record it', multiline: true, required: false });
        if (note === null || note === undefined) out = { cancelled: true };
        else {
          const r = await send(THREADS, 'POST', { action: 'record_direct_reply', assistantId: ctx.assistantId, threadId: row.threadId, note: String(note || '').trim() });
          panel.thread = null;
          out = { message: r.message || 'Recorded. The follow-ups have stopped.' };
        }
      }
      else if (key === 'stopfollowups') {
        await send(THREADS, 'POST', { action: 'stop_follow_ups', assistantId: ctx.assistantId, threadId: row.threadId });
        panel.thread = null;
        out = { message: 'Follow-ups stopped.' };
      }
      else if (key === 'reply') {
        const replyBody = typed.reply;
        if (!replyBody) throw new Error('Write your reply first.');
        const ok = await window.confirmModal?.(`Send this reply to ${esc(panel.thread?.thread?.contactEmail || 'them')} from your connected inbox?`, { title: 'Send reply', confirmLabel: 'Send', tone: 'primary' });
        if (!ok) out = { cancelled: true };
        else {
          const r = await send(THREADS, 'POST', { action: 'reply', assistantId: ctx.assistantId, threadId: row.threadId, replyBody });
          panel.thread = null;
          // Only a real send clears the box: on "not sent" (no inbox, suppressed…) the words stay, so
          // the user can copy them as the message suggests.
          if (r.sent === false) out = { ok: false, message: r.message || 'Nothing was sent.' };
          else { panel.draftReply = ''; out = { message: 'Reply sent.' }; }
        }
      }
      else if (key === 'research') { const d = await leadGen(ctx.assistantId, 'enrich_lead', { recordId: id }); out = { message: d.message || 'Research done.' }; }
      else if (key === 'move') { await send(RECORDS, 'PATCH', { id, approvalStatus: 'pending_approval', dataMerge: { outreachStage: 'review' } }); out = { message: 'Moved to To approve.' }; }
      else if (key === 'reconnect') { out = await runRow('reconnect', row, ctx); }
      if (out && out.cancelled) { panel.busy = null; renderPanel(id, ctx); return; }
      if (out && out.message) window.showToast?.(out.message, { icon: out.ok === false ? '⚠️' : '✅' });
      panel.busy = null;
      if (!out || out.changed !== false) reloadPanel(); else renderPanel(id, ctx);
    } catch (err) {
      panel.busy = null; panel.error = err.message; renderPanel(id, ctx);
    }
  }

  // ── First email offer (the Outreach tab's offer strip) ───────────────────────
  const OFFER_LABELS = {
    gift: 'A free gift (a sign-up form with a free download)',
    intro_offer: 'Your free trial or introductory offer',
    reply: 'No offer — just ask a question',
  };
  async function chooseOffer(assistantId) {
    let r = null;
    try { r = await leadGen(assistantId, 'outreach_readiness', {}); } catch (err) { window.showToast?.(err.message, { icon: '⚠️' }); return; }
    const c = r?.offer?.choice;
    const current = c && typeof c === 'object' ? c.kind : c;
    const forms = Array.isArray(r?.offer?.giftForms) ? r.offer.giftForms : [];
    const kind = await window.choiceModal?.('First emails never carry a link. This is what the first follow-up offers once they show interest.',
      Object.entries(OFFER_LABELS).map(([value, label]) => ({ value, label: esc(label) + (value === current ? ' <span style="color:#6b7280">(current)</span>' : ''),
        description: value === 'gift' && !forms.length ? 'Add a sign-up form with a free download first (Audience ▸ Sign-up forms).' : '' })),
      { title: 'First email offer' });
    if (!kind) return;
    let formId;
    if (kind === 'gift') {
      if (!forms.length) { await window.alertModal?.('None of your sign-up forms sends a free download yet. Add one in Audience ▸ Sign-up forms ▸ Free download first.', { title: 'No free download yet' }); return; }
      formId = forms.length === 1 ? forms[0].id : await window.choiceModal?.('Which sign-up form?', forms.map((f) => ({ value: f.id, label: esc(f.name || f.title || `Form ${f.id}`) })), { title: 'The free gift' });
      if (!formId) return;
    }
    try {
      await leadGen(assistantId, 'set_outreach_offer', { offer: kind, ...(formId ? { formId } : {}) });
      window.showToast?.('Saved. New first emails and follow-ups use it.', { icon: '✅' });
    } catch (err) { window.showToast?.(err.message, { icon: '⚠️' }); }
  }

  // ── Header buttons ───────────────────────────────────────────────────────────
  function addLead(assistantId) {
    if (window.AssistantDataHub?.addLead) { window.AssistantDataHub.addLead(); return; }
    window._activateMainTab?.('datahub');
  }

  function openLeadIdeas(assistantId) {
    const li = window.AssistantLeadIdeas;
    if (!li) return;
    li.init({ assistantId, cfg: window.AssistantDashboardRegistry?.get('lead_qualifier')?.ideasReview });
    li.open();
  }

  window.LeadBoardActions = { bulkActionsFor, runBulk, assistantStepFor, runRow, renderPanel, addLead, openLeadIdeas, chooseOffer, sendJobAction, tryAgainFrom, SEND_MAX };
})();
