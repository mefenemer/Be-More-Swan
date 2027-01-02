// inbox.js — the side-menu Inbox (inbox.html). The email itself is src/components/assistant-mailbox.js.
//   window.initInbox()              workspace.html's router, when the page opens
//   window._inboxInitial            { mailboxId, messageId, clientId }: what to show first (the Clients page, a notification)
//   window.bmsInboxNav()            shows the menu item where the server says email is on, with how many need them
//   window.bmsInboxBadge(n)         that number, kept right by the component as emails are dealt with
(function () {
  const API = '/.netlify/functions/mailboxes';
  let timer = null;
  const onPage = () => !!document.getElementById('inbox-list');

  window.initInbox = async function initInbox() {
    const box = window.AssistantMailbox;
    const open = window._inboxInitial || null; window._inboxInitial = null;
    clearInterval(timer);
    await box.init({ page: 'inbox', open });
    // Like a mail app: new email appears by itself, but never while something is open or being written.
    const quietly = () => { if (onPage() && !document.hidden && box.idle()) box.refresh(); };
    timer = setInterval(() => { if (onPage()) quietly(); else clearInterval(timer); }, 90000);
    if (await box.readNow()) setTimeout(quietly, 12000);
  };

  window.bmsInboxBadge = function bmsInboxBadge(n) {
    const el = document.getElementById('nav-mail-badge');
    if (!el || typeof n !== 'number') return;
    el.textContent = n > 99 ? '99+' : String(n);
    el.style.display = n ? '' : 'none';
    el.setAttribute('aria-label', `${n} need${n === 1 ? 's' : ''} you`);
  };

  window.bmsInboxNav = async function bmsInboxNav() {
    try {
      const r = await fetch(`${API}?nav=1`, { credentials: 'same-origin' });
      const d = await r.json();
      const el = document.getElementById('nav-mail');
      if (!r.ok || !d.available || !el) return;
      el.style.display = '';
      window.bmsInboxBadge(d.needsYou);
    } catch { /* the item simply stays hidden */ }
  };
})();
