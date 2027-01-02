/**
 * src/components/chat-session.js
 *
 * Main chat interface for the Digital Assistant orchestrator
 * (netlify/functions/chat-orchestrator.ts).
 *
 * Usage:
 *   const chat = window.ChatSession.mount({
 *     container,                    // HTMLElement to render into
 *     chatSessionId,                // number — continue an existing conversation
 *     assistantId,                  // number — start a new one (maps to aiAssistantId)
 *     assistantName,                // optional display name for the header/empty state
 *     roleKey,                      // optional snake_case catalog key — picks the
 *                                   //   zero-state starter prompts (assistant-starter-prompts.js)
 *     initialMessages,              // optional history rows: { role, content,
 *                                   //   uiElement | uiElementJson, createdAt }
 *     readOnly,                     // optional — an ARCHIVED transcript: renders the history
 *                                   //   with no composer, and sendMessage() is a no-op
 *     cardOnly,                     // optional — just the cards of initialMessages, no text,
 *                                   //   composer or footer; their buttons still work (Team feed)
 *   });
 *   chat.sendMessage(text)          // programmatic send
 *   chat.getSessionId()             // number | null (set after the first reply)
 *   chat.destroy()
 *
 * Netlify Functions buffer responses (no streaming), so a typing skeleton is shown
 * between send and reply. Assistant text renders as sanitised Markdown — via
 * marked + DOMPurify when the page loads them (workspace.html pattern), otherwise a
 * minimal escape-first fallback. Messages with a uiElementJson payload additionally
 * mount their "Disruptive UI" card through window.DisruptiveUIRegistry.
 */
(function () {
  'use strict';

  const ORCHESTRATOR_URL = '/.netlify/functions/chat-orchestrator';
  // Mirrors the orchestrator's server-side cap. 4,000 silently cut a pasted video transcript (Fix pipeline #98,
  // prod 2026-11-29): 20,000 is the size the server already reads from an attached document. The box has no
  // maxlength — a longer paste stays whole and tooLongMessage says so, instead of the browser cutting it.
  const MAX_MESSAGE_CHARS = 20000;
  const tooLongMessage = (n) => `That’s ${n.toLocaleString('en-GB')} characters — the chat takes up to ${MAX_MESSAGE_CHARS.toLocaleString('en-GB')}. Shorten it or send it in parts.`;
  // Roles whose chat takes files (route flag `acceptsAttachments` in chat-orchestrator.ts). Pictures
  // go into the media library first (media-picker.js upload); documents are read on the server.
  // The Meeting Note Taker takes transcripts only (`transcriptAttachments`, meeting-transcript.ts):
  // no pictures, and Zoom/Teams/Meet caption files (.vtt/.srt) as well as documents.
  const ATTACH_ROLES = {
    website_assistant: {
      pictures: true,
      docTypes: /\.(docx|pdf|txt|md)$/i,
      accept: 'image/*,.docx,.pdf,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain',
      title: 'Add pictures — upload, your library, find stock or create one — or attach a document',
      srLabel: 'Attach pictures or documents',
      placeholder: 'Type your message, or attach pictures and documents…',
      refused: 'use pictures, Word documents, PDFs or text files',
    },
    // The Shopkeeper (online shop Phase 2): photos of products only — "add this as a product" (product_photo card).
    shopkeeper: {
      pictures: true,
      docTypes: /(?!)/,
      documents: false,   // no PDFs or text either (the server refuses them too: route flag pictureAttachments)
      // The owner's own photo only (owner 2026-11-27): no stock or AI picture becomes a product listing.
      filesOnly: true,
      accept: 'image/*',
      title: 'Add a photo of a product — upload or choose from your library',
      srLabel: 'Attach a photo of a product',
      placeholder: 'Type your message, or attach a photo of a product…',
      refused: 'attach a photo (documents can\'t be used here)',
    },
    meeting_note_taker: {
      pictures: false,
      docTypes: /\.(docx|pdf|txt|md|vtt|srt)$/i,
      accept: '.txt,.docx,.pdf,.vtt,.srt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/vtt',
      title: 'Attach a meeting transcript (.txt, .docx, .pdf, or a .vtt/.srt file from Zoom, Teams or Google Meet)',
      srLabel: 'Attach a meeting transcript',
      placeholder: 'Paste your meeting notes, or attach the transcript…',
      refused: 'attach the transcript as a .txt, .docx, .pdf, .vtt or .srt file',
    },
  };
  const ATTACH_MAX = 5;
  const DOC_MAX_BYTES = 4 * 1024 * 1024;

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Escape-first Markdown: full renderer when marked + DOMPurify are on the page,
   * otherwise bold / italic / inline code / links / paragraphs only. Either path
   * returns HTML that is safe to inject.
   */
  function renderMarkdown(text) {
    if (window.marked && window.DOMPurify) {
      window.marked.setOptions({ breaks: true, gfm: true });
      return window.DOMPurify.sanitize(window.marked.parse(text));
    }
    let html = escapeHtml(text);
    html = html
      .replace(/`([^`\n]+)`/g, '<code class="bg-gray-100 rounded px-1 py-0.5 text-xs font-mono">$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g,
        '<a href="$2" target="_blank" rel="noopener noreferrer" class="text-emerald-700 font-semibold underline hover:text-emerald-800">$1</a>');
    return html
      .split(/\n{2,}/)
      .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
      .join('');
  }

  /**
   * A model quoting a draft back ("here's the revised post") often fences it or indents it four
   * spaces, which Markdown renders as a code block: monospace, one unwrapped line per paragraph,
   * and a horizontal scrollbar across the whole bubble. Nobody in this chat is reading code, so a
   * block reads as quoted copy instead — the bubble's own font, wrapped, set off by a rule.
   * Inline styles, not Tailwind classes: arbitrary variants here need a CSS rebuild to exist.
   */
  function softenCodeBlocks(root) {
    root.querySelectorAll('pre').forEach((pre) => {
      pre.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font-family:inherit;font-size:inherit;'
        + 'line-height:1.6;margin:0;padding:2px 0 2px 12px;border-left:3px solid #e5e7eb;background:none;overflow:visible;';
      pre.querySelectorAll('code').forEach((code) => {
        code.style.cssText = 'font-family:inherit;font-size:inherit;background:none;padding:0;white-space:inherit;';
      });
    });
  }

  function mount(props) {
    const { container, assistantName } = props || {};
    if (!(container instanceof HTMLElement)) {
      throw new Error('[ChatSession] mount() requires a container element.');
    }

    // ── State ──
    let chatSessionId = props.chatSessionId ?? null;
    const assistantId = props.assistantId ?? null;
    let sending = false;
    const attachCfg = Object.prototype.hasOwnProperty.call(ATTACH_ROLES, props.roleKey) ? ATTACH_ROLES[props.roleKey] : null;
    const canAttach = props.readOnly !== true && !!attachCfg;
    /** Files waiting to go with the next message: { file, kind: 'image' | 'document' }. */
    let pending = [];

    // Zero-state: a brand-new session (no visible history — system rows don't count)
    // greets with clickable starter prompts tailored to the assistant's roleKey.
    const hasHistory = (props.initialMessages || []).some(
      (m) => m && m.role !== 'system' && typeof m.content === 'string'
    );
    // props.starterPrompts: a surface's own first prompts (the Website tab's chat pane on a new site).
    const starterPrompts = hasHistory ? null
      : Array.isArray(props.starterPrompts) && props.starterPrompts.length ? props.starterPrompts
      : window.AssistantStarterPrompts ? window.AssistantStarterPrompts.get(props.roleKey) : null;

    // Read-only: an ARCHIVED conversation. chat-orchestrator.ts 409s on a non-active session, so
    // a composer here would only ever produce an error — the transcript is still worth reading,
    // which is the whole point of archiving rather than deleting. Restoring happens in the
    // history drawer (chat-history-panel.js), not here.
    // Card-only: ONE stored card shown somewhere else — the Team feed shows a model reply's card under
    // the reply (team-feed.js). No composer, no footer, no text bubble; the card's buttons still run
    // through this conversation's handlers below, so they behave exactly as they do in the chat.
    const cardOnly = props.cardOnly === true;
    const readOnly = props.readOnly === true || cardOnly;
    const readOnlyFooterHtml = `
        <div class="border-t border-gray-200 bg-gray-50 px-4 sm:px-6 py-4 text-center" data-chat-readonly>
          <p class="text-sm font-semibold text-gray-700">This conversation is archived.</p>
          <p class="text-xs text-gray-500 mt-0.5">Restore it from your conversation history to carry on.</p>
        </div>`;

    const displayName = escapeHtml(assistantName || 'your assistant');
    const emptyStateHtml = starterPrompts
      ? `
          <div class="max-w-md mx-auto text-center py-8" data-chat-empty>
            <div class="w-14 h-14 bg-emerald-100 rounded-full flex items-center justify-center text-3xl mx-auto mb-4">👋</div>
            <p class="text-lg font-bold text-gray-900">Hi, I'm <span data-chat-name>${displayName}</span>.</p>
            <p class="text-sm text-gray-500 mt-1 mb-6">Here's how I can help — pick one to get started, or type your own message below.</p>
            <div class="flex flex-col gap-2.5 text-left">
              ${starterPrompts.map((prompt, i) => `
                <button type="button" data-starter-prompt="${i}"
                  class="btn-secondary group w-full flex items-center justify-between gap-3 border rounded-xl px-4 py-3 text-sm font-semibold shadow-sm transition text-left cursor-pointer">
                  <span>${escapeHtml(prompt)}</span>
                  <svg class="w-4 h-4 shrink-0 text-gray-300 group-hover:text-emerald-700 transition" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3"/></svg>
                </button>`).join('')}
            </div>
          </div>`
      : `
          <div class="text-center py-10" data-chat-empty>
            <div class="w-12 h-12 bg-emerald-100 rounded-full flex items-center justify-center text-2xl mx-auto mb-3">💬</div>
            <p class="font-bold text-gray-900"><span data-chat-name>${escapeHtml(assistantName || 'Your assistant')}</span> is ready</p>
            <p class="text-sm text-gray-500 mt-1">Send a message below to get started.</p>
          </div>`;

    // ── Shell ──
    container.innerHTML = cardOnly ? '<div data-chat-root><div data-chat-scroll></div></div>' : `
      <div class="flex flex-col h-full bg-gray-50" data-chat-root>
        <div class="grow overflow-y-auto px-4 sm:px-6 py-6 space-y-4" style="scrollbar-width:thin;scrollbar-color:#d1d5db transparent" data-chat-scroll>${emptyStateHtml}
        </div>
        ${readOnly ? readOnlyFooterHtml : `
        <div class="border-t border-gray-200 bg-white ${props.compactComposer ? 'px-3 py-2.5' : 'px-4 sm:px-6 py-4'}">
          <div class="hidden mb-2 text-sm text-red-600 font-semibold" data-chat-error role="alert"></div>
          ${canAttach ? '<div class="hidden flex-wrap gap-2 mb-2" data-chat-chips></div>' : ''}
          <div class="mb-2" data-chat-ref style="display:none"></div>
          <form class="flex items-end gap-3" data-chat-form>
            ${canAttach ? `<label class="btn-secondary border px-3 py-3 rounded-lg cursor-pointer shrink-0 text-sm" title="${escapeHtml(attachCfg.title)}">
              <span aria-hidden="true">📎</span><span class="sr-only">${escapeHtml(attachCfg.srLabel)}</span>
              <input type="file" multiple hidden data-chat-attach accept="${escapeHtml(attachCfg.accept)}">
            </label>` : ''}
            <textarea rows="${Number(props.composerRows) > 1 ? Number(props.composerRows) : 1}" placeholder="${escapeHtml(props.placeholder || (canAttach ? attachCfg.placeholder : 'Type your message…'))}"
              class="w-full border border-gray-300 rounded-lg p-3 text-sm focus:ring-2 focus:ring-emerald-700 focus:border-emerald-700 transition shadow-sm bg-white resize-none max-h-40"
              data-chat-input></textarea>
            <button type="submit"
              class="btn-primary px-5 py-3 font-bold rounded-lg transition shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
              data-chat-send>Send</button>
          </form>
        </div>`}
      </div>`;

    const scrollEl = container.querySelector('[data-chat-scroll]');
    const emptyEl = container.querySelector('[data-chat-empty]');
    const formEl = container.querySelector('[data-chat-form]');
    const inputEl = container.querySelector('[data-chat-input]');
    const sendBtn = container.querySelector('[data-chat-send]');
    const errorEl = container.querySelector('[data-chat-error]');
    const chipsEl = container.querySelector('[data-chat-chips]');
    const refEl = container.querySelector('[data-chat-ref]');
    // A tall message box (props.composerRows > 1, the Website tab's chat pane) takes the full width,
    // with the paperclip and Send on a row under it.
    if (formEl && props.compactComposer) {
      // A docked pane (chat-pane.js): ONE line that grows as they type, with a round Send inside its
      // right edge, so the box doesn't take a quarter of the pane and hide the newest card above it.
      formEl.className = 'flex items-end gap-2';
      const box = document.createElement('div');
      box.className = 'relative grow min-w-0';
      inputEl.replaceWith(box);
      box.appendChild(inputEl);
      box.appendChild(sendBtn);
      inputEl.rows = 1;
      inputEl.className = 'w-full border border-gray-300 rounded-xl py-2.5 pl-3 pr-12 text-sm focus:ring-2 focus:ring-emerald-700 focus:border-emerald-700 transition bg-white resize-none block';
      inputEl.style.maxHeight = '160px';
      sendBtn.className = 'btn-primary absolute right-1.5 bottom-1.5 w-8 h-8 rounded-lg inline-flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed';
      sendBtn.setAttribute('aria-label', 'Send');
      sendBtn.title = 'Send (Enter)';
      sendBtn.innerHTML = '<svg aria-hidden="true" class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14M13 6l6 6-6 6"/></svg>';
      const clip = formEl.querySelector('label');
      if (clip) clip.className = 'btn-secondary border w-10 h-10 rounded-xl cursor-pointer shrink-0 text-sm inline-flex items-center justify-center';
    } else if (formEl && Number(props.composerRows) > 1) {
      formEl.style.cssText = 'display:grid;grid-template-columns:auto 1fr auto;grid-template-areas:"text text text" "clip . send";gap:8px;align-items:center';
      inputEl.style.gridArea = 'text';
      sendBtn.style.gridArea = 'send';
      const clip = formEl.querySelector('label');
      if (clip) clip.style.gridArea = 'clip';
    }

    // ── A reference to something on screen (the Website tab's "Select" picker) ──
    // { label: '<short, shown on the chip>', message: '<what the assistant is told it refers to>' }.
    // Shown as a chip above the composer; the next message is sent with `message` in front of what
    // they typed, then the chip clears. The user's own bubble shows the whole thing, so nothing is
    // sent that they could not see.
    let reference = null;
    // Whether the error strip shows the "too long" warning: showTooLong sets it, showError/clearError reset it, checkLength reads it.
    let tooLongShown = false;
    function setReference(ref) {
      reference = ref && typeof ref.message === 'string' && ref.message.trim()
        ? { label: String(ref.label || ref.message).slice(0, 140), message: String(ref.message).slice(0, 2700) } : null;   // a whole paragraph (Blog Studio's Select), well under the 20,000-character message limit
      // Adding or removing the selected part changes what will be sent, so the "too long" warning follows it.
      // It stayed up after × until the next key press (review of #953).
      if (inputEl) checkLength();
      if (!refEl) return;
      refEl.style.display = reference ? '' : 'none';
      refEl.innerHTML = reference ? `
        <span class="inline-flex items-center gap-2 max-w-full rounded-lg pl-3 pr-1 py-1 text-xs font-semibold" style="background:#fdf2f8;border:1px solid #fbcfe8;color:#831843">
          <span aria-hidden="true">🎯</span><span class="truncate" title="${escapeHtml(reference.label)}">${escapeHtml(reference.label)}</span>
          <button type="button" data-chat-ref-clear class="px-1.5 font-black" style="color:#be185d;background:none;border:0;cursor:pointer" aria-label="Remove the selected part">×</button>
        </span>` : '';
      if (reference && inputEl) inputEl.focus();
    }
    function onRefClick(e) { if (e.target.closest('[data-chat-ref-clear]')) setReference(null); }
    const attachInput = container.querySelector('[data-chat-attach]');
    const attachLabel = attachInput ? attachInput.closest('label') : null;

    // ── Attachments (only where canAttach) ──
    function renderChips() {
      if (!chipsEl) return;
      chipsEl.classList.toggle('hidden', !pending.length);
      chipsEl.style.display = pending.length ? 'flex' : 'none';
      chipsEl.innerHTML = pending.map((p, i) => `
        <span class="inline-flex items-center gap-1 bg-gray-100 border border-gray-200 rounded-full pl-3 pr-1 py-1 text-xs text-gray-800">
          ${p.kind === 'image' ? '🖼️' : '📄'} ${escapeHtml(p.asset ? p.asset.name || 'Picture' : p.file.name)}
          <button type="button" data-chat-chip-remove="${i}" class="px-1 text-gray-500 hover:text-gray-900" aria-label="Remove ${escapeHtml(p.asset ? p.asset.name || 'picture' : p.file.name)}">×</button>
        </span>`).join('');
    }
    function addFiles(files) {
      for (const file of files) {
        if (pending.length >= ATTACH_MAX) { showError(`Attach up to ${ATTACH_MAX} files at a time.`); break; }
        const isImage = /^image\//.test(file.type);
        const kind = isImage ? (attachCfg.pictures ? 'image' : null)
          : attachCfg.documents === false ? null
          : attachCfg.docTypes.test(file.name) || file.type === 'application/pdf' || /^text\//.test(file.type) ? 'document' : null;
        if (!kind) { showError(`"${file.name}" can't be attached — ${attachCfg.refused}.`); continue; }
        if (kind === 'document' && file.size > DOC_MAX_BYTES) { showError(`"${file.name}" is too large (the limit is 4 MB).`); continue; }
        pending.push({ file, kind });
      }
      renderChips();
    }
    function readAsBase64(file) {
      return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
        r.onerror = () => reject(new Error(`"${file.name}" couldn't be read.`));
        r.readAsDataURL(file);
      });
    }
    /** Pictures into the library, documents read — the wire shape chat-attachments.ts accepts. */
    async function prepareAttachments(items) {
      const out = [];
      for (const p of items) {
        // Already in the library (chosen, found or created in the picture window): just its id.
        if (p.asset) { out.push({ kind: 'image', assetId: p.asset.id, name: p.asset.name || 'Picture' }); continue; }
        if (p.kind === 'image') {
          if (!window.MediaPicker || typeof window.MediaPicker.upload !== 'function') throw new Error('Pictures can\'t be attached on this page — add them on the Website tab instead.');
          const asset = await window.MediaPicker.upload(p.file);
          out.push({ kind: 'image', assetId: asset.id, name: p.file.name });
        } else {
          out.push({ kind: 'document', name: p.file.name, type: p.file.type, data: await readAsBase64(p.file) });
        }
      }
      return out;
    }
    function onAttachChange() { addFiles(Array.from(attachInput.files || [])); attachInput.value = ''; }
    // The paperclip opens the same picture window the Website tab uses (media-picker.js): upload, your
    // library, "Ask … to find stock", "Ask … to create one" (description optional) — and documents.
    // Without that window on the page it falls back to the computer's own file chooser.
    function onAttachClick(e) {
      // No pictures here (meeting transcripts): the computer's own file chooser, filtered by `accept`.
      if (!attachCfg.pictures) return;
      if (!window.MediaPicker || typeof window.MediaPicker.open !== 'function') return;
      e.preventDefault();
      window.MediaPicker.open({
        title: 'Add to your message', multiple: true, assistantName: props.assistantName,
        onPickMany: (assets) => {
          for (const a of assets) {
            if (pending.length >= ATTACH_MAX) { showError(`Attach up to ${ATTACH_MAX} files at a time.`); break; }
            if (!pending.some((p) => p.asset && p.asset.id === a.id)) pending.push({ kind: 'image', asset: a });
          }
          renderChips();
          inputEl.focus();
        },
        ...(attachCfg.documents === false ? {} : { documents: { onFiles: (files) => { addFiles(files); inputEl.focus(); } } }),
        ...(attachCfg.filesOnly ? { filesOnly: true } : {}),
      });
    }
    function onChipsClick(e) {
      const b = e.target.closest('[data-chat-chip-remove]');
      if (!b) return;
      pending.splice(Number(b.dataset.chatChipRemove), 1);
      renderChips();
    }
    function onDragOver(e) { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault(); }
    function onDrop(e) {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      e.preventDefault();
      addFiles(Array.from(files));
    }
    function onPaste(e) {
      const files = Array.from((e.clipboardData && e.clipboardData.items) || []).filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
      if (files.length) { e.preventDefault(); addFiles(files); }
    }

    function scrollToBottom() {
      scrollEl.scrollTop = scrollEl.scrollHeight;
      pinned = true;
    }
    // Stay at the newest message while a card grows after it arrives (a status that fills in, a
    // picture that loads, questions turning into the answers) — unless they have scrolled up to read.
    let pinned = true;
    const onScroll = () => { pinned = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 80; };
    const keepPinned = () => { if (pinned) scrollEl.scrollTop = scrollEl.scrollHeight; };
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    scrollEl.addEventListener('load', keepPinned, true);   // pictures inside cards
    const pinObserver = typeof MutationObserver === 'function' ? new MutationObserver(keepPinned) : null;
    if (pinObserver) pinObserver.observe(scrollEl, { childList: true, subtree: true, characterData: true });

    // Null-safe: the error strip and the composer live in the same footer, which read-only
    // mode replaces wholesale.
    function showError(text) {
      // Any other message replaces the "too long" warning, so checkLength must not clear it (review of #961).
      tooLongShown = false;
      if (!errorEl) return;
      errorEl.textContent = text;
      errorEl.classList.remove('hidden');
    }

    function clearError() {
      tooLongShown = false;
      if (!errorEl) return;
      errorEl.textContent = '';
      errorEl.classList.add('hidden');
    }

    /** Append one message row. Accepts API shape ({ uiElement }) and DB rows ({ uiElementJson }). */
    function appendMessage(message) {
      if (!message || typeof message.content !== 'string') return;
      if (message.role === 'system') return; // audit rows — never part of the visible transcript
      emptyEl?.remove();

      const isUser = message.role === 'user';
      // A step-by-step question card (chat_questions) is answered by the next thing they send —
      // from the card itself or typed instead — so it closes then, live or when a thread reloads.
      // Their answers ("My answers:" + one line each) are shown ON the card as its summary, not again
      // as a bubble under it (owner, 2026-11-05) — on a reload too, where the card is rebuilt open.
      const openCards = isUser ? [...scrollEl.querySelectorAll('[data-questions-open]')] : [];
      const answersText = isUser && openCards.length && /^My answers:\n/.test(message.content) ? message.content : null;
      openCards.forEach((q) => q.dispatchEvent(new CustomEvent('questions:closed', { detail: { answers: answersText } })));
      if (answersText) { scrollToBottom(); return; }
      const row = document.createElement('div');
      row.className = `flex flex-col gap-2 ${isUser ? 'items-end' : 'items-start'}`;

      const bubble = document.createElement('div');
      if (isUser) {
        bubble.className = 'bg-emerald-700 text-white rounded-2xl rounded-br-md px-4 py-3 text-sm max-w-[85%] sm:max-w-md whitespace-pre-wrap break-words shadow-sm';
        bubble.textContent = message.content;
      } else {
        bubble.className = 'bg-white border border-gray-200 rounded-2xl rounded-bl-md px-4 py-3 text-sm text-gray-800 max-w-[85%] sm:max-w-md break-words shadow-sm space-y-2 [&_p]:leading-relaxed [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5';
        bubble.innerHTML = renderMarkdown(message.content);
        softenCodeBlocks(bubble);
      }
      if (!cardOnly) row.appendChild(bubble);

      // Disruptive UI: mount the interactive card inline, under the text bubble.
      const uiElement = message.uiElement ?? message.uiElementJson ?? null;
      if (uiElement && window.DisruptiveUIRegistry) {
        const card = window.DisruptiveUIRegistry.render(uiElement);
        if (card) {
          // The message a Mentor card's outcome is saved on (onMentorCardOutcome), and a saved one shown on reload.
          if (Number.isInteger(message.id)) row.dataset.chatMessageId = String(message.id);
          showSavedCardOutcome(card, uiElement.outcome);
          row.appendChild(card);
        }
      }

      // Issue #180: when a turn produced a Data Hub record (chat-orchestrator.ts
      // stamps a hubLink onto uiElement), surface a jump-off link to the exact
      // Assistant Detail tab it landed in — the chat previously had no path there.
      const hubLink = uiElement && typeof uiElement === 'object' ? uiElement.hubLink : null;
      const hubLinkEl = renderHubLink(hubLink);
      if (hubLinkEl) row.appendChild(hubLinkEl);

      scrollEl.appendChild(row);
      scrollToBottom();
    }

    // A Mentor card answered before this chat was opened: its buttons go, its result stays.
    const SAVED_OUTCOME_TEXT = { applied: 'Done.', failed: 'This didn’t save last time — nothing was changed.', not_now: 'Not changed.', dismissed: 'Dismissed.' };
    function showSavedCardOutcome(card, outcome) {
      // Mentor cards (data-mc-*), and rule and goal cards (data-rp-* / data-gp-*), which record theirs too.
      const status = card.querySelector && card.querySelector('[data-mc-status], [data-rp-status], [data-gp-status]');
      if (!status || !outcome || !SAVED_OUTCOME_TEXT[outcome.status]) return;
      if (outcome.status === 'failed') return; // they can try again
      card.querySelectorAll('[data-mc-go], [data-mc-cancel], [data-mc-dismiss], [data-mc-reasons], [data-rp-go], [data-rp-cancel], [data-gp-go], [data-gp-cancel]').forEach((b) => b.remove());
      // A card's own words for its answer: "Sent — …", or the report card's "Not sent — …" (FR#71).
      status.textContent = (outcome.status === 'applied' || outcome.status === 'not_now') && outcome.note ? outcome.note : SAVED_OUTCOME_TEXT[outcome.status];
      status.className = `mt-2 text-xs font-semibold ${status.matches('[data-mc-status]') ? 'text-pink-700' : 'text-emerald-800'}`;
    }

    /** "View in Review Queue" style jump-off link — see appendMessage's hubLink handling. */
    function renderHubLink(hubLink) {
      if (!hubLink || typeof hubLink !== 'object' || typeof hubLink.tab !== 'string' || assistantId == null) return null;
      const params = new URLSearchParams({ view: 'assistant-detail', assistantId: String(assistantId), tab: hubLink.tab });
      if (hubLink.postId != null) params.set('postId', String(hubLink.postId));
      const a = document.createElement('a');
      a.href = `workspace.html?${params.toString()}`;
      a.className = 'inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 hover:text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 transition w-fit';
      const label = typeof hubLink.label === 'string' && hubLink.label.trim() ? hubLink.label.trim() : 'View in Review Queue';
      a.textContent = `${label} →`;
      // A drafted post opens straight in the post editor, in place. The href above went through a
      // full page load of the assistant's detail page just to pop this same modal — slow, and it
      // threw the user out of wherever they were. The href stays as the fallback for a page with
      // no workspace shell (openPostReview lives in workspace.html).
      if (hubLink.postId != null) {
        a.addEventListener('click', (e) => {
          if (typeof window.openPostReview !== 'function') return;
          e.preventDefault();
          // Busy spinner at once — openPostReview shows it too, but only after the chat closes.
          window.bmsBusy?.(true);
          // The chat modal shares the editor's z-index and sits later in the DOM, so the editor
          // would open BEHIND it. Close the chat first; its thread is kept and resumes from 💬 Chat.
          const chatModal = document.getElementById('chat-modal');
          if (chatModal && !chatModal.classList.contains('hidden') && chatModal.contains(a)) {
            window.closeAssistantChatModal?.();
          }
          Promise.resolve(window.openPostReview(Number(hubLink.postId)))
            .finally(() => { window.bmsBusy?.(false); });
        });
      }
      return a;
    }

    /**
     * Paywall (403 upgrade_required from the orchestrator): mount the
     * UpgradeRequiredCard inline as an assistant-side bubble instead of the red
     * error line. Falls back to showError if the registry isn't on the page.
     */
    function appendPaywallCard(uiElement) {
      const card = window.DisruptiveUIRegistry ? window.DisruptiveUIRegistry.render(uiElement) : null;
      if (!card) {
        showError(uiElement.reason || 'You have reached your plan limit — upgrade to continue.');
        return;
      }
      emptyEl?.remove();
      const row = document.createElement('div');
      row.className = 'flex flex-col gap-2 items-start';
      row.appendChild(card);
      scrollEl.appendChild(row);
      scrollToBottom();
    }

    // Conversion telemetry: record the paywall impression through the existing
    // page-events churn tracker (US-AUD-3.1.1) — fire-and-forget, never blocks the UI.
    function trackPaywallHit(reason) {
      const metadata = { event: 'chat_paywall_shown', reason: reason || null, chatSessionId };
      if (typeof window._trackPageEvent === 'function') {
        window._trackPageEvent(window.location.pathname, metadata);
        return;
      }
      fetch('/.netlify/functions/page-events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pagePath: window.location.pathname, metadata }),
      }).catch(() => { /* non-critical */ });
    }

    function showTypingSkeleton() {
      const el = document.createElement('div');
      el.dataset.chatTyping = '1';
      el.className = 'flex items-start';
      el.innerHTML = `
        <div class="bg-white border border-gray-200 rounded-2xl rounded-bl-md px-4 py-3 shadow-sm" aria-label="Assistant is typing" role="status">
          <div class="flex items-center gap-1.5">
            <span class="w-2 h-2 bg-emerald-700 rounded-full animate-bounce"></span>
            <span class="w-2 h-2 bg-emerald-700 rounded-full animate-bounce" style="animation-delay: 150ms;"></span>
            <span class="w-2 h-2 bg-emerald-700 rounded-full animate-bounce" style="animation-delay: 300ms;"></span>
          </div>
        </div>`;
      scrollEl.appendChild(el);
      scrollToBottom();
      return el;
    }

    function setSending(value) {
      sending = value;
      if (sendBtn) sendBtn.disabled = value;
      if (inputEl) inputEl.disabled = value;
    }

    /**
     * Send one turn to the orchestrator.
     * opts.approvedHandoff — hidden flag for HITL cross-assistant handoffs: rides in the
     * request body (never in the visible message text) and tells the orchestrator to run
     * the target assistant as a background "shadow call" before this assistant replies.
     * Shape: { targetRoleKey, targetAssistantName, payloadToPass }.
     */
    async function sendMessage(text, opts) {
      const typed = String(text ?? '').trim();
      const files = canAttach ? pending.slice() : [];
      // An archived conversation is read-only end to end: the orchestrator would 409 anyway,
      // so a programmatic send must not append an optimistic user bubble that never gets a reply.
      if (readOnly || (!typed && !files.length) || sending) return;
      // A part of the page they selected goes in front of what they typed (setReference).
      const withRef = reference && typed && !(opts && opts.noReference);
      const message = withRef ? `${reference.message}\n\n${typed}` : typed;
      if (message.length > MAX_MESSAGE_CHARS) {
        showTooLong(message.length);
        return;
      }
      // Only once it can be sent: a message that is too long keeps its reference chip (#98 review).
      if (withRef) setReference(null);

      clearError();
      let attachments = [];
      if (files.length) {
        setSending(true);
        try { attachments = await prepareAttachments(files); }
        catch (err) { setSending(false); showError(err.message || 'Those files couldn\'t be attached.'); return; }
        pending = [];
        renderChips();
      }
      appendMessage({ role: 'user', content: [message, files.length ? `📎 Attached: ${files.map((f) => (f.asset ? f.asset.name || 'Picture' : f.file.name)).join(', ')}` : ''].filter(Boolean).join('\n\n') });
      setSending(true);
      const skeleton = showTypingSkeleton();

      try {
        const body = chatSessionId != null
          ? { chatSessionId, message }
          : { aiAssistantId: assistantId, message };
        if (attachments.length) body.attachments = attachments;
        if (typeof props.turnContext === 'function') Object.assign(body, props.turnContext() || {});
        if (opts && opts.approvedHandoff) body.approvedHandoff = opts.approvedHandoff;
        // The post the user has open in the editor, when this chat was opened from there
        // (window.ChatDraftTarget, set by whoever opened it). Sent on EVERY turn, not just the
        // first: "make it punchier" is still about that post, and the orchestrator needs to know
        // on each turn that a drafted caption must be offered rather than saved as a new post.
        // A docked pane says so itself (props.draftTarget): the pop-up chat clears the global target
        // whenever it opens or closes, and that must not turn this chat's drafts into new posts.
        const draftTarget = typeof props.draftTarget === 'function' ? props.draftTarget() : window.ChatDraftTarget;
        if (draftTarget && Number.isInteger(Number(draftTarget.postId))) {
          body.forPostId = Number(draftTarget.postId);
        }

        const res = await fetch(ORCHESTRATOR_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        // Read the body as TEXT first. Every failure the orchestrator knows about answers in JSON
        // with its own `error`; a body that will not parse means the function never got that far —
        // a crash, a timeout or an auth redirect — and that raw text is the only evidence of which.
        const raw = await res.text();
        let data = {};
        let parsed = true;
        try { data = raw ? JSON.parse(raw) : {}; } catch { parsed = false; }

        // The orchestrator creates the session before the LLM call — keep its id even
        // on failure so a retry continues the same conversation.
        if (data.chatSessionId && data.chatSessionId !== chatSessionId) {
          chatSessionId = data.chatSessionId;
          // A surface that keeps its own thread (the Website tab's chat pane) remembers which one.
          if (typeof props.onSession === 'function') { try { props.onSession(chatSessionId); } catch { /* the surface's problem */ } }
        }

        if (!res.ok || !data.message) {
          // Over plan limit: render the upgrade paywall as a native chat bubble.
          if (res.status === 403 && data.uiElementJson && data.uiElementJson.type === 'upgrade_required') {
            appendPaywallCard(data.uiElementJson);
            trackPaywallHit(data.uiElementJson.reason);
            return;
          }
          // The bare "Something went wrong" told the user nothing and told us less: it was shown
          // for a 500, a 504 and a 200-with-the-wrong-shape alike, so a report of it could not be
          // acted on. Name the status, and put the body in the console for whoever is looking.
          if (!data.error) {
            console.error('[ChatSession] orchestrator did not answer', {
              status: res.status, parsedAsJson: parsed, body: raw.slice(0, 2000),
            });
          }
          showError(data.error || `Something went wrong (HTTP ${res.status}) — please try again in a moment.`);
          return;
        }
        appendMessage(data.message);
        // The questions are done and the design is being made: the Briefs tab opens the studio on it.
        const startedUi = data.message.uiElement || data.message.uiElementJson;
        if (startedUi && startedUi.type === 'design_started') {
          document.dispatchEvent(new CustomEvent('brief:openStudio', { detail: { assistantId, briefId: startedUi.briefId } }));
        }
        // This reply saved a post or a record (its link says where): the list may be right beside a docked chat.
        if (startedUi && startedUi.hubLink) {
          window.detailRqRefresh?.();
          window._detailRqRefreshColumnCounts?.();
          window.AssistantDataHub?.refresh?.();
          document.dispatchEvent(new CustomEvent('posts:changed', { detail: { assistantId } }));
        }
      } catch (err) {
        console.error('[ChatSession] send failed:', err);
        showError('Connection problem — please check your internet and try again.');
      } finally {
        skeleton.remove();
        setSending(false);
        inputEl?.focus();
      }
    }

    // A card that answers for the user (chat_questions' "Send answers") — sent as their own message,
    // exactly as if typed, with no on-screen reference in front of it.
    function onCardSend(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      if (readOnly) { respond({ ok: false, error: 'This conversation is archived.' }); return; }
      if (sending) { respond({ ok: false, error: 'Wait for the reply, then send again.' }); return; }
      respond({ ok: true });
      sendMessage(String(d.text || ''), { noReference: true });
    }

    function onSubmit(e) {
      e.preventDefault();
      const text = inputEl.value;
      // Too long: keep it in the box to shorten, never clear what they pasted (#98) — the reference chip counts too.
      const n = outgoingLength(text);
      if (n > MAX_MESSAGE_CHARS) { showTooLong(n); return; }
      inputEl.value = '';
      inputEl.style.height = 'auto';
      sendMessage(text);
    }

    function onKeydown(e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        formEl.requestSubmit();
      }
    }

    // What sendMessage will send for this text: trimmed, with the selected part of the page in front (setReference).
    function outgoingLength(text) {
      const typed = String(text ?? '').trim();
      return typed && reference ? reference.message.length + 2 + typed.length : typed.length;
    }
    // Over the limit: say so as soon as it is pasted or typed, and clear it once it fits (#98).
    function checkLength() {
      const n = outgoingLength(inputEl.value);
      if (n > MAX_MESSAGE_CHARS) showTooLong(n);
      else if (tooLongShown) clearError();
    }
    // Every "too long" warning goes through here, so removing the chip or shortening the text clears it, wherever it came from.
    function showTooLong(n) { showError(tooLongMessage(n)); tooLongShown = true; }
    function onInput() {
      checkLength();
      inputEl.style.height = 'auto';
      inputEl.style.height = `${Math.min(inputEl.scrollHeight, Number(props.composerRows) > 1 && !props.compactComposer ? 280 : 160)}px`;
    }

    // HITL handoff approvals bubble up from HandoffProposalCard (disruptive-ui-registry.js).
    // Approve → submit a turn carrying the payload + hidden approved-handoff flag so the
    // orchestrator runs the target assistant in the background before this one resumes.
    // Decline → plain message so the assistant knows to continue with what it has.
    function onHandoffResponse(e) {
      const d = e.detail || {};
      const targetName = d.targetAssistantName || 'the other assistant';
      if (d.approved && d.targetRoleKey) {
        sendMessage(`Approve handoff to ${targetName}.`, {
          approvedHandoff: {
            targetRoleKey: d.targetRoleKey,
            targetAssistantName: targetName,
            payloadToPass: d.payloadToPass ?? {},
          },
        });
      } else {
        sendMessage(`I've declined the handoff to ${targetName} — please continue with the information you already have.`);
      }
    }

    // Outbound-search approvals bubble up from DiscoveryCampaignProposalCard
    // (disruptive-ui-registry.js). The card cannot make this call itself — renderers only receive
    // the uiElement, and this closure is what holds the assistantId the campaign must belong to.
    //
    // Saved as a DRAFT (asDraft), never a running campaign: the server creates it, enqueues
    // nothing and spends nothing until the user starts it from the Signal Inbox. Approving a
    // proposal in chat is agreement about WHO to look for, not authorisation to start spending.
    //
    // Deliberately NOT routed back through the orchestrator like the handoff flow: this is a real
    // tenant-scoped write, and discovery-campaigns.ts already owns the IDOR guard, the guardrail
    // clamping and the dedupe. A second path to the same table is how the two of them drift.
    function onDiscoveryCreate(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      if (!assistantId) {
        respond({ ok: false, error: 'This chat is not attached to an assistant, so the search cannot be saved.' });
        return;
      }
      fetch('/.netlify/functions/discovery-campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          action: 'create',
          assistantId,
          asDraft: true,
          name: d.name,
          idea: d.idea,
          cadence: d.cadence,
          guardrails: d.guardrails || {},
        }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status}).`);
          respond({ ok: true, deduped: data.deduped === true });
          // Tell the page a search now exists. The Searches tab is usually sitting behind this
          // chat modal, already loaded, and has no other way to learn about a write made from in
          // here — users closed the chat onto an empty tab and concluded the assistant had done
          // nothing, until they reloaded the page by hand. Dispatched on `document` because the
          // modal is mounted at body level, outside the tab's own subtree, and carrying the
          // assistantId so only the inbox this belongs to reacts.
          document.dispatchEvent(new CustomEvent('discovery:created', {
            detail: { assistantId, campaignId: data.campaignId ?? null, deduped: data.deduped === true },
          }));
        })
        .catch((err) => {
          console.error('[ChatSession] discovery campaign create failed:', err);
          respond({ ok: false, error: err.message });
        });
    }

    // Campaign Assistant's twin of the above, and it carries the same invariant one step further.
    // `asDraft: true` is not a parameter the card chooses — a chat turn may never start a campaign,
    // raise a ceiling or resume a paused one, because a running campaign puts work into three other
    // assistants and burns the org's monthly allowance. Starting is a click on the Campaigns tab
    // with the numbers visible (docs/campaign-orchestrator-plan.md §1.3).
    //
    // Note there is no spend field of any kind in this body. Phase 1 campaigns are organic and
    // budgeted in tasks; campaigns.ts rejects a maxSpendGbp > 0 at the boundary regardless.
    function onCampaignCreate(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      if (!assistantId) {
        respond({ ok: false, error: 'This chat is not attached to an assistant, so the campaign cannot be saved.' });
        return;
      }
      fetch('/.netlify/functions/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          action: 'create',
          assistantId,
          asDraft: true,
          objective: d.objective,
          outcomeMetric: d.outcomeMetric,
          targetValue: d.targetValue,
          maxWorkItems: d.maxWorkItems,
          endsAt: d.endsAt,
          audience: d.audience || null,
          funnelStage: d.funnelStage,
          tone: d.tone || undefined,
          attachAssetIds: Array.isArray(d.attachAssetIds) ? d.attachAssetIds : [],
          parentCampaignId: d.parentCampaignId || undefined,
          alwaysOn: d.alwaysOn === true,
          // Absent = the server's default (make way). Validated server-side.
          usualPosting: d.usualPosting && typeof d.usualPosting === 'object' ? d.usualPosting : undefined,
          excludeExistingCustomers: d.excludeExistingCustomers !== false,
          // The plan's briefs. The server files them as a PENDING plan on the draft — it places
          // nothing. Dropping them here is what left prod's first campaign briefing nobody.
          orders: Array.isArray(d.orders) ? d.orders : [],
        }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status}).`);
          respond({ ok: true, deduped: data.deduped === true });
          // Same reason as discovery:created above — the Campaigns tab is sitting behind this
          // modal, already loaded, with no other way to learn about a write made from in here.
          // Without this the user closes the chat onto "No campaigns yet" and concludes the
          // assistant did nothing (chat-creates-draft-campaigns).
          document.dispatchEvent(new CustomEvent('campaign:created', {
            detail: { assistantId, campaignId: data.campaignId ?? null, deduped: data.deduped === true },
          }));
        })
        .catch((err) => {
          console.error('[ChatSession] campaign create failed:', err);
          respond({ ok: false, error: err.message });
        });
    }

    // Shared by the two handlers below: post, report the server's answer to the card, and tell the
    // Campaigns tab behind this modal to reload (same reason as campaign:created above).
    function postCampaignChange(payload, respond, campaignId) {
      fetch('/.netlify/functions/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status}).`);
          respond({ ok: true });
          document.dispatchEvent(new CustomEvent('campaign:updated', { detail: { assistantId, campaignId } }));
        })
        .catch((err) => {
          console.error('[ChatSession] campaign change failed:', err);
          respond({ ok: false, error: err.message });
        });
    }

    // "Save this plan" on a proposal card naming an existing campaign. FILES a pending plan —
    // propose_plan never places an order; the user approves it on the Campaigns tab (§1.3).
    function onCampaignProposePlan(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      postCampaignChange({ action: 'propose_plan', campaignId: d.campaignId, orders: d.orders }, respond, d.campaignId);
    }

    // "Mark done" / "Confirm" on a campaign_task_update card (§9.5) — the same complete_task the
    // Campaigns tab's buttons call. The user's click on the card is the confirmation.
    function onCampaignTaskUpdate(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      postCampaignChange({
        action: 'complete_task',
        orderId: d.orderId,
        outcome: d.outcome === 'wont_happen' ? 'wont_happen' : 'done',
        note: d.note || undefined,
      }, respond, null);
    }

    // "Restore to Review" on a campaign_decision_restore card — the same restore_decision as the
    // button under Decisions ▸ Archived. Passes the server's sentence back to the card, and
    // campaign:updated moves the card on the Decisions tab behind the modal (assistants.js).
    function onCampaignRestoreDecision(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'restore_decision', decisionId: d.decisionId }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Restore failed (HTTP ${res.status}).`);
          respond({ ok: true, message: data.message });
          document.dispatchEvent(new CustomEvent('campaign:updated', { detail: { assistantId, campaignId: data.campaignId || null } }));
        })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Keep this lesson" on a campaign_learning_proposal card (§9.8) — the same save_learning the
    // Summary panel's "Keep" calls. Reports how many assistants got the rule, from the server.
    function onCampaignSaveLearning(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          action: 'save_learning', campaignId: d.campaignId || null, text: d.text,
          source: 'user', applyToDrafting: d.applyToDrafting === true,
        }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status}).`);
          respond({ ok: true, appliedTo: data.appliedTo });
          document.dispatchEvent(new CustomEvent('campaign:updated', { detail: { assistantId, campaignId: d.campaignId || null } }));
        })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // Brand Designer: "Save brief" on a visual_brief_proposal card — brand-briefs.ts `create`, the
    // same action as "New brief" on the Briefs tab. `generate` arrives true only for a brief with no
    // AI source (the card enforces it, and so does this line): a chat card never spends a credit.
    function onBriefCreate(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const b = d.brief || {};
      // Free = no AI image AND no AI video (PAID_SOURCES in visual-brief-vocab.ts).
      const generate = d.generate === true && !(Array.isArray(b.sources) && b.sources.some((x) => x === 'ai_image' || x === 'ai_video'));
      fetch('/.netlify/functions/brand-briefs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'create', assistantId, ...b, origin: 'chat', generate }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status}).`);
          respond({ ok: true, roundStarted: data.roundStarted === true, error: data.roundError ? (data.roundError.error || 'it could not start') : null });
          document.dispatchEvent(new CustomEvent('brief:changed', { detail: { assistantId } }));
        })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // Video Producer: "Plan this video" / "Plan it again" — video-projects.ts `create` / `replan`, the
    // same actions as the Videos tab. Both are free; nothing here can make (spend on) a video.
    function videoProjectsCall(body) {
      return fetch('/.netlify/functions/video-projects', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify(body),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || data.error || `That didn\u2019t work (HTTP ${res.status}).`);
        document.dispatchEvent(new CustomEvent('video:changed', { detail: { assistantId } }));
        return data;
      });
    }
    // "Change the scene" on a video_scene_edit card: `edit_scene`, the action behind "Change" on the scene.
    function onVideoSceneEdit(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      videoProjectsCall({ action: 'edit_scene', id: d.projectId, sceneId: d.sceneId, patch: d.patch })
        .then(() => respond({ ok: true }))
        .catch((err) => respond({ ok: false, error: err.message }));
    }
    // The Video Producer's other cards (2026-11-10): script, options, notes, other shapes — each the same
    // video-projects.ts action as its button on the Videos tab. Only these actions; none spends.
    const VIDEO_CARD_ACTIONS = ['approve_script', 'rewrite_script', 'set_options', 'add_note', 'rename_chapter', 'remove_translation', 'notes_to_version', 'reshape', 'archive', 'restore', 'delete', 'clip_create'];
    function onVideoAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const body = d.body && typeof d.body === 'object' ? d.body : null;
      if (!body || !VIDEO_CARD_ACTIONS.includes(body.action)) { respond({ ok: false, error: 'That isn\u2019t something this card can do.' }); return; }
      // A new AI clip belongs to this chat's Video Producer.
      videoProjectsCall(body.action === 'clip_create' ? { ...body, assistantId } : body).then(() => respond({ ok: true })).catch((err) => respond({ ok: false, error: err.message }));
    }
    function onVideoCreate(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      videoProjectsCall({ action: 'create', assistantId, brief: d.brief || {} })
        .then(() => respond({ ok: true })).catch((err) => respond({ ok: false, error: err.message }));
    }
    function onVideoReplan(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      videoProjectsCall({ action: 'replan', id: d.projectId, feedback: d.feedback || '', ...(d.script ? { script: d.script } : {}), ...(d.lengthS ? { lengthS: d.lengthS } : {}) })
        .then(() => respond({ ok: true })).catch((err) => respond({ ok: false, error: err.message }));
    }

    // Post action card (Social Media chat) → the endpoints the Posts tab's own buttons call:
    // approve-post, reject-post, retry-failed-post, reschedule-post-chat. A cross-post is acted on
    // row by row as the tab does it (reject-post takes the group itself; a reschedule moves the named
    // row by the user's words, then lines the others up on the time that resolved to). Their refusals
    // are passed through in the server's own words — a disconnected account, an open compliance
    // warning, a time already passed are settled on the post, which the card offers to open.
    function postActionCall(fn, body) {
      return fetch(`/.netlify/functions/${fn}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (res.ok) return data;
        const why = (data.error === 'insufficient_credits'
          ? (data.unit === 'tasks' ? 'Your monthly tasks are used up — they reset on the 1st.' : 'You don’t have enough credits for that.')
          : null) || data.error || data.message
          || (data.pastSchedule ? 'Its posting time has already passed — open the post to pick a new one.' : `That didn’t work (HTTP ${res.status}).`);
        const needsPost = res.status === 409 || res.status === 422;
        throw new Error(needsPost ? `${why} Open the post to sort that out.` : why);
      });
    }

    async function onPostAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const ids = Array.isArray(d.postIds) && d.postIds.length ? d.postIds : [d.postId];
      // FR#90: a carousel with the user's own photos is not made from here — the photos are picked, one per
      // point, in the open post editor, whose "Make the carousel" spends the task. Nothing changes on this press.
      if (d.action === 'carousel' && d.photos === true) {
        const pick = { postId: d.postId, closingSlide: d.closingSlide, handled: false, respond };
        document.dispatchEvent(new CustomEvent('post:pickCarouselPhotos', { detail: pick }));
        if (!pick.handled) respond({ ok: false, error: 'Open this post first (its card in the Posts tab), then press this again — your photos are picked in the post editor.' });
        return;
      }
      // This post may be open in the editor (workspace.html): it saves what is on screen first, and
      // afterwards reloads or closes, so what it shows and later saves is never the old version.
      const editor = { postIds: ids, open: false, ready: null };
      let done = false;
      let doneMessage = '';
      try {
        document.dispatchEvent(new CustomEvent('post:actionStarting', { detail: editor }));
        if (editor.ready) await editor.ready;
        let message = 'Done.';
        if (d.action === 'approve') {
          for (const id of ids) {
            // The tab bakes any text overlays into the picture before approving; so does this.
            if (typeof window.gpApplyOverlaysBeforeApprove === 'function') await window.gpApplyOverlaysBeforeApprove(id);
            await postActionCall('approve-post', { postId: id, action: 'approve' });
          }
          message = 'Approved — it’s in the "Scheduled" column.';
        } else if (d.action === 'reject') {
          const r = await postActionCall('reject-post', { postId: d.postId, feedbackText: d.reason, applyAsRule: d.applyAsRule === true });
          message = r.revisionQueued ? 'Rejected. A replacement is being written — it will appear in "Review".' : 'Rejected.';
        } else if (d.action === 'retry') {
          if (d.when) {
            // The named row reads the user's words; the rest of the group follows the time it got.
            const [first, ...rest] = ids;
            const r = await postActionCall('retry-failed-post', { postId: first, instruction: d.when });
            for (const id of rest) await postActionCall('retry-failed-post', { postId: id, publishDate: r.publishDate });
            message = `Back in the queue for ${new Date(r.publishDate).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.`;
          } else {
            for (const id of ids) await postActionCall('retry-failed-post', { postId: id });
            message = 'Back in the queue — it goes out on the next publishing run.';
          }
        } else if (d.action === 'reschedule') {
          const [first, ...rest] = ids;
          const r = await postActionCall('reschedule-post-chat', { postId: first, instruction: d.when });
          for (const id of rest) await postActionCall('reschedule-post-chat', { postId: id, rescheduleAt: r.scheduledFor });
          message = r.confirmation || 'Moved.';
        } else if (d.action === 'remove') {
          // The Review tab's bulk Remove, for this post's platform rows.
          const res = await fetch(`/.netlify/functions/scheduled-posts?ids=${ids.join(',')}`, { method: 'DELETE', credentials: 'same-origin' });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `That didn’t work (HTTP ${res.status}).`);
          if (!(data.cancelledIds || []).length) throw new Error('It had already gone out or been removed.');
          message = 'Removed — it’s in the "Archived" column.';
        } else if (d.action === 'restore') {
          // The post editor's "Bring back" — restore-post.ts brings the whole cross-post back.
          const r = await postActionCall('restore-post', { postId: d.postId });
          message = r.mediaGone
            ? 'Brought back to "Review". Its picture had already been deleted, so open the post and add a new one before approving.'
            : 'Brought back — it’s in the "Review" column, waiting for you to approve it.';
        } else if (d.action === 'shorter' || d.action === 'longer') {
          // The post editor's two buttons, per platform: rewrite-post-text writes the new caption,
          // the editor's own PATCH saves it. A rewrite over a platform's limit is NOT saved — the
          // editor refuses to truncate mid-sentence, and so does this.
          const over = [];
          for (const id of ids) {
            const r = await postActionCall('rewrite-post-text', { postId: id, action: d.action });
            if (r.overLimit) { over.push(id); continue; }
            const res = await fetch(`/.netlify/functions/scheduled-posts?id=${id}`, {
              method: 'PATCH', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
              body: JSON.stringify({ caption: r.caption }),
            });
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `That didn’t work (HTTP ${res.status}).`);
          }
          const what = d.action === 'shorter' ? 'Shorter' : 'Longer';
          message = over.length === ids.length
            ? 'The new version ran past the platform’s limit, so nothing was changed. Open the post to edit it by hand.'
            : `${what} — saved.${over.length ? ` ${over.length} platform${over.length === 1 ? '' : 's'} kept the old wording: the new one ran past that platform’s limit.` : ''} Open the post to read it.`;
        } else if (d.action === 'voiceover' || d.action === 'captions' || d.action === 'time_text') {
          // The post editor's voiceover controls — generate-voiceover.ts, one voiceover for every
          // platform row (one task); captions and timing are free and per row.
          if (d.action === 'voiceover') {
            await postActionCall('generate-voiceover', {
              text: d.script, voice: d.voice, postIds: ids,
              ...(typeof d.captions === 'boolean' ? { captions: d.captions } : {}), ...(d.captionStyle ? { captionStyle: d.captionStyle } : {}),
            });
          } else if (d.action === 'captions') {
            for (const id of ids) {
              await postActionCall('generate-voiceover', {
                action: 'captions', postId: id,
                ...(typeof d.captions === 'boolean' ? { captions: d.captions } : {}), ...(d.captionStyle ? { captionStyle: d.captionStyle } : {}),
              });
            }
          }
          let timed = null;
          if (d.action === 'time_text' || d.timeText) {
            for (const id of ids) timed = await postActionCall('generate-voiceover', { action: 'align', postId: id });
          }
          const timedLine = timed ? ` ${Object.keys(timed.timings || {}).length} of ${timed.total} text boxes now follow the voice.` : '';
          message = d.action === 'voiceover' ? `Voiceover added.${timedLine}${editor.open ? '' : ' Open the post to hear it.'}`
            : d.action === 'captions' ? `Captions saved.${timedLine}`
            : `Done.${timedLine}`;
        } else if (d.action === 'carousel') {
          // The post editor's "Make it a carousel" — make-carousel.ts, one task, every Instagram /
          // Threads row of the post at once.
          // closingSlide false: end on the last numbered point, no closing call-to-action slide (FR#89).
          const r = await postActionCall('make-carousel', { postId: d.postId, ...(d.closingSlide === false ? { closingSlide: false } : {}) });
          message = `Done — ${r.slideCount} slides: a cover and one per item.${editor.open ? '' : ' Open the post to see them.'}`;
        } else if (d.action === 'video_version') {
          // The Review Queue's "Make a video version" — video-projects.ts `from_post`. Free: it plans
          // a storyboard on the Video Producer's Videos tab; making the video is a click there.
          const r = await postActionCall('video-projects', { action: 'from_post', postId: d.postId });
          message = r.created
            ? `${r.assistantName || 'Your Video Producer'} is planning the storyboard — it appears on its Videos tab in about a minute.`
            : 'There is already a video for this post — it’s on your Video Producer’s Videos tab.';
        } else {
          throw new Error('Unknown action.');
        }
        done = true;
        doneMessage = message;
        respond({ ok: true, message });
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
      // Whether or not it was open when this started: with the list beside a docked chat, the post can be opened
      // while the action runs. The editor decides whether it is showing this post, and reloads so it can't save the old words back.
      document.dispatchEvent(new CustomEvent('post:actionFinished', { detail: { postIds: ids, action: d.action, ok: done, message: doneMessage } }));
      // Whatever happened, a row may have changed (a group can half-succeed): repaint the tab behind
      // the chat so it shows the truth.
      window.detailRqRefresh?.();
      window._detailRqRefreshColumnCounts?.();
      if (typeof window.rqLoadItems === 'function') window.rqLoadItems();
      document.dispatchEvent(new CustomEvent('posts:changed', { detail: { assistantId } }));
    }

    // Blog action cards → the endpoints Blog Studio's own buttons call (schedule-blog, reject-blog-post),
    // so the rules there — no empty post, no time in the past, nothing already live — apply here too.
    async function onBlogAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const when = (iso) => {
        const opts = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
        try { return new Date(iso).toLocaleString('en-GB', d.timezone ? { ...opts, timeZone: d.timezone } : opts); }
        catch { return new Date(iso).toLocaleString('en-GB', opts); }
      };
      try {
        let message = 'Done.';
        if (d.action === 'approve') {
          const r = await postActionCall('schedule-blog', { id: d.postId, action: 'approve' });
          message = r.post?.publishDate ? `Approved — it goes live ${when(r.post.publishDate)}. It’s in the "Scheduled" column.` : 'Approved.';
        } else if (d.action === 'schedule') {
          if (!d.scheduleAt) throw new Error('No time to book it for.');
          const r = await postActionCall('schedule-blog', { id: d.postId, publishDate: d.scheduleAt });
          message = `Booked — it goes live ${when(r.post?.publishDate || d.scheduleAt)}.`;
        } else if (d.action === 'unschedule') {
          await postActionCall('schedule-blog', { id: d.postId, action: 'unschedule' });
          message = 'Off the schedule — it’s back in "Review" as a draft.';
        } else if (d.action === 'reject') {
          const r = await postActionCall('reject-blog-post', { id: d.postId, feedbackText: d.reason, applyAsRule: d.applyAsRule === true, redraft: d.redraft === true });
          message = 'Rejected.' + (r.ruleId ? ' Your assistant will remember why.' : '') + (r.redraftQueued ? ' A replacement is being written for this slot.' : '');
        } else if (d.action === 'video') {
          // FR#80: Blog Studio's "Make a video of this article" — video-projects.ts `from_blog`. Free: a storyboard on the
          // Video Producer's Videos tab; making the video is a click there.
          // Its own fetch, not postActionCall: that puts a code like "video_requires_upgrade" ahead of the sentence and adds
          // "Open the post…" to a 409 (review of #1011). Here the server's readable message comes first.
          const res = await fetch('/.netlify/functions/video-projects', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ action: 'from_blog', blogPostId: d.postId }),
          });
          const r = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(r.message || r.error || `That didn’t work (HTTP ${res.status}).`);
          message = r.created
            ? `${r.assistantName || 'Your Video Producer'} is planning a video of this article — it appears on its Videos tab in about a minute.`
            : 'There is already a video of this article — it’s on your Video Producer’s Videos tab.';
        } else if (d.action === 'remove') {
          // The Blogs tab's bulk Remove, for this one article.
          const res = await fetch(`/.netlify/functions/blog-posts?ids=${d.postId}`, { method: 'DELETE', credentials: 'same-origin' });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `That didn’t work (HTTP ${res.status}).`);
          if (!(data.archivedIds || []).length) throw new Error('It is live, publishing, or already archived.');
          message = 'Removed — it’s in the "Archived" column.';
        } else if (d.action === 'shorter' || d.action === 'longer' || d.action === 'revise' || d.action === 'pictures') {
          // Blog Studio's buttons: the same queued resize job, polled until it lands (about a minute).
          // "Revise" is that job steered by the user's instruction (src/utils/blog-resize.ts).
          // ⚠️ If this article is open in the Blog Studio, its editor must save what is on screen first,
          // lock while the worker writes, and reload afterwards — or its next autosave puts the old
          // words back over the rewrite. blog:rewriteStarting / blog:rewriteFinished, blog-studio-modal.js.
          const rewrite = { postId: d.postId, open: false, busy: false, ready: null };
          document.dispatchEvent(new CustomEvent('blog:rewriteStarting', { detail: rewrite }));
          if (rewrite.busy) throw new Error('Your assistant is already working on this article — try again when that has finished.');
          if (rewrite.ready) await rewrite.ready;
          let outcome = 'failed';
          try {
            const q = await postActionCall('generate-blog', d.action === 'revise'
              ? { blogPostId: d.postId, revise: d.instruction }
              : d.action === 'pictures'
                ? { blogPostId: d.postId, addImages: { source: d.source === 'ai' ? 'ai' : 'stock', instruction: d.instruction || undefined, replaceAsset: d.replaceAsset || undefined } }
                : { blogPostId: d.postId, resize: d.action });
            const started = Date.now();
            let job = null;
            while (Date.now() - started < 180000) {
              await new Promise((r) => setTimeout(r, Date.now() - started < 15000 ? 2000 : 5000));
              const res = await fetch(`/.netlify/functions/generate-blog?jobId=${encodeURIComponent(q.jobId)}`, { credentials: 'same-origin' });
              if (!res.ok) continue;
              job = await res.json().catch(() => null);
              if (job && (job.status === 'completed' || job.status === 'failed')) break;
            }
            if (!job || job.status === 'queued' || job.status === 'processing') {
              outcome = 'running';
              message = rewrite.open
                ? 'Still working — close this article and reopen it in a minute to see the new version.'
                : d.action === 'pictures'
                  ? d.replaceAsset ? 'Still finding the new picture — open the article in Blog Studio in a minute to see it.' : 'Still finding pictures — open the article in Blog Studio in a minute to see them.'
                  : 'Still rewriting — open the article in Blog Studio in a minute to read the new version.';
            } else if (job.status === 'failed') {
              throw new Error(job.errorMessage || 'That didn’t work. Your article is unchanged.');
            } else {
              outcome = 'done';
              const what = d.action === 'pictures' ? (d.replaceAsset ? 'Picture replaced' : 'Pictures added') : `${d.action === 'shorter' ? 'Shorter' : d.action === 'longer' ? 'Longer' : 'Rewritten'} — saved`;
              message = rewrite.open
                ? `${what}. It’s in the article beside this chat.${d.action === 'pictures' && job.errorMessage ? ' ' + job.errorMessage : ''}`
                : d.action === 'pictures'
                  ? `${what} — open it in Blog Studio to see ${d.replaceAsset ? 'it' : 'them'}.${job.errorMessage ? ' ' + job.errorMessage : ''}`
                  : `${what}. Open it in Blog Studio to read it.`;
            }
          } finally {
            document.dispatchEvent(new CustomEvent('blog:rewriteFinished', { detail: { postId: d.postId, outcome } }));
          }
        } else if (d.action === 'keywords') {
          // Blog Studio's keyword box: save-blog-draft { tags } cleans and caps them the same way.
          const r = await postActionCall('save-blog-draft', { id: d.postId, tags: Array.isArray(d.keywords) ? d.keywords : [] });
          const saved = Array.isArray(r.tags) ? r.tags : (d.keywords || []);
          message = `Keywords saved: ${saved.join(', ')}.`;
          // An open Blog Studio on this article shows the new keywords rather than saving the old ones back.
          document.dispatchEvent(new CustomEvent('blog:keywordsChanged', { detail: { postId: d.postId, tags: saved } }));
        } else {
          throw new Error('Unknown action.');
        }
        respond({ ok: true, message });
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
      // Repaint the Blogs tab behind the chat, the same way Blog Studio does after an action.
      window.detailRqRefresh?.();
      window._detailRqRefreshColumnCounts?.();
      document.dispatchEvent(new CustomEvent('posts:changed', { detail: { assistantId } }));
    }

    // A keyword on every article → blog-keywords, the endpoint Blog setup ▸ Keywords uses.
    async function onBlogKeywords(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      try {
        const r = await postActionCall('blog-keywords', d.op === 'remove'
          ? { action: 'remove', keyword: d.from }
          : { action: 'rename', from: d.from, to: d.to });
        const n = Number(r.articles) || 0;
        const on = `${n} article${n === 1 ? '' : 's'}`;
        respond({ ok: true, message: d.op === 'remove' ? `Removed “${d.from}” from ${on}.` : `${d.merge ? 'Merged' : 'Renamed'} “${d.from}” to “${d.to}” on ${on}.` });
        document.dispatchEvent(new CustomEvent('blog:keywordsChanged', { detail: { postId: null } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // The blog's default feature image card (FR#83) → blog-default-picture, the endpoint Blog setup uses.
    async function onBlogDefaultPicture(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      try {
        let r = await postActionCall('blog-default-picture', { assetId: d.op === 'clear' ? null : d.assetId });
        let n = Number(r.refreshed) || 0;
        // A big blog is rebuilt in batches: ask for the next one until none are left.
        // The setting is already saved: a failed follow-up batch only leaves some articles for later.
        let left = Number(r.left) || 0;
        try {
          for (let i = 0; i < 30 && left > 0; i++) {
            const next = await postActionCall('blog-default-picture', { refreshOnly: true });
            n += Number(next.refreshed) || 0;
            left = Number(next.left) || 0;
          }
        } catch { /* reported below as articles still to update */ }
        const live = n ? ` ${n} live article${n === 1 ? '' : 's'} updated — readers see it within about 5 minutes.` : '';
        const rest = left > 0 ? ` ${left} more article${left === 1 ? ' is' : 's are'} still on the old picture — open Blog setup ▸ Default feature image and save again to retry.` : '';
        respond({ ok: true, message: (d.op === 'clear' ? 'Default feature image removed.' : 'Done — articles without their own feature image now use this picture.') + live + rest });
        document.dispatchEvent(new CustomEvent('blog:defaultPictureChanged', { detail: { assetId: d.op === 'clear' ? null : d.assetId, source: 'chat' } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Email action cards → newsletter-issues, the Email Studio's own endpoint (approve, reject), so its
    // owner/admin rule and empty-email check apply here too. Never `send`.
    async function onEmailAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const when = (iso) => {
        const opts = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
        try { return new Date(iso).toLocaleString('en-GB', d.timezone ? { ...opts, timeZone: d.timezone } : opts); }
        catch { return new Date(iso).toLocaleString('en-GB', opts); }
      };
      try {
        // This email may be open in the Email Studio (newsletter.js): anything unsaved lands first, and
        // if it can't, this stops here rather than approving the version before it.
        const studio = { issueId: d.issueId, ready: null };
        document.dispatchEvent(new CustomEvent('email:actionStarting', { detail: studio }));
        if (studio.ready) await studio.ready;
        let message = 'Done.';
        if (d.action === 'approve') {
          await postActionCall('newsletter-issues', { action: 'approve', id: d.issueId });
          message = 'Approved — it’s in the "Approved" column. Nothing is sent until you send or schedule it.';
        } else if (d.action === 'schedule') {
          if (!d.scheduleAt) throw new Error('No time to book it for.');
          const r = await postActionCall('newsletter-issues', { action: 'approve', id: d.issueId, scheduledFor: d.scheduleAt });
          message = `Approved and booked — it sends ${when(r.issue?.scheduledFor || d.scheduleAt)}.`;
        } else if (d.action === 'reject') {
          await postActionCall('newsletter-issues', { action: 'reject', id: d.issueId });
          message = 'Back to a draft in "Review" — it won’t be sent.';
        } else {
          throw new Error('Unknown action.');
        }
        document.dispatchEvent(new CustomEvent('email:actionFinished', { detail: { issueId: d.issueId } }));
        respond({ ok: true, message });
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
      window.detailRqRefresh?.();
      window._detailRqRefreshColumnCounts?.();
      document.dispatchEvent(new CustomEvent('posts:changed', { detail: { assistantId } }));
    }

    // Audience cards (src/utils/chat-audience.ts) → the Audience page's own endpoints:
    // audience-segments `create` (a rule-based segment, the same validation as the rule builder) and
    // audience-contacts `create` (one person, `via: 'chat'` so the consent record says where it came
    // from). Own fetch, not postActionCall: that one's 409 advice is about posts.
    async function onAudienceAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const call = (fn, body) => fetch(`/.netlify/functions/${fn}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `That didn’t work (HTTP ${res.status}).`);
        return data;
      });
      try {
        if (d.kind === 'segment') {
          await call('audience-segments', { action: 'create', kind: 'dynamic', name: d.name, rules: d.rules });
          respond({ ok: true, message: `Saved — “${d.name}” is in Segments on the Audience page, ready to pick when you send.` });
        } else if (d.kind === 'contact') {
          if (d.consented !== true) throw new Error('Confirm they agreed to hear from you first.');
          const { contact } = await call('audience-contacts', {
            action: 'create', via: 'chat', email: d.email, firstName: d.firstName, lastName: d.lastName,
            company: d.company, segmentId: d.segmentId || undefined,
          });
          respond({ ok: true, message: contact?.status && contact.status !== 'subscribed'
            ? `Added, but ${d.email} won’t be emailed. They unsubscribed or were blocked before, and that still stands.`
            : `Added — ${d.email} is subscribed${d.segmentName ? ` and in “${d.segmentName}”` : ''}.` });
        } else {
          throw new Error('Unknown action.');
        }
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Lead action cards → the Lead Generation tabs' own endpoints: assistant-records PATCH (the
    // approval, Move to Outreach, Turn down — so the lead_approved / lead_rejected ledger events and
    // the CRM hand-off fire exactly as from the page) and lead-generation (send_outreach,
    // set_outcome). See src/utils/chat-lead-action.ts.
    const LEAD_NOT_SENT = {
      no_provider: 'No inbox is set up to send from. Open the lead on the Leads tab: Approve & send offers to connect Gmail or Outlook.',
      not_connected: 'Your sending inbox isn’t connected any more. Open the lead on the Leads tab: Approve & send offers to reconnect it.',
      draft_changed: 'The email was edited after this card was made, so it wasn’t sent. Ask me again to see the new version.',
      personal_inbox_unconfirmed: 'This address looks like one person’s work address. Ask me again and the card will show that before you decide.',
      no_recipient: 'There’s no email address on this lead.',
      suppressed: 'This company is on your suppression list.',
      unsubscribed: 'This person has unsubscribed from your emails.',
      paused: 'This person has paused emails from you.',
      suppression_check_failed: 'Your suppression list couldn’t be checked just now, and nothing is emailed without checking. Try again shortly.',
      task_limit: 'Your monthly task allowance is used up. It resets on the 1st of the month.',
    };
    // Refusals that settle the matter: pressing again would get the same answer.
    const LEAD_FINAL = new Set(['draft_changed', 'personal_inbox_unconfirmed', 'no_recipient', 'suppressed', 'unsubscribed', 'paused', 'do_not_contact', 'no_postal_address', 'generator_declined']);
    const leadWhy = (r) => r.detail || LEAD_NOT_SENT[r.reason] || `Not sent (${String(r.reason || 'unknown').replace(/_/g, ' ')}).`;

    // Settings cards → the endpoint the Assistant Settings uses for that setting, with its method, so
    // its gates apply unchanged (owner/admin to pause, Kick Off's readiness checks to start, 1–30
    // days). Then `assistant:settingsChanged` on document repaints the page behind the chat.
    async function onSettingsChange(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const call = async (fn, method, body) => {
        const res = await fetch(`/.netlify/functions/${fn}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: body ? JSON.stringify(body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || data.message || `That didn’t work (HTTP ${res.status}).`);
        return data;
      };
      const id = Number(d.assistantId);
      const changed = { assistantId: id, setting: d.setting };
      try {
        let message = 'Saved.';
        if (d.setting === 'pause') {
          await call(`manage-assistant?id=${id}`, 'PATCH', { action: 'pause' });
          changed.lifecycleStatus = 'paused';
          message = 'Paused — it does nothing until you start it again.';
        } else if (d.setting === 'resume') {
          await call(`kickoff-assistant?id=${id}`, 'POST');
          changed.lifecycleStatus = 'working';
          message = 'Started — it’s working again.';
        } else if (d.setting === 'draft_horizon') {
          const r = await call('set-draft-horizon', 'PATCH', { assistantId: id, draftHorizonDays: d.days });
          changed.draftHorizonDays = d.days;
          message = r.gapFillEnqueued
            ? `Saved — drafting ${r.gapFillEnqueued} new post${r.gapFillEnqueued === 1 ? '' : 's'} to fill the window.`
            : `Saved — it now drafts ${d.days} day${d.days === 1 ? '' : 's'} ahead.`;
        } else if (d.setting === 'review_alerts') {
          await call('set-review-notif-prefs', 'PATCH', { assistantId: id, reviewNotifPreference: d.value });
          changed.reviewNotifPreference = d.value;
          message = 'Saved — review alerts updated.';
        } else if (d.setting === 'content_suggestions') {
          const patch = {};
          if (typeof d.enabled === 'boolean') patch.enabled = d.enabled;
          if (d.monthlyCap != null) patch.monthlyCap = d.monthlyCap;
          const r = await call('set-autonomous-media', 'PATCH', { assistantId: id, ...patch });
          changed.autonomousMediaEnabled = r.autonomousMediaEnabled;
          changed.autonomousMediaMonthlyCap = r.autonomousMediaMonthlyCap;
          message = r.autonomousMediaEnabled ? `Saved — on, up to ${r.autonomousMediaMonthlyCap} a month.` : 'Saved — switched off.';
        } else if (d.setting === 'trend_angles') {
          await call('set-trend-angles', 'PATCH', { assistantId: id, frequency: d.frequency });
          changed.trendAngleFrequency = d.frequency;
          message = d.frequency === 'never' ? 'Saved — no timely angles from search trends.' : `Saved — timely angles ${d.frequency === 'often' ? 'often' : 'now and then'}.`;
        } else {
          throw new Error('Unknown setting.');
        }
        respond({ ok: true, message });
        document.dispatchEvent(new CustomEvent('assistant:settingsChanged', { detail: changed }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Rule cards → content-rules.ts, the endpoint the Do's and don'ts card uses (POST create, PATCH
    // edit / toggle, DELETE). It recompiles the brief, so autopilot follows the change too. Then
    // `assistant:rulesChanged` on document repaints the list behind the chat.
    async function onRuleChange(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const call = async (url, method, body) => {
        const res = await fetch(`/.netlify/functions/${url}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: body ? JSON.stringify(body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || data.message || `That didn’t work (HTTP ${res.status}).`);
        return data;
      };
      const id = Number(d.ruleId);
      try {
        let message = 'Saved.';
        if (d.action === 'add') {
          const everyone = d.scope === 'workspace';
          const r = await call('content-rules', 'POST', { assistantId: Number(d.assistantId), ruleText: d.ruleText, platform: everyone ? null : (d.platform || null), ...(everyone ? { scope: 'workspace' } : {}) });
          const who = everyone ? 'every one of your assistants follows it' : 'your assistant follows it';
          message = r.rule?.id ? `Saved as rule #${r.rule.id} — ${who} from now on.` : `Saved — ${who} from now on.`;
        } else if (d.action === 'edit') {
          await call('content-rules', 'PATCH', { id, ruleText: d.ruleText });
          message = d.scope === 'workspace' ? 'Reworded for every assistant, from now on.' : 'Reworded — it follows the new wording from now on.';
        } else if (d.action === 'turn_off' || d.action === 'turn_on') {
          await call('content-rules', 'PATCH', { id, isActive: d.action === 'turn_on' });
          message = d.action === 'turn_on' ? 'Switched back on.' : 'Switched off — it’s kept, and you can switch it back on any time.';
          if (d.scope === 'workspace') message += ' This applies to every assistant.';
        } else if (d.action === 'delete') {
          await call(`content-rules?id=${id}`, 'DELETE');
          message = d.scope === 'workspace' ? 'Deleted for every assistant.' : 'Deleted.';
        } else {
          throw new Error('Unknown change.');
        }
        respond({ ok: true, message });
        document.dispatchEvent(new CustomEvent('assistant:rulesChanged', { detail: { assistantId: Number(d.assistantId) } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Goal cards → manage-goals.ts, as the Results tab calls it (POST create, PATCH with only the
    // fields that change, DELETE). Its checks — realism, connections, main-goal rules — apply again.
    async function onGoalChange(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const call = async (url, method, body) => {
        const res = await fetch(`/.netlify/functions/${url}`, {
          method, headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: body ? JSON.stringify(body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || data.message || `That didn’t work (HTTP ${res.status}).`);
        return data;
      };
      try {
        let message = 'Saved.';
        if (d.action === 'create') {
          const body = { assistantId: Number(d.assistantId), metricKey: d.metricKey, targetValue: Number(d.targetValue), targetDate: d.targetDate, isPrimary: d.isPrimary === true };
          if (d.title !== undefined) body.title = d.title;
          const r = await call('manage-goals', 'POST', body);
          message = r.goal?.id ? `Goal set — it’s goal #${r.goal.id} on the Results tab.` : 'Goal set — it’s on the Results tab.';
        } else if (d.action === 'update') {
          const body = { id: Number(d.goalId) };
          if (d.targetValue != null) body.targetValue = Number(d.targetValue);
          if (d.targetDate) body.targetDate = d.targetDate;
          if (d.title !== undefined) body.title = d.title;
          if (d.isPrimary !== undefined) body.isPrimary = d.isPrimary;
          await call('manage-goals', 'PATCH', body);
          message = 'Goal changed.';
        } else if (d.action === 'delete') {
          await call(`manage-goals?id=${Number(d.goalId)}`, 'DELETE');
          message = 'Goal deleted.';
        } else {
          throw new Error('Unknown change.');
        }
        respond({ ok: true, message });
        document.dispatchEvent(new CustomEvent('assistant:goalsChanged', { detail: { assistantId: Number(d.assistantId) } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Schedule cards → update-assistant-context.ts, the Posting Schedule card's endpoint. It REPLACES
    // onboarding_context wholesale, so read the context NOW and change only the keys in `set`.
    async function onScheduleChange(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const id = Number(d.assistantId);
      try {
        const got = await fetch(`/.netlify/functions/get-assistant-context?id=${id}`, { credentials: 'same-origin' });
        const data = await got.json().catch(() => ({}));
        if (!got.ok || !data || typeof data.context !== 'object') throw new Error(data.error || 'Your schedule couldn’t be read just now — please try again.');
        const newContext = { ...(data.context || {}), ...(d.set || {}) };
        const res = await fetch('/.netlify/functions/update-assistant-context', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ assistantId: id, newContext }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || `That didn’t work (HTTP ${res.status}).`);
        respond({ ok: true, message: 'Saved — new drafts follow the new schedule.' });
        document.dispatchEvent(new CustomEvent('assistant:scheduleChanged', { detail: { assistantId: id, set: d.set || {} } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Platforms cards → update-assistant-context.ts, exactly as the "Use for this assistant" switch saves
    // (integrations.js _intToggleUseForAssistant). The context is replaced wholesale, so read it NOW; and
    // if the switches moved since the card was drawn, refuse rather than overwrite them.
    async function onPlatformsChange(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const id = Number(d.assistantId);
      try {
        const got = await fetch(`/.netlify/functions/get-assistant-context?id=${id}`, { credentials: 'same-origin' });
        const data = await got.json().catch(() => ({}));
        if (!got.ok || !data || typeof data.context !== 'object') throw new Error(data.error || 'Your connections couldn’t be read just now — please try again.');
        const ids = new Set();
        for (const list of [data.context?.linked_integrations, data.configuration?.appliedDefaults?.platforms]) {
          if (Array.isArray(list)) list.map(Number).filter((n) => Number.isInteger(n) && n !== 0).forEach((n) => ids.add(n));
        }
        const now = [...ids].sort((a, b) => a - b).join();
        if (now !== (d.before || []).join()) throw new Error('The switches have changed since I made this card — ask me again.');
        const linked = (d.linked || []).map(Number);
        const codes = d.codes || [];
        const res = await fetch('/.netlify/functions/update-assistant-context', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ assistantId: id, newContext: { ...data.context, primary_platforms: codes, linked_integrations: linked }, appliedDefaults: { platforms: linked } }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || `That didn’t work (HTTP ${res.status}).`);
        respond({ ok: true, message: 'Saved — new drafts go to these platforms.' });
        document.dispatchEvent(new CustomEvent('assistant:platformsChanged', { detail: { assistantId: id, primary_platforms: codes, linked_integrations: linked } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Library cards → kb-articles.ts / inspo-items.ts, the Knowledge Base and Inspo tabs' own Save.
    async function onLibraryAdd(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const id = Number(d.assistantId);
      try {
        const isKb = d.which === 'kb';
        const payload = isKb
          ? { assistantId: id, title: d.title, content: d.content, source: 'manual' }
          : (d.kind === 'url'
            ? { assistantId: id, kind: 'url', sourceUrl: d.url, title: d.title || undefined, userNote: d.note || undefined }
            : { assistantId: id, kind: 'text', body: d.body, title: d.title || undefined, userNote: d.note || undefined });
        const res = await fetch(`/.netlify/functions/${isKb ? 'kb-articles' : 'inspo-items'}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(payload),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || `That didn’t work (HTTP ${res.status}).`);
        respond({ ok: true, message: isKb ? 'Added — it’s in the "Knowledge Base" tab.' : (d.kind === 'url' ? 'Added — I’m reading the page now; it’s in the "Inspo" tab.' : 'Added — it’s in the "Inspo" tab.') });
        document.dispatchEvent(new CustomEvent('assistant:libraryChanged', { detail: { assistantId: id, which: isKb ? 'kb' : 'inspo' } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // "Write all N" (blog_batch_proposal) → generate-blog.ts's batch branch: one background draft per
    // article, each landing in Review on the Blogs tab when it is written.
    async function onBlogBatch(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      try {
        const r = await postActionCall('generate-blog', { assistantId: d.assistantId || assistantId, batch: d.topics || [] });
        const n = Number(r.queued) || 0;
        respond({ ok: true, message: n === 1
          ? 'Writing it now. It appears in the Review column of the Blogs tab when it’s finished — usually a minute or two.'
          : `Writing ${n} articles now. Each appears in the Review column of the Blogs tab as it’s finished — usually a minute or two apiece.` });
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    async function onLeadAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const aid = d.assistantId || assistantId;
      const patchRecord = (body) => fetch('/.netlify/functions/assistant-records', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `That didn’t work (HTTP ${res.status}).`);
        return data;
      });
      try {
        if (d.action === 'next_step') {
          // "Do the next step" — each lead through the tabs' own calls: research is lead-generation.ts
          // enrich_lead (the panel's Research button), the move is the Move to Outreach PATCH with the
          // stage MERGED. One at a time, and a failure on one does not stop the rest.
          const steps = Array.isArray(d.steps) ? d.steps : [];
          let researched = 0, moved = 0;
          const failed = [];
          for (let i = 0; i < steps.length; i++) {
            const x = steps[i];
            if (typeof d.progress === 'function') d.progress(i, x.title);
            try {
              if (x.step === 'research') {
                await postActionCall('lead-generation', { action: 'enrich_lead', assistantId: aid, recordId: x.recordId });
                researched++;
              } else if (x.step === 'move_to_outreach') {
                await patchRecord({ id: x.recordId, approvalStatus: 'pending_approval', dataMerge: { outreachStage: 'review' } });
                moved++;
              }
            } catch (err) {
              failed.push(`${x.title || `#${x.recordId}`}: ${err.message}`);
            }
          }
          const done = [
            researched ? `Researched ${researched} ${researched === 1 ? 'lead' : 'leads'} — the new ratings and contacts are on the Leads tab` : '',
            moved ? `moved ${moved} to To approve on the Leads tab` : '',
          ].filter(Boolean).join(', and ');
          const head = done ? `${done.charAt(0).toUpperCase()}${done.slice(1)}. Nothing was emailed.` : '';
          if (failed.length && !done) respond({ ok: false, error: `Nothing could be done.\n${failed.join('\n')}` });
          else respond({ ok: true, message: failed.length ? `${head}\nCouldn’t do ${failed.length}:\n${failed.join('\n')}` : head });
          window.AssistantDataHub?.refresh?.();
        } else if (d.action === 'send_all') {
          // "Approve all" — the Outreach tab's bulk run, one lead at a time through the single-lead
          // path. Never confirms a personal inbox or overrules a do-not-contact flag: those leads are
          // skipped and listed back (src/components/lead-bulk-send.js).
          if (!window.LeadBulkSend) throw new Error('Bulk sending isn’t available on this page — use Approve & send on the Leads tab.');
          const result = await window.LeadBulkSend.run({
            assistantId: aid, items: Array.isArray(d.items) ? d.items : [],
            onProgress: (done) => { if (typeof d.progress === 'function') d.progress(done); },
          });
          const summary = window.LeadBulkSend.summarise(result);
          if (result.sent.length || (result.queued || []).length) respond({ ok: true, message: `${summary}${result.sent.length ? ' They’re on the Leads board under Emailed.' : ''}` });
          else respond({ ok: false, final: true, error: summary });
        } else if (d.action === 'send') {
          const sendBody = {
            action: 'send_outreach', assistantId: aid, recordId: d.recordId,
            expectDraftHash: d.draftHash, ...(d.personalInbox ? { confirmPersonal: true } : {}),
          };
          // Every gate first, changing nothing — a refused send leaves the lead where it was.
          const check = await postActionCall('lead-generation', { ...sendBody, checkOnly: true });
          if (!check.ready) {
            respond({ ok: false, final: LEAD_FINAL.has(check.reason), error: `Nothing was sent, and the lead is where it was. ${leadWhy(check)}` });
            return;
          }
          if (d.approveFirst) await patchRecord({ id: d.recordId, approvalStatus: 'approved' });
          const r = await postActionCall('lead-generation', sendBody);
          if (r.sent) {
            const chase = r.chaseDate ? new Date(r.chaseDate).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
            respond({ ok: true, message: `Sent to ${r.to}.${chase ? ` A reminder to chase is set for ${chase}.` : ''}${r.followUps === 'started' ? ' Follow-ups are on — they stop as soon as they reply.' : ' No automatic follow-ups.'} It’s on the Leads board under Emailed.` });
          } else if (r.queued) {
            // Past today's 50 first emails: approved, and the app sends it on the next working day.
            const day = r.sendsFrom ? new Date(r.sendsFrom).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }) : 'the next working day';
            respond({ ok: true, message: `Approved. You’ve sent 50 first emails today, the most for one day, so this one goes out on ${day}. It waits on the Leads board under Emailed › Waiting to send.` });
          } else {
            respond({ ok: false, final: true, error: `${d.approveFirst ? 'Approved, but nothing was sent. ' : 'Nothing was sent. '}${leadWhy(r)} It’s in To approve on the Leads board — “Send email now” in its panel tries again.` });
          }
        } else if (d.action === 'improve') {
          // The Outreach tab's "Ask … to improve it" — lead-generation.ts improve_draft. Sends nothing.
          await postActionCall('lead-generation', {
            action: 'improve_draft', assistantId: aid, recordId: d.recordId,
            ...(d.instruction ? { instruction: d.instruction } : {}),
          });
          respond({ ok: true, message: 'Rewritten and saved. Read the new version in the lead’s panel on the Leads tab — nothing has been sent. Ask me to send it when you’re happy.' });
        } else if (d.action === 'move_to_outreach') {
          // The same write as Enrichment's "Move to Outreach": status and stage in one PATCH. The
          // stage is merged server-side so the lead keeps its score, intel and draft.
          await patchRecord({ id: d.recordId, approvalStatus: 'pending_approval', dataMerge: { outreachStage: 'review' } });
          respond({ ok: true, message: 'Moved to To approve on the Leads tab. Nothing was sent.' });
        } else if (d.action === 'reject') {
          await patchRecord({ id: d.recordId, approvalStatus: 'rejected' });
          respond({ ok: true, message: 'Turned down. Nothing was sent.' });
        } else if (d.action === 'try_again') {
          // lead-generation.ts try_again: a fresh first email mentioning the earlier one; nothing sent.
          const r = await postActionCall('lead-generation', { action: 'try_again', assistantId: aid, recordId: d.recordId });
          respond({ ok: true, message: `${r.message || 'Back in To approve with a new email. Nothing was sent.'} Read it on the Leads board under To approve, or ask me to send it.` });
        } else if (d.action === 'edit_details') {
          // Edit lead's fields, by Edit lead's rules, on the server (lead-generation.ts
          // update_lead_details → src/config/lead-detail-edit.ts). Nothing is sent to anyone.
          // Its own request, not postActionCall: that one adds "Open the post to sort that out." to a
          // 409, which means nothing for a lead. The server's reason is passed through as it is.
          const res = await fetch('/.netlify/functions/lead-generation', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ action: 'update_lead_details', assistantId: aid, recordId: d.recordId, fields: d.fields || {}, ...(d.basis ? { expectBasis: d.basis } : {}) }),
          });
          const r = await res.json().catch(() => ({}));
          if (!res.ok) {
            // Final: a value the rules refuse (400), a lead changed since the card or erased (409), or gone (404).
            // Only the server's "kept changing — try again" (retry: true) and other failures give it back.
            respond({ ok: false, final: !r.retry && [400, 404, 409].includes(res.status), error: r.error || `That didn’t work (HTTP ${res.status}). Nothing was changed.` });
            return;
          }
          const changed = Array.isArray(r.changes) ? r.changes : [];
          respond({ ok: true, message: changed.length
            ? `Saved: ${changed.map((c) => (c.to ? `${c.label} is now ${c.to}` : `${c.label} removed`)).join('; ')}. Nothing was sent.`
            : 'The lead already said that — nothing changed.' });
        } else if (d.action === 'set_outcome') {
          await postActionCall('lead-generation', {
            action: 'set_outcome', assistantId: aid, recordId: d.recordId, outcome: d.outcome,
            ...(d.lossReason ? { lossReason: d.lossReason } : {}),
            ...(d.valueGbp != null ? { valueGbp: d.valueGbp } : {}),
            ...(d.confirmChange ? { confirmChange: true } : {}),
          });
          respond({ ok: true, message: `Recorded as ${d.outcome}. Any follow-ups still running for this lead have stopped.` });
        } else {
          throw new Error('Unknown action.');
        }
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
      // The tabs behind the chat.
      window.detailRqRefresh?.();
      window._detailRqRefreshColumnCounts?.();
      window.AssistantDataHub?.refresh?.();
    }

    // Discussions cards → discussions.ts, the same actions as the Discussions tab's buttons. Dispatches
    // `discussions:changed` so the tab behind the chat reloads. Nothing posts to any site.
    async function onDiscussionAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const aid = d.assistantId || assistantId;
      const call = (body) => fetch('/.netlify/functions/discussions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ assistantId: aid, ...body }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `That didn’t work (HTTP ${res.status}).`);
        return data;
      });
      try {
        if (d.action === 'set_watch') {
          const p = d.proposed || {};
          await call({ action: 'save_watch', topics: p.topics, sites: p.sites, enabled: p.enabled });
          respond({ ok: true, message: 'Saved. The next scan looks for these on the Discussions tab.' });
        } else if (d.action === 'improve_topics') {
          // The same call as the swan beside the tab's Topics box. Saves nothing — the card shows the
          // suggestions and its "Use these topics" comes back here as set_watch.
          const r = await call({ action: 'improve_topics', topics: d.topics || undefined });
          respond({ ok: true, suggestions: r.suggestions || [] });
          return;
        } else if (d.action === 'scan_now') {
          await call({ action: 'scan_now' });
          respond({ ok: true, message: 'Scanning now. New threads appear on the Discussions tab in a minute or two.' });
        } else if (d.action === 'redraft') {
          await call({ action: 'redraft', id: d.discussionId, instruction: d.instruction || undefined });
          respond({ ok: true, message: 'Rewritten. Read the new reply on the Discussions tab — nothing has been posted.' });
        } else if (d.action === 'mark_replied' || d.action === 'dismiss') {
          await call({ action: 'set_status', id: d.discussionId, status: d.action === 'dismiss' ? 'dismissed' : 'replied' });
          respond({ ok: true, message: d.action === 'dismiss' ? 'Dismissed.' : 'Marked as replied.' });
        } else {
          throw new Error('Unknown action.');
        }
        document.dispatchEvent(new CustomEvent('discussions:changed', { detail: { assistantId: aid } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Comment cards → page-comments.ts, the same actions as the Comments tab's buttons. Dispatches
    // `comments:changed` so the tab behind the chat reloads. Only post_reply posts — as the Page.
    async function onCommentAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const aid = d.assistantId || assistantId;
      const call = (body) => fetch('/.netlify/functions/page-comments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ assistantId: aid, ...body }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `That didn’t work (HTTP ${res.status}).`);
        return data;
      });
      try {
        if (d.action === 'draft') {
          const r = await call({ action: 'draft', id: d.commentId, instruction: d.instruction || undefined });
          respond({ ok: true, comment: r.comment });
        } else if (d.action === 'post_reply') {
          const r = await call({ action: 'post_reply', id: d.commentId, text: d.text || undefined });
          respond({ ok: true, comment: r.comment, message: r.warning || 'Posted on LinkedIn as your Page.' });
        } else if (d.action === 'dismiss') {
          const r = await call({ action: 'set_status', id: d.commentId, status: 'dismissed' });
          respond({ ok: true, comment: r.comment, message: 'Dismissed.' });
        } else {
          throw new Error('Unknown action.');
        }
        document.dispatchEvent(new CustomEvent('comments:changed', { detail: { assistantId: aid } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Message cards → social-messages.ts, the same actions as the Messages tab's buttons. Dispatches
    // `messages:changed` so the tab behind the chat reloads. Only send sends — privately, as the business.
    async function onMessageAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const aid = d.assistantId || assistantId;
      const call = (body) => fetch('/.netlify/functions/social-messages', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ assistantId: aid, ...body }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `That didn’t work (HTTP ${res.status}).`);
        return data;
      });
      try {
        if (d.action === 'draft') {
          const r = await call({ action: 'draft', id: d.conversationId, instruction: d.instruction || undefined });
          respond({ ok: true, conversation: r.conversation });
        } else if (d.action === 'send') {
          const r = await call({ action: 'send', id: d.conversationId, text: d.text || undefined });
          respond({ ok: true, conversation: r.conversation, message: 'Sent.' });
        } else if (d.action === 'dismiss') {
          const r = await call({ action: 'set_status', id: d.conversationId, status: 'dismissed' });
          respond({ ok: true, conversation: r.conversation, message: 'Dismissed.' });
        } else {
          throw new Error('Unknown action.');
        }
        document.dispatchEvent(new CustomEvent('messages:changed', { detail: { assistantId: aid } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Watch list cards → lead-watch.ts, the same actions as the Watch list tab's buttons. Dispatches
    // `watchlist:changed` so the tab behind the chat reloads. Nothing is sent to anyone.
    async function onWatchAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const aid = d.assistantId || assistantId;
      const body = d.action === 'add' ? { action: 'add', number: d.number }
        : d.action === 'remove' ? { action: 'remove', id: d.watchId }
        : d.action === 'resume' ? { action: 'resume', id: d.watchId }
        : d.action === 'set_enabled' ? { action: 'set_enabled', enabled: d.enabled === true }
        : null;
      if (!body) { respond({ ok: false, error: 'Unknown action.' }); return; }
      try {
        const res = await fetch('/.netlify/functions/lead-watch', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ assistantId: aid, ...body }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `That didn’t work (HTTP ${res.status}).`);
        respond({ ok: true, message: data.message });
        document.dispatchEvent(new CustomEvent('watchlist:changed', { detail: { assistantId: aid } }));
      } catch (err) {
        respond({ ok: false, error: err.message });
      }
    }

    // Mystery Shopper cards → site-audits.ts, the same actions as the Website tab's buttons. Each
    // dispatches `siteaudit:changed` so the tab behind the chat reloads.
    function siteAuditPost(payload) {
      return fetch('/.netlify/functions/site-audits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        return data;
      });
    }
    const siteAuditChanged = () => document.dispatchEvent(new CustomEvent('siteaudit:changed', { detail: { assistantId } }));

    function onSiteAuditCheck(e) {
      const respond = typeof (e.detail || {}).respond === 'function' ? e.detail.respond : () => {};
      const pageUrl = (e.detail || {}).pageUrl;
      siteAuditPost({ action: 'run', assistantId, ...(pageUrl ? { pageUrl } : {}) })
        .then((data) => { respond({ ok: true, alreadyRunning: data.alreadyRunning === true }); siteAuditChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    function onSiteAuditSave(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      siteAuditPost({ action: 'save', assistantId, ...(d.change || {}) })
        .then((data) => { respond({ ok: true, started: data.started === true }); siteAuditChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    async function onSiteAuditFix(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const results = [];
      for (const x of Array.isArray(d.decisions) ? d.decisions : []) {
        try {
          await siteAuditPost({ action: 'fix', fixId: x.fixId, status: x.status });
          results.push({ fixId: x.fixId, ok: true });
        } catch (err) {
          results.push({ fixId: x.fixId, ok: false, error: err.message });
        }
      }
      respond({ results });
      siteAuditChanged();
    }

    async function onSiteAuditCheckWork(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const results = [];
      for (const x of Array.isArray(d.decisions) ? d.decisions : []) {
        try {
          await siteAuditPost({ action: 'check_work', assistantId, checkId: x.checkId, status: x.status, ...(x.pageUrl ? { pageUrl: x.pageUrl } : {}) });
          results.push({ checkId: x.checkId, ok: true });
        } catch (err) {
          results.push({ checkId: x.checkId, ok: false, error: err.message });
        }
      }
      respond({ results });
      siteAuditChanged();
    }

    async function onSiteAuditItemCheck(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      try {
        for (const x of Array.isArray(d.items) ? d.items : []) {
          await siteAuditPost({ action: 'check_item', assistantId, kind: x.kind, itemId: x.id });
        }
        respond({ ok: true });
      } catch (err) { respond({ ok: false, error: err.message }); }
      siteAuditChanged();
    }

    async function onSiteAuditAskWebsite(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      try {
        const x = (d.items || [])[0] || {};
        const data = await siteAuditPost({ action: 'ask_website', assistantId, kind: x.kind, itemId: x.id });
        siteAuditChanged();
        if (typeof window.openAssistantChat === 'function') window.openAssistantChat({ assistantId: data.assistantId, draft: data.draft });
        else {
          try { await navigator.clipboard.writeText(data.draft); } catch { /* best effort */ }
          window.location.href = `assistant-chat.html?assistantId=${encodeURIComponent(data.assistantId)}`;
        }
        respond({ ok: true });
      } catch (err) { respond({ ok: false, error: err.message }); }
    }

    // "Open their chat" on a site_audit_handoff card: find this workspace's assistant in that role
    // (site-audits.ts `get` lists them), and open its chat with the brief typed in — never sent.
    // The brief is recorded (site-audits.ts `brief`, source 'chat'), the same as the Website tab's
    // "Brief <name>", so it shows in the tab's History. A failed record never stops the chat opening.
    function onSiteAuditHandoff(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      siteAuditPost({ action: 'get', assistantId })
        .then(async (data) => {
          const who = (data.team || []).find((a) => a.roleKey === d.target);
          if (!who) throw new Error('You don\'t have that assistant yet.');
          const draft = `From my Mystery Shopper's website check: ${d.brief}`;
          const record = siteAuditPost({ action: 'brief', assistantId, source: 'chat', target: d.target, title: d.title || '', brief: d.brief })
            .then(siteAuditChanged)
            .catch(() => { /* the chat still opens; History just won't list this one */ });
          if (typeof window.openAssistantChat === 'function') window.openAssistantChat({ assistantId: who.id, draft });
          else {
            await record;
            try { await navigator.clipboard.writeText(draft); } catch { /* best effort */ }
            window.location.href = `assistant-chat.html?assistantId=${encodeURIComponent(who.id)}`;
          }
          respond({ ok: true });
        })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // Website Assistant cards → sites.ts, the same actions as the Website tab. Each dispatches
    // `site:changed` so the editor behind the chat reloads.
    function sitePost(payload) {
      return fetch('/.netlify/functions/sites', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(payload),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        return data;
      });
    }
    const siteChanged = () => document.dispatchEvent(new CustomEvent('site:changed', { detail: { assistantId } }));

    function onSiteApply(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      sitePost({ action: 'apply', assistantId, ops: Array.isArray(d.ops) ? d.ops : [] })
        .then((data) => { respond({ ok: true, warnings: data.warnings || [] }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Place my words" on a site_words card → sites.ts `words`: a preview of where the owner's own
    // words would go. Nothing is saved until the card's Apply (site:apply).
    function onSiteWords(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      sitePost({ action: 'words', assistantId, pageId: d.pageId, attachmentId: d.attachmentId, quote: d.quote, sourceUrl: d.sourceUrl || null, chatSessionId, note: d.note || '' })
        .then((data) => respond({ ok: true, proposal: data.proposal, note: data.note || null }))
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Set up bookings" on a booking_setup card → sites.ts `booking_setup` (hours & rules, + a section).
    function onBookingSetup(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      sitePost({ action: 'booking_setup', assistantId, settings: d.settings || {}, section: d.section || null, serviceLocations: Array.isArray(d.serviceLocations) ? d.serviceLocations : [] })
        .then(() => { respond({ ok: true }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Save this" on an offer_profile card → org-products.ts PATCH { offer }, the same call as the
    // tick boxes on Business Information ▸ Products & Services.
    function onOfferProfile(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/org-products', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ offer: Array.isArray(d.offers) ? d.offers : [] }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        respond({ ok: true });
        document.dispatchEvent(new CustomEvent('bizinfo:offer', { detail: data.offer }));
      }).catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Save this" on an intro_offer card (any assistant) → org-products.ts PATCH { introOffer }, the
    // same call as the form on Business Information ▸ Products & Services (src/utils/intro-offer.ts).
    function onIntroOffer(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/org-products', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ introOffer: d.offer || null }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        respond({ ok: true });
        document.dispatchEvent(new CustomEvent('bizinfo:introOffer', { detail: data.introOffer }));
      }).catch((err) => respond({ ok: false, error: err.message }));
    }

    // ── Business Mentor cards (src/utils/mentor-cards.ts) → the screens' own endpoints. ──
    // One click must save once. On staging (2026-10-25) a quiet-mode click saved twice: destroy() never
    // removed these four listeners, so "New chat" left the old chat's handlers listening. destroy()
    // now removes them (tests/chat-session-listeners.test.ts pins every add to a remove); this guard
    // stays as a second line of defence, since a duplicate products save would add every product twice.
    function mentorAlreadyHandled(e) {
      if (e.__mentorHandled) return true;
      e.__mentorHandled = true;
      return false;
    }

    // The writes themselves are window.MentorApply (src/components/mentor-apply.js), shared with
    // "Review all" on the Mentor's Suggestions tab and in Inbox "Needs you", so each card calls its
    // screen's own endpoint the same way wherever it is applied.
    function mentorRun(e, work) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      if (!window.MentorApply) { respond({ ok: false, error: 'This page needs a refresh before that can be saved.' }); return; }
      Promise.resolve().then(() => work(window.MentorApply, d))
        .then((out) => respond({ ok: true, ...(out && typeof out === 'object' ? out : {}) }), (err) => respond({ ok: false, error: err.message }));
    }

    // Business Information → organisation-profile.ts, read-merge-write of only the card's fields.
    async function onMentorBusinessProfile(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.businessProfile(d.fields || {}));
    }

    // Products & Services → org-products.ts POST, one per product.
    async function onMentorProducts(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.products(d.products));
    }

    // What the user did with a Mentor card → mentor.ts card_outcome, on the card's message, so the next
    // turn knows (src/utils/mentor-card-outcome.ts). Fire-and-forget: the card has already said the result.
    function onMentorCardOutcome(e) {
      const row = e.target && e.target.closest && e.target.closest('[data-chat-message-id]');
      const messageId = row ? Number(row.dataset.chatMessageId) : NaN;
      const d = e.detail || {};
      if (!Number.isInteger(messageId) || !d.outcome) return;
      fetch('/.netlify/functions/mentor', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'card_outcome', messageId, outcome: d.outcome, note: d.note || undefined }),
      }).catch(() => {});
    }

    // Products & Services → org-products.ts DELETE, one per product (only drawn when the user asked).
    async function onMentorProductsRemove(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.removeProducts(d.ids));
    }

    // Products & Services → org-products.ts PATCH, one product (only drawn when the user asked).
    async function onMentorProductsUpdate(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.updateProduct(d.id, d.fields));
    }

    // The Clients page → client-work.ts apply_chat (only drawn when the user asked).
    async function onMentorClientWork(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.clientWork(d.items));
    }

    // Quiet mode → update-assistant-context.ts, only that set-up answer (patchContext).
    async function onMentorQuietMode(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.setupAnswer(d.assistantId, 'quietMode', d.on ? 'on' : 'off'));
    }

    // "Established business or new idea?" → its businessStage set-up answer (patchContext).
    async function onMentorBusinessStage(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.setupAnswer(d.assistantId, 'businessStage', d.stage === 'new_idea' ? 'new_idea' : 'existing'));
    }

    // One set-up answer on an active assistant (setup_field_proposal, any route) → patchContext.
    async function onSetupFieldApply(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.setupAnswer(d.assistantId, d.key, d.value));
    }

    // Help: a support ticket (support-tickets.ts) or, for something broken, Report an Issue (issue-reports.ts).
    async function onMentorSupport(e) {
      if (mentorAlreadyHandled(e)) return;
      // The chat's id lets the server close this chat's own assistant notes as duplicates of the report (assistant-notes.ts).
      mentorRun(e, (A, d) => A.support({ ...d, chatSessionId }));
    }

    // A suggestion answered (§3.13): accepted after its click saved, or dismissed with a reason →
    // mentor.ts, the same action the Suggestions tab's "Bring back" uses. Repaints it if open.
    async function onMentorDecide(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.decide(d.proposalId, d.decision, d.reason));
    }

    // Phase 2 plan cards (src/utils/mentor-plan-cards.ts) → mentor.ts, the same actions as the Plan tab.
    // Save into a strategy document's draft (strategy_save).
    async function onMentorStrategySave(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.strategySave(d.kind, d.sections, d.assumptions));
    }
    // Approve the draft the card names (strategy_approve; owner or admin; the server checks it is unchanged).
    async function onMentorStrategyApprove(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.strategyApprove(d.kind, d.draftId, d.updatedAt));
    }
    // "Draft it for me" (strategy_draft, 1 task) — the draft is posted back into THIS chat when ready.
    async function onMentorStrategyDraft(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.strategyDraft(d.kind, chatSessionId));
    }
    // "Look this up" (research, 1 task) — the answer is posted back into THIS chat; the card polls for it.
    async function onMentorResearch(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.research(d.question, chatSessionId));
    }

    // Phase 3 (§5.1, §5.3): commitments → mentor.ts, the Results tab's own actions; a post request →
    // generate-post.ts as "Create a Post" does, with the suggestion's id for its "Requested by" pill.
    async function onMentorCommitmentsAdd(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.commitmentsAdd(d.texts).then(() => undefined));
    }
    async function onMentorCommitmentClose(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.commitmentClose(d.id, d.status, d.missReason, d.note).then(() => undefined));
    }
    async function onMentorDraftRequest(e) {
      if (mentorAlreadyHandled(e)) return;
      mentorRun(e, (A, d) => A.draftRequest(d.assistantId, d.brief, d.proposalId));
    }

    // "Save this" on an outreach_offer card (Lead Generator) → lead-generation.ts set_outreach_offer, the
    // same action as the Outreach tab's offer strip (src/config/outreach-offer.ts).
    function onOutreachOffer(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/lead-generation', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ action: 'set_outreach_offer', assistantId, offer: d.offer, formId: d.formId ?? null }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        respond({ ok: true });
        document.dispatchEvent(new CustomEvent('lead:outreachOfferSaved', { detail: { choice: data.choice, resolved: data.resolved } }));
      }).catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Save this plan" on a follow_up_plan card (Lead Generator) → lead-generation.ts save_follow_up_plan,
    // the same action as the Outreach tab's Follow-up plan panel (src/config/follow-up-plan.ts).
    function onFollowUpPlan(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const payload = { action: 'save_follow_up_plan', assistantId, enabled: !!d.enabled, stopRunning: !!d.stopRunning };
      if (d.enabled && Array.isArray(d.steps)) payload.steps = d.steps;
      fetch('/.netlify/functions/lead-generation', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify(payload),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        respond({ ok: true, summary: data.summary, stopped: data.stopped || 0 });
        document.dispatchEvent(new CustomEvent('lead:followUpPlanSaved', { detail: { plan: data } }));
      }).catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Write the preview" on a follow_up_preview card (Lead Generator) → lead-generation.ts
    // preview_follow_up, the same action as Preview on the Outreach tab. Sends nothing.
    function onFollowUpPreview(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const payload = { action: 'preview_follow_up', assistantId, threadId: d.threadId };
      if (d.position != null) payload.position = d.position;
      fetch('/.netlify/functions/lead-generation', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify(payload),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        respond({ ok: true, result: data });
      }).catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Save this" on a call_to_action card (Social, Blog or Email) → org-products.ts PATCH
    // { callToAction }, the same save as Products & Services ▸ Calls to action.
    function onCallToAction(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/org-products', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ callToAction: { assistantId, kind: d.kind, formId: d.formId ?? null } }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        respond({ ok: true });
        document.dispatchEvent(new CustomEvent('bizinfo:callToAction', { detail: data.assistant }));
      }).catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Add" on a class_sessions card — sites.ts `session_add`, the same checks as the Website tab's Timetable.
    function onClassSessions(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      sitePost({ action: 'session_add', assistantId, session: d.session || {} })
        .then((r) => { respond({ ok: true, added: (r && r.added) || 1 }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Do it" on a review_decisions card — org-reviews.ts PATCH { id, decision }, one by one; stops at the first refusal.
    async function onReviewDecisions(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      let done = 0;
      try {
        for (const x of (Array.isArray(d.decisions) ? d.decisions : [])) {
          const r = await fetch('/.netlify/functions/org-reviews', { method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.reviewId, decision: x.decision }) });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(`Review ${x.reviewId}: ${j.error || 'couldn\'t be saved.'}`);
          done++;
        }
        respond({ ok: true, done });
        siteChanged();
      } catch (err) { respond({ ok: false, error: `${done ? `${done} saved, then: ` : ''}${err.message}` }); }
    }

    // "Add N reviews" on a reviews_add card — org-reviews.ts, the same checks as Audience ▸ Reviews.
    function onReviewsAdd(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/org-reviews', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reviews: Array.isArray(d.reviews) ? d.reviews : [] }),
      })
        .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'They couldn\'t be saved.'); })
        .then(() => { respond({ ok: true }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // A site_picture card's chosen picture or video → sites.ts apply. IN a section that holds one picture (hero,
    // text, sign-up) it becomes that picture; in a gallery it is added; anywhere else, or place
    // 'after', it goes in a new picture section straight after this one. Read fresh, so ids are real.
    async function onSitePicturePlace(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      try {
        const data = await sitePost({ action: 'get', assistantId });
        const pages = (data.definition && data.definition.pages) || [];
        const pg = pages.find((x) => x.id === d.pageId);
        const at = pg ? pg.sections.findIndex((x) => x.id === d.sectionId) : -1;
        if (!pg || at < 0) throw new Error('That section isn\'t on your site any more.');
        const sec = pg.sections[at];
        const img = { assetId: Number(d.assetId), url: '', alt: String(d.alt || (d.video ? 'A video' : 'A picture')).slice(0, 150), ...(d.video ? { video: true } : {}) };
        // FR#18: ONE card of a features / steps section — that card's picture only; the other cards stay as they are.
        if (Number.isInteger(d.itemIndex) && (sec.type === 'features' || sec.type === 'steps')) {
          const items = Array.isArray(sec.props.items) ? sec.props.items : [];
          if (!items[d.itemIndex]) throw new Error('That card isn\'t in the section any more.');
          if (d.video) throw new Error('A card holds a picture, not a video. Switch the card to Picture.');
          const next = items.map((it, i) => (i === d.itemIndex ? { ...it, image: { assetId: img.assetId, url: '', alt: img.alt } } : it));
          const r1 = await sitePost({ action: 'apply', assistantId, ops: [{ op: 'update_section', pageId: pg.id, sectionId: sec.id, props: { items: next } }] });
          respond({ ok: true, warnings: r1.warnings || [] });
          siteChanged();
          return;
        }
        // A video plays in a hero, a text section or a gallery — never on a sign-up form (markVideos).
        const holdsOne = (d.video ? ['hero', 'text'] : ['hero', 'text', 'signup']).includes(sec.type);
        const ops = d.place !== 'after' && holdsOne ? [{ op: 'update_section', pageId: pg.id, sectionId: sec.id, props: { image: img } }]
          : d.place !== 'after' && sec.type === 'gallery' ? [{ op: 'update_section', pageId: pg.id, sectionId: sec.id, props: { images: [...(sec.props.images || []), { ...img, caption: null }] } }]
          : [{ op: 'add_section', pageId: pg.id, index: at + 1, section: { type: 'gallery', props: { heading: null, intro: null, layout: 'natural', images: [{ ...img, caption: null }] } } }];
        let r;
        try { r = await sitePost({ action: 'apply', assistantId, ops }); }
        catch (err) {
          // A new picture section can be refused (the site's "gallery" is switched off): beside the
          // section's own words instead, where it holds a picture.
          if (ops[0].op !== 'add_section' || !holdsOne) throw err;
          r = await sitePost({ action: 'apply', assistantId, ops: [{ op: 'update_section', pageId: pg.id, sectionId: sec.id, props: { image: img } }] });
        }
        respond({ ok: true, warnings: r.warnings || [] });
        siteChanged();
      } catch (err) { respond({ ok: false, error: err.message }); }
    }

    // "Use this" on a blog_block_edit card: the Blog Studio applies it in its editor when the article
    // is open there (blog:applyBlockEdit sets handled); otherwise blog-block-edit.ts on the server.
    function onBlogBlockEdit(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const ask = { postId: d.postId, find: d.find, replace: d.replace, handled: false, respond };
      document.dispatchEvent(new CustomEvent('blog:applyBlockEdit', { detail: ask }));
      if (ask.handled) return;
      fetch('/.netlify/functions/blog-block-edit', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: d.postId, find: d.find, replace: d.replace }),
      })
        .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'That couldn\'t be changed.'); })
        .then(() => respond({ ok: true }))
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Add these" on a listings_add card → site-listings.ts POST { listings } (the Listings tab's "Add a listing").
    function onListingsAdd(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/site-listings', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ listings: Array.isArray(d.listings) ? d.listings : [] }),
      })
        .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'They couldn\'t be added.'); })
        .then(() => { respond({ ok: true }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }
    // Holiday lets and B&B rooms (docs/holiday-lets-plan.md): the same calls as Business Information ▸ Stays
    // (stays.ts) and the Website tab ▸ Bookings (sites.ts damage_return / damage_keep).
    async function staysCall(method, body) {
      const r = await fetch('/.netlify/functions/stays', { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'That couldn\'t be saved.');
      return j;
    }
    // "Add it" / "Save the change" on a stay_setup card — a change names only what changes (PUT partial).
    function onStaySetup(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const stay = d.stay && typeof d.stay === 'object' ? d.stay : {};
      (d.stayId ? staysCall('PUT', { ...stay, id: d.stayId, partial: true }) : staysCall('POST', stay))
        .then(() => { respond({ ok: true }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }
    // "Close these dates" on a stay_block card — one block at a time; stops at the first refusal.
    async function onStayBlock(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      let done = 0;
      try {
        for (const b of (Array.isArray(d.blocks) ? d.blocks : [])) { await staysCall('POST', { block: b }); done++; }
        respond({ ok: true, done });
        siteChanged();
      } catch (err) { respond({ ok: false, error: `${done ? `${done} closed, then: ` : ''}${err.message}` }); }
    }
    // "Return it now" / "Keep it and return the rest" on a stay_damage card.
    function onStayDamage(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      sitePost(d.decision === 'keep'
        ? { action: 'damage_keep', assistantId, id: d.bookingId, keep: d.keep, reason: d.reason }
        : { action: 'damage_return', assistantId, id: d.bookingId })
        .then(() => { respond({ ok: true }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }
    // "Do it" on a listing_decisions card → site-listings.ts PATCH { id, decision }, one at a time.
    async function onListingDecisions(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      let done = 0;
      try {
        for (const x of (Array.isArray(d.decisions) ? d.decisions : [])) {
          const r = await fetch('/.netlify/functions/site-listings', { method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.listingId, decision: x.decision }) });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(`Listing ${x.listingId}: ${j.error || 'couldn\'t be saved.'}`);
          done++;
        }
        respond({ ok: true, done });
        siteChanged();
      } catch (err) { respond({ ok: false, error: `${done ? `${done} saved, then: ` : ''}${err.message}` }); }
    }

    // "Read my site" on a site_import_request card — sites.ts `import`, the Website tab's same button.
    function onSiteImport(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      sitePost({ action: 'import', assistantId, url: d.url || '', pictures: d.pictures, ownSite: d.ownSite === true })
        .then(() => { respond({ ok: true }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // A site_import_decision card — sites.ts import_accept / import_discard, the Website tab's two buttons.
    function onSiteImportDecision(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      sitePost({ action: d.decision === 'use' ? 'import_accept' : 'import_discard', assistantId })
        .then(() => { respond({ ok: true }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // A site_import_products card — sites.ts import_products, the Website tab's same button (all products).
    function onSiteImportProducts(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      sitePost({ action: 'import_products', assistantId })
        .then((r) => { respond({ ok: true, message: ((r && r.warnings) || []).join(' ') }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // A shop_settings card — shop.ts shop_settings (the Website Assistant's and the Shopkeeper's chat
    // alike), the same save as the Shop tab form and the Website Orders tab form.
    function onShopSettings(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/shop', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ action: 'shop_settings', assistantId, settings: d.settings || {} }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        return data;
      })
        .then((r) => { respond({ ok: true, message: ((r && r.warnings) || []).join(' ') }); siteChanged(); document.dispatchEvent(new CustomEvent('shop:changed', { detail: { assistantId } })); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // A product_stock card — shop.ts product_stock, the Shop tab Stock card's same save (shop-stock.ts).
    function onProductStock(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/shop', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ action: 'product_stock', assistantId, ...(d.change || {}) }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        return data;
      })
        .then((r) => { respond({ ok: true, message: ((r && r.warnings) || []).join(' ') }); document.dispatchEvent(new CustomEvent('shop:changed', { detail: { assistantId } })); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // A product_options card — shop.ts product_options, the Shop tab Options editor's same save (shop-options.ts).
    function onProductOptions(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/shop', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ action: 'product_options', assistantId, ...(d.change || {}) }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        return data;
      })
        .then((r) => { respond({ ok: true, message: ((r && r.warnings) || []).join(' ') }); document.dispatchEvent(new CustomEvent('shop:changed', { detail: { assistantId } })); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // A product_photo card (Phase 2): the draft is shop.ts product_photo_draft (the Shop tab's same call, 1 task);
    // the add is Business Information's own save, org-products.ts POST (the Products tab's "Add").
    function onProductPhotoDraft(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/shop', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ action: 'product_photo_draft', assistantId, assetId: d.assetId }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        return data;
      })
        .then((r) => respond({ ok: true, draft: r.draft || {}, charged: r.charged || 0 }))
        .catch((err) => respond({ ok: false, error: err.message }));
    }
    function onProductPhotoAdd(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/org-products', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify(d.product || {}),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        return data;
      })
        .then(() => { respond({ ok: true }); document.dispatchEvent(new CustomEvent('shop:changed', { detail: { assistantId } })); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // A delivery_rates card — shop.ts delivery_rates, the Shop tab Delivery card's same save (shop-delivery.ts).
    function onDeliveryRates(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/shop', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ action: 'delivery_rates', assistantId, ...(d.change || {}) }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        return data;
      })
        .then((r) => { respond({ ok: true, message: ((r && r.warnings) || []).join(' ') }); document.dispatchEvent(new CustomEvent('shop:changed', { detail: { assistantId } })); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // An order_update card — shop.ts order_update, the Shop tab's Mark as posted / dealt with same save (shop-orders.ts).
    function onOrderUpdate(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/shop', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ action: 'order_update', assistantId, ...(d.change || {}) }),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
        return data;
      })
        .then((r) => { respond({ ok: true, message: ((r && r.warnings) || []).join(' ') }); document.dispatchEvent(new CustomEvent('shop:changed', { detail: { assistantId } })); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    function onSiteDraft(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      sitePost({ action: 'draft', assistantId, request: d.request || '', media: d.media })
        .then(() => { respond({ ok: true }); siteChanged(); })
        .catch((err) => respond({ ok: false, error: err.message }));
    }
    // What the draft card may offer, and the live cost of AI media (sites.ts draft_options).
    function onSiteDraftOptions(e) {
      const respond = (e.detail && e.detail.respond) || (() => {});
      sitePost({ action: 'draft_options', assistantId }).then(respond).catch(() => respond(null));
    }

    // "Save guidelines" on a brand_guideline_proposal card — brand-kit.ts `save_guidelines`, the same
    // save as Business Information ▸ Brand Assets ▸ Picture guidelines.
    // "Save my brand style" on a brand_style_proposal card: brand-kit.ts PATCH, the pop-up's own save.
    async function onBrandSaveStyle(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      try {
        const res = await fetch('/.netlify/functions/brand-kit', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify(d.fields || {}),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status}).`);
        respond({ ok: true });
        document.dispatchEvent(new CustomEvent('brief:changed', { detail: { assistantId } }));
      } catch (err) { respond({ ok: false, error: err.message }); }
    }

    // "Change it" on a design_edit card: brand-briefs.ts `apply_design_edit`. The studio shows it at once.
    async function onDesignApply(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      try {
        const res = await fetch('/.netlify/functions/brand-briefs', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ action: 'apply_design_edit', card: d.card }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `That couldn’t be changed (HTTP ${res.status}).`);
        respond({ ok: true });
        document.dispatchEvent(new CustomEvent('design:changed', { detail: { assistantId, optionId: data.optionId, design: data.design, photoUrl: data.photoUrl } }));
      } catch (err) { respond({ ok: false, error: err.message }); }
    }

    function onBrandSaveGuidelines(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/brand-kit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'save_guidelines', guidelines: d.guidelines || {} }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status}).`);
          respond({ ok: true });
        })
        .catch((err) => respond({ ok: false, error: err.message }));
    }

    // "Confirm" on a visual_option_review card: one `decide` per option, in order, each reported —
    // a stale option id fails on its own without hiding the ones that worked.
    async function onBriefReview(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const results = [];
      for (const x of Array.isArray(d.decisions) ? d.decisions : []) {
        try {
          const res = await fetch('/.netlify/functions/brand-briefs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ action: 'decide', optionId: x.optionId, decision: x.decision, reason: x.reason, note: x.note }),
          });
          const data = await res.json().catch(() => ({}));
          results.push(res.ok ? { optionId: x.optionId, ok: true, postNote: data.postNote || null } : { optionId: x.optionId, ok: false, error: data.error || `HTTP ${res.status}` });
        } catch (err) {
          results.push({ optionId: x.optionId, ok: false, error: err.message });
        }
      }
      respond({ results });
      document.dispatchEvent(new CustomEvent('brief:changed', { detail: { assistantId } }));
    }

    // "Save the change" on a visual_brief_edit card: brand-briefs.ts `edit`, the Briefs tab's own action.
    async function onBriefEdit(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      try {
        const res = await fetch('/.netlify/functions/brand-briefs', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ action: 'edit', briefId: d.briefId, ...d.fields }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `That couldn’t be saved (HTTP ${res.status}).`);
        respond({ ok: true });
        document.dispatchEvent(new CustomEvent('brief:changed', { detail: { assistantId } }));
      } catch (err) { respond({ ok: false, error: err.message }); }
    }

    // "Save these changes" on a campaign_edit_proposal card. Sends ONLY the descriptive fields,
    // and marks the call viaChat so the server refuses any budget field outright — a chat turn
    // may never raise a ceiling, whatever a card happens to carry.
    function onCampaignEdit(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      const c = d.changes || {};
      postCampaignChange({
        action: 'edit',
        campaignId: d.campaignId,
        viaChat: true,
        objective: c.objective,
        outcomeMetric: c.outcomeMetric,
        targetValue: c.targetValue,
        endsAt: c.endsAt,
        audience: c.audience,
        funnelStage: c.funnelStage,
        tone: c.tone,
        attachAssetIds: c.attachAssetIds,
        detachAssetIds: c.detachAssetIds,
        parentCampaignId: c.parentCampaignId,
        alwaysOn: c.alwaysOn,
        usualPosting: c.usualPosting,
        // Only ever true from the chat; the server refuses false on this path anyway.
        excludeExistingCustomers: c.excludeExistingCustomers === true ? true : undefined,
      }, respond, d.campaignId);
    }

    // "Save this draft" on a BlogPostDraftCard (disruptive-ui-registry.js). Unlike the two
    // proposal cards above, the thing being saved is the ONLY copy of a finished article — the
    // orchestrator deliberately writes no row for the blog route, so if this call fails the piece
    // exists nowhere but in the transcript. Hence the card's re-enable-on-failure contract, and
    // hence no optimistic UI here.
    //
    // Straight to blog-posts.ts, the same endpoint Blog Studio's "New draft" button uses: it owns
    // the tenant guard, the assistant's org check, the AI-provenance stamp that the transparency
    // notice is read from, and the re-press dedupe. A second path to blog_posts is how two of them
    // start disagreeing about which of those a draft gets.
    function onBlogDraftCreate(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      if (!assistantId) {
        respond({ ok: false, error: 'This chat is not attached to an assistant, so the draft cannot be saved.' });
        return;
      }
      fetch('/.netlify/functions/blog-posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          assistantId,
          title: d.title,
          bodyMarkdown: d.bodyMarkdown,
          tags: d.tags || [],
        }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status}).`);
          respond({ ok: true, deduped: data.deduped === true });
          // Same reason as discovery:created and campaign:created above — the Blogs tab is sitting
          // behind this chat modal, already rendered, with no other way to learn about a write made
          // from in here. Without this the user closes the chat onto "No blog drafts awaiting
          // review" immediately after being told it saved.
          document.dispatchEvent(new CustomEvent('blog:created', {
            detail: {
              assistantId,
              postId: (data.post && data.post.id) || null,
              deduped: data.deduped === true,
            },
          }));
        })
        .catch((err) => {
          console.error('[ChatSession] blog draft save failed:', err);
          respond({ ok: false, error: err.message });
        });
    }

    function onNewsletterDraftCreate(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      if (!assistantId) {
        respond({ ok: false, error: 'This chat is not attached to an assistant, so the draft cannot be saved.' });
        return;
      }
      fetch('/.netlify/functions/newsletter-issues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          action: 'create',
          assistantId,
          subject: d.subject,
          preheader: d.preheader,
          bodyMarkdown: d.bodyMarkdown,
        }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status}).`);
          const issueId = (data.issue && data.issue.id) || null;

          // ⚠️ TWO CALLS, DELIBERATELY, and the second one is allowed to fail on its own. Approving
          // is owner/admin only and creating is not, so a member pressing "Save and schedule" must
          // end up with a SAVED DRAFT and an explanation — not a lost issue and a 403. There is no
          // combined endpoint for the same reason: approval is a separate decision with a separate
          // permission, and collapsing them would be collapsing that.
          if (d.scheduleFor && issueId) {
            try {
              const ap = await fetch('/.netlify/functions/newsletter-issues', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ action: 'approve', id: issueId, scheduledFor: d.scheduleFor }),
              });
              const apData = await ap.json().catch(() => ({}));
              if (!ap.ok) throw new Error(apData.error || `Could not schedule it (HTTP ${ap.status}).`);
              respond({ ok: true, deduped: data.deduped === true, scheduled: true });
            } catch (err) {
              respond({ ok: true, deduped: data.deduped === true, scheduleError: err.message });
            }
          } else {
            respond({ ok: true, deduped: data.deduped === true });
          }

          // Same reason as blog:created — the Issues tab is sitting behind this chat modal,
          // already rendered, with no other way to learn about a write made from in here.
          document.dispatchEvent(new CustomEvent('newsletter:created', {
            detail: {
              assistantId,
              issueId,
              deduped: data.deduped === true,
            },
          }));
        })
        .catch((err) => {
          console.error('[ChatSession] newsletter draft save failed:', err);
          respond({ ok: false, error: err.message });
        });
    }

    // A whole campaign from the campaign card. Two destinations, chosen by the trigger exactly as
    // the card told the user before they pressed Save (disruptive-ui-registry.js): 'subscribed' and
    // 'form' become a new email flow, anything else becomes one draft issue per email.
    // A 409's code is passed back intact, not flattened into an error string.
    function onNewsletterCampaignCreate(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      if (!assistantId) {
        respond({ ok: false, error: 'This chat is not attached to an assistant, so the campaign cannot be saved.' });
        return;
      }
      const emails = Array.isArray(d.newsletters) ? d.newsletters : [];
      // Everyone-who-subscribes ('subscribed'), form-started ('form') and shop first-order ('first_order')
      // email flows are automatic series; anything else becomes draft emails.
      const trigger = d.trigger && (d.trigger.event === 'subscribed' || d.trigger.event === 'form' || d.trigger.event === 'segment' || d.trigger.event === 'first_order') ? d.trigger.event : null;
      const toSequence = !!trigger;
      const request = toSequence
        ? { url: '/.netlify/functions/newsletter-sequences', body: {
            action: 'importCampaign', assistantId, name: d.name, trigger,
            ...(trigger === 'segment' ? { segmentId: d.trigger.segmentId } : {}),
            steps: emails.map((m) => ({
              subject: m.subject, preheader: m.preheader, bodyMarkdown: m.bodyMarkdown,
              // Days since the PREVIOUS email — what delay_days stores. The normaliser recomputed it.
              delayDays: m.delayDaysAfterPrevious,
            })),
          } }
        : { url: '/.netlify/functions/newsletter-issues', body: {
            action: 'createCampaign', assistantId,
            emails: emails.map((m) => ({ subject: m.subject, preheader: m.preheader, bodyMarkdown: m.bodyMarkdown })),
          } };

      fetch(request.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(request.body),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (res.status === 409 && data.code) {
            respond({ ok: false, code: data.code, stepCount: data.stepCount, error: data.error });
            return;
          }
          if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status}).`);
          respond({
            ok: true, deduped: data.deduped === true, stepCount: data.stepCount,
            created: data.created, replaced: data.replaced === true,
          });
          // Same reason as newsletter:created below — the Issues tab behind this modal is already
          // rendered and has no other way to learn about a write made from in here.
          if (!toSequence) {
            document.dispatchEvent(new CustomEvent('newsletter:created', {
              detail: { assistantId, issueId: (data.issueIds || [])[0] || null, deduped: data.deduped === true },
            }));
          }
        })
        .catch((err) => {
          console.error('[ChatSession] newsletter campaign save failed:', err);
          respond({ ok: false, error: err.message });
        });
    }

    // A sign-up form from the form card. Saved SWITCHED OFF through the same endpoint the form
    // builder uses (normalised and checked again there); the card then offers the builder.
    function onAudienceFormCreate(e) {
      const d = e.detail || {};
      const respond = typeof d.respond === 'function' ? d.respond : () => {};
      fetch('/.netlify/functions/audience-forms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'create', definition: d.definition, assistantId, status: 'disabled' }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || (res.status === 403 ? 'Only an owner or admin can create sign-up forms.' : `Save failed (HTTP ${res.status}).`));
          respond({ ok: true, form: data.form, warnings: data.warnings || [] });
        })
        .catch((err) => {
          console.error('[ChatSession] sign-up form save failed:', err);
          respond({ ok: false, error: err.message });
        });
    }

    // The composer does not exist in read-only mode, so its listeners are conditional. The
    // container-level ones stay: a hydrated transcript can still contain Disruptive UI cards.
    if (!readOnly) {
      formEl.addEventListener('submit', onSubmit);
      inputEl.addEventListener('keydown', onKeydown);
      inputEl.addEventListener('input', onInput);
      if (canAttach) {
        attachInput.addEventListener('change', onAttachChange);
        attachLabel?.addEventListener('click', onAttachClick);
        chipsEl.addEventListener('click', onChipsClick);
        container.addEventListener('dragover', onDragOver);
        container.addEventListener('drop', onDrop);
        inputEl.addEventListener('paste', onPaste);
      }
    }
    container.addEventListener('handoff:response', onHandoffResponse);
    container.addEventListener('discovery:create', onDiscoveryCreate);
    container.addEventListener('campaign:create', onCampaignCreate);
    container.addEventListener('chat:send', onCardSend);
    container.addEventListener('site:listingsAdd', onListingsAdd);
    container.addEventListener('site:picturePlace', onSitePicturePlace);
    container.addEventListener('blog:blockEdit', onBlogBlockEdit);
    container.addEventListener('site:listingDecisions', onListingDecisions);
    container.addEventListener('site:staySetup', onStaySetup);
    container.addEventListener('site:stayBlock', onStayBlock);
    container.addEventListener('site:stayDamage', onStayDamage);
    if (refEl) refEl.addEventListener('click', onRefClick);
    container.addEventListener('campaign:proposePlan', onCampaignProposePlan);
    container.addEventListener('campaign:edit', onCampaignEdit);
    container.addEventListener('campaign:taskUpdate', onCampaignTaskUpdate);
    container.addEventListener('campaign:restoreDecision', onCampaignRestoreDecision);
    container.addEventListener('campaign:saveLearning', onCampaignSaveLearning);
    container.addEventListener('brief:create', onBriefCreate);
    container.addEventListener('video:create', onVideoCreate);
    container.addEventListener('video:replan', onVideoReplan);
    container.addEventListener('video:action', onVideoAction);
    container.addEventListener('video:sceneEdit', onVideoSceneEdit);
    container.addEventListener('post:action', onPostAction);
    container.addEventListener('blog:action', onBlogAction);
    container.addEventListener('blog:keywords', onBlogKeywords);
    container.addEventListener('blog:defaultPicture', onBlogDefaultPicture);
    container.addEventListener('email:action', onEmailAction);
    container.addEventListener('audience:action', onAudienceAction);
    container.addEventListener('lead:action', onLeadAction);
    container.addEventListener('discussion:action', onDiscussionAction);
    container.addEventListener('comment:action', onCommentAction);
    container.addEventListener('message:action', onMessageAction);
    container.addEventListener('watch:action', onWatchAction);
    container.addEventListener('settings:change', onSettingsChange);
    container.addEventListener('rule:change', onRuleChange);
    container.addEventListener('goal:change', onGoalChange);
    container.addEventListener('schedule:change', onScheduleChange);
    container.addEventListener('platforms:change', onPlatformsChange);
    container.addEventListener('library:add', onLibraryAdd);
    container.addEventListener('brief:review', onBriefReview);
    container.addEventListener('brief:edit', onBriefEdit);
    container.addEventListener('brand:saveGuidelines', onBrandSaveGuidelines);
    container.addEventListener('brand:saveStyle', onBrandSaveStyle);
    container.addEventListener('design:apply', onDesignApply);
    container.addEventListener('siteaudit:check', onSiteAuditCheck);
    container.addEventListener('siteaudit:save', onSiteAuditSave);
    container.addEventListener('siteaudit:fix', onSiteAuditFix);
    container.addEventListener('siteaudit:checkwork', onSiteAuditCheckWork);
    container.addEventListener('siteaudit:itemcheck', onSiteAuditItemCheck);
    container.addEventListener('siteaudit:askwebsite', onSiteAuditAskWebsite);
    container.addEventListener('siteaudit:handoff', onSiteAuditHandoff);
    container.addEventListener('site:apply', onSiteApply);
    container.addEventListener('site:draft', onSiteDraft);
    container.addEventListener('site:draftOptions', onSiteDraftOptions);
    container.addEventListener('site:import', onSiteImport);
    container.addEventListener('site:importDecision', onSiteImportDecision);
    container.addEventListener('site:importProducts', onSiteImportProducts);
    container.addEventListener('site:shopSettings', onShopSettings);
    container.addEventListener('shop:productStock', onProductStock);
    container.addEventListener('shop:productOptions', onProductOptions);
    container.addEventListener('shop:productPhotoDraft', onProductPhotoDraft);
    container.addEventListener('shop:productPhotoAdd', onProductPhotoAdd);
    container.addEventListener('shop:deliveryRates', onDeliveryRates);
    container.addEventListener('shop:orderUpdate', onOrderUpdate);
    container.addEventListener('site:words', onSiteWords);
    container.addEventListener('site:bookingSetup', onBookingSetup);
    container.addEventListener('site:reviewsAdd', onReviewsAdd);
    container.addEventListener('site:classSessions', onClassSessions);
    container.addEventListener('site:offerProfile', onOfferProfile);
    container.addEventListener('intro:offer', onIntroOffer);
    container.addEventListener('mentor:businessProfile', onMentorBusinessProfile);
    container.addEventListener('mentor:products', onMentorProducts);
    container.addEventListener('mentor:productsRemove', onMentorProductsRemove);
    container.addEventListener('mentor:productsUpdate', onMentorProductsUpdate);
    container.addEventListener('mentor:clientWork', onMentorClientWork);
    container.addEventListener('mentor:cardOutcome', onMentorCardOutcome);
    container.addEventListener('mentor:quietMode', onMentorQuietMode);
    container.addEventListener('mentor:support', onMentorSupport);
    container.addEventListener('mentor:decide', onMentorDecide);
    container.addEventListener('mentor:businessStage', onMentorBusinessStage);
    container.addEventListener('mentor:strategySave', onMentorStrategySave);
    container.addEventListener('mentor:strategyApprove', onMentorStrategyApprove);
    container.addEventListener('mentor:strategyDraft', onMentorStrategyDraft);
    container.addEventListener('mentor:research', onMentorResearch);
    container.addEventListener('mentor:commitmentsAdd', onMentorCommitmentsAdd);
    container.addEventListener('mentor:commitmentClose', onMentorCommitmentClose);
    container.addEventListener('mentor:draftRequest', onMentorDraftRequest);
    container.addEventListener('setupField:apply', onSetupFieldApply);
    container.addEventListener('lead:outreachOffer', onOutreachOffer);
    container.addEventListener('lead:followUpPlan', onFollowUpPlan);
    container.addEventListener('lead:followUpPreview', onFollowUpPreview);
    container.addEventListener('cta:change', onCallToAction);
    container.addEventListener('site:reviewDecisions', onReviewDecisions);
    container.addEventListener('blog:createDraft', onBlogDraftCreate);
    container.addEventListener('blog:batch', onBlogBatch);
    container.addEventListener('newsletter:createDraft', onNewsletterDraftCreate);
    container.addEventListener('newsletter:createCampaign', onNewsletterCampaignCreate);
    container.addEventListener('audience:createForm', onAudienceFormCreate);

    // Starter pills send their prompt verbatim; the first appendMessage removes the
    // zero-state (and the pills with it), so no explicit teardown is needed.
    container.querySelectorAll('[data-starter-prompt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prompt = starterPrompts?.[Number(btn.dataset.starterPrompt)];
        if (prompt) sendMessage(prompt);
      });
    });

    // ── Hydrate history ──
    (props.initialMessages || []).forEach(appendMessage);
    scrollToBottom();

    return {
      sendMessage,
      appendMessage,
      setReference,
      focus() { if (inputEl) inputEl.focus(); },
      getSessionId: () => chatSessionId,
      /** The assistant was renamed: an empty chat's greeting says the new name; later turns already read it. */
      setAssistantName(name) {
        props.assistantName = name;
        container.querySelectorAll('[data-chat-name]').forEach((el) => { el.textContent = name || 'your assistant'; });
      },
      destroy() {
        scrollEl.removeEventListener('scroll', onScroll);
        scrollEl.removeEventListener('load', keepPinned, true);
        if (pinObserver) pinObserver.disconnect();
        if (!readOnly) {
          formEl.removeEventListener('submit', onSubmit);
          inputEl.removeEventListener('keydown', onKeydown);
          inputEl.removeEventListener('input', onInput);
          if (canAttach) {
            attachInput.removeEventListener('change', onAttachChange);
            attachLabel?.removeEventListener('click', onAttachClick);
            chipsEl.removeEventListener('click', onChipsClick);
            container.removeEventListener('dragover', onDragOver);
            container.removeEventListener('drop', onDrop);
            inputEl.removeEventListener('paste', onPaste);
          }
        }
        container.removeEventListener('handoff:response', onHandoffResponse);
        container.removeEventListener('discovery:create', onDiscoveryCreate);
        container.removeEventListener('campaign:create', onCampaignCreate);
        container.removeEventListener('chat:send', onCardSend);
        container.removeEventListener('site:listingsAdd', onListingsAdd);
        container.removeEventListener('site:picturePlace', onSitePicturePlace);
        container.removeEventListener('blog:blockEdit', onBlogBlockEdit);
        container.removeEventListener('site:listingDecisions', onListingDecisions);
        container.removeEventListener('site:staySetup', onStaySetup);
        container.removeEventListener('site:stayBlock', onStayBlock);
        container.removeEventListener('site:stayDamage', onStayDamage);
        if (refEl) refEl.removeEventListener('click', onRefClick);
        container.removeEventListener('campaign:proposePlan', onCampaignProposePlan);
        container.removeEventListener('campaign:edit', onCampaignEdit);
        container.removeEventListener('campaign:taskUpdate', onCampaignTaskUpdate);
        container.removeEventListener('campaign:restoreDecision', onCampaignRestoreDecision);
        container.removeEventListener('campaign:saveLearning', onCampaignSaveLearning);
        container.removeEventListener('brief:create', onBriefCreate);
        container.removeEventListener('video:create', onVideoCreate);
        container.removeEventListener('video:replan', onVideoReplan);
        container.removeEventListener('video:action', onVideoAction);
        container.removeEventListener('video:sceneEdit', onVideoSceneEdit);
        container.removeEventListener('post:action', onPostAction);
        container.removeEventListener('blog:action', onBlogAction);
        container.removeEventListener('blog:keywords', onBlogKeywords);
        container.removeEventListener('blog:defaultPicture', onBlogDefaultPicture);
        container.removeEventListener('email:action', onEmailAction);
        container.removeEventListener('audience:action', onAudienceAction);
        container.removeEventListener('lead:action', onLeadAction);
        container.removeEventListener('discussion:action', onDiscussionAction);
        container.removeEventListener('comment:action', onCommentAction);
        container.removeEventListener('message:action', onMessageAction);
        container.removeEventListener('watch:action', onWatchAction);
        container.removeEventListener('settings:change', onSettingsChange);
        container.removeEventListener('rule:change', onRuleChange);
        container.removeEventListener('goal:change', onGoalChange);
        container.removeEventListener('schedule:change', onScheduleChange);
        container.removeEventListener('platforms:change', onPlatformsChange);
        container.removeEventListener('library:add', onLibraryAdd);
        container.removeEventListener('brief:review', onBriefReview);
        container.removeEventListener('brief:edit', onBriefEdit);
        container.removeEventListener('brand:saveGuidelines', onBrandSaveGuidelines);
        container.removeEventListener('brand:saveStyle', onBrandSaveStyle);
        container.removeEventListener('design:apply', onDesignApply);
        container.removeEventListener('siteaudit:check', onSiteAuditCheck);
        container.removeEventListener('siteaudit:save', onSiteAuditSave);
        container.removeEventListener('siteaudit:fix', onSiteAuditFix);
        container.removeEventListener('siteaudit:checkwork', onSiteAuditCheckWork);
        container.removeEventListener('siteaudit:itemcheck', onSiteAuditItemCheck);
        container.removeEventListener('siteaudit:askwebsite', onSiteAuditAskWebsite);
        container.removeEventListener('siteaudit:handoff', onSiteAuditHandoff);
        container.removeEventListener('site:apply', onSiteApply);
        container.removeEventListener('site:draft', onSiteDraft);
        container.removeEventListener('site:draftOptions', onSiteDraftOptions);
        container.removeEventListener('site:import', onSiteImport);
        container.removeEventListener('site:importDecision', onSiteImportDecision);
        container.removeEventListener('site:importProducts', onSiteImportProducts);
        container.removeEventListener('site:shopSettings', onShopSettings);
        container.removeEventListener('shop:productStock', onProductStock);
        container.removeEventListener('shop:productOptions', onProductOptions);
        container.removeEventListener('shop:productPhotoDraft', onProductPhotoDraft);
        container.removeEventListener('shop:productPhotoAdd', onProductPhotoAdd);
        container.removeEventListener('shop:deliveryRates', onDeliveryRates);
        container.removeEventListener('shop:orderUpdate', onOrderUpdate);
        container.removeEventListener('site:words', onSiteWords);
        container.removeEventListener('site:bookingSetup', onBookingSetup);
        container.removeEventListener('site:reviewsAdd', onReviewsAdd);
        container.removeEventListener('site:classSessions', onClassSessions);
        container.removeEventListener('site:reviewDecisions', onReviewDecisions);
        container.removeEventListener('site:offerProfile', onOfferProfile);
        container.removeEventListener('intro:offer', onIntroOffer);
        container.removeEventListener('mentor:businessProfile', onMentorBusinessProfile);
        container.removeEventListener('mentor:products', onMentorProducts);
        container.removeEventListener('mentor:productsRemove', onMentorProductsRemove);
        container.removeEventListener('mentor:productsUpdate', onMentorProductsUpdate);
        container.removeEventListener('mentor:clientWork', onMentorClientWork);
        container.removeEventListener('mentor:cardOutcome', onMentorCardOutcome);
        container.removeEventListener('mentor:quietMode', onMentorQuietMode);
        container.removeEventListener('mentor:support', onMentorSupport);
        container.removeEventListener('mentor:decide', onMentorDecide);
        container.removeEventListener('mentor:businessStage', onMentorBusinessStage);
        container.removeEventListener('mentor:strategySave', onMentorStrategySave);
        container.removeEventListener('mentor:strategyApprove', onMentorStrategyApprove);
        container.removeEventListener('mentor:strategyDraft', onMentorStrategyDraft);
        container.removeEventListener('mentor:research', onMentorResearch);
        container.removeEventListener('mentor:commitmentsAdd', onMentorCommitmentsAdd);
        container.removeEventListener('mentor:commitmentClose', onMentorCommitmentClose);
        container.removeEventListener('mentor:draftRequest', onMentorDraftRequest);
        container.removeEventListener('setupField:apply', onSetupFieldApply);
        container.removeEventListener('lead:outreachOffer', onOutreachOffer);
        container.removeEventListener('lead:followUpPlan', onFollowUpPlan);
        container.removeEventListener('lead:followUpPreview', onFollowUpPreview);
        container.removeEventListener('cta:change', onCallToAction);
        container.removeEventListener('blog:createDraft', onBlogDraftCreate);
        container.removeEventListener('blog:batch', onBlogBatch);
        container.removeEventListener('newsletter:createDraft', onNewsletterDraftCreate);
        container.removeEventListener('newsletter:createCampaign', onNewsletterCampaignCreate);
        container.removeEventListener('audience:createForm', onAudienceFormCreate);
        container.innerHTML = '';
      },
    };
  }

  window.ChatSession = { mount };
})();
