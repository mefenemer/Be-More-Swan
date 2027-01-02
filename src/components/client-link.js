// src/components/client-link.js
// An Audience contact who becomes a client (src/utils/client-contacts.ts, through netlify/functions/client-work.ts).
//   window.ClientLink.mount(slot, contactId, onChange)   the "Client" line on the Audience contact panel
//   window.ClientLink.fromPerson({ name, email }, onSaved)   "Make a client" on a website enquiry, a booking or an email
//   "Send a quote" beside each, where quotes are on (window._quotesOn): opens a new quote on the Clients page
//   window.ClientLink.askAgain(contactId)                the "Ask to re-subscribe" dialog, also used by clients.js
// Shown only where the Clients page is on (window._clientsOn, set by clients.js). All server values are escaped.
(function () {
  const API = '/.netlify/functions/client-work';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BTN = 'px-3 py-2 text-xs font-bold border rounded-lg cursor-pointer';
  const INPUT = 'w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-700 outline-none text-sm bg-white';

  async function call(query, body) {
    const r = await fetch(API + query, body ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
    return j;
  }

  function dialog(title, body) {
    const back = document.createElement('div');
    back.className = 'fixed inset-0 bg-gray-900/60 z-50 flex items-center justify-center p-4';
    back.innerHTML = `<div class="bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-y-auto p-5" style="max-height:90vh" role="dialog" aria-modal="true" aria-labelledby="cl-title">
      <h2 id="cl-title" class="text-lg font-bold text-gray-900 mb-3">${esc(title)}</h2>${body}</div>`;
    document.body.appendChild(back);
    const release = window.holdDialogFocus ? window.holdDialogFocus(back, back.querySelector('select, input, button')) : () => {};
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const close = () => { document.removeEventListener('keydown', onKey); back.remove(); release(); };
    document.addEventListener('keydown', onKey);
    back.querySelector('[data-cl-close]').addEventListener('click', close);
    return { back, close };
  }

  function openClient(id) { window._clientsInitial = { kind: 'client', id }; window.loadView?.('clients'); }

  function quoteFor(person) { window._clientsInitial = { place: 'new_quote', person }; window.loadView?.('clients'); }
  const personOf = (c) => ({ name: c.name, email: c.email, company: c.company });

  function makeClient(info, onSaved) {
    const { contact: c, clients, likelyId } = info;
    const field = (label, name, value, extra = '') => `<label class="block text-xs font-bold text-gray-700">${label}<input name="${name}" value="${esc(value)}" class="${INPUT} mt-1 font-normal" ${extra}></label>`;
    const { back, close } = dialog('Make a client', `<form class="space-y-3">
      ${clients.length ? `<label class="block text-xs font-bold text-gray-700">Client<select name="clientId" class="${INPUT} mt-1 font-normal"><option value="">A new client</option>${clients.map((x) => `<option value="${x.id}" ${x.id === likelyId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>` : ''}
      ${likelyId ? '<p class="text-xs text-gray-600" data-cl-likely>This looks like a client you already have. Choose “A new client” if it isn’t.</p>' : ''}
      <div class="space-y-3" data-cl-new>${field('Client name', 'name', c.company || c.name || c.email, 'maxlength="160"')}${field('Contact person', 'contactName', c.name, 'maxlength="160"')}${field('Email', 'email', c.email, 'type="email" maxlength="254"')}</div>
      <p class="text-xs text-gray-600">${c.id ? 'They stay in your Audience with the tag “Client”. Whether they get your emails doesn’t change.' : 'They aren’t in your Audience, and this doesn’t add them.'}</p>
      <p class="text-sm text-red-700" role="alert" data-cl-error></p>
      <div class="flex justify-end gap-2">${window._quotesOn ? `<button type="button" data-cl-quote class="btn-secondary ${BTN}" style="margin-right:auto">Send a quote first</button>` : ''}<button type="button" data-cl-close class="btn-secondary ${BTN}">Cancel</button><button type="submit" class="btn-primary ${BTN}">Save</button></div></form>`);
    const form = back.querySelector('form');
    back.querySelector('[data-cl-quote]')?.addEventListener('click', () => { close(); quoteFor({ ...personOf(c), clientId: Number(form.clientId?.value) || null }); });
    const sync = () => {
      const fresh = !form.clientId?.value;
      back.querySelector('[data-cl-new]').style.display = fresh ? '' : 'none';
      form.elements.name.required = fresh;
    };
    form.clientId?.addEventListener('change', sync); sync();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const save = form.querySelector('[type=submit]'); save.disabled = true;
      try {
        await call('', { action: 'make_client', ...(c.id ? { contactId: c.id } : { person: { name: c.name, email: c.email } }), ...Object.fromEntries(new FormData(form)) });
      } catch (err) { back.querySelector('[data-cl-error]').textContent = err.message; save.disabled = false; return; }
      close(); window.showToast?.('Saved to Clients.', { icon: '✓' }); onSaved();
      if (c.status === 'unsubscribed') askAgain(c.id);
    });
  }

  /** Someone who wrote in or booked, in the Audience or not. Already a client: it opens that client. */
  async function fromPerson(person, onSaved = () => {}) {
    let info;
    try { info = await call('', { action: 'find_person', name: person.name, email: person.email }); } catch (err) { window.alertModal?.(esc(err.message)); return; }
    if (info.client) { window.showToast?.(`Already a client: ${info.client.name}.`, { icon: '✓' }); openClient(info.client.id); return; }
    makeClient(info, onSaved);
  }

  /** The link is shown, never sent: someone who unsubscribed can't be emailed to ask them back (ICO). */
  async function askAgain(contactId) {
    let r;
    try { r = await call('', { action: 'resubscribe_link', contactId }); } catch (err) { window.alertModal?.(err.message); return; }
    const { back } = dialog(`Ask ${r.name} to re-subscribe?`, `<div class="space-y-3 text-sm text-gray-700">
      <p>${esc(r.name)} unsubscribed from your marketing emails, so they won’t get any unless they choose to come back.</p>
      <p>Ask when you’re next talking to them. If they say yes, give them this private link. They press one button and they’re subscribed again.</p>
      <input readonly aria-label="Re-subscribe link" value="${esc(r.url)}" class="${INPUT}">
      <p class="text-xs text-gray-600">The link works for ${Number(r.days)} days. Don’t email or text them just to ask: UK marketing rules don’t allow that after someone has opted out.</p>
      <div class="flex justify-end gap-2"><button type="button" data-cl-close class="btn-secondary ${BTN}">Close</button><button type="button" data-cl-copy class="btn-primary ${BTN}">Copy link</button></div></div>`);
    back.querySelector('[data-cl-copy]').addEventListener('click', async () => {
      const box = back.querySelector('input');
      try { await navigator.clipboard.writeText(r.url); window.showToast?.('Link copied.', { icon: '✓' }); } catch { box.focus(); box.select(); }
    });
  }

  async function mount(slot, contactId, onChange) {
    if (!slot || !window._clientsOn) return;
    let info;
    try { info = await call(`?contact=${encodeURIComponent(contactId)}`); } catch { return; } // the panel works without it
    if (!slot.isConnected) return;
    const { client, contact, canEdit } = info;
    if (!client && !canEdit) return;
    const quote = canEdit && window._quotesOn ? `<button type="button" data-cl="quote" class="btn-secondary ${BTN}">Send a quote</button>` : '';
    slot.innerHTML = client
      ? `<p class="text-xs font-bold text-gray-500 uppercase mb-2">Client</p><div class="flex flex-wrap items-center gap-2"><span class="text-sm font-bold text-gray-900 min-w-0 break-words">${esc(client.name)}</span>
        <button type="button" data-cl="open" class="btn-secondary ${BTN}">Open client</button>${quote}${canEdit ? `${contact.status === 'unsubscribed' ? `<button type="button" data-cl="ask" class="btn-secondary ${BTN}">Ask to re-subscribe</button>` : ''}<button type="button" data-cl="unlink" class="btn-secondary ${BTN}">Unlink</button>` : ''}</div>`
      : `<div class="flex flex-wrap gap-2"><button type="button" data-cl="make" class="btn-secondary ${BTN}">Make a client</button>${quote}</div>`;
    slot.onclick = async (e) => {
      const what = e.target.closest('[data-cl]')?.dataset.cl;
      if (what === 'open') openClient(client.id);
      else if (what === 'quote') quoteFor({ ...personOf(contact), clientId: client?.id });
      else if (what === 'ask') askAgain(contactId);
      else if (what === 'make') makeClient(info, onChange);
      else if (what === 'unlink' && await window.confirmModal('The client and the contact both stay. Only the link between them goes.', { title: `Unlink from ${esc(client.name)}?`, confirmLabel: 'Unlink' })) {
        try { await call('', { action: 'unlink_contact', contactId }); onChange(); } catch (err) { window.alertModal?.(err.message); }
      }
    };
  }

  window.ClientLink = { mount, fromPerson, askAgain };
})();
