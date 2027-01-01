// Shared UI dialogs: the toast, the styled stand-ins for the browser's alert(), confirm() and
// prompt(), and `choiceModal` for a question with more than two answers.
// Every page that reports an error or asks a question loads this — before it existed
// these lived inside workspace.html, so any other page calling window.showToast?.() reported
// NOTHING, and anything that had to ask fell back to the browser's own grey box.
//
// Inline styles on purpose: arbitrary Tailwind classes aren't in the prebuilt style.css, so a
// class added here would silently no-op.

/**
 * Escape text for the dialog bodies below, which are written as HTML.
 *
 * Shipped here because the dialogs are: workspace.html has its own `_rqEsc`, but every other page
 * that loads this file has nothing, and "no escape function to hand" is how a server-supplied
 * error message ends up interpreted as markup.
 */
window.escapeHtml = function (s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
};

/**
 * Keyboard focus for a dialog built elsewhere (the template viewer, the media picker, the website
 * preview full screen): focus moves to `first` (or the first control), Tab and Shift+Tab wrap inside
 * `root`, and release() puts focus back where it was before the dialog opened.
 */
window.holdDialogFocus = function (root, first) {
  const before = document.activeElement;
  const SEL = 'button:not([disabled]),[href],input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const controls = () => [...root.querySelectorAll(SEL)].filter((el) => el.offsetParent !== null);
  const onKey = (e) => {
    if (e.key !== 'Tab') return;
    const list = controls();
    if (!list.length) return;
    const a = list[0];
    const z = list[list.length - 1];
    const inside = root.contains(document.activeElement);
    if (e.shiftKey && (!inside || document.activeElement === a)) { e.preventDefault(); z.focus(); }
    else if (!e.shiftKey && (!inside || document.activeElement === z)) { e.preventDefault(); a.focus(); }
  };
  document.addEventListener('keydown', onKey, true);
  (first || controls()[0])?.focus();
  return () => {
    document.removeEventListener('keydown', onKey, true);
    if (before && before.isConnected && typeof before.focus === 'function') before.focus();
  };
};

/**
 * Page dialogs — a dialog whose markup lives in a page (a form, a picker, a chart) rather than being
 * built here. Mark the overlay `data-dialog` and its close (×) button `data-dialog-cancel`; the page
 * keeps opening and closing it by toggling `hidden` exactly as before. While one is open it gets
 * what confirmModal gives: role="dialog" + aria-modal, labelled by its heading, focus moved in, Tab
 * and Shift+Tab kept inside it, Escape pressing its close button (so the page's own close logic
 * runs), and focus returned to the button that opened it. Stacked dialogs (one opened over another)
 * act on the TOPMOST only — holdDialogFocus per dialog would fight over Tab.
 *
 * The assistant-detail page's ten hand-built dialogs had none of this (UI review, 2026-10-21).
 */
(function () {
  const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const opened = []; // { el, before }, oldest first
  const isOpen = (el) => el.isConnected && !el.classList.contains('hidden') && el.style.display !== 'none';
  const controls = (el) => [...el.querySelectorAll(FOCUSABLE)].filter((c) => c.offsetParent !== null);

  function sync(el) {
    const i = opened.findIndex((o) => o.el === el);
    if (isOpen(el) && i < 0) {
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-modal', 'true');
      if (!el.hasAttribute('aria-labelledby')) {
        const h = el.querySelector('h1,h2,h3');
        if (h) { if (!h.id) h.id = `${el.id || 'dialog'}-title`; el.setAttribute('aria-labelledby', h.id); }
      }
      opened.push({ el, before: document.activeElement });
      // After the page has finished filling it in (most open, then render).
      setTimeout(() => { if (isOpen(el) && !el.contains(document.activeElement)) controls(el)[0]?.focus(); }, 0);
    } else if (!isOpen(el) && i >= 0) {
      const [{ before }] = opened.splice(i, 1);
      if (before && before.isConnected && typeof before.focus === 'function') before.focus();
    }
  }

  function start() {
    document.querySelectorAll('[data-dialog]').forEach(sync);
    new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'attributes' && m.target.nodeType === 1 && m.target.hasAttribute('data-dialog')) sync(m.target);
      }
      // A view swap can remove an open dialog from the page without closing it.
      for (let i = opened.length - 1; i >= 0; i--) if (!opened[i].el.isConnected) opened.splice(i, 1);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'], subtree: true, childList: true });
  }

  // confirmModal / alertModal / promptModal / choiceModal can open OVER a page dialog; while one is
  // up its own keyboard handling owns the keys (its Escape must not also close the dialog beneath).
  const BUILT_HERE = '#aura-confirm-modal';

  document.addEventListener('keydown', (e) => {
    const top = opened[opened.length - 1]?.el;
    if (!top || !isOpen(top) || document.querySelector(BUILT_HERE)) return;
    if (e.key === 'Escape') {
      const close = top.querySelector('[data-dialog-cancel]');
      if (close) { e.preventDefault(); e.stopPropagation(); close.click(); }
      return;
    }
    if (e.key !== 'Tab') return;
    const list = controls(top);
    if (!list.length) return;
    const a = list[0];
    const z = list[list.length - 1];
    const inside = top.contains(document.activeElement);
    if (e.shiftKey && (!inside || document.activeElement === a)) { e.preventDefault(); z.focus(); }
    else if (!e.shiftKey && (!inside || document.activeElement === z)) { e.preventDefault(); a.focus(); }
  }, true);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();

// Lightweight, dependency-free toast. Inline styles on purpose: arbitrary
// Tailwind classes aren't in the prebuilt style.css, so they'd no-op here.
window.showToast = function (message, opts = {}) {
  let container = document.getElementById('aura-toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'aura-toast-container';
    container.style.cssText = 'position:fixed;bottom:1.5rem;left:50%;transform:translateX(-50%);z-index:11000;display:flex;flex-direction:column;gap:.5rem;align-items:center;pointer-events:none;';
    document.body.appendChild(container);
  }
  // An error stays up twice as long and is announced at once (role=alert): at 4s a phone user lost
  // "Reschedule failed" before reading it. opts.tone:'error' says so explicitly; the ⚠️/❌ icon every
  // existing failure toast already passes counts too, so those callers needed no change.
  const isError = opts.tone === 'error' || opts.icon === '⚠️' || opts.icon === '❌';
  const toast = document.createElement('div');
  toast.setAttribute('role', isError ? 'alert' : 'status');
  toast.style.cssText = 'pointer-events:auto;max-width:90vw;background:#1f2937;color:#fff;padding:.75rem 1rem;border-radius:.75rem;box-shadow:0 10px 25px rgba(0,0,0,.18);font-size:.875rem;font-weight:500;display:flex;align-items:center;gap:.5rem;opacity:0;transform:translateY(.5rem);transition:opacity .2s ease,transform .2s ease;';
  const icon = document.createElement('span');
  icon.textContent = opts.icon || '🔒';
  const text = document.createElement('span');
  text.textContent = message;
  toast.append(icon, text);
  // opts.action = { label, onClick }: one button, so a toast that names a place can also take you
  // there (the reject toast pointed at an archive with no way to reach it from the page you were on).
  if (opts.action && opts.action.label && typeof opts.action.onClick === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = opts.action.label;
    btn.style.cssText = 'margin-left:.25rem;flex-shrink:0;background:transparent;border:1px solid rgba(255,255,255,.45);color:#fff;font-weight:700;font-size:.8125rem;padding:.25rem .625rem;border-radius:.5rem;cursor:pointer;';
    btn.addEventListener('click', () => { toast.remove(); opts.action.onClick(); });
    toast.appendChild(btn);
  }
  container.appendChild(toast);
  requestAnimationFrame(() => { toast.style.opacity = '1'; toast.style.transform = 'translateY(0)'; });
  const hide = () => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(.5rem)';
    setTimeout(() => toast.remove(), 250);
  };
  const ms = opts.duration || (isError ? 8000 : 4000);
  // Hovering holds it, so a message can be finished (or its button reached) before it goes.
  let timer = setTimeout(hide, ms);
  toast.addEventListener('mouseenter', () => clearTimeout(timer));
  toast.addEventListener('mouseleave', () => { clearTimeout(timer); timer = setTimeout(hide, 2500); });
};

// ── US3: destructive confirm modal + draft cancellation ──────────────
// Generic confirm modal (inline styles — arbitrary Tailwind classes aren't in the prebuilt CSS).
/** The confirm button's colours by intent — the same values as .btn-golive / -primary / -destructive. */
var DIALOG_TONES = {
  golive: { bg: '#00e55c', ink: '#1f1e1b' },
  primary: { bg: '#d6006b', ink: '#fff' },
  destructive: { bg: '#dc2626', ink: '#fff' },
};

window.showConfirmModal = function(message, onConfirm, opts = {}) {
  document.getElementById('aura-confirm-modal')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'aura-confirm-modal';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:11500;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);padding:1rem;';
  // Neutral defaults. They used to read "Cancel setup?" / "Yes, delete draft" / "Keep editing",
  // from the one flow this was written for — so every later caller that passed no labels offered
  // to delete a draft regardless of what it was actually asking. Callers name their own verbs.
  const title   = opts.title   || 'Are you sure?';
  const confirm = opts.confirmLabel || 'Confirm';
  const cancel  = opts.cancelLabel  || 'Cancel';
  // `tone` names the button's INTENT, matching the app's .btn-* palette (input.css): approving or
  // paying is golive, an ordinary next step is primary, anything that removes or stops is
  // destructive — still the default, because most confirms in the app ask about exactly that.
  // `confirmColor` is the older escape hatch and still wins when given.
  const tone = DIALOG_TONES[opts.tone] || DIALOG_TONES.destructive;
  const confirmBg = opts.confirmColor || tone.bg;
  const confirmInk = opts.confirmColor ? '#fff' : tone.ink;
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:1rem;max-width:24rem;width:100%;padding:1.5rem;box-shadow:0 20px 50px rgba(0,0,0,.25);">
      <h3 style="font-size:1.05rem;font-weight:700;color:#111827;margin:0 0 ${message ? '.5rem' : '1.25rem'};">${title}</h3>
      ${message ? `<p style="font-size:.875rem;color:#4b5563;margin:0 0 1.25rem;line-height:1.5;">${message}</p>` : ''}
      <div style="display:flex;gap:.5rem;justify-content:flex-end;">
        ${opts.hideCancel ? '' : `<button id="acm-cancel" style="cursor:pointer;font-size:.875rem;font-weight:600;color:#1f1e1b;background:#f6f3eb;border:1px solid #eae4d7;padding:.5rem .9rem;border-radius:.6rem;">${cancel}</button>`}
        <button id="acm-confirm" style="cursor:pointer;font-size:.875rem;font-weight:600;color:${confirmInk};background:${confirmBg};border:none;padding:.5rem .9rem;border-radius:.6rem;">${confirm}</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  // Escape cancels and the cancel button holds focus. This stands in for a browser confirm(),
  // so the keyboard has to behave like one. Captured and stopped so the Escape that dismisses
  // this dialog cannot also reach whatever it is sitting on top of.
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(true); } };
  const close = (cancelled) => {
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (cancelled && opts.onCancel) opts.onCancel();
  };
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(true); });
  overlay.querySelector('#acm-cancel')?.addEventListener('click', () => close(true));
  overlay.querySelector('#acm-confirm').addEventListener('click', async () => { close(false); await onConfirm(); });
  // Cancel holds focus where there is one — on a destructive question the safe answer should be
  // the one under the return key. A single-button dialog has only the one place to put it.
  (overlay.querySelector('#acm-cancel') || overlay.querySelector('#acm-confirm')).focus();
};

/**
 * showConfirmModal as a promise, for async flows that need the answer inline — exactly where a
 * browser confirm() used to sit. Resolves false on cancel, Escape or a click on the backdrop.
 * `message` is written as HTML (it is innerHTML'd), so escape anything user- or data-derived.
 */
window.confirmModal = function(message, opts = {}) {
  return new Promise((resolve) => {
    window.showConfirmModal(message, () => resolve(true), { ...opts, onCancel: () => resolve(false) });
  });
};

/**
 * One-button dialog — the styled stand-in for alert(), for a message with too much in it to fit
 * a toast (several sentences, or a paragraph break). A one-line error is still a toast.
 */
window.alertModal = function(message, opts = {}) {
  return new Promise((resolve) => {
    window.showConfirmModal(message, () => resolve(), {
      confirmLabel: 'OK',
      tone: 'primary',
      ...opts,
      hideCancel: true,
      onCancel: () => resolve(),
    });
  });
};

/**
 * Something shown ONCE and never again, such as a new API key: the value in a box that wraps to fit,
 * with a Copy button. Resolves when the person presses Done.
 *
 * Only Done closes it. In the other dialogs a stray backdrop click or Escape is a harmless "no";
 * here it would throw the value away with no way to get it back. `value` is set as text; `message`
 * and `note` are innerHTML'd — escape data-derived text.
 */
window.copyOnceModal = function(value, opts = {}) {
  return new Promise((resolve) => {
    document.getElementById('aura-confirm-modal')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'aura-confirm-modal';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:11500;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);padding:1rem;';
    overlay.innerHTML = `
    <div role="dialog" aria-modal="true" aria-labelledby="acom-title" style="background:#fff;border-radius:1rem;max-width:28rem;width:100%;max-height:100%;overflow-y:auto;box-sizing:border-box;padding:1.5rem;box-shadow:0 20px 50px rgba(0,0,0,.25);">
      <h3 id="acom-title" style="font-size:1.05rem;font-weight:700;color:#111827;margin:0 0 .5rem;">${opts.title || 'Copy this now'}</h3>
      ${opts.message ? `<p style="font-size:.875rem;color:#4b5563;margin:0 0 .85rem;line-height:1.5;">${opts.message}</p>` : ''}
      <div id="acom-value" style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.8125rem;line-height:1.5;color:#111827;background:#f6f3eb;border:1px solid #eae4d7;border-radius:.6rem;padding:.7rem .8rem;overflow-wrap:anywhere;word-break:break-all;user-select:all;-webkit-user-select:all;"></div>
      ${opts.note ? `<p style="font-size:.75rem;color:#6b7280;margin:.75rem 0 0;line-height:1.5;overflow-wrap:anywhere;">${opts.note}</p>` : ''}
      <p id="acom-status" role="status" style="font-size:.75rem;color:#4b5563;margin:.5rem 0;min-height:1.125rem;"></p>
      <div style="display:flex;gap:.5rem;justify-content:flex-end;">
        <button type="button" id="acom-done" style="cursor:pointer;font-size:.875rem;font-weight:600;color:#1f1e1b;background:#f6f3eb;border:1px solid #eae4d7;padding:.5rem .9rem;border-radius:.6rem;">Done</button>
        <button type="button" id="acom-copy" style="cursor:pointer;font-size:.875rem;font-weight:600;color:#fff;background:#d6006b;border:none;padding:.5rem .9rem;border-radius:.6rem;">${opts.copyLabel || 'Copy'}</button>
      </div>
    </div>`;
    const box = overlay.querySelector('#acom-value');
    const status = overlay.querySelector('#acom-status');
    box.textContent = value;
    document.body.appendChild(overlay);
    const release = window.holdDialogFocus(overlay, overlay.querySelector('#acom-copy'));
    overlay.querySelector('#acom-copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(value);
        status.textContent = 'Copied.';
      } catch {
        // No clipboard access: select it, so the keyboard shortcut is all that is left to do.
        window.getSelection()?.selectAllChildren(box);
        status.textContent = 'Your browser blocked copying. It is selected now, so press Ctrl+C, or Cmd+C on a Mac.';
      }
    });
    overlay.querySelector('#acom-done').addEventListener('click', () => { release(); overlay.remove(); resolve(); });
  });
};

/**
 * A question with more than two answers — the dialog `confirmModal` cannot be.
 *
 * `options` is `[{ value, label, description? }, …]`, rendered as a stacked list of buttons, and
 * the promise resolves the chosen `value`. Backing out — the cancel button, Escape, or the
 * backdrop — resolves null, so a caller reads it exactly like `confirmModal` returning false.
 *
 * Why it exists: "connect Gmail or Outlook, or neither?" is three answers, and squeezing it into a
 * confirm makes one of the two real choices the CANCEL button — which Escape and a stray backdrop
 * click would then pick on the user's behalf. `message`, labels and descriptions are innerHTML'd,
 * so escape anything data-derived.
 */
window.choiceModal = function(message, options, opts = {}) {
  return new Promise((resolve) => {
    document.getElementById('aura-confirm-modal')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'aura-confirm-modal';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:11500;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);padding:1rem;';
    const title = opts.title || 'Choose one';
    const cancel = opts.cancelLabel || 'Cancel';
    const btnCss = 'display:block;width:100%;box-sizing:border-box;text-align:left;cursor:pointer;background:#fff;border:1px solid #d1d5db;border-radius:.6rem;padding:.7rem .9rem;margin:0 0 .5rem;font-family:inherit;';
    overlay.innerHTML = `
    <div style="background:#fff;border-radius:1rem;max-width:26rem;width:100%;padding:1.5rem;box-shadow:0 20px 50px rgba(0,0,0,.25);">
      <h3 style="font-size:1.05rem;font-weight:700;color:#111827;margin:0 0 .5rem;">${title}</h3>
      ${message ? `<p style="font-size:.875rem;color:#4b5563;margin:0 0 .85rem;line-height:1.5;">${message}</p>` : ''}
      <div id="achm-options">
        ${(options || []).map((o, i) => `
          <button type="button" data-achm-index="${i}" style="${btnCss}">
            <span style="display:block;font-size:.875rem;font-weight:700;color:#111827;">${o.label}</span>
            ${o.description ? `<span style="display:block;font-size:.8125rem;color:#6b7280;margin-top:.15rem;">${o.description}</span>` : ''}
          </button>`).join('')}
      </div>
      <div style="display:flex;justify-content:flex-end;margin-top:.75rem;">
        <button id="achm-cancel" style="cursor:pointer;font-size:.875rem;font-weight:600;color:#1f1e1b;background:#f6f3eb;border:1px solid #eae4d7;padding:.5rem .9rem;border-radius:.6rem;">${cancel}</button>
      </div>
    </div>`;
    document.body.appendChild(overlay);

    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
    const done = (value) => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(value);
    };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) done(null); });
    overlay.querySelector('#achm-cancel').addEventListener('click', () => done(null));
    overlay.querySelector('#achm-options').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-achm-index]');
      if (btn) done((options[Number(btn.getAttribute('data-achm-index'))] || {}).value ?? null);
    });
    // Cancel holds focus for the same reason it does on the confirm dialog: the answer under the
    // return key should be the one that changes nothing.
    overlay.querySelector('#achm-cancel').focus();
  });
};

/**
 * The same dialog with a text box in it — the styled stand-in for prompt().
 *
 * Resolves the text that was entered, or null when the user backs out, so a call site that
 * tested `=== null` for "cancelled" reads exactly as it did against the browser's own prompt.
 * With `required`, the confirm button stays disabled until something is typed; `multiline`
 * swaps the input for a textarea; `inputType` ('datetime-local', 'date', …) asks for a picker
 * instead of free text. `message` is innerHTML'd — escape data-derived text.
 */
window.promptModal = function(message, opts = {}) {
  return new Promise((resolve) => {
    document.getElementById('aura-confirm-modal')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'aura-confirm-modal';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:11500;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);padding:1rem;';
    const title   = opts.title || 'Add a note';
    const confirm = opts.confirmLabel || 'Save';
    const cancel  = opts.cancelLabel  || 'Cancel';
    const fieldCss = 'width:100%;box-sizing:border-box;font-size:.875rem;color:#111827;background:#fff;border:1px solid #d1d5db;border-radius:.6rem;padding:.5rem .7rem;margin:0 0 1.25rem;font-family:inherit;';
    const field = opts.multiline
      ? `<textarea id="apm-input" rows="3" placeholder="${String(opts.placeholder || '').replace(/"/g, '&quot;')}" style="${fieldCss}resize:vertical;"></textarea>`
      // `inputType` lets a caller ask for a date/time picker ('datetime-local', 'date') — the
      // Calendar's "Move…" uses it, because dragging is the only other way to move a post and a
      // phone or a keyboard can't drag. `min` is passed through for those types.
      : `<input id="apm-input" type="${/^(text|date|datetime-local|time|number|email|url)$/.test(opts.inputType || '') ? opts.inputType : 'text'}"${opts.min ? ` min="${String(opts.min).replace(/"/g, '&quot;')}"` : ''} aria-label="${String(opts.inputLabel || opts.title || 'Answer').replace(/"/g, '&quot;')}" placeholder="${String(opts.placeholder || '').replace(/"/g, '&quot;')}" style="${fieldCss}">`;
    overlay.innerHTML = `
    <div style="background:#fff;border-radius:1rem;max-width:26rem;width:100%;padding:1.5rem;box-shadow:0 20px 50px rgba(0,0,0,.25);">
      <h3 style="font-size:1.05rem;font-weight:700;color:#111827;margin:0 0 .5rem;">${title}</h3>
      <p style="font-size:.875rem;color:#4b5563;margin:0 0 .85rem;line-height:1.5;">${message}</p>
      ${field}
      ${opts.multiline && opts.enterSubmits ? '<p style="font-size:.75rem;color:#6b7280;margin:-1rem 0 1rem;">Press Enter to send · Shift+Enter for a new line</p>' : ''}
      <div style="display:flex;gap:.5rem;justify-content:flex-end;">
        <button id="apm-cancel" style="cursor:pointer;font-size:.875rem;font-weight:600;color:#1f1e1b;background:#f6f3eb;border:1px solid #eae4d7;padding:.5rem .9rem;border-radius:.6rem;">${cancel}</button>
        <button id="apm-confirm" style="cursor:pointer;font-size:.875rem;font-weight:600;color:#fff;background:#d6006b;border:none;padding:.5rem .9rem;border-radius:.6rem;">${confirm}</button>
      </div>
    </div>`;
    document.body.appendChild(overlay);

    const input = overlay.querySelector('#apm-input');
    const okBtn = overlay.querySelector('#apm-confirm');
    input.value = opts.value || '';
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
    const done = (value) => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(value);
    };
    // Required means the button is unavailable rather than available-and-then-scolding.
    const sync = () => {
      const empty = opts.required && !input.value.trim();
      okBtn.disabled = !!empty;
      okBtn.style.opacity = empty ? '.45' : '';
      okBtn.style.cursor = empty ? 'not-allowed' : 'pointer';
    };
    input.addEventListener('input', sync);
    sync();

    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) done(null); });
    overlay.querySelector('#apm-cancel').addEventListener('click', () => done(null));
    okBtn.addEventListener('click', () => { if (!okBtn.disabled) done(input.value); });
    // Enter submits a single-line box, as it would in a browser prompt. A textarea keeps Enter
    // for new lines — the note fields here are the reason it is a textarea in the first place —
    // unless the caller passes `enterSubmits` (a short instruction, like "Improve it" on a lead's
    // email), where Enter sends and Shift+Enter adds a line, as in the chat box. `isComposing`
    // leaves Enter alone while an input method is still choosing characters.
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || okBtn.disabled) return;
      if (!opts.multiline || (opts.enterSubmits && !e.shiftKey)) { e.preventDefault(); done(input.value); }
    });
    input.focus();
  });
};

// ── The busy indicator ───────────────────────────────────────────────────────────────────────
// ONE "this is working, wait" signal for the whole product: the pink rotating circle the detail
// page's cards show while they load (.card-loading-spinner in assistant-detail.html). It replaces
// the browser's wait/progress mouse cursor, which was easy to miss, invisible on touch screens and
// not part of the brand.
//
// `window.bmsBusy(true|false)` is refcounted — two overlapping operations must not have the first
// to finish clear the indicator out from under the second — and shows nothing for the first 150ms,
// so a quick action doesn't flash it. `window.bmsWithBusy(fn)` wraps an async fn and clears it in a
// `finally`, so an error cannot strand it on screen. `window.bmsSpinnerHtml(px)` is the same circle
// inline, for a button or a panel. `pointer-events:none`: it signals, it never blocks a click.
(function () {
  var STYLE_ID = 'bms-busy-styles';
  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent =
      '.bms-spinner{display:inline-block;box-sizing:border-box;border-radius:9999px;border:3px solid #eae4d7;border-top-color:#ff007f;animation:bmsSpin .7s linear infinite;vertical-align:middle;flex-shrink:0;}'
      + '@keyframes bmsSpin{to{transform:rotate(360deg);}}'
      + '@media (prefers-reduced-motion: reduce){.bms-spinner{animation-duration:1.6s;}}'
      + '#bms-busy-indicator{position:fixed;left:50%;top:50%;z-index:12000;pointer-events:none;display:flex;align-items:center;justify-content:center;'
      + 'width:64px;height:64px;margin:-32px 0 0 -32px;border-radius:9999px;background:rgba(255,255,255,.92);box-shadow:0 10px 30px rgba(0,0,0,.12);'
      + 'opacity:0;transition:opacity .15s ease;}'
      + '#bms-busy-indicator.is-on{opacity:1;}';
    (document.head || document.documentElement).appendChild(st);
  }

  window.bmsSpinnerHtml = function (px) {
    ensureStyles();
    var s = Number(px) || 16;
    var b = s <= 16 ? 2 : 3;
    return '<span class="bms-spinner" role="status" aria-label="Loading" style="width:' + s + 'px;height:' + s + 'px;border-width:' + b + 'px;"></span>';
  };

  var depth = 0;
  var showTimer = null;
  function indicator() {
    var el = document.getElementById('bms-busy-indicator');
    if (!el && document.body) {
      ensureStyles();
      el = document.createElement('div');
      el.id = 'bms-busy-indicator';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.innerHTML = '<span class="bms-spinner" style="width:30px;height:30px;"></span><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);">Loading…</span>';
      document.body.appendChild(el);
    }
    return el;
  }

  window.bmsBusy = function (on) {
    depth = Math.max(0, depth + (on ? 1 : -1));
    if (depth > 0) {
      if (showTimer || indicator()?.classList.contains('is-on')) return;
      showTimer = setTimeout(function () {
        showTimer = null;
        if (depth > 0) indicator()?.classList.add('is-on');
      }, 150);
    } else {
      if (showTimer) { clearTimeout(showTimer); showTimer = null; }
      var el = document.getElementById('bms-busy-indicator');
      if (el) el.classList.remove('is-on');
    }
  };

  window.bmsWithBusy = async function (fn) {
    window.bmsBusy(true);
    try { return await fn(); }
    finally { window.bmsBusy(false); }
  };

  // ── "Loading…" placeholders get the spinner too ────────────────────────────────────────────
  // ~150 panels, tables and lists across the product say "Loading…" (or "Loading assistants…")
  // while they fetch, as bare grey text. Rather than hand-edit each, any element whose ONLY content
  // is such a phrase gets the pink circle in front of it — including ones rendered later through
  // innerHTML, via the observer. Leaf elements only (never a control: an <option>, a button's
  // "Checking…"), marked so a re-check never adds a second circle; when the content arrives the
  // placeholder is replaced wholesale and the circle goes with it.
  var LOADING_RE = /^(loading|fetching)\b[^<>]{0,50}(…|\.\.\.)$/i;
  var SKIP = { OPTION: 1, SELECT: 1, BUTTON: 1, TEXTAREA: 1, INPUT: 1, SCRIPT: 1, STYLE: 1, TITLE: 1, A: 1, LABEL: 1 };
  function decorate(el) {
    if (!el || el.nodeType !== 1 || SKIP[el.tagName]) return;
    if (el.hasAttribute('data-bms-spun')) {
      if (el.firstElementChild && el.firstElementChild.classList.contains('bms-spinner')) return;
      el.removeAttribute('data-bms-spun'); // its content was rewritten since — judge it afresh
    }
    if (el.childElementCount !== 0) return;
    var t = (el.textContent || '').trim();
    if (!t || !LOADING_RE.test(t)) return;
    if (el.closest('button, a, select, [data-no-spinner]')) return;
    el.setAttribute('data-bms-spun', '');
    var sp = document.createElement('span');
    sp.className = 'bms-spinner';
    sp.setAttribute('aria-hidden', 'true');
    sp.style.cssText = 'width:16px;height:16px;border-width:2px;margin-right:8px;';
    el.insertBefore(sp, el.firstChild);
  }
  function scan(root) {
    if (!root || root.nodeType !== 1) return;
    decorate(root);
    var all = root.getElementsByTagName('*');
    for (var i = 0; i < all.length; i++) decorate(all[i]);
  }
  function startPlaceholderSpinners() {
    if (!document.body) return;
    ensureStyles();
    scan(document.body);
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        // A textContent write ("Loading…") replaces the text node: the target is the element.
        if (r.target && r.target.nodeType === 1) decorate(r.target);
        else if (r.target && r.target.parentElement) decorate(r.target.parentElement);
        for (var j = 0; j < r.addedNodes.length; j++) {
          var n = r.addedNodes[j];
          if (n.nodeType === 1) scan(n);
        }
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startPlaceholderSpinners);
  else startPlaceholderSpinners();
})();
