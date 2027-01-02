// src/components/quotes-settings.js — Business Information ▸ Quotes: whether this business sends quotes, and how.
// Reads and saves through netlify/functions/client-work.ts (?quotes=1, quote_settings; rules in src/config/client-quote.ts).
// The tab shows only where the Clients page is on, because that is where quotes are made and sent.
(function () {
  const API = '/.netlify/functions/client-work';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const INPUT = 'mt-1 w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-700 outline-none text-sm bg-white font-normal';
  const root = document.getElementById('quotes-settings-root');

  function draw({ settings: s, canSetUp, ready }) {
    const off = canSetUp ? '' : 'disabled';
    const field = (label, help, name, attrs) => `<label class="block text-sm font-bold text-gray-700">${label}<input name="${name}" value="${esc(s[name])}" class="${INPUT}" ${attrs} ${off}>${help ? `<span class="block mt-1 text-xs text-gray-600 font-normal">${help}</span>` : ''}</label>`;
    root.innerHTML = `<form class="bg-white rounded-2xl border border-gray-200 p-6">
      <h2 class="text-lg font-bold text-gray-900">Quotes</h2>
      <p class="mt-1 text-sm text-gray-600">Send quotes to clients, and to people who aren’t clients yet. They open a private page to accept, ask for a change or say no. Someone new becomes a client when they accept.</p>
      <fieldset class="mt-5"><legend class="text-sm font-bold text-gray-700">Do you send quotes?</legend><div class="mt-2 flex gap-6">${[['yes', 'Yes', s.enabled], ['no', 'No', !s.enabled]].map(([v, l, on]) => `<label class="flex items-center gap-2 text-sm text-gray-900" style="min-height:44px"><input type="radio" name="on" value="${v}" ${on ? 'checked' : ''} ${off}>${l}</label>`).join('')}</div></fieldset>
      <div data-q-more class="mt-4 space-y-4">
        <div class="grid gap-4 sm:grid-cols-2">
          ${field('How many days a quote lasts', 'You can set a different date on any quote.', 'validDays', 'type="number" min="1" max="365" required')}
          ${field('Days to wait before chasing', 'With no answer after this, it shows as one to follow up. Nothing is sent by itself.', 'chaseDays', 'type="number" min="1" max="90" required')}
          ${field('Quote numbers start with', '', 'numberPrefix', 'maxlength="20"')}
          ${field('Next quote number', 'If you already send quotes, carry on from your last one.', 'nextNumber', 'type="number" min="1" required')}
        </div>
        <label class="block text-sm font-bold text-gray-700">Your terms (optional)<textarea name="terms" rows="5" maxlength="3000" class="${INPUT}" placeholder="What’s included, when you ask to be paid, how changes are charged" ${off}>${esc(s.terms)}</textarea><span class="block mt-1 text-xs text-gray-600 font-normal">Printed on every quote. They agree to these when they accept.</span></label>
        <p class="text-sm text-gray-600">${ready ? 'Your business name, address and VAT number come from your invoice details.' : 'Your business name and address come from your invoice details, which still need filling in before you can send a quote.'} <button type="button" data-q-details class="font-bold underline cursor-pointer">${ready ? 'Check invoice details' : 'Fill in invoice details'}</button></p>
      </div>
      <p class="mt-4 text-sm text-red-700" role="alert" data-q-error></p>
      ${canSetUp ? '<div class="mt-2 flex justify-end"><button type="submit" class="btn-primary px-4 py-2.5 text-sm font-bold rounded-lg cursor-pointer">Save</button></div>' : '<p class="mt-2 text-sm text-gray-600">Only an owner or admin can change this.</p>'}</form>`;
    const form = root.querySelector('form'); const error = root.querySelector('[data-q-error]');
    const sync = () => { const on = form.elements.on.value === 'yes'; const more = root.querySelector('[data-q-more]'); more.style.display = on ? '' : 'none'; more.querySelectorAll('input,textarea').forEach((i) => { i.disabled = !on || !canSetUp; }); };
    form.addEventListener('change', sync); sync();
    root.querySelector('[data-q-details]').addEventListener('click', () => { window._clientsInitial = { place: 'invoice_details' }; window.loadView?.('clients'); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const save = form.querySelector('[type=submit]'); const enabled = form.elements.on.value === 'yes';
      save.disabled = true; error.textContent = '';
      try {
        const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'quote_settings', ...Object.fromEntries(new FormData(form)), enabled }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'That couldn’t be saved. Please try again.');
        window._quotesOn = enabled;
        window.showToast?.(enabled ? 'Saved. Add a quote on your Clients page.' : 'Quotes are off', { icon: '✓' });
      } catch (err) { error.textContent = err.message; }
      save.disabled = false;
    });
  }

  (async () => {
    if (!root) return;
    if (!window._clientsOn) await window.bmsClientsNav?.();
    if (!window._clientsOn || !root.isConnected) return;
    document.getElementById('bizinfo-tab-quotes')?.classList.remove('hidden');
    try {
      const r = await fetch(`${API}?quotes=1`, { credentials: 'same-origin' });
      if (!r.ok) throw new Error();
      draw(await r.json());
    } catch { root.innerHTML = '<p class="text-sm text-red-700">Your quote settings couldn’t be loaded. Please try again in a few minutes.</p>'; }
  })();
})();
