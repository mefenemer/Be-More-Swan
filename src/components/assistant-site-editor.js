// What work costs comes from Admin → Money → Task costs (/task-costs.js); this keeps a page that didn't load it working.
window.taskCost = window.taskCost || ((kind, fallback) => fallback || '1 task');
/**
 * src/components/assistant-site-editor.js
 * The Website Assistant's Website tab — docs/website-assistant-plan.md §5.3, §5.5.
 *
 * Left: the live preview, rendered by the real renderer (site-preview.ts) in desktop or phone width,
 * with "Select" (click a part of it to talk about it in the chat). Right: the pane — "Chat" (this
 * assistant's chat, docked; its cards still need the user's click) or a sub-tab: Set up, Design,
 * Pages (each page's sections: edit, move, remove, add) and Publish. Narrow screens: the pane first. "Write my site" ("Write the words"
 * on a template, "Replace my draft" later) asks the assistant for a complete draft (1 task).
 *
 * Backed by netlify/functions/sites.ts — the SAME actions the chat cards call (chat-session.js →
 * site:apply / site:draft). Every change is a typed operation that the server passes through the one
 * gate (site-definition.ts normaliseSiteDefinition); this file never builds HTML for the site itself.
 *
 * The Publish card (step 3a): choose the address (<name>.bemoreswan.site), Publish, take the site
 * offline, and copy an earlier version back into the draft. The live site is a frozen copy — edits
 * here change only the draft until Publish. These are clicks on this card ONLY; the chat cards never
 * send them (sites.ts address / publish / unpublish / restore).
 *
 * ── What this tab may not do ─────────────────────────────────────────────────
 * Publish without a click, or with [placeholders] left (the server refuses those too).
 * Spend without a click: only "Write my site" and "Import my current site" use a task, and say so first.
 *
 * "Import my current site" (site-import.ts, sites.ts import / import_accept / import_discard — the same
 * actions as the chat's site_import_request and site_import_decision cards): reads their old site into
 * a DRAFT shown beside the current one; it replaces the draft only on "Use this as my draft".
 *
 * Handlers are bound to `document` once, at load, never from render. Server values are escaped.
 */
(function () {
  const API = '/.netlify/functions/sites';
  const POLL_MS = 5000;

  const TYPE_LABEL = { switch: 'Visitor switch', tap_cards: 'Yes or no cards', tap_results: 'Example results', comparison: 'Comparison table', choice_buttons: 'Choice buttons', hero: 'Hero', features: 'Features', steps: 'Steps', text: 'Text', faq: 'Questions', testimonials: 'Testimonials', cta: 'Call to action', contact: 'Contact form', signup: 'Sign-up form', products: 'Products for sale', booking: 'Bookings', hours: 'Opening hours & contact', menu: 'Menu / price list', gallery: 'Gallery', reviews: 'Reviews', social_feed: 'Latest social posts', blog_posts: 'Latest blog posts', listings: 'Listings', stays: 'Stays (holiday lets, rooms)' };
  /** The edit form for each section type — the props the gate accepts (site-definition.ts cleanSection). */
  const FORMS = {
    hero: [
      { k: 'layout', kind: 'select', label: 'Layout', options: [['centered', 'Centred'], ['split', 'Text beside picture'], ['banner', 'Coloured banner'], ['cover', 'Picture behind the words (full width)']] },
      { k: 'eyebrow', kind: 'text', label: 'Small label above the headline' },
      { k: 'headline', kind: 'text', label: 'Headline', required: true },
      { k: 'subheadline', kind: 'textarea', label: 'Line under the headline', plain: true },
      { k: 'primaryCta', kind: 'link', label: 'Main button' },
      { k: 'secondaryCta', kind: 'link', label: 'Second button' },
      { k: 'image', kind: 'image', label: 'Picture or video', video: true },
    ],
    features: [{ k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'items', kind: 'items', label: 'Features', fields: [['title', 'text', 'Title'], ['body', 'textarea', 'Text'], ['link', 'link', 'Link (optional) — e.g. Read more'], ['image', 'image', 'Picture (optional)']] }],
    steps: [{ k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'items', kind: 'items', label: 'Steps', fields: [['title', 'text', 'Step'], ['body', 'textarea', 'Text'], ['link', 'link', 'Link (optional)'], ['image', 'image', 'Picture (optional)']] }],
    text: [{ k: 'heading', kind: 'text', label: 'Heading' }, { k: 'body', kind: 'textarea', label: 'Text (a blank line starts a new paragraph — use the buttons for bold, italics, lists, links and subheadings)', rows: 8, required: true, heading: true },
      { k: 'image', kind: 'image', label: 'Picture or video beside the text (optional)', video: true },
      { k: 'imageSide', kind: 'select', label: 'Picture on the', options: [['right', 'Right'], ['left', 'Left']] },
      { k: 'headingAlign', kind: 'select', label: 'Heading', options: [['left', 'On the left'], ['center', 'Centred'], ['right', 'On the right']] },
      { k: 'textAlign', kind: 'select', label: 'Text', options: [['left', 'On the left'], ['center', 'Centred'], ['right', 'On the right']] }],
    faq: [{ k: 'heading', kind: 'text', label: 'Heading' },
      { k: 'items', kind: 'items', label: 'Questions', fields: [['q', 'text', 'Question'], ['a', 'textarea', 'Answer']] }],
    testimonials: [{ k: 'heading', kind: 'text', label: 'Heading' },
      { k: 'items', kind: 'items', label: 'Testimonials', fields: [['quote', 'textarea', 'What they said'], ['name', 'text', 'Their name'], ['detail', 'text', 'Business or town']] }],
    cta: [{ k: 'heading', kind: 'text', label: 'Heading', required: true }, { k: 'body', kind: 'textarea', label: 'Text' }, { k: 'button', kind: 'link', label: 'Button', required: true }],
    // Enquiries land on the Enquiries tab and in the owner's email — never in the Audience.
    contact: [{ k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'askPhone', kind: 'checkbox', label: 'Ask for a phone number (optional for the visitor)' },
      { k: 'offerUpdates', kind: 'checkbox', label: 'Offer "Send me news and offers by email" (unticked) — if they tick it, they join your Audience' },
      { k: 'buttonLabel', kind: 'text', label: 'Button text' }],
    // One of the workspace's Form Builder forms; its questions, consent and double opt-in come from it.
    signup: [{ k: 'formId', kind: 'formpick', label: 'Sign-up form', required: true }, { k: 'heading', kind: 'text', label: 'Heading (leave empty to use the form\'s own)' },
      { k: 'intro', kind: 'textarea', label: 'Introduction (leave empty to use the form\'s own)' },
      { k: 'image', kind: 'image', label: 'Cover picture beside the form (optional — e.g. your free guide\'s front page)' },
      { k: 'stickyButton', kind: 'checkbox', label: 'On phones, keep a button to this form on screen after they scroll past it' },
      { k: 'share', kind: 'text', label: 'After they sign up, ask them to share your site (optional — e.g. "Know someone who\'d want this?")' }],
    // Things for sale: chosen from Business Information ▸ Products & Services — the ONE place names,
    // prices and pictures live (the page and checkout read them from there). Buy buttons appear on
    // fixed-price products once Stripe is connected on the Orders tab.
    products: [{ k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'productIds', kind: 'productPick', label: 'Which of your products to show' },
      { k: 'collectAddress', kind: 'checkbox', label: 'Ask buyers for a UK delivery address' },
      { k: 'buyLabel', kind: 'text', label: 'Buy button text' }],
    // Bookings (docs/booking-plan.md): the services are Products & Services with a length; hours and
    // rules are Business Information ▸ Opening hours & bookings. This section only chooses what to offer.
    booking: [{ k: 'kind', kind: 'select', label: 'What people book', options: [['appointment', 'Appointments (a service with you or your team)'], ['consultation', 'Consultations or calls'], ['table', 'Tables (restaurants, cafés, bars)'], ['class', 'Classes and events (dates you set, with places)']] },
      { k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'serviceIds', kind: 'servicePick', label: 'Which services can be booked' },
      { k: 'askStaff', kind: 'checkbox', label: 'Let people choose who they book with (or "anyone available")' },
      { k: 'buttonLabel', kind: 'text', label: 'Button text' }],
    // Reviews: quoted from Audience ▸ Reviews (the customers' words, never typed here).
    reviews: [{ k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'reviewIds', kind: 'reviewPick', label: 'Which reviews to quote' },
      { k: 'limit', kind: 'select', label: 'When none are ticked, show the newest', options: [[3, '3 reviews'], [6, '6 reviews'], [9, '9 reviews'], [12, '12 reviews']] },
      { k: 'showSummary', kind: 'checkbox', label: 'Show your average rating (counts every review, including hidden ones)' }],
    // Latest social posts (owner 2026-10-20): ONLY posts published through Be More Swan, read when the
    // page is drawn. The section chooses platforms, how many, whether it is on, and which page it is on.
    social_feed: [{ k: 'enabled', kind: 'checkbox', label: 'Show this on my website (untick to switch it off without losing it)' },
      { k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'platforms', kind: 'platformPick', label: 'Which platforms' },
      { k: 'count', kind: 'select', label: 'How many posts', options: [[3, '3 posts'], [4, '4 posts'], [6, '6 posts'], [8, '8 posts'], [9, '9 posts'], [12, '12 posts']] },
      { k: '_page', kind: 'pagePick', label: 'Show it on' }],
    // Latest blog posts: the Blog Assistant's newest, read when the page is drawn; each links to /blog/<post>.
    blog_posts: [{ k: 'enabled', kind: 'checkbox', label: 'Show this on my website (untick to switch it off without losing it)' },
      { k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'count', kind: 'select', label: 'How many posts', options: [[2, '2 posts'], [3, '3 posts'], [4, '4 posts'], [6, '6 posts'], [9, '9 posts'], [12, '12 posts']] },
      { k: '_page', kind: 'pagePick', label: 'Show it on' }],
    // Listings (docs/website-types-plan.md §4): the entries on the Listings tab — an events calendar or a
    // directory. The section only chooses which to show and how; the entries themselves live on that tab.
    listings: [{ k: '_listingsInfo', kind: 'listingsInfo', label: 'What this shows' },
      { k: 'kind', kind: 'select', label: 'What it lists', options: [['event', 'Events (with dates) — a what\'s-on calendar'], ['entry', 'Entries (no dates) — a directory of places, people, jobs…']] },
      { k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'categories', kind: 'csv', label: 'Only these categories (separate with commas; leave empty for all)' },
      { k: 'show', kind: 'select', label: 'Which events', options: [['upcoming', 'Only what\'s coming up (past events drop off by themselves)'], ['all', 'All of them, past ones too']] },
      { k: 'count', kind: 'select', label: 'How many at most', options: [[6, '6'], [12, '12'], [24, '24'], [60, '60']] },
      { k: 'layout', kind: 'select', label: 'Layout', options: [['cards', 'Cards with pictures'], ['list', 'A list']] },
      { k: 'filter', kind: 'checkbox', label: 'Show category buttons so visitors can pick one' },
      { k: 'allowPosts', kind: 'checkbox', label: 'Let visitors send one in — it waits for your approval before it appears' },
      { k: 'postLabel', kind: 'text', label: 'Text on that button' }],
    // Stays (docs/holiday-lets-plan.md): holiday lets and B&B room types from Business Information ▸ Stays.
    // The section holds no names or prices — every active stay is shown, each with its own page and calendar.
    stays: [{ k: '_staysInfo', kind: 'staysInfo', label: 'What this shows' },
      { k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'buttonLabel', kind: 'text', label: 'Text on each button' },
      { k: '_page', kind: 'pagePick', label: 'Show it on' }],
    // Gallery: the owner's own pictures, each with what it shows (needed) and an optional caption.
    gallery: [{ k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'layout', kind: 'select', label: 'Layout', options: [['square', 'Even squares (pictures are cropped to fit)'], ['natural', 'Each picture at its own shape']] },
      { k: 'images', kind: 'gallery', label: 'Pictures and videos' }],
    // Menu / price list: groups the owner names, filled with Business Information products. Names,
    // prices, descriptions and lengths are read from there — never typed here.
    menu: [{ k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'groups', kind: 'menuGroups', label: 'Groups and what is in each' },
      { k: 'showDescriptions', kind: 'checkbox', label: 'Show each description' },
      { k: 'showDurations', kind: 'checkbox', label: 'Show how long each service takes' },
      { k: 'note', kind: 'textarea', label: 'Note under the list (e.g. allergies, "prices include VAT")', rows: 2 }],
    // Opening hours & contact: everything shown comes from Business Information (hours, where to find
    // you) and Site settings (phone, email) — this section only chooses which parts to show.
    hours: [{ k: '_info', kind: 'hoursInfo', label: 'What this shows' },
      { k: 'heading', kind: 'text', label: 'Heading' }, { k: 'intro', kind: 'textarea', label: 'Introduction' },
      { k: 'showHours', kind: 'checkbox', label: 'Show the opening hours and an "Open now" badge' },
      { k: 'showAddress', kind: 'checkbox', label: 'Show the address' },
      { k: 'showContact', kind: 'checkbox', label: 'Show Call, WhatsApp, Email and Get directions buttons' }],
  };
  // A switch, and the examples a visitor can answer (owner, 2026-12-31): no script on the site, so
  // these are closed shapes the renderer draws with tick boxes (site-render.ts widgetCss).
  FORMS.switch = [{ k: 'label', kind: 'text', label: 'What visitors are choosing (read out by screen readers)' },
    { k: 'options', kind: 'items', label: 'Choices (2 to 4)', fields: [['id', 'hidden', ''], ['label', 'text', 'e.g. I\'m a business'], ['color', 'color', 'Give the page its own main colour for this choice']] },
    { k: '_switchInfo', kind: 'info', text: 'Once this is on the page, open any other section and use "Who sees this" to show it to some visitors only. The first choice is picked when the page opens.' }];
  FORMS.tap_cards = [{ k: 'heading', kind: 'text', label: 'Heading (optional)' }, { k: 'intro', kind: 'textarea', label: 'Introduction (optional)' },
    { k: 'besideHero', kind: 'checkbox', label: 'Put it beside the opening section (a hero above it with the "Text beside picture" layout and no picture)' },
    { k: 'items', kind: 'items', label: 'Example cards', fields: [['title', 'text', 'Title — e.g. £150 + product'], ['body', 'textarea', 'A line about it'], ['image', 'image', 'Picture (optional)']] },
    { k: 'noLabel', kind: 'text', label: 'No button' }, { k: 'yesLabel', kind: 'text', label: 'Yes button' },
    { k: 'yesTitle', kind: 'text', label: 'After Yes: heading' }, { k: 'yesBody', kind: 'textarea', label: 'After Yes: text', plain: true },
    { k: 'noTitle', kind: 'text', label: 'After No: heading' }, { k: 'noBody', kind: 'textarea', label: 'After No: text', plain: true },
    { k: 'reasons', kind: 'items', label: 'Reasons to pick from after No (optional)', fields: [['label', 'text', 'Reason — e.g. Too expensive'], ['reply', 'text', 'What they see after picking it']] },
    { k: 'replyTitle', kind: 'text', label: 'Heading above each reply' }, { k: 'nextLabel', kind: 'text', label: 'Button to the next card' },
    { k: 'caption', kind: 'text', label: 'Small line underneath — say these are examples' }];
  FORMS.tap_results = [{ k: 'heading', kind: 'text', label: 'Heading (optional)' }, { k: 'intro', kind: 'textarea', label: 'Introduction (optional)' },
    { k: 'besideHero', kind: 'checkbox', label: 'Put it beside the opening section (a hero above it with the "Text beside picture" layout and no picture)' },
    { k: 'count', kind: 'number', label: 'Big number' }, { k: 'countLabel', kind: 'text', label: 'What it counts — e.g. of 20 people said yes', required: true },
    { k: 'items', kind: 'items', label: 'Bars', fields: [['label', 'text', 'Label'], ['before', 'number', 'Number'], ['after', 'number', 'Number after the button']] },
    { k: 'tip', kind: 'text', label: 'Tip under the bars' }, { k: 'buttonLabel', kind: 'text', label: 'Button that changes the numbers (leave empty for none)' },
    { k: 'countAfter', kind: 'number', label: 'Big number after the button' }, { k: 'tipAfter', kind: 'text', label: 'Tip after the button' },
    { k: 'buttonAfterLabel', kind: 'text', label: 'Button to go back to the start' },
    { k: 'caption', kind: 'text', label: 'Small line underneath — say these are examples' }];
  FORMS.comparison = [{ k: 'heading', kind: 'text', label: 'Heading (optional)' }, { k: 'headingAccent', kind: 'text', label: 'Second part of the heading, in your tint (optional)' },
    { k: 'intro', kind: 'textarea', label: 'Introduction (optional)' },
    { k: 'leftLabel', kind: 'text', label: 'Left column — e.g. What you\'re used to' }, { k: 'rightLabel', kind: 'text', label: 'Right column, highlighted — e.g. With us' },
    { k: 'items', kind: 'items', label: 'Rows', fields: [['left', 'text', 'Left'], ['right', 'text', 'Right']] }];
  FORMS.choice_buttons = [{ k: 'heading', kind: 'text', label: 'Heading (optional)' }, { k: 'intro', kind: 'textarea', label: 'Introduction (optional)' },
    { k: 'items', kind: 'items', label: 'Buttons', fields: [['label', 'text', 'e.g. Beauty']] },
    { k: '_choiceInfo', kind: 'info', text: 'Each button takes visitors to the sign-up form on this page with that answer filled in. Word the buttons exactly like the choices of a dropdown or multiple choice question in the form.' }];
  const BLANK = {
    comparison: { leftLabel: 'Without us', rightLabel: 'With us', items: [{ left: '', right: '' }, { left: '', right: '' }] },
    choice_buttons: { items: [{ label: '' }, { label: '' }, { label: '' }] },
    switch: { label: 'Choose who you are', options: [{ label: '' }, { label: '' }] },
    tap_cards: { besideHero: false, items: [{ title: '', body: '' }], noLabel: 'No', yesLabel: 'Yes', yesTitle: 'That\'s a yes.', yesBody: '', noTitle: 'What put you off?', noBody: '', reasons: [{ label: '', reply: '' }], replyTitle: 'Noted.', nextLabel: 'Show another', caption: 'Just examples. Try one.' },
    tap_results: { besideHero: false, count: 0, countLabel: '', items: [{ label: '', before: 0, after: 0 }], tip: '', buttonLabel: '', countAfter: 0, tipAfter: '', buttonAfterLabel: 'Start again', caption: 'Example figures.' },
    hero: { layout: 'centered', headline: '' }, features: { items: [{ title: '', body: '' }] }, steps: { items: [{ title: '', body: '' }, { title: '', body: '' }] },
    text: { body: '' }, faq: { items: [{ q: '', a: '' }] }, testimonials: { items: [{ quote: '', name: '', detail: '' }] }, cta: { heading: '', button: { label: '', href: '/' } },
    contact: { heading: 'Get in touch', intro: '', askPhone: false, buttonLabel: 'Send message', offerUpdates: true }, signup: { formId: null },
    products: { heading: 'Shop', productIds: [], collectAddress: false, buyLabel: 'Buy now' },
    booking: { kind: 'appointment', heading: 'Book an appointment', serviceIds: [], askStaff: false, buttonLabel: '' },
    hours: { heading: 'Opening hours', intro: '', showHours: true, showAddress: true, showContact: true },
    reviews: { heading: 'What our customers say', intro: '', reviewIds: [], limit: 6, showSummary: true },
    social_feed: { enabled: true, heading: 'Latest from us', intro: '', platforms: [], count: 6 },
    blog_posts: { enabled: true, heading: 'From our blog', intro: '', count: 3 },
    gallery: { heading: 'Gallery', intro: '', layout: 'square', images: [] },
    stays: { heading: 'Stay with us', intro: '', stayIds: [], buttonLabel: 'See dates and prices' },
    listings: { kind: 'event', heading: 'What\'s on', intro: '', categories: [], show: 'upcoming', count: 12, layout: 'cards', filter: true, allowPosts: false, postLabel: 'Post your event' },
    menu: { heading: 'Prices', intro: '', groups: [{ title: '', productIds: [] }], showDescriptions: true, showDurations: false, note: '' },
  };
  /** A library picture's thumbnail: picked this session, or the link the server sent with the site. */
  const thumbOf = (assetId) => (assetId && (state.thumbs[assetId] || (state.data && state.data.assetUrls && state.data.assetUrls[assetId]))) || '';
  /** A starting description from a file name ("cafe-front.jpg" → "Cafe front"); none for camera names. */
  const altFromName = (name) => {
    const base = String(name || '').replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim();
    if (!base || /^(img|dsc|dscn|pxl|photo|image|screenshot)[\s\d]/i.test(base) || /^\d[\d\s]*$/.test(base)) return '';
    return base.charAt(0).toUpperCase() + base.slice(1);
  };
  /** A small preview of a picture, or of a video (silent, its first frame). */
  const thumbHtml = (src, video, w, h) => (video
    ? `<video src="${esc(src)}" muted playsinline preload="metadata" style="width:${w}px;height:${h}px;object-fit:cover;border-radius:8px;border:1px solid #e5e7eb;background:#111;flex-shrink:0"></video>`
    : `<img src="${esc(src)}" alt="" style="width:${w}px;height:${h}px;object-fit:cover;border-radius:8px;border:1px solid #e5e7eb;flex-shrink:0">`);
  /** Picture field: thumbnail, Choose/Change, Remove — the web address tucked away behind a link. */
  function pictureHtml(img, attrs, allowVideo) {
    const v = img || {};
    const src = v.assetId ? thumbOf(v.assetId) : (v.url || '');
    const what = v.video ? 'video' : 'picture';
    return `<div class="flex flex-wrap items-center gap-3 mt-1">
        ${src ? thumbHtml(src, v.video, 96, 64)
          : `<span class="inline-flex items-center justify-center text-xs text-gray-500 border border-dashed border-gray-300 rounded-lg" style="width:96px;height:64px">No ${allowVideo ? 'picture or video' : 'picture'}</span>`}
        ${btn(`${attrs.pick}`, src ? `Change ${what}` : (allowVideo ? 'Choose picture or video' : 'Choose picture'), !src)}
        ${src ? btn(`${attrs.clear}`, 'Remove') : ''}
      </div>`;
  }
  /** What a picture is for, to start a stock search or an AI prompt from: its section's heading. */
  function topicOf(props) {
    const p = props || {};
    return String(p.headline || p.heading || (def() && def().settings.siteName) || '').slice(0, 120);
  }

  const state = {
    assistantId: null, assistantName: null, data: null, loaded: false, loadError: null, rendered: false,
    surface: 'website', panel: null, pageId: null, editing: null, device: 'desktop', previewPath: '/', note: null, pollTimer: null, version: 0,
    editingAddress: false, slugTyped: null, versions: null, publishNote: null,
    enquiries: null, enquiryShown: 20, orders: null, orderShown: 20, refreshedPayments: false,
    thumbs: {}, bookings: null, timetable: null,
    words: { open: false, busy: false, file: null, error: null, proposal: null, pageId: null, text: '', note: '' },
    importForm: { url: null, own: false, pictures: null, error: null }, draftMedia: { images: null, videos: null }, previewImport: false,
    dataSig: null, noteShown: null, focusSection: null, focusEditor: false, setupStep: null, setupSkipped: false, adding: null, previewFull: false, focusSel: null, busy: false, trigger: null, noteAt: null, refocus: null, undo: null,
  };

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inputCls = 'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm';
  const def = () => state.data && state.data.definition;
  const page = () => (def() ? def().pages.find((p) => p.id === state.pageId) || def().pages[0] : null);
  const pathOf = (p) => (p && p.slug ? `/${p.slug}` : '/');
  // What the website does (Details ▸ What your website does): null = never chosen, everything offered.
  const featuresOn = () => (def() && def().settings.features) || null;
  const featureOn = (key) => !featuresOn() || featuresOn().includes(key);
  const typeAllowed = (type) => {
    const f = ((state.data && state.data.vocab.features) || []).find((x) => x.sections.includes(type));
    return !f || featureOn(f.key);
  };

  // ── Server ─────────────────────────────────────────────────────────────────
  async function post(payload) {
    const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(payload) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (HTTP ${res.status}).`), { status: res.status });
    return data;
  }

  async function load() {
    if (!state.assistantId) return;
    try {
      state.data = await post({ action: 'get', assistantId: state.assistantId });
      state.loadError = null;
      // Back from Stripe's onboarding (or part-way through it): ask Stripe once for the latest.
      const backFromStripe = window._sitePaymentsReturn === true;
      window._sitePaymentsReturn = false;
      if (state.data.payments && state.data.payments.connected && (backFromStripe || !state.data.payments.chargesEnabled) && !state.refreshedPayments) {
        state.refreshedPayments = true;
        try { state.data = await post({ action: 'payments_refresh', assistantId: state.assistantId }); } catch { /* shown as not finished */ }
      }
      if (backFromStripe) {
        // Say how it went, where they'll look: the Orders tab (the deep link opens it).
        const ok = state.data.payments && state.data.payments.chargesEnabled;
        state.paymentsNotice = ok
          ? { tone: 'ok', text: 'Stripe is connected. Buy buttons and any booking deposits are now live on your website.' }
          : { tone: 'warn', text: 'Stripe still needs a few details before you can take payments. Click "Finish setting up Stripe" to carry on.' };
        if (ok && typeof window.showToast === 'function') window.showToast('Stripe connected — your website can take payments.', { icon: '✅' });
      }
      if (!state.pageId || !def().pages.some((p) => p.id === state.pageId)) state.pageId = def().pages[0].id;
      // A domain still connecting: check it once on opening, so "Check now" is rarely needed.
      const cd = state.data.site.customDomain;
      if (cd && (cd.status === 'pending_dns' || cd.status === 'securing') && !state.domainChecked && (state.data.payments || {}).canConnect) {
        state.domainChecked = true;
        post({ action: 'domain_check', assistantId: state.assistantId }).then((d) => { state.data = d; rerender(); }).catch(() => {});
      }
    } catch (err) {
      state.loadError = err.message;
    }
    // The drafting poll re-reads every 5s: repaint (and reload the preview) only when something changed.
    // A draft just finished: say so in the docked chat too (shown here only, not saved to the thread),
    // so "are you done?" is answered before it is asked.
    const nowDrafting = !!(state.data && state.data.site.drafting);
    if (state.wasDrafting && !nowDrafting && state.data && chatPane.session && chatPane.session.session && chatPane.assistantId === state.assistantId) {
      const imp = state.data.import;
      chatPane.session.session.appendMessage({ role: 'assistant', content: draftFailed()
        ? `The draft didn't finish: ${state.data.site.draftNote}`
        : state.data.site.draftNote ? state.data.site.draftNote
        : imp && imp.status === 'ready' ? 'Your current site has been read — have a look at it on the Set up tab, then choose whether to use it as your draft.'
        : imp && imp.status === 'failed' ? (imp.message || 'The import didn\'t work.')
        // Where the preview is depends on the width: beside the chat, or behind "Preview my site".
        : `Your draft is ready — ${window.matchMedia('(min-width: 1024px)').matches ? 'it\'s in the preview on the left' : 'press "Preview my site" to see it'}. Tell me what to change, or use 🎯 Select to point at any part of it.` });
    }
    if (state.wasDrafting && !nowDrafting && state.data) {
      document.dispatchEvent(new CustomEvent('site:drafted', { detail: { assistantId: state.assistantId, error: draftFailed() ? state.data.site.draftNote : null, note: draftFailed() ? null : state.data.site.draftNote || null } }));
      // Ready, but some media didn't arrive: said on the tab too, as the draft card may be folded away.
      if (state.data.site.draftNote && !draftFailed()) { state.note = { text: state.data.site.draftNote, tone: 'warn' }; state.noteAt = null; }
    }
    state.wasDrafting = nowDrafting;
    const sig = state.loadError || JSON.stringify(state.data);
    const same = state.loaded && sig === state.dataSig;
    state.dataSig = sig;
    state.loaded = true;
    if (state.data) paintTabBadges();
    if (!same) { keepEditing(); state.version++; rerender(); }
    schedulePoll();
  }

  // A Business Information editor in the side drawer (site-facts-drawer.js). Whatever is saved there is
  // read straight back, and the preview reloads, since sections show products and stays from the database.
  function openFacts(kind, options) {
    if (!window.SiteFactsDrawer) {
      window._bizinfoInitialTab = kind;
      if (typeof window.loadView === 'function') window.loadView('assets');
      return;
    }
    window.SiteFactsDrawer.open({ kind, options, onSaved: factsSaved });
  }
  let factsTimer = null;
  function factsSaved() {
    // A reorder saves twice in a row: read back once.
    clearTimeout(factsTimer);
    factsTimer = setTimeout(async () => {
      keepEditing();
      await load();
      state.version++;
      rerender();
    }, 250);
  }

  function schedulePoll() {
    clearTimeout(state.pollTimer);
    if (state.data && state.data.site.drafting) state.pollTimer = setTimeout(load, POLL_MS);
  }

  async function apply(ops, done) {
    // One change at a time: a second tap on Add, Save or ↑/↓ while one is on its way is dropped, so it
    // can't send the same change twice or move a section by a stale position.
    if (state.busy) return;
    const release = markBusy();
    keepEditing();
    try {
      state.data = await post({ action: 'apply', assistantId: state.assistantId, ops });
      state.version++;
      state.publishNote = null;
      state.undo = null;
      state.note = (state.data.warnings || []).length ? { text: state.data.warnings.join(' '), tone: 'warn' } : { text: 'Saved.', tone: 'ok' };
      if (done) done();
    } catch (err) {
      state.note = { text: err.message, tone: 'error' };
    }
    release();
    rerender();
  }

  /** The button that was pressed, disabled and marked busy until the request is answered; the note
   *  that follows is shown beside it (afterPaint), not only above the tabs. */
  function markBusy() {
    state.busy = true;
    const b = state.trigger;
    state.noteAt = anchorOf(b);
    state.refocus = state.noteAt;
    if (b) { b.disabled = true; b.setAttribute('aria-busy', 'true'); }
    return () => {
      state.busy = false;
      if (b && b.isConnected) { b.disabled = false; b.removeAttribute('aria-busy'); }
    };
  }
  /** A selector that finds the same button again after a repaint: its first data- attribute. */
  function anchorOf(b) {
    const a = b && [...b.attributes].find((x) => x.name.startsWith('data-') && x.name !== 'data-to');
    return a ? `[${a.name}${a.value ? `="${CSS.escape(a.value)}"` : ''}]` : null;
  }

  // ── The open section form ──────────────────────────────────────────────────
  // What was typed lives in the form until Save; these keep it across a repaint and stop it being
  // thrown away by a click elsewhere without asking.
  const formOf = () => document.querySelector(`[data-site-host="${state.surface}"] [data-site-section-form]`);
  const formSig = () => JSON.stringify([state.editing.props, state.editing.look, state.editing.toPageId || null]);
  /** Copy the open form into state.editing, so a repaint (the drafting poll, another save) keeps it. */
  function keepEditing() {
    const form = state.editing && formOf();
    if (form) syncEditing(form);
  }
  /** True when the form differs from how it was when it opened (state.editing.base, set on first paint). */
  function editorChanged() {
    if (!state.editing) return false;
    keepEditing();
    return state.editing.base != null && formSig() !== state.editing.base;
  }
  /** Before closing the form some other way than Save: ask, if anything in it changed. */
  async function leaveEditor() {
    if (!editorChanged()) return true;
    if (typeof window.confirmModal !== 'function') return true;
    const what = TYPE_LABEL[state.editing.type] || 'section';
    return window.confirmModal(`Your changes to this ${esc(what)} section haven't been saved. They're lost if you leave it now.`,
      { title: 'Leave without saving?', confirmLabel: 'Leave without saving', cancelLabel: 'Keep editing' });
  }

  /** Publish-card actions: same response shape as get/apply, so the whole tab refreshes from it. */
  async function publishAction(payload, okText, done) {
    try {
      state.data = await post({ ...payload, assistantId: state.assistantId });
      state.version++;
      state.publishNote = { text: typeof okText === 'function' ? okText(state.data) : okText, tone: 'ok' };
      if (done) done();
    } catch (err) {
      state.publishNote = { text: err.message, tone: 'error' };
    }
    rerender();
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  function card(inner, extra = '') { return `<div class="bg-white rounded-2xl border border-gray-200 shadow-sm p-5 ${extra}">${inner}</div>`; }
  // While a new site is being set up, only the current step's button is the main (pink) one.
  let quietPrimary = false;
  const btn = (attrs, label, primary) => `<button type="button" ${attrs} class="${primary && !quietPrimary ? 'btn-primary' : 'btn-secondary border'} sb-tap px-3 py-1.5 text-xs font-bold rounded-lg transition disabled:opacity-50">${label}</button>`;
  // Rules the prebuilt style.css has no utilities for, added here once: every button at least 44px
  // square at phone width (WCAG 2.5.5); what shows only on narrow or wide screens; the preview full screen.
  if (!document.getElementById('sb-tap-style')) {
    const st = document.createElement('style');
    st.id = 'sb-tap-style';
    st.textContent = [
      '@media (max-width: 639px) { .sb-tap { min-height: 44px; min-width: 44px; } [data-sb-wide-only] { display: none !important; } }',
      '@media (min-width: 1024px) { [data-sb-narrow-only] { display: none !important; } }',
      'iframe[data-site-preview] { max-width: 100%; }',
      // The tab's work on the left (on the Website tab, the preview), the chat on the right on every tab.
      // Narrow screens keep the chat first on the Website tab; on the others the header's Chat button
      // opens it, because it would push the work off the screen.
      '@media (min-width: 1024px) { [data-site-layout] { grid-template-columns: minmax(0, 1fr) minmax(380px, 460px) !important; } [data-sb-mode="edit"] [data-sb-pane] { position: sticky; top: 76px; align-self: start; } [data-sb-mode="edit"] [data-sb-chatbox] { height: calc(100vh - 92px); } }',
      // The standard tab header (owner, 2026-11-07) sits over the work, and the chat's top lines up with it, as on
      // every assistant: header and work share the left column, the chat spans both rows on the right.
      '[data-site-layout] { grid-template-rows: auto 1fr; } [data-site-layout] > [data-site-head] { order: -2; } [data-site-head] > .tab-head { margin-bottom: 0; }',
      '@media (min-width: 1024px) { [data-site-layout] > [data-site-head] { grid-column: 1; grid-row: 1; } [data-site-layout] > [data-sb-work] { grid-column: 1; grid-row: 2; } [data-site-layout] > [data-sb-pane] { grid-column: 2; grid-row: 1 / span 2; } }',
      // The preview is the tab card's own content on Preview, not a second card inside it.
      '.tab-card [data-sb-preview-col]:not([data-sb-full]) > div { border: 0 !important; box-shadow: none !important; border-radius: 0 !important; padding: 0 !important; background: transparent !important; }',
      '@media (max-width: 1023px) { [data-sb-mode="chat"] [data-sb-pane] { order: -1; } [data-sb-mode="edit"] [data-sb-pane] { display: none; } }',
      '[data-sb-mode="edit"] [data-sb-preview-col]:not([data-sb-full]) { display: none; }',
      '[data-sb-chatbox] { height: clamp(460px, calc(100vh - 150px), 880px); }',
      // An empty row has no margin: the empty note's collapsed through the empty list above the preview and pushed the preview 16px below the chat.
      '[data-sb-blocks] > :empty { margin-top: 0 !important; margin-bottom: 0 !important; }',
      // Wide screens: the preview sets the height and the chat fills the pane to exactly match it.
      '@media (min-width: 1024px) { iframe[data-site-preview] { height: clamp(380px, calc(100vh - 290px), 828px) !important; }',
      '  [data-sb-mode="chat"] [data-sb-pane] { display: flex; flex-direction: column; }',
      '  [data-sb-mode="chat"] [data-sb-chat]:not([hidden]) { flex: 1; min-height: 0; display: flex; flex-direction: column; }',
      '  [data-sb-mode="chat"] [data-sb-chatbox] { height: auto; flex: 1; min-height: 0; } }',
      // Drafting: three dots that pulse, said in words beside them for screen readers.
      '@keyframes sb-dot { 0%, 80%, 100% { opacity: .25; transform: scale(.8); } 40% { opacity: 1; transform: scale(1); } }',
      '.sb-dots { display: inline-flex; gap: 4px; vertical-align: middle; } .sb-dots i { width: 7px; height: 7px; border-radius: 9999px; background: currentColor; animation: sb-dot 1.2s infinite ease-in-out; } .sb-dots i:nth-child(2) { animation-delay: .15s; } .sb-dots i:nth-child(3) { animation-delay: .3s; }',
      '[data-sb-drafting] { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: rgba(255,255,255,.72); border-radius: 8px; z-index: 2; }',
      // Full screen (owner, 2026-11-05): the whole Website tab over the page, for more room to work.
      '[data-sb-editor-full] { position: fixed; inset: 0; z-index: 10400; background: #f9fafb; overflow: auto; padding: 16px; }',
      '@media (min-width: 1024px) { [data-sb-editor-full] [data-site-layout] { grid-template-columns: minmax(0, 1fr) minmax(400px, 520px) !important; } [data-sb-editor-full] iframe[data-site-preview] { height: calc(100vh - 140px) !important; } [data-sb-editor-full] [data-sb-chatbox] { height: calc(100vh - 32px - 56px); } }',
      '[data-sb-full] { position: fixed; inset: 0; z-index: 10500; background: #fff; overflow: auto; }',
      // The chat folded to its strip (chat-pane.js, owner 2026-11-09): the preview gets the room; on a phone it is a bar.
      '@media (min-width: 1024px) { [data-site-layout]:has([data-sb-pane] .is-collapsed[data-chatpane]) { grid-template-columns: minmax(0, 1fr) 56px !important; } }',
      '[data-sb-chatbox]:has(.is-collapsed[data-chatpane]) { height: auto !important; flex: none !important; }',
      '[data-sb-full] > div { height: 100%; display: flex; flex-direction: column; padding: 8px !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; }',
      '[data-sb-full] [data-sb-frame-box] { flex: 1; min-height: 0; }',
      '[data-sb-full] iframe[data-site-preview] { height: 100% !important; }',
    ].join('\n');
    document.head.appendChild(st);
  }

  function noteHtml() {
    if (!state.note) return '';
    const cls = state.note.tone === 'error' ? 'text-red-600' : state.note.tone === 'warn' ? 'text-amber-800' : 'text-green-700';
    return `<p class="text-xs font-semibold ${cls}">${esc(state.note.text)}${state.note.billing ? ` ${btn('data-site-billing', 'See plans')}` : ''}${state.note.undo && state.undo ? ` ${btn('data-site-undo', 'Undo')}` : ''}</p>`;
  }

  function sectionSummary(s) {
    const p = s.props;
    if (s.type === 'blog_posts') return `${p.enabled === false ? 'Switched off · ' : ''}${p.heading || 'Latest blog posts'} · ${p.count} post${p.count === 1 ? '' : 's'}`;
    if (s.type === 'social_feed') return `${p.enabled === false ? 'Switched off · ' : ''}${p.heading || 'Latest posts'} · ${p.count} post${p.count === 1 ? '' : 's'}`;
    if (s.type === 'switch') return p.options.map((o) => o.label).join(' / ');
    if (s.type === 'tap_results') return p.heading || `${p.count} ${p.countLabel}`;
    return p.headline || p.heading || (p.items && p.items[0] && (p.items[0].title || p.items[0].q || p.items[0].name || p.items[0].label || p.items[0].left)) || (p.body || '').slice(0, 60) || '';
  }

  /** Bold / italics / list / link buttons for the text box that follows (text-format-bar.js); none if it didn't load. */
  const fmtBar = (opts) => (window.TextFormatBar ? window.TextFormatBar.html(opts) : '');

  /** The longest a text box may be (sites.ts sends EDITOR_LIMITS), as attributes plus the note it fills. */
  function limitAttr(max) { return max ? ` data-max="${max}"` : ''; }
  function limitNote(max) { return max ? '<p data-len-note class="text-xs mt-1" hidden></p>' : ''; }
  function fieldLimit(k) {
    const l = (state.data && state.data.vocab.limits) || null;
    if (!l) return 0;
    const type = state.editing && state.editing.type;
    return ((l.sectionFields || {})[type] || {})[k] || (l.fields || {})[k] || 0;
  }
  /** "250 / 300" near the limit; over it, a plain warning — the server would shorten it on save. */
  function updateLenNote(input) {
    const max = Number(input.dataset.max);
    const note = input.nextElementSibling;
    if (!max || !note || !note.hasAttribute('data-len-note')) return;
    const n = input.value.trim().length;
    note.hidden = n < max * 0.85;
    note.className = `text-xs mt-1 ${n > max ? 'text-amber-800 font-bold' : 'text-gray-500'}`;
    note.textContent = n > max ? `Too long by ${n - max} character${n - max === 1 ? '' : 's'} — it would be shortened to fit. Trim it here so it ends where you want.` : `${n} / ${max} characters`;
  }

  /** "Needed" under a picture's description box while it is empty — kept in step by markAlt as they type. */
  const altHint = (alt) => `<p data-alt-hint class="text-xs font-bold text-amber-800 mt-1" ${alt ? 'hidden' : ''}>Needed — a few words on what it shows. Without them the picture is left out.</p>`;
  function markAlt(el) {
    const empty = !el.value.trim();
    el.classList.toggle('border-amber-500', empty);
    if (empty) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
    const hint = el.nextElementSibling;
    if (hint && hint.hasAttribute('data-alt-hint')) hint.hidden = !empty;
  }

  function fieldHtml(f, value) {
    const name = `f-${f.k}`;
    const req = f.required ? ' <span class="text-red-500">*</span>' : '';
    const max = fieldLimit(f.k);
    if (f.kind === 'text') return `<label class="block text-xs font-bold text-gray-700 mt-3">${esc(f.label)}${req}</label><input name="${name}" class="${inputCls}"${limitAttr(max)} value="${esc(value || '')}">${limitNote(max)}`;
    if (f.kind === 'textarea') return `<label class="block text-xs font-bold text-gray-700 mt-3">${esc(f.label)}${req}</label>${f.plain ? '' : fmtBar({ heading: !!f.heading })}<textarea name="${name}" rows="${f.rows || 3}" class="${inputCls}"${limitAttr(max)}>${esc(value || '')}</textarea>${limitNote(max)}`;
    if (f.kind === 'select') return `<label class="block text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</label><select name="${name}" class="${inputCls}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    if (f.kind === 'checkbox') return `<label class="flex items-center gap-2 text-xs font-bold text-gray-700 mt-3"><input type="checkbox" name="${name}" ${value ? 'checked' : ''}> ${esc(f.label)}</label>`;
    if (f.kind === 'number') return `<label class="block text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</label><input type="number" min="0" max="9999" step="1" name="${name}" class="${inputCls}" value="${esc(value == null ? '' : value)}">`;
    if (f.kind === 'info') return `<p class="text-xs text-gray-600 mt-3 bg-gray-50 border border-gray-200 rounded-lg p-3">${esc(f.text)}</p>`;
    if (f.kind === 'csv') return `<label class="block text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</label><input name="${name}" class="${inputCls}" value="${esc((Array.isArray(value) ? value : []).join(', '))}" placeholder="e.g. Music, Food & drink, Family">`;
    if (f.kind === 'staysInfo') {
      // The stays themselves are added and changed beside the site, in the drawer (site-facts-drawer.js);
      // they're saved to Business Information ▸ Stays, which every assistant reads.
      return `<div class="text-xs text-gray-600 mt-2 bg-gray-50 border border-gray-200 rounded-lg p-3">
        <p>Shows every holiday let and room type you've set up — each gets its own page with a calendar where guests book. Their names, photos, prices and rules are saved in your Business Information.</p>
        <p class="mt-1"><strong>Holiday let</strong>: a whole place guests have to themselves (a cottage, flat or villa). <strong>Room type</strong>: rooms in a B&amp;B or guest house; add each kind of room once with how many you have.</p>
        <div class="flex flex-wrap gap-2 mt-2">${btn('data-site-open-stays="whole"', '+ Add a holiday let')}${btn('data-site-open-stays="room"', '+ Add a room type')}${btn('data-site-open-stays=""', 'See and change them')}</div></div>`;
    }
    if (f.kind === 'listingsInfo') {
      const n = (state.listings && state.listings.listings) ? state.listings.listings.filter((x) => x.status === 'published').length : null;
      return `<p class="text-xs text-gray-600 mt-2 bg-gray-50 border border-gray-200 rounded-lg p-3">The entries themselves are kept on the ${btn('data-site-open-listings', 'Listings tab')}${n != null ? ` (${n} on show)` : ''} — add, edit and approve them there, or ask ${esc(state.assistantName || 'your assistant')} in the chat. Each has its own page on your site.</p>`;
    }
    if (f.kind === 'formpick') {
      const forms = state.data.forms || [];
      if (!forms.length) return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)}${req}</p><p class="text-xs text-gray-500">You have no sign-up forms yet. Make one with your Email Marketing Assistant or in Audience → Forms, then come back.</p><input type="hidden" name="${name}" value="">`;
      return `<label class="block text-xs font-bold text-gray-700 mt-3">${esc(f.label)}${req}</label><select name="${name}" class="${inputCls}"><option value="">Choose a form…</option>${forms.map((x) => `<option value="${esc(x.id)}" ${Number(value) === x.id ? 'selected' : ''}>${esc(x.name)}${x.download ? ` — sends “${esc(x.download)}”` : ''}${x.active ? '' : ' (switched off)'}</option>`).join('')}</select>
        <p class="text-xs text-gray-500 mt-1">The form's questions, consent wording and confirmation email are used. People who sign up join your Audience, as they would from any of your forms.</p>`;
    }
    if (f.kind === 'link') {
      const v = value || {};
      const pages = def().pages.map((p) => [pathOf(p), p.title]);
      const lmax = ((state.data && state.data.vocab.limits) || {}).linkLabel || 0;
      return `<label class="block text-xs font-bold text-gray-700 mt-3">${esc(f.label)}${req}</label>
        <div class="grid gap-2 md:grid-cols-2"><div><input name="${name}-label" class="${inputCls}" placeholder="Button text"${limitAttr(lmax)} value="${esc(v.label || '')}">${limitNote(lmax)}</div>
        <input name="${name}-href" class="${inputCls}" list="site-pages-list" placeholder="/contact or https://…" value="${esc(v.href || '')}"></div>
        <datalist id="site-pages-list">${pages.map(([path, t]) => `<option value="${esc(path)}">${esc(t)}</option>`).join('')}</datalist>`;
    }
    if (f.kind === 'image') {
      const v = value || {};
      const has = !!(v.assetId || v.url);
      return `<p class="block text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</p>
        ${pictureHtml(v, { pick: `data-site-pick="${esc(f.k)}"`, clear: `data-site-pick-clear="${esc(f.k)}"` }, !!f.video)}
        <input type="hidden" name="${name}-asset" value="${esc(v.assetId || '')}"><input type="hidden" name="${name}-video" value="${v.video ? '1' : ''}">
        <input name="${name}-alt" ${has ? `data-alt-needed aria-required="true" ${v.alt ? '' : 'aria-invalid="true"'}` : ''} class="${inputCls} mt-2 ${has && !v.alt ? 'border-amber-500' : ''}" placeholder="What the picture shows — e.g. Our roastery in Leeds (needed)" value="${esc(v.alt || '')}">${has ? altHint(v.alt) : ''}
        <details class="mt-1" ${!v.assetId && v.url ? 'open' : ''}><summary class="text-xs text-gray-500 cursor-pointer">Use a web address instead</summary>
          <input name="${name}-url" class="${inputCls} mt-1" placeholder="https://… picture address" value="${esc(v.assetId ? '' : (v.url || ''))}"></details>`;
    }
    if (f.kind === 'hoursInfo') {
      const b = state.data.booking || {};
      const st = (state.data.definition && state.data.definition.settings) || {};
      const line = (ok, text) => `<li class="${ok ? 'text-gray-700' : 'text-amber-800'}">${ok ? '✓' : '○'} ${text}</li>`;
      return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</p><ul class="text-xs space-y-0.5 mt-1">
        ${line(b.ready, b.ready ? `Hours: ${esc(b.hours)}` : 'No opening hours yet')}
        ${line(!!b.visitAddress, b.visitAddress ? `Address: ${esc(b.visitAddress.split('\n').join(', '))}` : 'No address yet (no directions button)')}
        ${line(!!(st.phone || st.email || b.whatsapp), [st.phone && `Phone ${esc(st.phone)}`, b.whatsapp && `WhatsApp ${esc(b.whatsapp)}`, st.email && `Email ${esc(st.email)}`].filter(Boolean).join(' · ') || 'No phone, WhatsApp or email yet')}</ul>
        <p class="text-xs text-gray-500 mt-1">Change them once and every page updates. ${btn('data-site-open-hours', 'Hours & location')}</p>`;
    }
    if (f.kind === 'servicePick' && state.editing && state.editing.props.kind === 'class') {
      // Classes and events: any Business Information product can be a class; dates are on the timetable.
      const chosen = new Set((Array.isArray(value) ? value : []).map(Number));
      const list = state.data.catalogue || [];
      return `<p class="text-xs font-bold text-gray-700 mt-3">Which classes or events to show</p>
        ${list.length ? `<div class="space-y-1 mt-1">${list.map((x) => `<label class="flex items-center gap-2 border border-gray-200 rounded-lg px-3 py-2 text-xs cursor-pointer">
          <input type="checkbox" data-service-pick value="${esc(x.id)}" ${chosen.has(x.id) ? 'checked' : ''}> <span class="font-bold text-gray-900">${esc(x.name)}</span>${x.price ? `<span class="text-gray-500">${esc(x.price)}</span>` : ''}</label>`).join('')}</div>
          <p class="text-xs text-gray-500 mt-1">Tick none to show them all.</p>` : ''}
        <p class="text-xs text-gray-500 mt-2">Add the dates and places on the Bookings tab, under Availability. ${btn('data-site-panel="bookings"', 'Open availability')}</p>`;
    }
    if (f.kind === 'servicePick') {
      const b = state.data.booking || {};
      const chosen = new Set((Array.isArray(value) ? value : []).map(Number));
      const hoursNote = `<p class="text-xs ${b.ready ? 'text-gray-500' : 'text-amber-800 font-semibold'} mt-2">${b.ready ? `Opening hours: ${esc(b.hours)}.` : 'Set your opening hours first — booking only shows on your site once they are set.'} ${btn('data-site-open-hours', 'Hours & location')}</p>`;
      if (!(b.services || []).length) return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</p><p class="text-xs text-gray-500">None of your Products &amp; Services has a length yet. Give a service a length (e.g. 45 minutes) to offer it here. (Tables don't need one.) ${btn('data-site-open-products', 'Give a service a length')}</p>${hoursNote}`;
      return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</p>
        <div class="space-y-1 mt-1">${b.services.map((x) => `<label class="flex items-center gap-2 border border-gray-200 rounded-lg px-3 py-2 text-xs cursor-pointer">
          <input type="checkbox" data-service-pick value="${esc(x.id)}" ${chosen.has(x.id) ? 'checked' : ''}> <span class="font-bold text-gray-900">${esc(x.name)}</span>
          <span class="text-gray-500">${esc(x.durationMinutes)} min${x.price ? ` · ${esc(x.price)}` : ''}</span></label>`).join('')}</div>
        <p class="text-xs text-gray-500 mt-1">Tick none to offer all of them.</p>${hoursNote}`;
    }
    if (f.kind === 'productPick') {
      // Business Information products, in their own order. Prices are changed THERE, never here.
      const chosen = new Set((Array.isArray(value) ? value : []).map(Number));
      const list = (state.data.catalogue || []);
      const legacy = state.editing && Array.isArray(state.editing.props.items) && state.editing.props.items.length && !chosen.size;
      return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</p>
        ${legacy ? `<div class="bg-amber-50 border border-amber-200 rounded-lg p-3 mt-1"><p class="text-xs text-amber-800">This section has ${esc(state.editing.props.items.length)} item${state.editing.props.items.length === 1 ? '' : 's'} typed in here. Products and prices now live in Business Information, so they're kept in one place.</p>
          <div class="mt-2">${btn('data-site-products-import', 'Move them into Business Information', true)}</div></div>` : ''}
        ${list.length ? `<div class="space-y-1 mt-1">${list.map((p) => `
          <label class="flex items-center gap-2 border border-gray-200 rounded-lg px-3 py-2 text-xs cursor-pointer">
            <input type="checkbox" data-product-pick value="${esc(p.id)}" ${chosen.has(p.id) ? 'checked' : ''}>
            ${p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt="" style="width:32px;height:32px;object-fit:cover;border-radius:6px">` : ''}
            <span class="font-bold text-gray-900">${esc(p.name)}</span>
            <span class="text-gray-500">${esc(p.price || 'No price shown')}</span>
            ${p.buyable ? '<span class="ml-auto text-green-700 font-bold">Can be bought online</span>' : ''}
          </label>`).join('')}</div>`
          : '<p class="text-xs text-gray-500 mt-1">You haven\'t added any products or services yet.</p>'}
        <p class="text-xs text-gray-500 mt-2">Names, prices and pictures are saved in your Business Information — change them there and every page and checkout follows. Only fixed prices can be bought online. ${btn('data-site-open-products="new"', '+ Add a product')} ${btn('data-site-open-products', 'Change products and prices')}</p>`;
    }
    if (f.kind === 'platformPick') {
      // Every platform; the count beside each is what has been published through Be More Swan —
      // the only posts this section can show. None ticked = all of them.
      const so = state.data.social || { platforms: [], published: [] };
      const chosen = new Set(Array.isArray(value) ? value : []);
      const countOf = (k) => { const x = so.published.find((p) => p.platform === k); return x ? x.posts : 0; };
      return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</p>
        <div class="flex flex-wrap gap-2 mt-1">${so.platforms.map((p) => `
          <label class="flex items-center gap-2 border border-gray-200 rounded-lg px-3 py-2 text-xs cursor-pointer">
            <input type="checkbox" data-platform-pick value="${esc(p.key)}" ${chosen.has(p.key) ? 'checked' : ''}>
            <span class="font-bold text-gray-900">${esc(p.label)}</span><span class="text-gray-500">${esc(countOf(p.key))} published</span>
          </label>`).join('')}</div>
        <p class="text-xs text-gray-500 mt-1">Tick none to show posts from every platform. Only posts published through Be More Swan appear — newest first, each linking to the post itself.</p>
        ${so.published.length ? '' : '<p class="text-xs text-amber-800 mt-1">Nothing has been published through Be More Swan yet, so this section stays off your live site until something is.</p>'}`;
    }
    if (f.kind === 'pagePick') {
      // Which page the section is on. Saving moves it there (move_section with toPageId).
      const pages = def().pages;
      if (pages.length < 2) return '';
      const current = state.editing.toPageId || state.editing.pageId;
      return `<label class="block text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</label><select name="${name}" class="${inputCls}">${pages.map((pg) => `<option value="${esc(pg.id)}" ${pg.id === current ? 'selected' : ''}>${esc(pg.title)}</option>`).join('')}</select>`;
    }
    if (f.kind === 'reviewPick') {
      const rv = state.data.reviews || { list: [], summary: null };
      const chosen = (Array.isArray(value) ? value : []).map(Number);
      const starsOf = (n) => (n ? '★'.repeat(n) + '☆'.repeat(5 - n) : 'No stars');
      // Ticked ones first, in the order they will appear; then the rest, newest first.
      const ordered = [...chosen.map((id) => rv.list.find((r) => r.id === id)).filter(Boolean), ...rv.list.filter((r) => !chosen.includes(r.id))];
      return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</p>
        ${rv.summary ? `<p class="text-xs text-gray-600 mt-1">Your average: <strong>${esc(rv.summary.average.toFixed(1))}</strong> from ${esc(rv.summary.rated)} rated review${rv.summary.rated === 1 ? '' : 's'}.</p>` : ''}
        ${rv.list.length ? `<div class="space-y-1 mt-1 max-h-72 overflow-y-auto">${ordered.map((r) => `
          <label class="flex items-start gap-2 border border-gray-200 rounded-lg px-3 py-2 text-xs cursor-pointer">
            <input type="checkbox" data-review-pick value="${esc(r.id)}" ${chosen.includes(r.id) ? 'checked' : ''} class="mt-0.5">
            <span class="min-w-0"><span class="text-amber-500">${esc(starsOf(r.rating))}</span> <span class="font-bold text-gray-900">${esc(r.authorName)}</span>
              <span class="block text-gray-600 truncate">${esc(r.body)}</span></span></label>`).join('')}</div>
          <p class="text-xs text-gray-500 mt-1">Tick none to show your newest reviews automatically.</p>`
          : '<p class="text-xs text-gray-500 mt-1">You haven\'t added any reviews yet.</p>'}
        <p class="text-xs text-gray-500 mt-2">Add, edit or hide reviews in ${btn('data-site-open-reviews', 'Audience ▸ Reviews')} — or paste them into this chat.</p>`;
    }
    if (f.kind === 'gallery') {
      const list = Array.isArray(value) ? value : [];
      const missing = list.filter((im) => !im.alt).length;
      return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)} <span class="font-normal text-gray-500">(${list.length} of 24)</span>${missing ? ` <span class="text-amber-800">· ${missing} still need${missing === 1 ? 's' : ''} a description</span>` : ''}</p>
        <div data-gallery class="space-y-2 mt-1">${list.map((im, i) => {
          const src = im.assetId ? thumbOf(im.assetId) : (im.url || '');
          return `<div class="flex gap-3 border border-gray-200 rounded-lg p-2" data-gallery-item>
            <input type="hidden" data-g-asset value="${esc(im.assetId || '')}"><input type="hidden" data-g-url value="${esc(im.assetId ? '' : (im.url || ''))}"><input type="hidden" data-g-video value="${im.video ? '1' : ''}">
            ${src ? thumbHtml(src, im.video, 72, 72) : '<span style="width:72px;height:72px;flex-shrink:0" class="bg-gray-100 rounded-lg"></span>'}
            <div class="flex-1 min-w-0">
              <input data-g-alt data-alt-needed aria-required="true" ${im.alt ? '' : 'aria-invalid="true"'} aria-label="Picture ${i + 1}: what it shows (needed)" class="${inputCls} ${im.alt ? '' : 'border-amber-500'}" placeholder="What the picture shows (needed)" value="${esc(im.alt || '')}">${altHint(im.alt)}
              <input data-g-caption aria-label="Picture ${i + 1}: caption (optional)" class="${inputCls} mt-1" placeholder="Caption under it (optional)" value="${esc(im.caption || '')}">
              <div class="flex flex-wrap gap-1 mt-1">
                ${i > 0 ? btn(`data-gallery-move="${i}" data-to="${i - 1}"`, 'Move up') : ''}
                ${i < list.length - 1 ? btn(`data-gallery-move="${i}" data-to="${i + 1}"`, 'Move down') : ''}
                ${btn(`data-gallery-remove="${i}"`, 'Remove')}
              </div>
            </div>
          </div>`;
        }).join('')}</div>
        ${list.length < 24 ? `<div class="mt-2">${btn('data-gallery-add', list.length ? 'Add more pictures' : 'Choose pictures', !list.length)}</div>` : ''}
        <p class="text-xs text-gray-500 mt-1">Each picture needs a few words on what it shows — for people using screen readers, and for search engines. Visitors can tap a picture to see it full size.</p>`;
    }
    if (f.kind === 'menuGroups') {
      // One box per group: its name, then a tick for each Business Information product. A product
      // ticked in one group is greyed out in the others (each appears once on the menu).
      const groups = Array.isArray(value) && value.length ? value : [{ title: '', productIds: [] }];
      const list = state.data.catalogue || [];
      const owner = {};
      groups.forEach((g, gi) => (g.productIds || []).forEach((id) => { if (!(id in owner)) owner[id] = gi; }));
      if (!list.length) return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</p><p class="text-xs text-gray-500">You haven't added any products or services yet. ${btn('data-site-open-products="new"', '+ Add a product or service')}</p>`;
      return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</p>
        <div data-menu-groups class="space-y-2 mt-1">${groups.map((g, gi) => `
          <div class="border border-gray-200 rounded-lg p-3" data-menu-group>
            <div class="flex items-center gap-2"><input data-menu-title class="${inputCls}" placeholder="Group name — e.g. Starters, Cuts & colour (optional)" value="${esc(g.title || '')}">
              ${groups.length > 1 ? btn(`data-menu-group-remove="${gi}"`, '<span class="whitespace-nowrap">Remove group</span>') : ''}</div>
            <div class="grid gap-1 mt-2 sm:grid-cols-2">${list.map((p) => {
              const mine = owner[p.id] === gi;
              const elsewhere = p.id in owner && !mine;
              return `<label class="flex items-center gap-2 text-xs ${elsewhere ? 'text-gray-400' : 'text-gray-800'} cursor-pointer">
                <input type="checkbox" data-menu-pick value="${esc(p.id)}" ${mine ? 'checked' : ''} ${elsewhere ? 'disabled' : ''}>
                <span class="font-bold">${esc(p.name)}</span><span class="text-gray-500">${esc(p.price || 'No price shown')}</span>${elsewhere ? '<span>(in another group)</span>' : ''}</label>`;
            }).join('')}</div>
          </div>`).join('')}</div>
        <div class="mt-2">${btn('data-menu-group-add', '+ Add a group')}</div>
        <p class="text-xs text-gray-500 mt-2">Items appear in the order of your products in Business Information. Change a name, price or description there and the menu follows. ${btn('data-site-open-products', 'Change products and prices')} Nothing on a menu is bought online; use a Products for sale section for that.</p>`;
    }
    if (f.kind === 'items') {
      const list = Array.isArray(value) && value.length ? value : [{}];
      const itemMax = (k) => (((state.data && state.data.vocab.limits) || {}).itemFields || {})[k] || 0;
      return `<p class="text-xs font-bold text-gray-700 mt-3">${esc(f.label)}</p>
        <div data-items="${esc(f.k)}" class="space-y-2">${list.map((it, i) => `
          <div class="border border-gray-200 rounded-lg p-3" data-item>
            ${f.fields.map(([k, kind, label]) => kind === 'hidden'
              ? `<input type="hidden" data-item-field="${esc(k)}" value="${esc(it[k] || '')}">`
              : kind === 'number'
              ? `<label class="block text-xs text-gray-700 mt-1">${esc(label)}<input type="number" min="0" max="9999" step="1" data-item-field="${esc(k)}" class="${inputCls}" value="${esc(it[k] == null ? '' : it[k])}"></label>`
              : kind === 'color'
              ? `<div class="flex items-center gap-2 text-xs text-gray-700 mt-2"><label class="flex items-center gap-2"><input type="checkbox" data-item-color-on ${it[k] ? 'checked' : ''}> ${esc(label)}</label><input type="color" data-item-color="${esc(k)}" aria-label="${esc(f.label)} ${i + 1}: colour" value="${esc(it[k] || def().theme.primaryColor)}"></div>`
              : kind === 'image'
              ? `<div data-item-image>${pictureHtml(it[k], { pick: `data-site-item-pick="${esc(f.k)}:${i}"`, clear: `data-site-item-pick-clear="${esc(f.k)}:${i}"` }, false)}
                  <input type="hidden" data-item-img="asset" value="${esc((it[k] && it[k].assetId) || '')}"><input type="hidden" data-item-img="url" value="${esc((it[k] && !it[k].assetId && it[k].url) || '')}">
                  ${it[k] && (it[k].assetId || it[k].url) ? `<input data-item-img="alt" aria-label="${esc(f.label)} ${i + 1}: what the picture shows" class="${inputCls} mt-1" placeholder="What the picture shows (needed)" value="${esc(it[k].alt || '')}">` : ''}</div>`
              : kind === 'link'
              ? `<div class="grid gap-2 md:grid-cols-2 mt-1"><input data-item-link="label" aria-label="${esc(f.label)} ${i + 1}: link text" class="${inputCls}" placeholder="${esc(label)}" value="${esc((it[k] && it[k].label) || '')}">
                  <input data-item-link="href" aria-label="${esc(f.label)} ${i + 1}: where the link goes" class="${inputCls}" list="site-pages-list" placeholder="/page or https://…" value="${esc((it[k] && it[k].href) || '')}"></div>`
              : kind === 'textarea'
              ? `${fmtBar()}<textarea data-item-field="${esc(k)}" aria-label="${esc(f.label)} ${i + 1}: ${esc(label)}" rows="2" class="${inputCls} mt-1" placeholder="${esc(label)}"${limitAttr(itemMax(k))}>${esc(it[k] || '')}</textarea>${limitNote(itemMax(k))}`
              : `<input data-item-field="${esc(k)}" aria-label="${esc(f.label)} ${i + 1}: ${esc(label)}" class="${inputCls} mt-1" placeholder="${esc(label)}"${limitAttr(itemMax(k))} value="${esc(it[k] || '')}">${limitNote(itemMax(k))}`).join('')}
            <div class="mt-1">${btn(`data-item-remove="${i}"`, 'Remove')}</div>
          </div>`).join('')}</div>
        ${f.fields.some((x) => x[1] === 'link') ? `<datalist id="site-pages-list">${def().pages.map((pg) => `<option value="${esc(pathOf(pg))}">${esc(pg.title)}</option>`).join('')}</datalist>` : ''}
        <div class="mt-2">${btn(`data-item-add="${esc(f.k)}"`, '+ Add another')}</div>`;
    }
    return '';
  }

  function readForm(form, type) {
    const props = {};
    for (const f of FORMS[type]) {
      const n = `f-${f.k}`;
      if (f.kind === 'text' || f.kind === 'textarea' || f.kind === 'select' || f.kind === 'number') props[f.k] = form.querySelector(`[name="${n}"]`).value;
      else if (f.kind === 'checkbox') props[f.k] = form.querySelector(`[name="${n}"]`).checked;
      else if (f.kind === 'csv') props[f.k] = form.querySelector(`[name="${n}"]`).value.split(',').map((x) => x.trim()).filter(Boolean);
      else if (f.kind === 'formpick') props[f.k] = Number(form.querySelector(`[name="${n}"]`).value) || null;
      else if (f.kind === 'link') {
        const label = form.querySelector(`[name="${n}-label"]`).value.trim();
        const href = form.querySelector(`[name="${n}-href"]`).value.trim();
        props[f.k] = label || href ? { label, href } : null;
      } else if (f.kind === 'image') {
        const assetId = Number(form.querySelector(`[name="${n}-asset"]`).value) || null;
        const url = form.querySelector(`[name="${n}-url"]`).value.trim();
        const alt = form.querySelector(`[name="${n}-alt"]`).value.trim();
        const video = form.querySelector(`[name="${n}-video"]`)?.value === '1';
        props[f.k] = assetId ? { assetId, url: '', alt, ...(video ? { video: true } : {}) } : url ? { url, alt } : null;
      } else if (f.kind === 'servicePick') {
        props[f.k] = [...form.querySelectorAll('[data-service-pick]:checked')].map((el) => Number(el.value));
      } else if (f.kind === 'reviewPick') {
        props[f.k] = [...form.querySelectorAll('[data-review-pick]:checked')].map((el) => Number(el.value));
      } else if (f.kind === 'platformPick') {
        props[f.k] = [...form.querySelectorAll('[data-platform-pick]:checked')].map((el) => el.value);
      } else if (f.kind === 'gallery') {
        props[f.k] = [...form.querySelectorAll('[data-gallery-item]')].map((row) => {
          const assetId = Number(row.querySelector('[data-g-asset]').value) || null;
          const base = { alt: row.querySelector('[data-g-alt]').value.trim(), caption: row.querySelector('[data-g-caption]').value.trim() };
          const video = row.querySelector('[data-g-video]')?.value === '1';
          return assetId ? { ...base, assetId, url: '', ...(video ? { video: true } : {}) } : { ...base, url: row.querySelector('[data-g-url]').value };
        });
      } else if (f.kind === 'menuGroups') {
        props[f.k] = [...form.querySelectorAll('[data-menu-group]')].map((g) => ({
          title: g.querySelector('[data-menu-title]').value,
          productIds: [...g.querySelectorAll('[data-menu-pick]:checked')].map((el) => Number(el.value)),
        }));
      } else if (f.kind === 'productPick') {
        props[f.k] = [...form.querySelectorAll('[data-product-pick]:checked')].map((el) => Number(el.value));
      } else if (f.kind === 'items') {
        props[f.k] = [...form.querySelectorAll(`[data-items="${f.k}"] [data-item]`)].map((row) => {
          const o = {};
          row.querySelectorAll('[data-item-field]').forEach((el) => { o[el.dataset.itemField] = el.value; });
          row.querySelectorAll('[data-item-color]').forEach((el) => { o[el.dataset.itemColor] = row.querySelector('[data-item-color-on]').checked ? el.value : null; });
          const ia = row.querySelector('[data-item-img="asset"]');
          if (ia) {
            const assetId = Number(ia.value) || null, url = row.querySelector('[data-item-img="url"]').value, alt = (row.querySelector('[data-item-img="alt"]') || {}).value || '';
            o.image = assetId ? { assetId, url: '', alt } : url ? { url, alt } : null;
          }
          const ll = row.querySelector('[data-item-link="label"]'), lh = row.querySelector('[data-item-link="href"]');
          if (ll && lh) { const label = ll.value.trim(), href = lh.value.trim(); o.link = label || href ? { label, href } : null; }
          return o;
        });
      }
    }
    return props;
  }

  // ── How a section looks (site-definition.ts SectionLook — a closed set of choices) ──────────
  const LOOK_DEFAULT = { background: 'auto', columns: 'auto', menuLabel: null };
  const GRID_TYPES = ['features', 'steps', 'testimonials', 'products', 'menu', 'gallery', 'reviews', 'social_feed', 'blog_posts'];
  function lookHtml(e) {
    const l = e.look || LOOK_DEFAULT;
    const onePage = def().structure === 'one_page';
    const sel = (name, options, value) => `<select name="${name}" class="${inputCls}">${options.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
    const bg = e.type === 'hero' ? (e.props.layout === 'banner' || e.props.layout === 'cover' ? '' : `<div><label class="block text-xs font-bold text-gray-700">Background</label>${sel('look-background', [['auto', 'Plain'], ['brand', 'Your main colour'], ['dark', 'Your text colour, with light words']], l.background)}</div>`) : `<div><label class="block text-xs font-bold text-gray-700">Background</label>${sel('look-background', [['auto', 'Automatic'], ['plain', 'Plain'], ['soft', 'Soft tint'], ['brand', 'Your main colour'], ['gradient', 'Soft gradient of your colours'], ['dark', 'Your text colour, with light words']], l.background)}</div>`;
    const cols = GRID_TYPES.includes(e.type) ? `<div><label class="block text-xs font-bold text-gray-700">Columns on a wide screen</label>${sel('look-columns', [['auto', 'Automatic'], ['2', 'Two'], ['3', 'Three']], l.columns)}</div>` : '';
    const menu = onePage || l.menuLabel ? `<div><label class="block text-xs font-bold text-gray-700">Menu label${onePage ? '' : ' (one-page sites)'}</label><input name="look-menu" class="${inputCls}" maxlength="30" value="${esc(l.menuLabel || '')}" placeholder="e.g. Prices — leave empty to keep it out of the menu"></div>` : '';
    // The page's switch: which of its choices this section is for (none or all ticked = everyone).
    const pg = def().pages.find((x) => x.id === e.pageId) || page();
    const sw = e.type === 'switch' ? null : pg.sections.find((x) => x.type === 'switch');
    const who = sw ? `<fieldset class="mt-4 border border-gray-200 rounded-lg p-3" data-look-audiences><legend class="text-xs font-bold text-gray-700 px-1">Who sees this</legend>
      <div class="flex flex-wrap gap-3">${sw.props.options.map((o) => `<label class="flex items-center gap-2 text-xs text-gray-800"><input type="checkbox" data-look-audience value="${esc(o.id)}" ${!l.audiences || l.audiences.includes(o.id) ? 'checked' : ''}> ${esc(o.label)}</label>`).join('')}</div>
      <p class="text-xs text-gray-500 mt-1">The choices in this page's switch. Tick them all to show it to everyone.</p></fieldset>` : '';
    if (!bg && !cols && !menu) return who;
    return `${who}<details class="mt-4 border border-gray-200 rounded-lg p-3" ${l.background !== 'auto' || l.columns !== 'auto' || l.menuLabel ? 'open' : ''}>
      <summary class="text-xs font-bold text-gray-700 cursor-pointer">Look${onePage ? ' & menu' : ''}</summary>
      <div class="grid gap-3 md:grid-cols-2 mt-2">${bg}${cols}${menu}</div></details>`;
  }
  function readLook(form) {
    const v = (n) => { const el = form.querySelector(`[name="${n}"]`); return el ? el.value : undefined; };
    const out = {};
    if (v('look-background') !== undefined) out.background = v('look-background');
    if (v('look-columns') !== undefined) out.columns = v('look-columns') === 'auto' ? 'auto' : Number(v('look-columns'));
    if (v('look-menu') !== undefined) out.menuLabel = v('look-menu').trim() || null;
    if (form.querySelector('[data-look-audiences]')) {
      const all = [...form.querySelectorAll('[data-look-audience]')];
      const on = all.filter((el) => el.checked);
      out.audiences = on.length === all.length ? [] : on.map((el) => el.value);
    }
    return out;
  }
  /** Keep what is typed in the open form (props AND look) across a re-render. */
  /** The "Show it on" page choice — not a prop: saving moves the section there. */
  function readPagePick(form) {
    const el = form.querySelector('[name="f-_page"]');
    return el ? el.value : null;
  }
  function syncEditing(form) {
    state.editing.props = readForm(form, state.editing.type);
    const to = readPagePick(form);
    if (to) state.editing.toPageId = to;
    state.editing.look = { ...(state.editing.look || LOOK_DEFAULT), ...readLook(form) };
  }

  function editorHtml() {
    const e = state.editing;
    return card(`
      <form data-site-section-form>
        <div class="flex items-center justify-between"><p class="text-sm font-black text-gray-900">${e.sectionId ? 'Edit' : 'Add'} ${esc(TYPE_LABEL[e.type])}</p>
          ${btn('data-site-edit-cancel', 'Cancel')}</div>
        ${FORMS[e.type].map((f) => fieldHtml(f, e.props[f.k])).join('')}
        ${lookHtml(e)}
        <div class="mt-4">${btn('data-site-section-save type="submit"', e.sectionId ? 'Save section' : 'Add section', true).replace('type="button" ', '')}</div>
      </form>`);
  }

  // "Ask for a change": the swan beside every section (and on it, in the preview). The request goes
  // to the assistant's chat as the user's own message; the chat proposes the change as a card they
  // approve — the same path as asking there, so nothing changes without a click (owner, 2026-10-16).
  const SWAN = '/images/BeMoreSwan_SwanAI.png';
  function swanBtn(pageId, sectionId) {
    return `<button type="button" data-site-ask="${esc(sectionId)}" data-page="${esc(pageId)}" title="Ask ${esc(state.assistantName || 'your assistant')} to change this" aria-label="Ask for a change to this section"
      class="btn-secondary border sb-tap px-2 py-1 rounded-lg inline-flex items-center justify-center"><img src="${SWAN}" alt="" style="width:18px;height:18px;object-fit:contain"></button>`;
  }
  async function askForChange(pageId, sectionId) {
    const pg = def().pages.find((x) => x.id === pageId);
    const sec = pg && pg.sections.find((x) => x.id === sectionId);
    if (!sec) return;
    const label = TYPE_LABEL[sec.type] || sec.type;
    // With the chat docked beside the preview, the swan selects the section there (as "Select" does).
    if (chatAvailable()) {
      const where = def().pages.length > 1 ? ` on the ${pg.title} page` : '';
      giveToChat({ label: `${label} section${where ? ` (${pg.title})` : ''}`, message: `About this part of my website: the ${label} section${where} (section ${sectionId}).` });
      return;
    }
    const text = await window.promptModal(`What would you like to change in the <strong>${esc(label)}</strong> section${def().pages.length > 1 ? ` on ${esc(pg.title)}` : ''}?<br><span style="color:#6b7280">“${esc(String(sectionSummary(sec)).slice(0, 120))}”</span>`,
      { title: `Ask ${esc(state.assistantName || 'your assistant')}`, multiline: true, required: true, confirmLabel: 'Ask', placeholder: 'e.g. make the heading warmer, add our free delivery, use a darker background' });
    if (!text || !text.trim()) return;
    window.openAssistantChat?.({ assistantId: state.assistantId,
      send: `Please change the "${label}" section on the ${pg.title} page (section ${sectionId}): ${text.trim()}` });
  }
  // The same swan on each section of the preview — same-origin, so the frame's own sections get one.
  function swanThePreview(frame) {
    let doc;
    try { doc = frame.contentDocument; } catch { return; }
    // The page the preview is showing, which may not be the one open in the list.
    const pg = def() && (def().pages.find((x) => pathOf(x) === state.previewPath.split(/[?#]/)[0]) || page());
    if (!doc || !pg) return;
    for (const sec of pg.sections) {
      const el = doc.getElementById(sec.id);
      if (!el || el.querySelector('[data-bms-ask]')) continue;
      if (doc.defaultView.getComputedStyle(el).position === 'static') el.style.position = 'relative';
      const b = doc.createElement('button');
      b.type = 'button';
      b.setAttribute('data-bms-ask', sec.id);
      b.title = `Ask ${state.assistantName || 'your assistant'} to change this`;
      b.style.cssText = 'position:absolute;top:8px;right:8px;z-index:50;width:34px;height:34px;border-radius:9999px;border:1px solid #e5e7eb;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.15);cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0';
      b.innerHTML = `<img src="${SWAN}" alt="Ask for a change" style="width:22px;height:22px;object-fit:contain">`;
      b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); askForChange(pg.id, sec.id); });
      el.appendChild(b);
    }
  }

  /** What each kind of section is for, in the owner's words — shown when adding one. */
  const TYPE_INFO = {
    hero: ['👋', 'The big opening: a headline, a line under it, buttons and a picture'],
    features: ['✨', 'A few short points side by side — what you offer, or why choose you'],
    steps: ['🔢', 'How it works, step by step'],
    text: ['📝', 'A heading and paragraphs, with a picture beside them if you like'],
    faq: ['❓', 'Questions people ask, with your answers'],
    testimonials: ['💬', 'What customers have said about you'],
    cta: ['👉', 'A short nudge with one button — book, call or buy'],
    contact: ['✉️', 'A form visitors fill in to send you a message'],
    signup: ['📨', 'One of your sign-up forms, to grow your email list'],
    products: ['🛍️', 'Things to buy, from Business Information'],
    booking: ['📅', 'Let people book appointments, tables or classes'],
    hours: ['🕒', 'Opening hours, where to find you and contact buttons'],
    menu: ['📋', 'A price list or menu, from Business Information'],
    gallery: ['🖼️', 'Your own pictures and videos in a grid'],
    reviews: ['⭐', 'Quotes from your customer reviews'],
    social_feed: ['📣', 'Your latest posts published through Be More Swan'],
    blog_posts: ['📰', 'Your newest posts from your Blog Assistant'],
    listings: ['📅', 'An events calendar or a directory, from your Listings tab'],
    switch: ['🔀', 'A switch at the top — visitors say who they are and the page changes to suit'],
    tap_cards: ['👆', 'Example cards visitors can answer Yes or No to, to see how you work'],
    comparison: ['⚖️', 'Two columns side by side — how things are now, and how they are with you'],
    choice_buttons: ['🔘', 'Buttons that take visitors to your sign-up form with their answer filled in'],
    tap_results: ['📊', 'Example results with a button that changes the numbers'],
    stays: ['🏡', 'Your holiday lets or B&B rooms, each with dates and prices'],
  };
  // The kinds of section in groups by what they are for (owner, 2026-11-10: one long list was hard to choose
  // from). A kind in no group is listed under "More"; a group with nothing this site offers is left out.
  const SECTION_GROUPS = [
    ['Introduce your business', ['hero', 'switch', 'text', 'features', 'steps', 'comparison', 'tap_cards', 'tap_results']],
    ['Sell, book and show what you offer', ['products', 'booking', 'stays', 'menu', 'listings']],
    ['Build trust', ['testimonials', 'reviews', 'gallery', 'faq']],
    ['Get people to act or get in touch', ['cta', 'contact', 'signup', 'choice_buttons', 'hours']],
    ['Keep it fresh', ['blog_posts', 'social_feed']],
  ];
  function addPickerHtml(here) {
    const types = state.data.vocab.sectionTypes.filter((t) => typeAllowed(t) && FORMS[t]);
    const tile = (t) => `<button type="button" data-site-new-section="${esc(t)}" class="sb-tap text-left bg-white border border-gray-200 rounded-lg p-2 hover:shadow-sm flex gap-2 items-start">
          <span aria-hidden="true" style="font-size:18px;line-height:1.2">${(TYPE_INFO[t] || ['➕'])[0]}</span>
          <span class="min-w-0"><span class="block text-xs font-bold text-gray-900">${esc(TYPE_LABEL[t] || t)}</span><span class="block text-xs text-gray-500">${esc((TYPE_INFO[t] || ['', ''])[1])}</span></span></button>`;
    const grouped = new Set(SECTION_GROUPS.flatMap(([, ks]) => ks));
    const groups = [...SECTION_GROUPS, ['More', types.filter((t) => !grouped.has(t))]]
      .map(([name, ks]) => [name, ks.filter((t) => types.includes(t))]).filter(([, ks]) => ks.length);
    return `<li data-site-add-picker class="border border-gray-300 rounded-lg p-3 bg-gray-50">
      <div class="flex items-center justify-between gap-2"><p class="text-xs font-black text-gray-900">What would you like to add${here ? ' here' : ''}?</p>${btn('data-site-add-close', 'Cancel')}</div>
      ${groups.map(([name, ks]) => `<div role="group" aria-label="${esc(name)}" class="mt-3"><p class="text-xs font-bold text-gray-500 uppercase tracking-wide">${esc(name)}</p>
        <div class="grid gap-2 sm:grid-cols-2 mt-1">${ks.map(tile).join('')}</div></div>`).join('')}</li>`;
  }

  function pagesPanel() {
    const d = def();
    const p = page();
    const pageTabs = d.pages.map((x) => `<button type="button" data-site-page="${esc(x.id)}" aria-pressed="${x.id === p.id}" class="sb-tap px-3 py-1.5 text-xs font-bold rounded-lg border ${x.id === p.id ? 'btn-primary' : 'btn-secondary'}">${esc(x.title)}</button>`).join(' ');
    const adding = state.adding && state.adding.pageId === p.id ? state.adding : null;
    const sections = p.sections.map((s, i) => `
      ${i > 0 ? (adding && adding.at === i ? addPickerHtml(true) : `<li class="flex justify-center">${btn(`data-site-add-open data-at="${i}" aria-label="Add a section here, after ${esc(TYPE_LABEL[p.sections[i - 1].type])}"`, '+ Add here')}</li>`) : ''}
      <li class="border border-gray-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0"><p class="text-xs font-bold text-gray-900">${esc(TYPE_LABEL[s.type])}${s.look && s.look.menuLabel && d.structure === 'one_page' ? ` <span class="font-semibold text-emerald-800">· In the menu as “${esc(s.look.menuLabel)}”</span>` : ''}</p><p class="text-xs text-gray-500 truncate">${esc(sectionSummary(s))}</p></div>
        <div class="flex flex-wrap gap-1">
          ${swanBtn(p.id, s.id)}
          ${btn(`data-site-edit="${esc(s.id)}"`, 'Edit')}
          ${i > 0 ? btn(`data-site-move="${esc(s.id)}" data-to="${i - 1}" aria-label="Move up"`, '↑') : ''}
          ${i < p.sections.length - 1 ? btn(`data-site-move="${esc(s.id)}" data-to="${i + 1}" aria-label="Move down"`, '↓') : ''}
          ${btn(`data-site-remove-section="${esc(s.id)}"`, 'Remove')}
        </div>
      </li>`).join('');
    // Order (owner, 2026-10-17): which page, and what is on it, first — that is what you came to
    // change. The page's own title, address and search details below. What the website does, the
    // first draft and the layout are not here: the first two lead the tab on a new site (render),
    // the layout is part of Design.
    return `
      ${card(`
        <div class="flex flex-wrap gap-2 items-center">${pageTabs}
          ${d.pages.length < state.data.maxPages ? btn('data-site-add-page', '+ Page') : `<span class="text-xs text-gray-500">${esc(state.data.maxPages)} pages is the most a site can have.</span>`}</div>
        <div class="flex flex-wrap items-center justify-between gap-2 mt-4 mb-3"><p class="text-sm font-black text-gray-900">Sections on ${esc(p.title)}</p>
          ${p.slug ? btn(`data-site-remove-page aria-label="Delete the page ${esc(p.title)}"`, 'Delete this page') : '<span class="text-xs text-gray-500">The home page can\'t be deleted — every site needs one.</span>'}</div>
        <ul class="space-y-2">${sections || (adding ? '' : '<li class="text-xs text-gray-500">No sections yet.</li>')}${adding && adding.at == null ? addPickerHtml(false) : ''}</ul>
        ${adding && adding.at == null ? '' : `<div class="mt-4">${btn('data-site-add-open', '+ Add a section')}</div>`}`)}
      ${state.editing ? editorHtml() : ''}
      ${wordsCard(p)}
      ${card(`
        <p class="text-sm font-black text-gray-900 mb-1">Page details</p>
        <div class="grid gap-2 md:grid-cols-2 mt-2">
          <div><label class="block text-xs font-bold text-gray-700">Page title</label><input data-site-page-title class="${inputCls}" value="${esc(p.title)}"></div>
          <div><label class="block text-xs font-bold text-gray-700">Address</label><input data-site-page-slug class="${inputCls}" value="${p.slug ? '/' + esc(p.slug) : '/ (home page)'}" ${p.slug ? '' : 'disabled'}></div>
          <div><label class="block text-xs font-bold text-gray-700">Search title</label><input data-site-seo-title class="${inputCls}" value="${esc(p.seo.title || '')}" placeholder="Shown in search results"></div>
          <div><label class="block text-xs font-bold text-gray-700">Search description</label><input data-site-seo-desc class="${inputCls}" value="${esc(p.seo.description || '')}" placeholder="One or two sentences"></div>
        </div>
        ${p.slug ? `<label class="flex items-center gap-2 text-xs font-bold text-gray-700 mt-3"><input type="checkbox" data-site-page-hidden ${p.hideFromMenu ? 'checked' : ''}> Hide from the menu <span class="font-normal text-gray-500">— still there for anyone with its address, e.g. a page for an ad or an offer</span></label>` : ''}
        ${menuPlaceHtml(p)}
        <div class="flex flex-wrap gap-2 mt-3">${btn('data-site-page-save', 'Save page details', true)}</div>`)}`;
  }

  // Where the page sits in the menu: its own entry, or in another page's drop-down (menuParent,
  // site-definition.ts). One level only, so a page with pages under it keeps its own entry.
  function menuPlaceHtml(p) {
    if (!p.slug || def().structure === 'one_page') return '';
    const kids = def().pages.filter((x) => x.menuParent === p.id);
    if (kids.length) return `<p class="text-xs text-gray-600 mt-2">In the menu, these pages drop down from this one: ${kids.map((x) => esc(x.title)).join(', ')}.</p>`;
    const parents = def().pages.filter((x) => x.slug && x.id !== p.id && !x.menuParent);
    if (!parents.length) return '';
    return `<label class="block text-xs font-bold text-gray-700 mt-3">In the menu
      <select data-site-page-under class="${inputCls} mt-1"><option value="">On its own</option>${parents.map((x) => `<option value="${esc(x.id)}" ${p.menuParent === x.id ? 'selected' : ''}>Under “${esc(x.title)}” (a drop-down)</option>`).join('')}</select></label>
      <p class="text-xs text-gray-500 mt-1">Put related pages under one entry, e.g. each course under “Our Courses”, so the menu stays short.</p>`;
  }

  // ── "Add your own words" (site-words.ts — the owner's wording is used unchanged) ──────────
  function wordsCard(p) {
    const w = state.words;
    if (w.proposal && w.pageId === p.id) {
      const pr = w.proposal;
      return card(`
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="text-sm font-black text-gray-900">Here's where your words would go</p>
          <span class="text-xs font-bold text-green-700 bg-green-50 border border-green-200 rounded-full px-2 py-0.5">Your wording, unchanged</span>
        </div>
        <p class="text-xs text-gray-600 mt-1">${esc(pr.summary)}</p>
        <ul class="space-y-2 mt-3">${pr.preview.map((x) => `
          <li class="border border-gray-200 rounded-lg p-3">
            <p class="text-xs font-bold text-gray-900">${esc(x.label)}</p>
            ${x.text ? `<p class="text-xs text-gray-700 mt-1" style="white-space:pre-wrap">${esc(x.text)}</p>` : ''}
          </li>`).join('')}</ul>
        <div class="flex flex-wrap gap-2 mt-3">${btn('data-site-words-apply', 'Apply to my page', true)}${btn('data-site-words-discard', 'Discard')}</div>
        <p class="text-xs text-gray-500 mt-2">Nothing has changed yet. After you apply, you can still edit any section.</p>`, 'border-green-200');
    }
    if (!w.open || w.pageId !== p.id) {
      return card(`<div class="flex flex-wrap items-center justify-between gap-2">
        <div><p class="text-sm font-black text-gray-900">Have your own words for this page?</p>
        <p class="text-xs text-gray-500 mt-1">Paste them in or drop in a Word document or PDF — they're placed on the page exactly as you wrote them.</p></div>
        ${btn('data-site-words-open', 'Add your own words')}</div>`);
    }
    return card(`
      <p class="text-sm font-black text-gray-900">Add your own words to "${esc(p.title)}"</p>
      <p class="text-xs text-gray-500 mt-1">They're split into headings and paragraphs and placed on the page word for word — nothing is reworded. You'll see where everything goes before anything changes.</p>
      <textarea data-site-words-text rows="7" class="${inputCls} mt-3" placeholder="Paste your words here">${esc(w.text)}</textarea>
      <label data-site-words-drop class="block border-2 border-dashed border-gray-300 rounded-xl p-3 text-center cursor-pointer mt-2">
        <input type="file" hidden data-site-words-file accept=".docx,.pdf,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain">
        <span class="block text-xs font-bold text-gray-800">${w.file ? `📄 ${esc(w.file.name)} — choose a different file` : 'Or choose a file — Word (.docx), PDF or text'}</span>
        <span class="block text-xs text-gray-500">Click, or drag it here</span>
      </label>
      <input data-site-words-note class="${inputCls} mt-2" placeholder="Anything to know? e.g. this replaces the text about us" value="${esc(w.note)}">
      ${w.error ? `<p class="text-xs font-semibold text-red-600 mt-2">${esc(w.error)}</p>` : ''}
      <div class="flex flex-wrap gap-2 items-center mt-3">
        ${btn(`data-site-words-place ${w.busy ? 'disabled' : ''}`, w.busy ? 'Placing your words…' : 'Place my words', true)}
        ${btn('data-site-words-cancel', 'Cancel')}
        <span class="text-xs text-gray-500">Uses ${window.taskCost('site_words')}.</span>
      </div>`);
  }

  /** A chosen file → { name, type, data(base64) } for the `words` action (4 MB limit, as the server). */
  function readWordsFile(file) {
    return new Promise((resolve, reject) => {
      if (file.size > 4 * 1024 * 1024) { reject(new Error('That file is too large (the limit is 4 MB). Paste the words in instead.')); return; }
      const r = new FileReader();
      r.onload = () => resolve({ name: file.name, type: file.type, data: String(r.result).replace(/^data:[^,]*,/, '') });
      r.onerror = () => reject(new Error('That file couldn\'t be read.'));
      r.readAsDataURL(file);
    });
  }
  async function chooseWordsFile(file) {
    try { state.words.file = await readWordsFile(file); state.words.error = null; } catch (err) { state.words.error = err.message; }
    render();
  }
  const keepWordsDraft = (host) => {
    const t = host.querySelector('[data-site-words-text]'); const n = host.querySelector('[data-site-words-note]');
    if (t) state.words.text = t.value;
    if (n) state.words.note = n.value;
  };

  // ── One page or several (site-definition.ts structure / combine_pages) ─────────────────────
  function structureCard() {
    const d = def();
    const one = d.structure === 'one_page';
    return card(`
      <p class="text-sm font-black text-gray-900">How your site is laid out</p>
      <div class="flex flex-wrap gap-4 mt-2 text-xs">
        <label class="flex items-center gap-2"><input type="radio" name="site-structure" value="pages" data-site-structure ${one ? '' : 'checked'}> <span><strong>Several pages</strong> — the menu lists your pages</span></label>
        <label class="flex items-center gap-2"><input type="radio" name="site-structure" value="one_page" data-site-structure ${one ? 'checked' : ''}> <span><strong>One page</strong> — everything on one page; the menu jumps down it</span></label>
      </div>
      ${one ? '<p class="text-xs text-gray-500 mt-2">Give a section a <strong>Menu label</strong> (Edit ▸ Look &amp; menu) to put it in the menu. Other pages stay reachable by their address.</p>' : ''}
      ${!one && state.data.site.canSplit ? `<div class="mt-3">${btn('data-site-split', 'Spread your home page across pages')}<p class="text-xs text-gray-500 mt-1">Your home page holds things visitors usually find on their own page — the shop, bookings, contact. See which pages it would make before anything changes.</p></div>` : ''}
      ${d.pages.length > 1 ? `<div class="mt-3">${btn('data-site-combine', 'Combine everything into one page')}<p class="text-xs text-gray-500 mt-1">Moves every page's sections onto the home page, in order, and puts each page in the menu. Earlier versions are kept if you change your mind.</p></div>` : ''}`);
  }

  // One page → several: switching the menu style alone changes nothing a visitor sees once the pages
  // were combined, so propose the pages split_pages would make and apply them only on approval.
  async function backToPages() {
    let plan;
    try { plan = await post({ action: 'split_preview', assistantId: state.assistantId }); }
    catch (err) { state.note = { text: err.message, tone: 'error' }; rerender(); return; }
    if (!plan.pages) {
      // Nothing on the home page belongs elsewhere: say so, and switch only if there ARE other pages
      // for the menu to list — never silently.
      const others = def().pages.length > 1;
      const ok = others
        ? await window.confirmModal(`${esc(plan.reason || 'There is nothing to split.')}<br><br>Your menu will list the pages you already have.`, { title: 'Show your pages in the menu?', confirmLabel: 'Use several pages', cancelLabel: 'Keep one page' })
        : (await window.alertModal(esc(plan.reason || 'There is nothing to split.'), { title: 'Your site is still one page' }), false);
      if (ok) { await apply([{ op: 'set_structure', structure: 'pages' }]); return; }
      rerender();   // the radio goes back to "One page"
      return;
    }
    const had = new Set(def().pages.map((p) => (p.slug ? `/${p.slug}` : '/')));
    const list = plan.pages.map((p) => `• <strong>${esc(p.title)}</strong> <span style="color:#6b7280">${esc(p.path)} · ${p.sections} section${p.sections === 1 ? '' : 's'}${had.has(p.path) ? '' : ' · new'}</span>`).join('<br>');
    const ok = await window.confirmModal(`These are the pages your site would have, with what's on your home page moved to where visitors look for it:<br><br>${list}<br><br>Buttons that jumped down the page go to the new pages. You can move sections between pages afterwards. Nothing changes on your live site until you publish.`,
      { title: `Split into ${plan.pages.length} pages?`, confirmLabel: 'Use these pages', cancelLabel: 'Keep one page' });
    if (!ok) { rerender(); return; }
    await apply([{ op: 'split_pages' }], () => { state.pageId = def().pages[0].id; state.previewPath = '/'; });
  }

  function designPanel() {
    return structureCard() + designCard();
  }

  // ── Templates (src/config/site-templates.ts) ───────────────────────────────────────────────
  // A gallery of real previews — this site's own name, town and features, rendered by site-preview
  // with ?template= — never a screenshot that could drift from what the template really does.
  const TPL_W = 1280;
  const TPL_H = 860;
  function tplSrc(id, opts = {}) {
    return `/.netlify/functions/site-preview?assistantId=${encodeURIComponent(state.assistantId)}&template=${encodeURIComponent(id)}${opts.mode === 'design' ? '&mode=design' : ''}${opts.keepColours ? '&keepColours=1' : ''}&path=${encodeURIComponent(opts.path || '/')}`;
  }
  function tplCard(t, width) {
    const scale = width / TPL_W;
    return `<button type="button" data-tpl-open="${esc(t.id)}" class="text-left bg-white border border-gray-200 rounded-xl overflow-hidden hover:shadow-md" style="width:${width}px;max-width:100%">
      <span style="display:block;position:relative;width:100%;height:${Math.round(TPL_H * scale)}px;overflow:hidden;background:#f3f4f6">
        <iframe src="${esc(tplSrc(t.id))}" loading="lazy" tabindex="-1" aria-hidden="true" title="" style="position:absolute;top:0;left:0;width:${TPL_W}px;height:${TPL_H}px;border:0;transform:scale(${scale});transform-origin:0 0;pointer-events:none"></iframe></span>
      <span class="block p-3">
        <span class="flex items-center justify-between gap-2"><span class="text-sm font-black text-gray-900">${esc(t.name)}</span>
          <span class="flex gap-1">${t.colours.map((c) => `<span style="width:12px;height:12px;border-radius:9999px;background:${esc(c)};border:1px solid rgba(0,0,0,.15)"></span>`).join('')}</span></span>
        <span class="block text-xs text-gray-600 mt-1">${esc(t.tagline)}</span>
        <span class="block text-[11px] text-gray-500 mt-1">${esc(t.bestFor.join(' · '))}</span>
      </span></button>`;
  }
  function templatesCard(first) {
    const list = state.data.templates || [];
    if (!list.length) return '';
    const current = def().settings.template;
    // The Templates tab: the same gallery, with a word on which one this site started from. It is a
    // tab of its own because, tucked inside Design, nobody with a site already found it.
    if (!first) {
      const cur = list.find((x) => x.id === current);
      return card(`<p class="text-sm font-black text-gray-900">Templates</p>
        <p class="text-xs text-gray-500 mt-1">${cur ? `Started from <strong>${esc(cur.name)}</strong>. ` : ''}Each one is shown with your name. Open one to try it — keep your words and pictures and change only the look, or start again from the template. Nothing changes on your live site until you publish.</p>
        <div class="flex flex-wrap gap-3 mt-3">${list.map((t) => tplCard(t, 260)).join('')}</div>`);
    }
    return card(`<p class="text-sm font-black text-gray-900">Choose a template</p>
      <p class="text-xs text-gray-500 mt-1">Each one is shown with your name. Pick one to start from — you can change everything afterwards, or try another later.</p>
      <div class="flex flex-wrap gap-3 mt-3">${list.map((t) => tplCard(t, 260)).join('')}</div>`, 'border-emerald-200');
  }

  /** The full-size look at one template, and the choice to use it. Built per open; its handlers live on it. */
  function openTemplate(id) {
    const list = state.data.templates || [];
    const t = list.find((x) => x.id === id);
    if (!t) return;
    const fresh = isFresh();
    const view = { device: 'desktop', mode: fresh ? 'full' : 'design', keepColours: false };
    document.getElementById('bms-tpl')?.remove();
    const back = document.createElement('div');
    back.id = 'bms-tpl';
    back.setAttribute('role', 'dialog');
    back.setAttribute('aria-modal', 'true');
    back.setAttribute('aria-label', `${t.name} template`);
    back.style.cssText = 'position:fixed;inset:0;z-index:11000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:1rem;';
    const paint = () => {
      back.innerHTML = `<div class="bg-white rounded-2xl shadow-xl w-full" style="max-width:1200px;height:92vh;display:flex;flex-direction:column">
        <div class="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-gray-100">
          <div><p class="text-sm font-black text-gray-900">${esc(t.name)}</p><p class="text-xs text-gray-500">${esc(t.tagline)} · Lettering: ${esc(t.lettering)}</p></div>
          <div class="flex flex-wrap items-center gap-2">
            ${list.map((x) => `<button type="button" data-tpl-switch="${esc(x.id)}" class="px-2 py-1 text-xs font-bold rounded-lg border ${x.id === t.id ? 'btn-primary' : 'btn-secondary'}">${esc(x.name)}</button>`).join('')}
            <button type="button" data-tpl-close class="btn-secondary border px-3 py-1.5 text-xs font-bold rounded-lg">Close</button></div>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2 px-5 py-2 bg-gray-50 border-b border-gray-100 text-xs">
          <div class="flex flex-wrap items-center gap-3">
            ${fresh ? '' : `<label class="flex items-center gap-1"><input type="radio" name="tpl-mode" value="design" ${view.mode === 'design' ? 'checked' : ''}> My words and pictures, this design</label>
              <label class="flex items-center gap-1"><input type="radio" name="tpl-mode" value="full" ${view.mode === 'full' ? 'checked' : ''}> Start again from this template</label>`}
            <label class="flex items-center gap-1"><input type="checkbox" data-tpl-keep ${view.keepColours ? 'checked' : ''}> Keep my own colours</label>
          </div>
          <div class="flex gap-1">${['desktop', 'mobile'].map((d) => `<button type="button" data-tpl-device="${d}" class="px-2 py-1 text-xs font-bold rounded-lg border ${view.device === d ? 'btn-primary' : 'btn-secondary'}">${d === 'desktop' ? 'Desktop' : 'Phone'}</button>`).join('')}</div>
        </div>
        <div class="flex-1 bg-gray-100 p-3" style="min-height:0;overflow:auto"><iframe title="Preview of the ${esc(t.name)} template" src="${esc(tplSrc(t.id, view))}" style="display:block;margin:0 auto;width:${view.device === 'mobile' ? '390px' : '100%'};height:100%;border:0;background:#fff;border-radius:8px"></iframe></div>
        <div class="flex flex-wrap items-center justify-end gap-2 px-5 py-3 border-t border-gray-100">
          <p data-tpl-note class="text-xs text-gray-500 mr-auto">${view.mode === 'full' ? 'Pictures are free stock photos to swap for your own. Words in [square brackets] are for you to fill in before you publish.' : 'Your pages, words and pictures stay exactly as they are; only the look changes.'}</p>
          <button type="button" data-tpl-use class="btn-primary px-4 py-2 text-sm font-bold rounded-lg">${view.mode === 'full' ? `Use ${esc(t.name)}` : `Use this design`}</button>
        </div></div>`;
    };
    paint();
    // Device, mode and colours change the frame and the words under it — the dialog isn't rebuilt.
    const update = () => {
      const frame = back.querySelector('iframe');
      const src = tplSrc(t.id, view);
      if (frame.getAttribute('src') !== src) frame.setAttribute('src', src);
      frame.style.width = view.device === 'mobile' ? '390px' : '100%';
      back.querySelectorAll('[data-tpl-device]').forEach((b) => {
        const on = b.dataset.tplDevice === view.device;
        b.className = `px-2 py-1 text-xs font-bold rounded-lg border ${on ? 'btn-primary' : 'btn-secondary'}`;
        b.setAttribute('aria-pressed', String(on));
      });
      back.querySelector('[data-tpl-note]').textContent = view.mode === 'full' ? 'Pictures are free stock photos to swap for your own. Words in [square brackets] are for you to fill in before you publish.' : 'Your pages, words and pictures stay exactly as they are; only the look changes.';
      back.querySelector('[data-tpl-use]').textContent = view.mode === 'full' ? `Use ${t.name}` : 'Use this design';
    };
    document.body.appendChild(back);
    const release = window.holdDialogFocus ? window.holdDialogFocus(back, back.querySelector('[data-tpl-close]')) : () => {};
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey); release(); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', async (e) => {
      if (e.target === back || e.target.closest('[data-tpl-close]')) { close(); return; }
      const sw = e.target.closest('[data-tpl-switch]');
      if (sw) { close(); openTemplate(sw.dataset.tplSwitch); return; }
      const dv = e.target.closest('[data-tpl-device]');
      if (dv) { view.device = dv.dataset.tplDevice; update(); return; }
      if (e.target.closest('[data-tpl-use]')) {
        if (view.mode === 'full' && !fresh) {
          const ok = await window.confirmModal(`Your pages are replaced with the <strong>${esc(t.name)}</strong> template's layout. Your live site doesn't change until you publish, and earlier published versions are kept.`, { title: 'Start again from this template?', confirmLabel: 'Start again', cancelLabel: 'Keep my pages' });
          if (!ok) return;
        }
        close();
        await apply([{ op: 'apply_template', templateId: t.id, mode: view.mode, keepColours: view.keepColours }], () => {
          state.panel = 'pages'; state.pageId = def().pages[0].id; state.previewPath = '/';
          state.note = { text: view.mode === 'full' ? `${t.name} is in place. Now let ${state.assistantName || 'your assistant'} write the words for your business — or edit any section yourself.` : `${t.name}'s design is in place.`, tone: 'ok' };
        });
      }
    });
    back.addEventListener('change', (e) => {
      if (e.target.name === 'tpl-mode') { view.mode = e.target.value; update(); }
      if (e.target.matches('[data-tpl-keep]')) { view.keepColours = e.target.checked; update(); }
    });
  }
  function openTemplateGallery() {
    const list = state.data.templates || [];
    document.getElementById('bms-tpl')?.remove();
    const back = document.createElement('div');
    back.id = 'bms-tpl';
    back.setAttribute('role', 'dialog');
    back.setAttribute('aria-modal', 'true');
    back.setAttribute('aria-label', 'Templates');
    back.style.cssText = 'position:fixed;inset:0;z-index:11000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:1rem;';
    back.innerHTML = `<div class="bg-white rounded-2xl shadow-xl w-full" style="max-width:1200px;max-height:92vh;display:flex;flex-direction:column">
      <div class="flex items-center justify-between gap-2 px-5 py-3 border-b border-gray-100"><div><p class="text-sm font-black text-gray-900">Templates</p><p class="text-xs text-gray-500">Shown with your name. Open one to see it full size.</p></div>
        <button type="button" data-tpl-close class="btn-secondary border px-3 py-1.5 text-xs font-bold rounded-lg">Close</button></div>
      <div class="p-5 overflow-y-auto" style="min-height:0"><div class="flex flex-wrap gap-4 justify-center">${list.map((t) => tplCard(t, 270)).join('')}</div></div></div>`;
    document.body.appendChild(back);
    const release = window.holdDialogFocus ? window.holdDialogFocus(back, back.querySelector('[data-tpl-close]')) : () => {};
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey); release(); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => {
      if (e.target === back || e.target.closest('[data-tpl-close]')) { close(); return; }
      const o = e.target.closest('[data-tpl-open]');
      if (o) { close(); openTemplate(o.dataset.tplOpen); }
    });
  }
  function designCard() {
    const t = def().theme;
    const colour = (k, label) => `<div><label class="block text-xs font-bold text-gray-700">${esc(label)}</label><input type="color" data-theme="${k}" value="${esc(t[k])}" class="w-full h-10 border border-gray-300 rounded-lg"></div>`;
    return card(`
      <p class="text-sm font-black text-gray-900">Design</p>
      <p class="text-xs text-gray-500 mb-3">Started from your brand kit. Text that would be hard to read on the background is refused.</p>
      <div class="grid gap-3 md:grid-cols-2">${colour('primaryColor', 'Main colour (buttons, links)')}${colour('textColor', 'Text colour')}${colour('backgroundColor', 'Background colour')}
        <div><label class="block text-xs font-bold text-gray-700">Lettering</label><select data-theme="font" class="${inputCls}">${(state.data.vocab.fonts || []).map(({ key, label }) => `<option value="${esc(key)}" ${t.font === key ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></div>
        <div><label class="block text-xs font-bold text-gray-700">Spacing</label><select data-theme="spacing" class="${inputCls}">${[['compact', 'Compact'], ['regular', 'Regular'], ['airy', 'Airy — lots of room']].map(([v, l]) => `<option value="${v}" ${(t.spacing || 'regular') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label class="block text-xs font-bold text-gray-700">Header</label><select data-theme="header" class="${inputCls}">${[['standard', 'Name on the left, menu on the right'], ['centered', 'Name centred above the menu']].map(([v, l]) => `<option value="${v}" ${(t.header || 'standard') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label class="block text-xs font-bold text-gray-700">Tint for alternate sections</label><div class="flex items-center gap-2"><input type="color" data-theme="accentColor" value="${esc(t.accentColor || '#e5e7eb')}" class="h-10 border border-gray-300 rounded-lg" style="width:64px">
          <label class="flex items-center gap-1 text-xs text-gray-600"><input type="checkbox" data-theme-accent-off ${t.accentColor ? '' : 'checked'}> Plain grey</label></div></div>
        <div><label class="block text-xs font-bold text-gray-700">Second colour (call-to-action buttons)</label><div class="flex items-center gap-2"><input type="color" data-theme="secondaryColor" value="${esc(t.secondaryColor || '#e5e7eb')}" class="h-10 border border-gray-300 rounded-lg" style="width:64px">
          <label class="flex items-center gap-1 text-xs text-gray-600"><input type="checkbox" data-theme-second-off ${t.secondaryColor ? '' : 'checked'}> None</label></div></div>
        <div><label class="block text-xs font-bold text-gray-700">Buttons</label><select data-theme="buttonStyle" class="${inputCls}">${[['solid', 'Filled'], ['outline', 'Outlined'], ['pill', 'Filled, fully rounded']].map(([v, l]) => `<option value="${v}" ${(t.buttonStyle || 'solid') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label class="block text-xs font-bold text-gray-700">Words on your main colour</label><select data-theme="primaryInk" class="${inputCls}">${[['auto', 'Automatic (white where it reads)'], ['text', 'Your text colour, where it reads']].map(([v, l]) => `<option value="${v}" ${(t.primaryInk || 'auto') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label class="block text-xs font-bold text-gray-700">Cards</label><select data-theme="cardStyle" class="${inputCls}">${[['bordered', 'Thin border'], ['shadow', 'Soft shadow'], ['flat', 'Flat, no border']].map(([v, l]) => `<option value="${v}" ${(t.cardStyle || 'bordered') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        ${[['headingColor', 'Heading colour', 'Same as text'], ['headerColor', 'Header colour', 'Same as background'], ['footerColor', 'Footer colour', 'Same as background']].map(([k, label, off]) => `<div><label class="block text-xs font-bold text-gray-700">${label}</label><div class="flex items-center gap-2"><input type="color" data-theme="${k}" value="${esc(t[k] || t.textColor || '#111827')}" class="h-10 border border-gray-300 rounded-lg" style="width:64px">
          <label class="flex items-center gap-1 text-xs text-gray-600"><input type="checkbox" data-theme-off="${k}" ${t[k] ? '' : 'checked'}> ${off}</label></div></div>`).join('')}
        <div><label class="block text-xs font-bold text-gray-700">Corners</label><select data-theme="radius" class="${inputCls}">${[['none', 'Square'], ['small', 'Slightly rounded'], ['medium', 'Rounded'], ['large', 'Very rounded']].map(([v, l]) => `<option value="${v}" ${t.radius === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="md:col-span-2"><p class="block text-xs font-bold text-gray-700">Logo</p>
          ${pictureHtml(t.logoAssetId ? { assetId: t.logoAssetId, url: '' } : (t.logoUrl ? { url: t.logoUrl } : null), { pick: 'data-site-logo-pick', clear: 'data-site-logo-clear' })}
          <details class="mt-1" ${!t.logoAssetId && t.logoUrl ? 'open' : ''}><summary class="text-xs text-gray-500 cursor-pointer">Use a web address instead</summary>
            <input data-theme="logoUrl" class="${inputCls} mt-1" placeholder="https://… logo address" value="${esc(t.logoAssetId ? '' : (t.logoUrl || ''))}"></details></div>
      </div>
      <div class="mt-4">${btn('data-site-theme-save', 'Save design', true)}</div>`);
  }

  // "What your website does" as questions in order (owner, 2026-11-10: ten ticks in one list gave no path
  // through). Each question's choices are the same features; a follow-up shows once an earlier answer
  // makes it relevant — opening hours when people visit or book, a menu when people visit. `needs` names
  // what reveals it ('visit' is the "people come to us" tick, the rest are feature keys). A choice that
  // hides is unticked, so what is saved is always what is on screen. Unknown keys go under "Anything else".
  const FEATURE_STEPS = [
    { q: 'How do customers buy from you or book?', hint: 'Tick any that fit. Tick none if people just get in touch.', keys: ['shop', 'bookings', 'stays'] },
    { q: 'Do customers come to you?', hint: 'A shop, café, salon, studio, venue or office people visit.', visit: true, keys: [['hours', ['visit', 'bookings']], ['menu', ['visit']]] },
    { q: 'What helps people choose you?', hint: 'Show your work and what others say.', keys: ['gallery', 'reviews', 'faq'] },
    { q: 'Anything else?', hint: 'Keep in touch with visitors, or list events and entries.', keys: ['signup', 'listings'] },
  ];
  function featuresCard(first) {
    const list = (state.data.vocab.features || []);
    const byKey = Object.fromEntries(list.map((f) => [f.key, f]));
    const placed = new Set();
    // "People come to us": ticked when what it reveals is already on.
    const visitOn = featureOn('hours') || featureOn('menu');
    const box = (key, needs) => {
      const f = byKey[key];
      if (!f) return '';
      placed.add(key);
      const on = featureOn(key);
      const shown = !needs || needs.some((n) => (n === 'visit' ? visitOn : featureOn(n)));
      return `<label class="flex items-center gap-2 text-xs text-gray-800"${needs ? ` data-site-feature-needs="${esc(needs.join(' '))}"` : ''}${shown ? '' : ' hidden style="display:none"'}><input type="checkbox" data-site-feature="${esc(f.key)}" ${on && shown ? 'checked' : ''}> ${esc(f.label)}</label>`;
    };
    const steps = FEATURE_STEPS.map((st, i) => {
      const boxes = st.keys.map((k) => (Array.isArray(k) ? box(k[0], k[1]) : box(k))).join('');
      const visit = st.visit ? `<label class="flex items-center gap-2 text-xs font-bold text-gray-800"><input type="checkbox" data-site-visit ${visitOn ? 'checked' : ''}> Yes, people come to us</label>` : '';
      return `<fieldset class="border-t border-gray-100 pt-3 mt-3"><legend class="text-xs font-black text-gray-900"><span class="text-gray-400">${i + 1}.</span> ${esc(st.q)}</legend>
        <p class="text-xs text-gray-500 mt-0.5">${esc(st.hint)}</p>
        <div class="grid gap-2 sm:grid-cols-2 mt-2">${visit}${boxes}</div></fieldset>`;
    }).join('');
    const rest = list.filter((f) => !placed.has(f.key));
    const more = rest.length ? `<fieldset class="border-t border-gray-100 pt-3 mt-3"><legend class="text-xs font-black text-gray-900">More</legend><div class="grid gap-2 sm:grid-cols-2 mt-2">${rest.map((f) => box(f.key)).join('')}</div></fieldset>` : '';
    return card(`
      <p class="text-sm font-black text-gray-900">${first ? 'First, choose what your website does' : 'What your website does'}</p>
      <p class="text-xs text-gray-500 mt-1">Answer in order — the next options appear as they become relevant. What you leave off is hidden here, ${esc(state.assistantName || 'your assistant')} won't suggest it, and its tab disappears. You can switch it back on any time.</p>
      <div data-site-features-form>${steps}${more}</div>
      <div class="mt-4">${btn('data-site-features-save', first ? 'Use these' : 'Save', true)}</div>`, first ? 'border-emerald-200' : '');
  }
  /** Show each follow-up only while what it needs is ticked; a hidden one is unticked (featuresCard). */
  function syncFeatureReveal(form) {
    if (!form) return;
    const ticked = (name) => !!form.querySelector(name === 'visit' ? '[data-site-visit]:checked' : `[data-site-feature="${CSS.escape(name)}"]:checked`);
    form.querySelectorAll('[data-site-feature-needs]').forEach((row) => {
      const show = row.dataset.siteFeatureNeeds.split(' ').some(ticked);
      row.hidden = !show;
      row.style.display = show ? '' : 'none';
      if (!show) { const cb = row.querySelector('input'); if (cb) cb.checked = false; }
    });
  }
  document.addEventListener('change', (e) => {
    const form = e.target.closest && e.target.closest('[data-site-features-form]');
    if (form && e.target.matches('[data-site-visit], [data-site-feature]')) syncFeatureReveal(form);
  });

  /** The Blog Assistant's posts on the site (site-blog.ts): a switch and the menu label — the posts are written there. */
  function blogCard() {
    const b = def().settings.blog || { enabled: false, menuLabel: 'Blog' };
    const n = (state.data.blog || {}).published || 0;
    return card(`
      <p class="text-sm font-black text-gray-900">Blog</p>
      <p class="text-xs text-gray-500 mt-1">Show the posts your Blog Assistant publishes on this website, at <strong>/blog</strong>, with a menu entry. Each post gets its own page in your site's design. New posts appear on their own — there's no code to paste. ${n ? `Published so far: ${n} post${n === 1 ? '' : 's'}.` : 'Nothing published by your Blog Assistant yet.'}</p>
      <label class="flex items-center gap-2 text-xs text-gray-800 mt-3"><input type="checkbox" data-site-blog-on ${b.enabled ? 'checked' : ''}> Show my blog on this website</label>
      <label class="block text-xs font-bold text-gray-700 mt-3">Menu label</label><input data-site-blog-label class="${inputCls}" maxlength="30" value="${esc(b.menuLabel || 'Blog')}">
      <p class="text-xs text-gray-500 mt-2">To show your newest posts on another page too, add a "Latest blog posts" section to it.</p>
      <div class="mt-3">${btn('data-site-blog-save', 'Save blog', true)}</div>`);
  }

  function detailsPanel() {
    const s = def().settings;
    const f = (k, label, v) => `<div><label class="block text-xs font-bold text-gray-700">${esc(label)}</label><input data-setting="${k}" class="${inputCls}" value="${esc(v || '')}"></div>`;
    return featuresCard(false) + blogCard() + card(`
      <p class="text-sm font-black text-gray-900 mb-3">Business details</p>
      <p class="text-xs text-gray-500 mb-3">Shown in your footer and given to search engines and AI assistants so they know who you are and where you work.</p>
      <div class="grid gap-3 md:grid-cols-2">${f('siteName', 'Business name', s.siteName)}${f('locality', 'Town or city', s.locality)}${f('email', 'Email', s.email)}${f('phone', 'Phone', s.phone)}
        <div><label class="block text-xs font-bold text-gray-700">Kind of business</label><select data-setting="businessType" class="${inputCls}">${[['Organization', 'Business'], ['LocalBusiness', 'Local business'], ['ProfessionalService', 'Professional service'], ['Store', 'Shop']].map(([v, l]) => `<option value="${v}" ${s.businessType === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      </div>
      <label class="block text-xs font-bold text-gray-700 mt-3">Site description (search results)</label><textarea data-setting="description" rows="2" class="${inputCls}">${esc(s.description || '')}</textarea>
      <label class="block text-xs font-bold text-gray-700 mt-3">Your social profiles (one address per line — Instagram, Facebook, LinkedIn, X, TikTok, YouTube…)</label><textarea data-site-social rows="2" class="${inputCls}" placeholder="https://www.instagram.com/yourname">${esc((s.socialLinks || []).join('\n'))}</textarea>
      <label class="block text-xs font-bold text-gray-700 mt-3">Picture shown when someone shares your link (best at 1200 × 630)</label>
      ${pictureHtml(s.shareImage, { pick: 'data-site-share-pick', clear: 'data-site-share-clear' })}
      ${(def().redirects || []).length ? `<p class="block text-xs font-bold text-gray-700 mt-3">Old addresses that forward here</p><p class="text-xs text-gray-500">From your old site, so links and search results that point at them still arrive.</p><ul class="mt-1 space-y-1">${def().redirects.map((r, i) => `<li class="text-xs text-gray-700 flex items-center gap-2"><span>${esc(r.from)} → ${esc(r.to)}</span>${btn(`data-site-redirect-remove="${i}"`, 'Remove')}</li>`).join('')}</ul>` : ''}
      <label class="block text-xs font-bold text-gray-700 mt-3">Footer text</label>${fmtBar()}<textarea data-site-footer rows="2" class="${inputCls}">${esc(def().footer.text || '')}</textarea>
      <div class="mt-4">${btn('data-site-details-save', 'Save details', true)}</div>`);
  }

  function enquiriesPanel() {
    const list = state.enquiries;
    if (!list) return card('<p class="text-sm text-gray-500 text-center">Loading enquiries…</p>');
    if (!list.length) return card(`<p class="text-sm font-black text-gray-900">Enquiries</p><p class="text-xs text-gray-500 mt-1">Messages people send from a contact form on your site appear here, and in your email. Add a "Contact form" section to a page to start receiving them.</p>`);
    const shown = list.slice(0, state.enquiryShown);
    return card(`
      <p class="text-sm font-black text-gray-900">Enquiries</p>
      <p class="text-xs text-gray-500 mt-1 mb-3">Sent from the contact forms on your site. Each one was also emailed to you — reply to them directly. Anyone who ticked "Send me news and offers" is added to your Audience; anyone else only if they tell you they'd like your emails.</p>
      <ul class="space-y-2">${shown.map((q) => `
        <li class="border ${q.status === 'new' ? 'border-emerald-200' : 'border-gray-200'} rounded-lg p-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-xs font-bold text-gray-900">${esc(q.name)} ${q.status === 'new' ? '<span class="text-xs font-bold text-emerald-800">· New</span>' : ''}</p>
            <p class="text-xs text-gray-500">${esc(new Date(q.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}${q.pagePath ? ` · ${esc(q.pagePath)}` : ''}</p>
          </div>
          <p class="text-xs text-gray-600 mt-1"><a class="underline" href="mailto:${esc(q.email)}">${esc(q.email)}</a>${q.phone ? ` · <a class="underline" href="tel:${esc(q.phone)}">${esc(q.phone)}</a>` : ''}</p>
          <p class="text-xs text-gray-800 mt-2" style="white-space:pre-wrap">${esc(q.message)}</p>
          <div class="mt-2 flex flex-wrap items-center gap-2">${btn(`data-site-enquiry="${esc(q.id)}" data-done="${q.status === 'new' ? '1' : '0'}"`, q.status === 'new' ? 'Mark as dealt with' : 'Mark as new')}
            ${q.audienceStatus === 'subscribed' ? '<span class="text-xs font-bold text-green-700">In your Audience</span>'
              : q.audienceStatus ? `<span class="text-xs text-gray-500">In your Audience · ${esc(q.audienceStatus)}</span>`
              : btn(`data-site-enquiry-audience="${esc(q.id)}"`, 'Add to Audience')}
            ${window._clientsOn ? btn(`data-site-make-client="enquiries" data-id="${esc(q.id)}"`, 'Make a client') : ''}</div>
        </li>`).join('')}</ul>
      ${list.length > shown.length ? `<div class="mt-3">${btn('data-site-enquiries-more', `Show more (${list.length - shown.length})`)}</div>` : ''}`);
  }


  // ── Listings (docs/website-types-plan.md §4; site-listings.ts) ─────────────
  // The workspace's own events and directory entries, shown by any listings section. Visitors' entries
  // wait here for "Approve" or "Decline" and never appear on the site before that.
  const LAPI = '/.netlify/functions/site-listings';
  async function lcall(method, body, query = '') {
    const res = await fetch(`${LAPI}${query}`, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status}).`);
    return data;
  }
  async function loadListings() {
    try { state.listings = await lcall('GET'); }
    catch (err) { state.listings = { listings: [], pending: 0, categories: [], error: err.message }; }
    paintTabBadges();
    rerender();
  }
  /** The tab shows once the site lists things: the feature chosen, or a listings section on a page. */
  const listingsOn = () => !!(def() && ((def().settings.features || []).includes('listings') || def().pages.some((p) => p.sections.some((x) => x.type === 'listings'))));
  const todayUk = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  function whenOf(l) {
    if (!l.startsOn) return '';
    const d = (x) => new Date(`${x}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    if (l.endsOn && l.endsOn !== l.startsOn) return `${d(l.startsOn)}${l.startTime ? `, ${l.startTime}` : ''} – ${d(l.endsOn)}${l.endTime ? `, ${l.endTime}` : ''}`;
    return `${d(l.startsOn)}${l.startTime ? `, ${l.startTime}${l.endTime ? `–${l.endTime}` : ''}` : ''}`;
  }
  function listingRow(l, waiting) {
    const thumb = l.imageAssetId && thumbOf(l.imageAssetId) ? thumbHtml(thumbOf(l.imageAssetId), false, 56, 42) : '';
    return `<li class="border ${waiting ? 'border-amber-300 bg-amber-50/40' : 'border-gray-200'} rounded-lg p-3 flex gap-3 items-start">
      ${thumb}
      <div class="min-w-0 flex-1">
        <p class="text-sm font-bold text-gray-900">${esc(l.title)}${l.status === 'hidden' ? ' <span class="text-xs font-bold text-gray-500">· Hidden</span>' : ''}</p>
        <p class="text-xs text-gray-600">${[whenOf(l), l.location, l.category].filter(Boolean).map(esc).join(' · ')}</p>
        ${l.summary ? `<p class="text-xs text-gray-700 mt-1">${esc(l.summary)}</p>` : ''}
        ${waiting ? `<p class="text-xs text-gray-500 mt-1">Sent in by ${esc(l.submitterName || 'a visitor')}${l.submitterEmail ? ` · <a class="underline" href="mailto:${esc(l.submitterEmail)}">${esc(l.submitterEmail)}</a>` : ''}</p>` : ''}
        <div class="mt-2 flex flex-wrap gap-2">${waiting
          ? `${btn(`data-listing-decide="approve" data-id="${l.id}"`, 'Approve', true)}${btn(`data-listing-decide="decline" data-id="${l.id}"`, 'Decline')}${btn(`data-listing-edit="${l.id}"`, 'Edit')}`
          : `${btn(`data-listing-edit="${l.id}"`, 'Edit')}${btn(`data-listing-show="${l.status === 'hidden' ? 'published' : 'hidden'}" data-id="${l.id}"`, l.status === 'hidden' ? 'Show' : 'Hide')}${btn(`data-listing-delete="${l.id}"`, 'Delete')}`}</div>
      </div></li>`;
  }
  function listingFormHtml() {
    const l = state.listingEdit;
    const event = l.kind !== 'entry';
    const cats = (state.listings && state.listings.categories) || [];
    const f = (k) => esc(l[k] == null ? '' : l[k]);
    const lbl = (t) => `<label class="block text-xs font-bold text-gray-700 mt-3">${t}</label>`;
    return card(`<form data-listing-form>
      <div class="flex items-center justify-between"><p class="text-sm font-black text-gray-900">${l.id ? 'Edit' : 'Add a listing'}</p>${btn('data-listing-cancel', 'Cancel')}</div>
      <fieldset class="mt-2"><legend class="text-xs font-bold text-gray-700">What is it?</legend>
        <label class="inline-flex items-center gap-2 text-xs mr-4 mt-1"><input type="radio" name="l-kind" value="event" ${event ? 'checked' : ''} data-listing-kind> An event (it has a date)</label>
        <label class="inline-flex items-center gap-2 text-xs mt-1"><input type="radio" name="l-kind" value="entry" ${event ? '' : 'checked'} data-listing-kind> An entry (a place, a person, a job…)</label></fieldset>
      ${lbl('Name <span class="text-red-500">*</span>')}<input name="l-title" class="${inputCls}" maxlength="120" value="${f('title')}" required>
      ${event ? `<div class="grid gap-2 sm:grid-cols-2">
        <div>${lbl('Date <span class="text-red-500">*</span>')}<input type="date" name="l-startsOn" class="${inputCls}" value="${f('startsOn')}"></div>
        <div>${lbl('Last day (if it runs over several days)')}<input type="date" name="l-endsOn" class="${inputCls}" value="${f('endsOn')}"></div>
        <div>${lbl('Starts at')}<input type="time" name="l-startTime" class="${inputCls}" value="${f('startTime')}"></div>
        <div>${lbl('Ends at')}<input type="time" name="l-endTime" class="${inputCls}" value="${f('endTime')}"></div></div>` : ''}
      ${lbl('Where')}<input name="l-location" class="${inputCls}" maxlength="160" value="${f('location')}" placeholder="${event ? 'e.g. Ermoupoli harbour' : 'e.g. 12 High Street, Leeds'}">
      ${lbl('Category')}<input name="l-category" class="${inputCls}" maxlength="40" value="${f('category')}" list="listing-cats" placeholder="e.g. Music"><datalist id="listing-cats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      ${lbl('In a sentence')}<input name="l-summary" class="${inputCls}" maxlength="300" value="${f('summary')}">
      ${lbl('More about it')}${fmtBar()}<textarea name="l-body" rows="4" class="${inputCls}" maxlength="5000">${f('body')}</textarea>
      <div class="grid gap-2 sm:grid-cols-2">
        <div>${lbl('A link (tickets, website, email)')}<input name="l-linkUrl" class="${inputCls}" maxlength="500" value="${f('linkUrl')}" placeholder="https://…"></div>
        <div>${lbl('Text on its button')}<input name="l-linkLabel" class="${inputCls}" maxlength="40" value="${f('linkLabel')}" placeholder="${event ? 'Get tickets' : 'Visit'}"></div></div>
      ${lbl('Picture')}<div class="flex items-center gap-2 mt-1">${l.imageAssetId && thumbOf(l.imageAssetId) ? thumbHtml(thumbOf(l.imageAssetId), false, 64, 48) : ''}
        ${btn('data-listing-picture', l.imageAssetId ? 'Change picture' : 'Choose picture')}${l.imageAssetId ? btn('data-listing-picture-remove', 'Remove') : ''}</div>
      ${l.imageAssetId ? `${lbl('What the picture shows <span class="text-red-500">*</span>')}<input name="l-imageAlt" class="${inputCls}" maxlength="200" value="${f('imageAlt')}">` : ''}
      ${state.listingError ? `<p class="text-xs font-semibold text-red-600 mt-2" role="alert">${esc(state.listingError)}</p>` : ''}
      <div class="mt-4">${btn('data-listing-save', l.id ? 'Save' : 'Add it', true)}</div>
    </form>`);
  }
  /** What is typed into the listing form, kept across a repaint. */
  function readListingForm() {
    const form = document.querySelector('[data-listing-form]');
    if (!form || !state.listingEdit) return state.listingEdit;
    const v = (k) => { const el = form.querySelector(`[name="l-${k}"]`); return el ? el.value : undefined; };
    const kind = (form.querySelector('[name="l-kind"]:checked') || {}).value || state.listingEdit.kind;
    const out = { ...state.listingEdit, kind };
    for (const k of ['title', 'startsOn', 'endsOn', 'startTime', 'endTime', 'location', 'category', 'summary', 'body', 'linkUrl', 'linkLabel', 'imageAlt']) { const x = v(k); if (x !== undefined) out[k] = x; }
    return out;
  }
  function listingsPanel() {
    const L = state.listings;
    if (!L) return card('<p class="text-sm text-gray-500 text-center">Loading listings…</p>');
    const all = L.listings || [];
    const waiting = all.filter((l) => l.status === 'pending');
    const today = todayUk();
    const events = all.filter((l) => l.status !== 'pending' && l.kind === 'event');
    const coming = events.filter((l) => (l.endsOn || l.startsOn || '') >= today).sort((a, b) => `${a.startsOn}${a.startTime || ''}`.localeCompare(`${b.startsOn}${b.startTime || ''}`));
    const past = events.filter((l) => (l.endsOn || l.startsOn || '') < today);
    const entries = all.filter((l) => l.status !== 'pending' && l.kind === 'entry').sort((a, b) => a.title.localeCompare(b.title));
    const section = (title, list, note) => (list.length ? `<p class="text-xs font-black text-gray-700 uppercase tracking-wider mt-4">${title} (${list.length})</p>${note ? `<p class="text-xs text-gray-500">${note}</p>` : ''}<ul class="space-y-2 mt-2">${list.map((l) => listingRow(l, false)).join('')}</ul>` : '');
    const noSection = !def().pages.some((p) => p.sections.some((x) => x.type === 'listings'));
    return `${state.listingEdit ? listingFormHtml() : ''}
      ${card(`<div class="flex flex-wrap items-center justify-between gap-2"><p class="text-sm font-black text-gray-900">Listings</p>${state.listingEdit ? '' : btn('data-listing-new', '+ Add a listing', true)}</div>
      <p class="text-xs text-gray-500 mt-1">Your events and directory entries. They show on your website wherever a page has a "Listings" section, each with its own page${''} — events also get "Add to calendar". You can ask ${esc(state.assistantName || 'your assistant')} in the chat to add them too.</p>
      ${noSection ? `<p class="text-xs font-semibold text-amber-800 mt-2">None of your pages has a Listings section yet, so these don't show on your site. Add one on the Website tab (Pages ▸ Add a section ▸ Listings).</p>` : ''}
      ${L.error ? `<p class="text-xs font-semibold text-red-600 mt-2">${esc(L.error)}</p>` : ''}
      ${waiting.length ? `<p class="text-xs font-black text-amber-800 uppercase tracking-wider mt-4">Waiting for you (${waiting.length})</p><p class="text-xs text-gray-500">Sent in by visitors. Nothing appears on your site until you approve it.</p><ul class="space-y-2 mt-2">${waiting.map((l) => listingRow(l, true)).join('')}</ul>` : ''}
      ${section('Coming up', coming)}
      ${section('Entries', entries)}
      ${past.length ? `<details class="mt-4"><summary class="text-xs font-black text-gray-700 uppercase tracking-wider cursor-pointer">Past events (${past.length})</summary><p class="text-xs text-gray-500 mt-1">No longer on your site unless a section shows past events too.</p><ul class="space-y-2 mt-2">${past.map((l) => listingRow(l, false)).join('')}</ul></details>` : ''}
      ${!all.length ? `<p class="text-sm text-gray-500 mt-4">Nothing here yet. Press "Add a listing", or tell ${esc(state.assistantName || 'your assistant')} about your events in the chat.</p>` : ''}`)}`;
  }

  // ── Orders (step 3c) ───────────────────────────────────────────────────────
  const money = (pence, cur) => (String(cur || 'gbp').toLowerCase() === 'gbp' ? `£${(pence / 100).toFixed(2).replace(/\.00$/, '')}` : `${(pence / 100).toFixed(2)} ${String(cur).toUpperCase()}`);

  function paymentsCard() {
    const p = state.data.payments || {};
    if (p.chargesEnabled) {
      return card(`${state.paymentsNotice && state.paymentsNotice.tone === 'ok' ? `<p class="text-xs font-semibold text-green-700 mb-2" role="status">✓ ${esc(state.paymentsNotice.text)}</p>` : ''}<p class="text-sm font-black text-gray-900">Payments: connected</p>
        <p class="text-xs text-gray-500 mt-1">Your Stripe account is connected, so Buy buttons on your products show on your live site. Buyers pay you directly — Be More Swan takes no fee. Refunds, payouts and receipts are in your <a class="underline" href="https://dashboard.stripe.com" target="_blank" rel="noopener">Stripe dashboard</a>.</p>`, 'border-green-200');
    }
    const action = p.canConnect
      ? btn('data-site-connect', p.connected ? 'Finish setting up Stripe' : 'Connect Stripe', true)
      : '<p class="text-xs font-semibold text-gray-700 mt-2">Ask your workspace owner or an admin to connect Stripe.</p>';
    return card(`<p class="text-sm font-black text-gray-900">Take payments on your site</p>
      <p class="text-xs text-gray-500 mt-1">${p.connected
        ? 'Stripe still needs a few details before you can take payments. Pick up where you left off — it takes a few minutes.'
        : 'Connect a Stripe account to show Buy buttons on the products on your site. You are the seller: the money goes straight to your Stripe account, and Be More Swan takes no fee. Stripe charges its usual card fees. Prices are in pounds.'}</p>
      ${p.canConnect ? (() => {
        // Stripe asks for the business's website during sign-up — have it ready (2026-10-16 feedback).
        const site = state.data.site || {};
        return site.status === 'published' && site.url
          ? `<p class="text-xs text-gray-700 mt-2"><strong>Have this ready:</strong> Stripe asks for your website. Give it <span class="font-semibold">${esc(site.url)}</span>.</p>`
          : '<p class="text-xs text-amber-800 mt-2"><strong>Before you start:</strong> Stripe asks for your website. Publish your site first (above) so you have its address, or use another website you already have.</p>';
      })() : ''}
      <div class="mt-3">${action}</div>
      ${state.paymentsError ? `<p class="text-xs font-semibold text-red-600 mt-2" role="alert">${esc(state.paymentsError)}</p>` : ''}
      ${state.paymentsNotice && state.paymentsNotice.tone !== 'ok' ? `<p class="text-xs font-semibold text-amber-800 mt-2" role="status">${esc(state.paymentsNotice.text)}</p>` : ''}`);
  }

  // Delivery & returns details (online shop Phase 0, shop-settings.ts): what UK law needs a buyer to
  // see before paying. Buy buttons stay hidden until the required ones are filled in. Same server
  // action as the chat's shop_settings card.
  function shopSettingsCard() {
    const p = state.data.payments || {};
    const s = p.shop || {};
    const missing = p.shopMissing || [];
    const ex = p.exceptions || {};
    const canEdit = !!p.canConnect;
    const site = state.data.site || {};
    const ro = canEdit ? '' : 'disabled';
    const field = (key, label, value, opts = {}) => {
      const common = `data-shop-field="${key}" ${ro} class="${inputCls} w-full mt-1" ${opts.max ? `maxlength="${opts.max}"` : ''} ${opts.placeholder ? `placeholder="${esc(opts.placeholder)}"` : ''}`;
      return `<label class="block text-xs font-bold text-gray-700 mt-3">${esc(label)}${opts.required ? ' <span class="text-red-600" aria-hidden="true">*</span>' : ''}${opts.hint ? `<span class="block font-normal text-gray-500">${esc(opts.hint)}</span>` : ''}
        ${opts.area ? `<textarea ${common} rows="${opts.rows || 3}">${esc(value || '')}</textarea>` : `<input ${common} type="${opts.type || 'text'}" value="${esc(value == null ? '' : value)}">`}</label>`;
    };
    const ready = !missing.length;
    const body = `
      ${field('traderName', 'Business or trading name', s.traderName, { required: true, max: 120 })}
      ${field('traderAddress', 'Business address', s.traderAddress, { required: true, area: true, max: 400, hint: 'A real address buyers can write to — the law asks for it. A PO box is not enough.' })}
      ${field('contactEmail', 'Email for customers', s.contactEmail, { required: true, type: 'email', max: 200 })}
      ${field('contactPhone', 'Phone (optional)', s.contactPhone, { max: 40 })}
      ${field('deliveryText', 'How and when you deliver', s.deliveryText, { required: true, area: true, max: 600, placeholder: 'e.g. Royal Mail Tracked 48, usually 2–3 working days after you order. Free collection from our shop by arrangement.' })}
      ${field('vatNumber', 'VAT number (only if you are VAT registered)', s.vatNumber, { max: 20 })}
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
        ${field('returnsDays', 'Days buyers have to cancel', s.returnsDays || 14, { type: 'number', hint: 'At least 14 — the law\'s minimum.' })}
        <label class="block text-xs font-bold text-gray-700 mt-3">Who pays return postage<span class="block font-normal text-gray-500">When a buyer changes their mind.</span>
          <select data-shop-field="returnPostage" ${ro} class="${inputCls} w-full mt-1"><option value="buyer" ${s.returnPostage !== 'seller' ? 'selected' : ''}>The buyer</option><option value="seller" ${s.returnPostage === 'seller' ? 'selected' : ''}>We do</option></select></label>
      </div>
      <fieldset class="mt-3"><legend class="text-xs font-bold text-gray-700">Things that can't be returned for a change of mind <span class="font-normal text-gray-500">(tick any you sell)</span></legend>
        ${Object.keys(ex).map((k) => `<label class="flex items-start gap-2 text-xs text-gray-700 mt-1"><input type="checkbox" data-shop-ex="${esc(k)}" ${ro} ${(s.exceptions || []).includes(k) ? 'checked' : ''} class="mt-0.5"> ${esc(ex[k])}</label>`).join('')}
        <p class="text-xs text-gray-500 mt-1">Faulty items can always be returned.</p></fieldset>
      ${field('extraTerms', 'Anything else buyers should know (optional)', s.extraTerms, { area: true, max: 2000 })}
      ${canEdit ? `<div class="mt-4 flex flex-wrap items-center gap-2">${btn('data-shop-save', 'Save details', true)}${state.shopSaved ? `<span class="text-xs font-semibold text-green-700" role="status">${esc(state.shopSaved)}</span>` : ''}</div>` : '<p class="text-xs font-semibold text-gray-700 mt-3">Only the workspace owner or an admin can change these.</p>'}
      ${state.shopError ? `<p class="text-xs font-semibold text-red-600 mt-2" role="alert">${esc(state.shopError)}</p>` : ''}`;
    const head = `<p class="text-sm font-black text-gray-900">Delivery &amp; returns</p>
      <p class="text-xs text-gray-500 mt-1">${ready
        ? `Buyers see these on your <strong>Delivery &amp; returns</strong> page, beside the Pay button, and in the email we send them after they buy.${site.status === 'published' && site.url ? ` <a class="underline" href="${esc(site.url.replace(/\/$/, ''))}/delivery-returns" target="_blank" rel="noopener">See your page</a>.` : ''}`
        : `<span class="text-amber-800 font-semibold">Buy buttons stay hidden until these are filled in:</span> ${esc(missing.join(', '))}. The law says buyers must see who they're buying from and their right to cancel before they pay.`}</p>`;
    return card(ready
      ? `<details ${state.shopOpen ? 'open' : ''} data-shop-details><summary class="cursor-pointer">${head}<span class="text-xs font-bold text-gray-700 underline">Change details</span></summary>${body}</details>`
      : `${head}${body}`, ready ? '' : 'border-amber-200');
  }

  // Kept the same as site-shop.ts CONFIRMATION_NOT_SENT_LINE (a test checks).
  const SITE_CONFIRM_NOT_SENT = 'No order confirmation reached the buyer from your address (or we couldn\'t confirm it went). Please email them one yourself: what they bought, the price, your business details and their 14 days to cancel.';
  function ordersPanel() {
    const list = state.orders;
    const top = paymentsCard() + shopSettingsCard();
    if (!list) return top + card('<p class="text-sm text-gray-500 text-center">Loading orders…</p>');
    if (!list.length) return top + card('<p class="text-sm font-black text-gray-900">Orders</p><p class="text-xs text-gray-500 mt-1">When someone buys from your site, the order appears here and in your email.</p>');
    const shown = list.slice(0, state.orderShown);
    return top + card(`
      <p class="text-sm font-black text-gray-900">Orders</p>
      <ul class="space-y-2 mt-3">${shown.map((o) => {
        const a = o.shippingAddress && o.shippingAddress.address;
        const addr = a ? [o.shippingAddress.name, a.line1, a.line2, a.city, a.postal_code].filter(Boolean).join(', ') : '';
        const refundNote = o.status === 'refunded' ? '<span class="text-xs font-bold text-gray-600">· Refunded</span>'
          : o.refundedAmount > 0 ? `<span class="text-xs font-bold text-gray-600">· ${esc(money(o.refundedAmount, o.currency))} refunded</span>` : '';
        return `<li class="border ${o.status === 'paid' ? 'border-emerald-200' : 'border-gray-200'} rounded-lg p-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-xs font-bold text-gray-900">${esc(o.quantity)} × ${esc(o.itemName)} · ${esc(money(o.amountTotal, o.currency))} ${o.status === 'paid' ? '<span class="text-xs font-bold text-emerald-800">· New</span>' : o.status === 'posted' ? '<span class="text-xs font-bold text-gray-700">· Posted</span>' : ''} ${refundNote}</p>
            <p class="text-xs text-gray-500">${esc(new Date(o.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</p>
          </div>
          <p class="text-xs text-gray-600 mt-1">${esc(o.customerName || '')}${o.customerEmail ? ` · <a class="underline" href="mailto:${esc(o.customerEmail)}">${esc(o.customerEmail)}</a>` : ''}</p>
          ${o.confirmationNotSent ? `<p class="text-xs font-semibold text-amber-800 mt-1" data-order-not-confirmed>⚠️ ${esc(SITE_CONFIRM_NOT_SENT)}</p>` : ''}
          ${addr ? `<p class="text-xs text-gray-600 mt-1">Deliver to: ${esc(addr)}</p>` : ''}
          ${o.status === 'refunded' ? '' : `<div class="mt-2">${btn(`data-site-order="${esc(o.id)}" data-done="${o.status === 'done' ? '0' : '1'}"`, o.status === 'done' ? 'Mark as new' : 'Mark as dealt with')}</div>`}
        </li>`;
      }).join('')}</ul>
      ${list.length > shown.length ? `<div class="mt-3">${btn('data-site-orders-more', `Show more (${list.length - shown.length})`)}</div>` : ''}`);
  }

  async function loadOrders() {
    try { state.orders = (await post({ action: 'orders', assistantId: state.assistantId })).orders || []; }
    catch (err) { state.orders = []; state.note = { text: err.message, tone: 'error' }; }
    rerender();
  }

  // ── Bookings (bookings.ts) ─────────────────────────────────────────────────
  const BOOKING_TONE = { awaiting_payment: ['Paying the deposit…', 'text-gray-500'], pending: ['Waiting for you', 'text-emerald-800'], confirmed: ['Confirmed', 'text-green-700'], declined: ['Declined', 'text-gray-500'], cancelled: ['Cancelled', 'text-gray-500'] };
  // The booking link of its own (site-booking-page.ts; docs/booking-calendly-gaps-plan.md A): this
  // site's address + /book, live even before the site is published. Links per service and per
  // person, and a button for any other website (a plain link — no embed, no script).
  // A QR code to print, for a link THEY choose (qr-link.ts; owner 2026-11-11): the booking link by default
  // (else the suggested link — their offer or website), and any other link they type instead.
  function qrBlock() {
    const q = (state.data.booking || {}).qr;
    if (!q) return '';
    const drawn = state.qrDrawn || { url: q.defaultUrl, svg: q.svg, png: q.png };
    const isDefault = drawn.url === q.defaultUrl;
    const svgHref = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawn.svg)}`;
    return `<details class="mt-2" ${state.qrOpen ? 'open' : ''} data-site-qr-details><summary class="text-xs font-bold text-gray-700 cursor-pointer">A QR code to print</summary>
      <p class="text-xs text-gray-500 mt-1">For your counter, a flyer or the window. It opens ${isDefault ? esc(q.defaultLabel) : 'the link below'} — change the link if you want it to open something else.</p>
      <label class="block text-xs font-bold text-gray-700 mt-2">Link the QR code opens
        <span class="flex flex-wrap items-center gap-2 mt-1"><input data-site-qr-url type="url" maxlength="500" value="${esc(state.qrTyped != null ? state.qrTyped : drawn.url)}" class="${inputCls} flex-1 min-w-0" aria-label="Link the QR code opens">
        ${btn('data-site-qr-make', 'Make QR code', true)}</span></label>
      ${!isDefault ? `<p class="text-xs text-gray-500 mt-1">${btn('data-site-qr-reset', `Use ${esc(q.defaultLabel)} again`)}</p>` : ''}
      <img src="${svgHref}" alt="QR code for ${esc(drawn.url)}" width="160" height="160" class="mt-2 border border-gray-200 rounded">
      <p class="text-xs text-gray-500 mt-1 break-all">Opens ${esc(drawn.url)}</p>
      <div class="flex flex-wrap gap-2 mt-2"><a class="btn-secondary border sb-tap px-3 py-1.5 text-xs font-bold rounded-lg inline-block" download="qr-code.svg" href="${svgHref}">Download for print (SVG)</a>
        ${drawn.png ? `<a class="btn-secondary border sb-tap px-3 py-1.5 text-xs font-bold rounded-lg inline-block" download="qr-code.png" href="${esc(drawn.png)}">Download as a picture (PNG)</a>` : ''}</div></details>`;
  }

  function bookingLinkCard() {
    const b = state.data.booking || {};
    const site = state.data.site || {};
    if (!b.link) {
      const why = b.needsAddress ? 'Choose your website\'s address on the Website tab (under Publish) — your booking link uses it. You don\'t need to publish.'
        : !b.ready ? 'Set your opening hours first.'
        : 'Add a service with a length in Products &amp; Services, a table under Bookings, or a class date below.';
      return card(`<p class="text-sm font-black text-gray-900">Your booking link</p><p class="text-xs text-gray-500 mt-1">A link to share anywhere — your email signature, Instagram bio, messages. ${why}</p>${qrBlock()}`);
    }
    const link = b.link;
    const services = (b.services || []);
    const people = (b.resources || []).filter((r) => r.kind !== 'table');
    const row = (label, url) => `<li class="flex flex-wrap items-center justify-between gap-2"><span class="text-xs text-gray-800">${esc(label)}</span><span class="flex items-center gap-1">${btn(`data-site-copy="${esc(url)}"`, 'Copy link')}</span></li>`;
    const perService = services.length > 1 || people.length > 1 ? `<details class="mt-3"><summary class="text-xs font-bold text-gray-700 cursor-pointer">A link for one service or one person</summary>
      <ul class="space-y-1.5 mt-2">${services.map((x) => row(x.name, `${link}?svc=${x.id}`)).join('')}${people.map((r) => row(`With ${r.name}`, `${link}?res=${r.id}`)).join('')}</ul></details>` : '';
    const snippet = `<a href="${link}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#111827;color:#ffffff;font-weight:700;text-decoration:none">Book now</a>`;
    const videoNoLink = services.some((x) => x.meetingLocation === 'video') && !b.meetingUrl && !people.some((r) => r.hasMeetingUrl);
    return card(`<p class="text-sm font-black text-gray-900">Your booking link</p>
      <p class="text-xs text-gray-500 mt-1">Share it anywhere — your email signature, Instagram bio, messages.${site.status === 'published' ? '' : ' Your website isn\'t published yet, so this address shows only your booking pages.'}</p>
      <div class="flex flex-wrap items-center gap-2 mt-2"><input readonly value="${esc(link)}" aria-label="Your booking link" class="flex-1 min-w-0 px-3 py-2 rounded-lg border border-gray-300 text-xs bg-gray-50">
        ${btn(`data-site-copy="${esc(link)}"`, 'Copy link', true)}<a class="btn-secondary border sb-tap px-3 py-1.5 text-xs font-bold rounded-lg" href="${esc(link)}" target="_blank" rel="noopener">Open</a></div>
      ${videoNoLink ? `<p class="text-xs text-amber-800 font-semibold mt-2">Some services are video calls but there's no video call link yet. Add yours in Business Information ▸ Bookings, or customers are told you'll send one. ${btn('data-site-open-bookings', 'Add it')}</p>` : ''}
      ${perService}
      ${qrBlock()}
      <details class="mt-2"><summary class="text-xs font-bold text-gray-700 cursor-pointer">A "Book now" button for another website</summary>
        <p class="text-xs text-gray-500 mt-1">Paste this where your other website lets you add HTML. It's a plain link, so it works anywhere.</p>
        <textarea readonly rows="3" class="w-full mt-1 px-2 py-1 border border-gray-300 rounded text-xs font-mono bg-gray-50">${esc(snippet)}</textarea>
        <div class="mt-1">${btn(`data-site-copy="${esc(snippet)}"`, 'Copy button')}</div></details>`);
  }

  function bookingsPanel() {
    const b = state.data.booking || {};
    const head = card(`<p class="text-sm font-black text-gray-900">Bookings</p>
      <p class="text-xs text-gray-500 mt-1">${b.ready ? `Opening hours: ${esc(b.hours)}. ${b.mode === 'instant' ? 'Bookings are confirmed straight away.' : 'You confirm each booking.'}` : 'Set your opening hours to take bookings on your site.'} ${btn('data-site-open-hours', 'Hours & location')}</p>
      <p class="text-xs text-gray-500 mt-1">Add a "Bookings" section to a page to show it on your website.</p>
      ${state.bookingEmailBlocked ? `<p class="text-xs font-semibold text-amber-800 mt-1" data-booking-email-blocked>${esc(state.bookingEmailBlocked)}</p>` : ''}`) + bookingLinkCard();
    const list = state.bookings;
    const tt = timetableCard();
    if (!list) return head + tt + card('<p class="text-sm text-gray-500 text-center">Loading bookings…</p>');
    if (!list.length) return head + tt + card('<p class="text-xs text-gray-500">No bookings yet. They appear here, and in your email, as they come in.</p>');
    const now = Date.now();
    const order = (x) => (x.status === 'pending' ? 0 : 1);
    const sorted = list.slice().sort((a, c) => order(a) - order(c) || new Date(a.startsAt) - new Date(c.startsAt));
    return head + tt + card(`<ul class="space-y-2">${sorted.map((x) => {
      let [label, tone] = BOOKING_TONE[x.status] || [x.status, 'text-gray-500'];
      if (x.status === 'cancelled') label = x.cancelledBy === 'customer' ? 'Cancelled by them' : 'Cancelled by you';
      if (x.moved && x.status !== 'cancelled') label += ' · moved by them';
      const past = new Date(x.startsAt).getTime() < now;
      return `<li class="border ${x.status === 'pending' ? 'border-emerald-200' : 'border-gray-200'} rounded-lg p-3 ${past ? 'opacity-70' : ''}">
        <div class="flex flex-wrap items-center justify-between gap-2"><p class="text-xs font-bold text-gray-900">${esc(x.when)}</p><span class="text-xs font-bold ${tone}">${esc(label)}</span></div>
        <p class="text-xs text-gray-800 mt-1">${esc(x.what)} · ${esc(x.customerName)}${x.reminded ? ` <span class="text-gray-500">· ${x.stay ? 'arrival details sent' : 'reminder sent'}</span>` : ''}</p>
        <p class="text-xs text-gray-600 mt-1"><a class="underline" href="mailto:${esc(x.customerEmail)}">${esc(x.customerEmail)}</a>${x.customerPhone ? ` · <a class="underline" href="tel:${esc(x.customerPhone)}">${esc(x.customerPhone)}</a>` : ''}</p>
        ${x.meeting ? `<p class="text-xs text-gray-700 mt-1">${esc(x.meeting)}</p>` : ''}
        ${x.notes ? `<p class="text-xs text-gray-700 mt-1" style="white-space:pre-wrap">${esc(x.notes)}</p>` : ''}
        ${x.deposit ? `<p class="text-xs font-semibold ${/failed/.test(x.deposit) ? 'text-red-600' : 'text-gray-700'} mt-1">${esc(x.deposit)}</p>` : ''}
        ${x.stay ? stayMoneyHtml(x) : ''}
        ${!past && (x.status === 'pending' || x.status === 'confirmed') ? `<div class="flex flex-wrap gap-2 mt-2">
          ${x.status === 'pending' ? btn(`data-site-booking="${esc(x.id)}" data-decision="confirm"`, 'Confirm', true) + btn(`data-site-booking="${esc(x.id)}" data-decision="decline"`, 'Decline') : ''}
          ${x.status === 'confirmed' ? btn(`data-site-booking="${esc(x.id)}" data-decision="cancel"`, 'Cancel booking') : ''}</div>` : ''}
        ${window._clientsOn && (x.status === 'pending' || x.status === 'confirmed') ? `<div class="mt-2">${btn(`data-site-make-client="bookings" data-id="${esc(x.id)}"`, 'Make a client')}</div>` : ''}
      </li>`;
    }).join('')}</ul>`);
  }
  // A holiday let / B&B stay's balance and damage deposit (stay-jobs.ts): in words, plus Return / Keep part.
  function stayMoneyHtml(x) {
    const m = x.stay;
    const lines = [m.balance ? `<p class="text-xs font-semibold ${m.balanceProblem ? 'text-red-600' : 'text-gray-700'} mt-1">${esc(m.balance)}</p>` : '',
      m.damage ? `<p class="text-xs font-semibold ${/failed/.test(m.damage) ? 'text-red-600' : 'text-gray-700'} mt-1">${esc(m.damage)}</p>` : ''].join('');
    if (!m.damageHeld) return lines;
    if (state.damageKeep === x.id) {
      return `${lines}<div class="border border-gray-200 rounded-lg p-3 mt-2 bg-gray-50" data-damage-form="${esc(x.id)}">
        <label class="block text-xs font-bold text-gray-700">How much are you keeping? <span class="font-normal text-gray-500">(of ${esc(m.damageAmount)})</span><input data-damage-keep inputmode="decimal" class="${inputCls} mt-1" placeholder="40"></label>
        <label class="block text-xs font-bold text-gray-700 mt-2">Why <span class="font-normal text-gray-500">(the guest is sent this)</span><textarea data-damage-reason rows="2" maxlength="500" class="${inputCls} mt-1" placeholder="A broken lamp in the sitting room — replacement cost."></textarea></label>
        <div class="flex flex-wrap gap-2 mt-2">${btn(`data-damage-keep-save="${esc(x.id)}"`, 'Keep this and return the rest', true)}${btn('data-damage-keep-cancel', 'Cancel')}</div></div>`;
    }
    return `${lines}<div class="flex flex-wrap gap-2 mt-2">${btn(`data-damage-return="${esc(x.id)}"`, 'Return deposit now')}${m.canKeep ? btn(`data-damage-keep-open="${esc(x.id)}"`, 'Keep part') : ''}</div>`;
  }
  async function loadBookings() {
    try {
      const [bk, tt] = await Promise.all([post({ action: 'bookings', assistantId: state.assistantId }), post({ action: 'timetable', assistantId: state.assistantId })]);
      state.bookings = bk.bookings || [];
      state.bookingEmailBlocked = bk.emailBlocked || null;
      state.timetable = tt.sessions || [];
    } catch (err) { state.bookings = state.bookings || []; state.timetable = state.timetable || []; state.note = { text: err.message, tone: 'error' }; }
    rerender();
  }

  // ── Classes and events (class-sessions.ts): dated sessions with places ──────────────────────
  // The class itself is a Business Information product (its name, price, description); a session is
  // when and how many. Shown on the site by a Bookings section set to "Classes and events".
  function timetableCard() {
    const tt = state.timetable;
    const classes = (state.data.catalogue || []);
    const people = ((state.data.booking || {}).resources || []).filter((r) => r.kind !== 'table');
    const f = state.sessionDraft || {};
    const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(v) === String(cur ?? '') ? 'selected' : ''}>${esc(l)}</option>`;
    const form = classes.length ? `<div class="grid gap-2 md:grid-cols-2 mt-3" data-session-form>
        <label class="text-xs font-bold text-gray-700">What's on <span class="font-normal text-gray-500">(class, event, workshop, tour…)</span><select data-sf="serviceId" class="${inputCls} mt-1">${classes.map((c) => opt(c.id, `${c.name}${c.price ? ` · ${c.price}` : ''}`, f.serviceId)).join('')}</select></label>
        <label class="text-xs font-bold text-gray-700">Teacher or room <span class="font-normal text-gray-500">(optional)</span><select data-sf="resourceId" class="${inputCls} mt-1">${opt('', 'None', f.resourceId)}${people.map((r) => opt(r.id, r.name, f.resourceId)).join('')}</select></label>
        <label class="text-xs font-bold text-gray-700">Date<input type="date" data-sf="date" class="${inputCls} mt-1" value="${esc(f.date || '')}"></label>
        <div class="grid grid-cols-2 gap-2"><label class="text-xs font-bold text-gray-700">Starts<input type="time" data-sf="start" class="${inputCls} mt-1" value="${esc(f.start || '18:00')}"></label>
          <label class="text-xs font-bold text-gray-700">Ends<input type="time" data-sf="end" class="${inputCls} mt-1" value="${esc(f.end || '19:00')}"></label></div>
        <label class="text-xs font-bold text-gray-700">Places<input type="number" min="1" max="500" data-sf="capacity" class="${inputCls} mt-1" value="${esc(f.capacity || 12)}"></label>
        <label class="text-xs font-bold text-gray-700">Repeat<select data-sf="repeatWeeks" class="${inputCls} mt-1">${[[0, 'Just this date (an event)'], [3, 'Weekly for 4 weeks'], [7, 'Weekly for 8 weeks'], [11, 'Weekly for 12 weeks'], [25, 'Weekly for 26 weeks']].map(([v, l]) => opt(v, l, f.repeatWeeks ?? 0)).join('')}</select></label>
        <label class="text-xs font-bold text-gray-700 md:col-span-2">Note for customers <span class="font-normal text-gray-500">(optional — e.g. bring a mat)</span><input data-sf="notes" maxlength="300" class="${inputCls} mt-1" value="${esc(f.notes || '')}"></label>
        <label class="text-xs font-bold text-gray-700 md:col-span-2">Video call link <span class="font-normal text-gray-500">(only for an online class — sent once a place is confirmed)</span><input data-sf="meetingUrl" type="url" maxlength="500" placeholder="https://zoom.us/j/…" class="${inputCls} mt-1" value="${esc(f.meetingUrl || '')}"></label>
        <div class="md:col-span-2">${btn('data-session-add', 'Add these dates', true)}</div></div>`
      : `<p class="text-xs text-gray-500 mt-2">First add your classes or events, with their prices. ${btn('data-site-open-products="new"', '+ Add a class or event')}</p>`;
    const now = Date.now();
    const rows = !tt ? '<p class="text-xs text-gray-500 mt-3">Loading…</p>'
      : !tt.length ? '<p class="text-xs text-gray-500 mt-3">No dates added yet.</p>'
        : `<ul class="space-y-2 mt-3">${tt.map((x) => {
          const past = new Date(x.endsAt).getTime() < now;
          const off = x.status === 'cancelled';
          return `<li class="border border-gray-200 rounded-lg p-3 ${past || off ? 'opacity-60' : ''}">
            <div class="flex flex-wrap items-center justify-between gap-2"><p class="text-xs font-bold text-gray-900">${esc(x.dateText)}, ${esc(x.timeText)} · ${esc(x.title)}${x.resourceName ? ` with ${esc(x.resourceName)}` : ''}${x.online ? ' · <span class="text-gray-600">Online</span>' : ''}</p>
              <span class="text-xs font-bold ${off ? 'text-gray-500' : x.left === 0 ? 'text-amber-700' : 'text-green-700'}">${off ? 'Cancelled' : `${esc(x.taken)} of ${esc(x.capacity)} booked${x.waiting ? ` · ${esc(x.waiting)} waiting` : ''}`}</span></div>
            ${x.people.length ? `<p class="text-xs text-gray-600 mt-1">${x.people.map((p) => `${esc(p.name)}${p.places > 1 ? ` ×${esc(p.places)}` : ''}${p.status === 'pending' ? ' (to confirm)' : ''}`).join(', ')}</p>` : ''}
            ${!past && !off ? `<div class="flex flex-wrap gap-2 mt-2">${btn(`data-session-cancel="${esc(x.id)}"`, 'Cancel this date')}${x.seriesKey ? btn(`data-session-cancel="${esc(x.id)}" data-series="1"`, 'Cancel this and later dates') : ''}</div>` : ''}
          </li>`;
        }).join('')}</ul>`;
    return card(`<p class="text-sm font-black text-gray-900">Availability</p>
      <p class="text-xs text-gray-500 mt-1">Appointments and tables are booked within your opening hours (Business Information ▸ Hours &amp; Location). Here, add dates with a number of places — classes, events, workshops, tours, open days. Show them with a Bookings section set to "Classes and events"; people book places, and join a waitlist when it's full. Your Calendar tab shows all of it together.</p>${form}${rows}`);
  }
  function readSessionForm(scope) {
    const o = {};
    scope.querySelectorAll('[data-sf]').forEach((el) => { o[el.dataset.sf] = el.value; });
    return o;
  }

  async function loadEnquiries() {
    try { state.enquiries = (await post({ action: 'enquiries', assistantId: state.assistantId })).enquiries || []; }
    catch (err) { state.enquiries = []; state.note = { text: err.message, tone: 'error' }; }
    rerender();
  }

  // The preview card is painted once and then kept: its header is rewritten and the frame's width
  // set on each render, but the frame reloads only when its address changes (the draft changed, or
  // another page / the import is shown) — not on every click.
  // Select and Desktop / Phone (owner, 2026-11-07): at the right of the pill row while Preview is open, where other
  // tabs keep their list links. Neither is pink: pink is only the tab's one main button. Desktop / Phone is a grey toggle.
  function previewToolsHtml(inPreviewHead) {
    const showImport = state.previewImport && state.data && state.data.import && state.data.import.status === 'ready';
    const seg = (dev, label) => {
      const on = state.device === dev;
      return `<button type="button" data-site-device="${dev}" aria-pressed="${on}" class="sb-tap px-3 py-1 text-xs font-bold rounded-md transition ${on ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'}">${label}</button>`;
    };
    const select = !showImport && chatAvailable() ? btn(`data-site-pick aria-pressed="${!!picker.on}" title="Click any part of the preview to ask ${esc(state.assistantName || 'your assistant')} to change it"`, `<span aria-hidden="true">🎯</span> ${picker.on ? 'Click a part… (Esc to stop)' : 'Select'}`, false) : '';
    return `<div class="flex flex-wrap items-center gap-2">${select}<span class="inline-flex gap-1 p-1 rounded-lg bg-gray-100" data-sb-wide-only role="group" aria-label="Preview size">${seg('desktop', 'Desktop')}${seg('mobile', 'Phone')}</span></div>`;
  }
  function previewHeadHtml(showImport) {
    // In full-screen preview the pill row is out of sight, so the tools come with the preview.
    const note = showImport ? 'your imported site (not your draft yet)' : state.data.site.status === 'published' ? 'your draft' : '';
    // On the Preview pill a bare "Preview" heading only repeats the pill: it shows when it has something to add.
    if (!note && !state.previewFull && state.panel === 'chat') return '';
    return `<div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <p class="text-sm font-black text-gray-900">Preview${note ? ` <span class="text-xs font-semibold text-gray-500">— ${note}</span>` : ''}</p>
        ${state.previewFull || state.panel !== 'chat' ? previewToolsHtml(true) : ''}
        ${state.previewFull ? btn('data-site-preview-close', 'Close preview', true) : ''}
      </div>`;
  }
  function paintPreview(slot) {
    const showImport = state.previewImport && state.data.import && state.data.import.status === 'ready';
    const src = `/.netlify/functions/site-preview?assistantId=${encodeURIComponent(state.assistantId)}${showImport ? '&import=1' : ''}&path=${encodeURIComponent(state.previewPath)}&v=${state.version}`;
    let frame = slot.querySelector('iframe[data-site-preview]');
    if (!frame) {
      slot.innerHTML = card(`<div data-site-preview-head></div>
      <div data-sb-frame-box class="bg-gray-100 rounded-lg p-2" style="overflow:auto;position:relative"><iframe data-site-preview title="Preview of your website" style="display:block;margin:0 auto;height:min(720px, 70vh);border:0;background:#fff;border-radius:8px"></iframe></div>`);
      frame = slot.querySelector('iframe[data-site-preview]');
    }
    slot.toggleAttribute('data-sb-full', !!state.previewFull);
    if (state.previewFull) { slot.setAttribute('role', 'dialog'); slot.setAttribute('aria-modal', 'true'); slot.setAttribute('aria-label', 'Preview of your website'); }
    else { slot.removeAttribute('role'); slot.removeAttribute('aria-modal'); slot.removeAttribute('aria-label'); }
    const head = slot.querySelector('[data-site-preview-head]');
    const headHtml = previewHeadHtml(showImport);
    if (head._html !== headHtml) { head.innerHTML = headHtml; head._html = headHtml; }
    // Phone: 390px wide, or the whole box on a screen narrower than that (no sideways scroll).
    frame.style.width = state.device === 'mobile' ? 'min(390px, 100%)' : '100%';
    // Drafting: say so over the preview, with dots that move, until the new draft is there.
    const box = slot.querySelector('[data-sb-frame-box]');
    let veil = box.querySelector('[data-sb-drafting]');
    const drafting = !!state.data.site.drafting && !showImport;
    if (drafting && !veil) {
      box.insertAdjacentHTML('beforeend', `<div data-sb-drafting role="status"><div class="bg-white rounded-xl shadow-sm border border-gray-200 px-5 py-4 text-center" style="max-width:320px">
        <p class="text-sm font-black text-gray-900">${esc(state.assistantName || 'Your assistant')} is writing your site <span class="sb-dots text-emerald-700" aria-hidden="true"><i></i><i></i><i></i></span></p>
        <p class="text-xs text-gray-500 mt-1">This takes a minute or two. It appears here when it's ready.</p></div></div>`);
    } else if (!drafting && veil) veil.remove();
    if (frame.dataset.src !== src) { frame.dataset.src = src; frame.src = src; }
  }


  // ── The chat pane (the "Chat" sub-tab) ─────────────────────────────────────
  // The same conversation as the chat pop-up (chat-session.js), docked beside the preview so a change
  // the user approves on a card shows in the preview straight away (site:changed → load). Its thread
  // is remembered per assistant in this browser, so coming back carries on; "New chat" starts again.
  // The shared docked chat (chat-pane.js): its thread is remembered per assistant in this browser.
  // chatPane.session is the pane (setReference) and chatPane.chat the conversation (appendMessage).
  const chatPane = { session: null, assistantId: null, mountEl: null };
  const chatKey = () => `bms-site-chat:${state.assistantId}`;
  function unmountChat() {
    if (chatPane.session && chatPane.session.destroy) { try { chatPane.session.destroy(); } catch { /* already gone */ } }
    chatPane.session = null; chatPane.mountEl = null; chatPane.assistantId = null;
  }
  function paintChat(box) {
    if (!box) return;
    const show = chatAvailable();
    box.hidden = !show;
    if (!show) return;
    if (chatPane.session && chatPane.assistantId === state.assistantId && chatPane.mountEl && box.contains(chatPane.mountEl)) return;
    mountChat(box);
  }
  function mountChat(box) {
    unmountChat();
    box.innerHTML = '<div data-sb-chatbox style="display:flex;flex-direction:column"></div>';
    const host = box.firstElementChild;
    const fresh = state.data && isFresh();
    chatPane.session = window.ChatPane.mount(host, {
      assistantId: state.assistantId,
      assistantName: state.assistantName,
      roleKey: 'website_assistant',
      rememberKey: chatKey(),
      placeholder: fresh ? 'Describe the website you’d like…' : 'Ask for a change…',
      starterPrompts: fresh ? [
        'Build me a website — ask me a few quick questions first.',
        'Bring over my current website so I can start from what I have.',
        'What do you already know about my business?',
      ] : null,
      // A bigger box to describe a site in (owner, 2026-11-05).
      tallComposer: true,
      composerRows: 4,
      // The ✕ every docked chat has (Fix pipeline #114: the same buttons on every tab). The editor's layout keeps
      // the chat's column, so here it folds the pane to its strip; the strip or the page's Chat opens it again.
      onClose: () => chatPane.session?.setCollapsed(true),
    });
    chatPane.assistantId = state.assistantId;
    chatPane.mountEl = host;
  }

  // ── "Select": pick a part of the preview to talk about ────────────────────
  // Hover outlines the part under the pointer (a heading, a paragraph, a button, a picture — or the
  // whole section); a click puts it on a chip above the chat's message box and stops selecting. The
  // preview is same-origin with no scripts of its own, so all of this is added from here.
  const picker = { on: false, frame: null, off: null };
  const PART_KIND = { H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading', P: 'text', A: 'button or link', BUTTON: 'button', IMG: 'picture', PICTURE: 'picture', FIGURE: 'picture', VIDEO: 'video', LI: 'item', BLOCKQUOTE: 'quote', DT: 'question', DD: 'answer', SUMMARY: 'question', LABEL: 'form field', INPUT: 'form field', TEXTAREA: 'form field', SELECT: 'form field', TABLE: 'table' };
  const PART_SEL = Object.keys(PART_KIND).join(',').toLowerCase();
  /** The page the preview is showing — it may not be the one open on Pages (links inside it navigate). */
  function previewPage(frame) {
    let path = state.previewPath;
    try { path = new URL(frame.contentWindow.location.href).searchParams.get('path') || path; } catch { /* keep */ }
    const d = def();
    return d && (d.pages.find((x) => pathOf(x) === String(path).split('#')[0]) || page());
  }
  /** What the pointer is over: { el (to outline), label (the chip), message (what the assistant is told) }. */
  function describePart(doc, target, pg) {
    if (!target || !target.closest || !pg) return null;
    const ids = new Set(pg.sections.map((x) => x.id));
    let secEl = target;
    while (secEl && secEl !== doc.body && !(secEl.id && ids.has(secEl.id))) secEl = secEl.parentElement;
    const where = def().pages.length > 1 ? ` on the ${pg.title} page` : '';
    const words = (el) => String((el.tagName === 'IMG' ? el.getAttribute('alt') : el.textContent) || '').replace(/\s+/g, ' ').trim();
    const short = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
    if (!secEl || secEl === doc.body) {
      const band = target.closest('header, nav') ? ['the menu at the top', 'Menu at the top'] : target.closest('footer') ? ['the footer', 'Footer'] : null;
      const el = band && target.closest(band[0] === 'the footer' ? 'footer' : 'header, nav');
      return el ? { el, label: band[1], message: `About this part of my website: ${band[0]}${where}.` } : null;
    }
    const sec = pg.sections.find((x) => x.id === secEl.id);
    const typeLabel = TYPE_LABEL[sec.type] || sec.type;
    const part = target.closest(PART_SEL);
    if (part && part !== secEl && secEl.contains(part) && !part.closest('[data-bms-ask]')) {
      const kind = PART_KIND[part.tagName] || 'part';
      const t = words(part);
      return { el: part,
        label: `${typeLabel} › ${kind}${t ? ` “${short(t, 40)}”` : ''}`,
        message: `About this part of my website: the ${typeLabel} section${where} (section ${sec.id}) — the ${kind}${t ? ` “${short(t, 160)}”` : ''}.` };
    }
    return { el: secEl, label: `${typeLabel} section${where ? ` (${pg.title})` : ''}`,
      message: `About this part of my website: the ${typeLabel} section${where} (section ${sec.id}).` };
  }
  function attachPicker(frame) {
    if (picker.off) picker.off();
    picker.off = null;
    let doc;
    try { doc = frame.contentDocument; } catch { return; }
    if (!doc || !doc.body) return;
    picker.frame = frame;
    const style = doc.createElement('style');
    style.textContent = '*{cursor:crosshair !important}';
    doc.head.appendChild(style);
    const box = doc.createElement('div');
    box.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #db2777;background:rgba(219,39,119,.08);border-radius:6px;display:none;transition:all .06s';
    const tag = doc.createElement('div');
    tag.style.cssText = 'position:absolute;left:-2px;top:-24px;background:#db2777;color:#fff;font:600 12px/1 system-ui,sans-serif;padding:5px 8px;border-radius:6px;white-space:nowrap;max-width:320px;overflow:hidden;text-overflow:ellipsis';
    box.appendChild(tag);
    doc.body.appendChild(box);
    let last = null;
    const show = (hit) => {
      last = hit;
      if (!hit) { box.style.display = 'none'; return; }
      const r = hit.el.getBoundingClientRect();
      Object.assign(box.style, { display: 'block', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      tag.textContent = hit.label;
      tag.style.top = r.top < 26 ? '2px' : '-24px';
      tag.style.left = r.top < 26 ? '2px' : '-2px';
    };
    const pg = () => previewPage(frame);
    const onMove = (e) => show(describePart(doc, e.target, pg()));
    const onScroll = () => { if (last) show(last); };
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
    const onClick = (e) => {
      stop(e);
      const hit = describePart(doc, e.target, pg());
      if (!hit) return;
      setPicker(false);
      giveToChat(hit);
    };
    const onKey = (e) => { if (e.key === 'Escape') { stop(e); setPicker(false); } };
    doc.addEventListener('mousemove', onMove, true);
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('submit', stop, true);
    doc.addEventListener('keydown', onKey, true);
    doc.defaultView.addEventListener('scroll', onScroll, true);
    picker.off = () => {
      doc.removeEventListener('mousemove', onMove, true);
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('submit', stop, true);
      doc.removeEventListener('keydown', onKey, true);
      try { doc.defaultView.removeEventListener('scroll', onScroll, true); } catch { /* frame gone */ }
      style.remove(); box.remove();
    };
  }
  function setPicker(on) {
    picker.on = !!on;
    if (!on && picker.off) { picker.off(); picker.off = null; }
    const host = document.querySelector('[data-site-host="website"]');
    const frame = host && host.querySelector('iframe[data-site-preview]');
    if (on && frame) attachPicker(frame);
    rerender();
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && picker.on) { e.preventDefault(); setPicker(false); } });
  /** A selected part (or a section's swan) onto the chip above the docked chat's message box. */
  function giveToChat(ref) {
    if (!chatAvailable()) {
      window.openAssistantChat?.({ assistantId: state.assistantId, draft: `${ref.message}\n\n` });
      return;
    }
    if (state.previewFull) setPreviewFull(false);
    if (state.panel !== 'chat') { keepEditing(); state.panel = 'chat'; render(); }
    const tryGive = (n) => {
      if (chatPane.session && chatPane.assistantId === state.assistantId) {
        chatPane.session.setReference(ref);
        chatPane.mountEl?.closest('[data-sb-chat]')?.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (n < 40) setTimeout(() => tryGive(n + 1), 100);
    };
    tryGive(0);
  }


  // ── A picture being found or made from the chat (site_picture card) ────────
  // A placeholder in the preview where it will go — over the section's own picture, or as a new block
  // after the section — with the swan and moving dots, until the picture lands (the preview reloads)
  // or the card stops. Drawn into the same-origin preview, like Select's outline.
  function paintPictureWorking(frame) {
    let doc;
    try { doc = frame && frame.contentDocument; } catch { return; }
    if (!doc || !doc.body) return;
    doc.querySelectorAll('[data-bms-picture-working]').forEach((x) => x.remove());
    const w = state.pictureWorking;
    if (!w) return;
    const sec = doc.getElementById(w.sectionId);
    if (!sec) return;
    if (!doc.getElementById('bms-pw-style')) {
      const st = doc.createElement('style');
      st.id = 'bms-pw-style';
      st.textContent = '@keyframes bmsPw{0%{background-position:100% 0}100%{background-position:-100% 0}}@keyframes bmsDot{0%,80%,100%{opacity:.25}40%{opacity:1}}'
        + '[data-bms-picture-working]{border-radius:12px;overflow:hidden;background:linear-gradient(90deg,#fdf2f8 25%,#fce7f3 50%,#fdf2f8 75%);background-size:200% 100%;animation:bmsPw 1.6s linear infinite;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:#9d174d;font:600 14px/1.3 system-ui,sans-serif;text-align:center;padding:16px;box-sizing:border-box}'
        + '[data-bms-picture-working] i{display:inline-block;width:7px;height:7px;margin:0 2px;border-radius:9999px;background:#db2777;animation:bmsDot 1.2s infinite}[data-bms-picture-working] i:nth-child(2){animation-delay:.15s}[data-bms-picture-working] i:nth-child(3){animation-delay:.3s}';
      doc.head.appendChild(st);
    }
    const box = doc.createElement('div');
    box.setAttribute('data-bms-picture-working', '');
    box.setAttribute('role', 'status');
    box.innerHTML = `<img src="${SWAN}" alt="" style="width:44px;height:44px;object-fit:contain"><span>${esc(state.assistantName || 'Your assistant')}: ${esc(w.label || 'working on a picture')}<br><span><i></i><i></i><i></i></span></span>`;
    const own = w.place !== 'after' && sec.querySelector('img, video');
    if (own) {
      const r = own.getBoundingClientRect();
      box.style.cssText = `position:absolute;left:${own.offsetLeft}px;top:${own.offsetTop}px;width:${r.width}px;height:${r.height}px;z-index:40`;
      if (doc.defaultView.getComputedStyle(own.offsetParent || sec).position === 'static') (own.offsetParent || sec).style.position = 'relative';
      (own.offsetParent || sec).appendChild(box);
    } else {
      box.style.cssText = 'width:min(640px,calc(100% - 32px));aspect-ratio:16/9;margin:8px auto 32px';
      sec.insertAdjacentElement(w.place === 'after' ? 'afterend' : 'beforeend', box);
    }
    box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  document.addEventListener('site:pictureWorking', (e) => {
    const d = e.detail || {};
    state.pictureWorking = d.on ? { sectionId: d.sectionId, pageId: d.pageId, place: d.place, label: d.label } : null;
    const frame = document.querySelector('[data-site-host="website"] iframe[data-site-preview]');
    if (!frame) return;
    // Showing another page: bring up the section's page first; the load handler paints it there.
    const pg = d.on && def() && def().pages.find((x) => x.id === d.pageId);
    if (pg && pathOf(pg) !== state.previewPath.split('#')[0] && !(previewPage(frame) && previewPage(frame).id === pg.id)) { state.previewPath = pathOf(pg); rerender(); return; }
    paintPictureWorking(frame);
  });

  /** The whole Website tab full screen (wide screens) — and back. Esc leaves it. */
  function setEditorFull(on) {
    if (!!state.editorFull === !!on) return;
    state.editorFull = !!on;
    const host = document.querySelector('[data-site-host="website"]');
    if (host) host.toggleAttribute('data-sb-editor-full', state.editorFull);
    if (window.ScrollLock) { if (on) window.ScrollLock.lock('site-editor-full'); else window.ScrollLock.release('site-editor-full'); }
    else document.body.style.overflow = on ? 'hidden' : '';
    rerender();
    host?.querySelector('[data-site-editor-full]')?.focus();
  }
  document.addEventListener('keydown', (e) => {
    // Esc stops "Select" first, closes a dialog or the phone preview first, then leaves full screen.
    if (e.key !== 'Escape' || e.defaultPrevented || !state.editorFull || picker.on || state.previewFull || document.querySelector('[role="dialog"][aria-modal="true"]:not([hidden])')) return;
    setEditorFull(false);
  });

  /** The preview full screen (narrow screens, where it sits below everything else) — and back. */
  let previewRelease = null;
  function setPreviewFull(on) {
    if (!!state.previewFull === !!on) return;
    state.previewFull = !!on;
    document.body.style.overflow = on ? 'hidden' : '';
    rerender();
    const host = document.querySelector('[data-site-host="website"]');
    if (on) {
      const close = host && host.querySelector('[data-site-preview-close]');
      previewRelease = window.holdDialogFocus && close ? window.holdDialogFocus(close.closest('[data-sb-full]'), close) : null;
      if (!previewRelease && close) close.focus();
    } else {
      if (previewRelease) previewRelease();
      previewRelease = null;
      // The button that opened it was repainted since, so focus its replacement.
      if (!host || !host.contains(document.activeElement)) host?.querySelector('[data-site-preview-full]')?.focus();
    }
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.previewFull) setPreviewFull(false); });

  // ── The Website tab's sub-tabs (owner, 2026-10-21) ─────────────────────────
  // Everything on this tab used to be one stack — set-up steps, templates, import, drafting, Publish
  // and the bracket checklist above four panel buttons. Now four tabs, left to right in the order a
  // site is made: Set up (what it does, business details, bring your site, start again) → Design
  // (template, layout, look) → Pages (the words and sections) → Publish (address, domain, versions).
  // The preview stays beside whichever is open. Arrow keys move between them (assistants.js).
  // "Chat" (2026-11-04): this assistant's chat, docked beside the preview, first because it is the
  // quickest way to build — every change it proposes still waits for the user's click on its card.
  const chatAvailable = () => !!(window.ChatSession && typeof window.ChatSession.mount === 'function' && window.ChatPane);
  // Sub tabs of the Website tab (owner, 2026-11-06), as pills in a grey track like the Briefs tab's, above both columns
  // so the chat stays on the right on all of them. "Preview" is `chat`: the preview beside the chat.
  const SUBTABS = [['chat', 'Preview'], ['setup', 'Set up'], ['design', 'Design'], ['pages', 'Pages'], ['publish', 'Publish']];
  // The standard tab header (owner, 2026-11-07): "Website" ⓘ with the site's state as its chip, then Full screen
  // and "+ New page". The sub tabs are sections, not stages: no counts, an amber badge only when one waits for you.
  function headHtml() {
    const d = state.data || {};
    const site = d.site || {};
    const chip = site.status === 'published'
      ? (site.unpublishedChanges ? '<span class="tab-head-chip" style="background:#fef3c7;color:#92400e">Changes not live yet</span>' : '<span class="tab-head-chip" style="background:#ecfdf3;color:#067647">Live</span>')
      : '<span class="tab-head-chip">Not live yet</span>';
    const full = `<button type="button" data-site-editor-full data-sb-wide-only aria-pressed="${!!state.editorFull}" title="${state.editorFull ? 'Back to the normal view (Esc)' : 'Use the whole window for your website and chat'}" class="btn-secondary border min-h-[44px] sm:min-h-0 px-3 py-2 text-sm font-bold rounded-lg transition cursor-pointer whitespace-nowrap shrink-0">${state.editorFull ? 'Exit full screen' : 'Full screen'}</button>`;
    const newPage = state.data && !isFresh() ? window._tabNewBtn('New page', 'data-site-add-page') : '';
    // "Preview my site" left of Full screen (owner, 2026-11-10: at the bottom of the column it went unseen).
    // On the Preview tab the preview is already beside the chat on a wide screen, so there it shows on a phone only.
    const preview = `<button type="button" data-site-preview-full ${state.panel === 'chat' ? 'data-sb-narrow-only ' : ''}title="See your whole site as visitors will" class="btn-secondary border min-h-[44px] sm:min-h-0 px-3 py-2 text-sm font-bold rounded-lg transition cursor-pointer whitespace-nowrap shrink-0">Preview my site</button>`;
    return window._tabHead({ title: 'Website', explain: 'website-builder', emoji: '🌐',
      about: 'Your website: preview it beside the chat, set it up, change its design and pages, and publish it. Nothing goes live until you press Publish.',
      chip, right: `${preview}${full}${newPage}` });
  }
  function subtabsHtml() {
    const d = state.data || {};
    const fill = (d.placeholders || []).length;
    const unpublished = !!(d.site && d.site.status === 'published' && d.site.unpublishedChanges);
    return `<div class="tab-pillbar"><div role="tablist" aria-label="Your website" class="stage-pills tab-scroller">${SUBTABS.map(([k, label]) => {
      const on = state.panel === k;
      const mark = k === 'pages' && fill
        ? `<span title="Parts in [square brackets] to fill in" class="pill-wait">${fill}</span>`
        : k === 'publish' && unpublished
          ? '<span title="Changes not live yet" class="ml-1 inline-block w-2 h-2 rounded-full bg-amber-500"></span><span class="sr-only"> (changes not live yet)</span>'
          : '';
      return `<button type="button" role="tab" id="site-subtab-${k}" aria-selected="${on}" aria-controls="site-subtab-panel" tabindex="${on ? 0 : -1}" data-site-subtab="${k}"
        class="site-subtab flex-shrink-0 min-h-[44px] sm:min-h-0 text-sm whitespace-nowrap">${esc(label)}${mark}</button>`;
    }).join('')}</div>${state.panel === 'chat' && !state.previewFull ? `<div class="tab-pillbar-actions" data-site-preview-tools>${previewToolsHtml()}</div>` : ''}</div>`;
  }
  /** Only when something on it changed: redrawing would take the keyboard's place off the tab. */
  function paintSubtabs(host) {
    for (const [sel, html] of [['[data-site-head]', headHtml()], ['[data-site-subtabs]', subtabsHtml()]]) {
      const bar = host.querySelector(sel);
      if (bar && bar.dataset.painted !== html) { bar.innerHTML = html; bar.dataset.painted = html; }
    }
  }

  // ── A new site's first steps (UI review 2026-10-21) ─────────────────────────
  // One at a time and numbered, each with one main button: what the website does → a template or
  // their current site (or neither) → the words. A step already done can be gone back to.
  function setupStep() {
    if (state.setupStep) return state.setupStep;
    if (!featuresOn()) return 1;
    if (!def().settings.template && !state.data.import && !state.setupSkipped) return 2;
    return 3;
  }
  function setupStepsHtml(step) {
    const who = esc(state.assistantName || 'your assistant');
    const steps = [[1, 'Choose what your website does'], [2, 'Pick a template, or bring your site'], [3, `Let ${who} write it`]];
    return card(`<p class="text-sm font-black text-gray-900">Set up your website <span class="text-xs font-semibold text-gray-500">— step ${step} of 3</span></p>
      <ol class="flex flex-wrap gap-2 mt-2" aria-label="Setting up your website">${steps.map(([n, label]) => {
        const done = n < step;
        const now = n === step;
        const dot = `<span aria-hidden="true" class="inline-flex items-center justify-center rounded-full font-black ${now ? 'btn-primary' : done ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-500'}" style="width:22px;height:22px;font-size:11px;flex-shrink:0">${done ? '✓' : n}</span>`;
        const inner = `${dot}<span class="text-xs font-bold ${now ? 'text-gray-900' : 'text-gray-500'}">${esc(label)}</span>`;
        return `<li ${now ? 'aria-current="step"' : ''}>${done
          ? `<button type="button" data-site-setup-step="${n}" class="sb-tap flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-gray-50" aria-label="Step ${n}, done: ${esc(label)}. Go back to it">${inner}</button>`
          : `<span class="flex items-center gap-2 px-2 py-1">${inner}<span class="sr-only">${now ? ' (this step)' : ' (to do)'}</span></span>`}</li>`;
      }).join('')}</ol>`, 'border-emerald-200');
  }
  function setupSkipHtml() {
    return card(`<p class="text-sm font-black text-gray-900">Or start without either</p>
      <p class="text-xs text-gray-500 mt-1">${esc(state.assistantName || 'Your assistant')} writes your site from your business details instead. You can try a template any time from the Design tab.</p>
      <div class="mt-3">${btn('data-site-setup-skip', 'Skip this step')}</div>`);
  }

  // A new site: nothing written yet beyond the starter (never published, two sections at most).
  const isFresh = () => !state.data.site.publishedVersion && def().pages.reduce((n, p) => n + p.sections.length, 0) <= 2;

  // A note on the draft usually means it failed; "your draft is ready, but…" doesn't (site-draft-media.ts).
  function draftFailed() {
    const site = state.data && state.data.site;
    return !!(site && site.draftNote && site.draftNoteIsFailure !== false);
  }

  // ── Placeholder pictures and videos for a draft (site-draft-media.ts) ─────
  // The chat's site_draft_request card asks the same two questions. Costs come from the server.
  const taskWord = (n) => `${n} task${n === 1 ? '' : 's'}`;
  function draftMediaValue(kind, where) {
    const o = state.data.draftMedia;
    const fresh = where === 'start' && !def().settings.template;
    const fallback = kind === 'images' && fresh ? 'stock' : 'none';
    const chosen = state.draftMedia[kind] || (o && o.answers && o.answers[kind]) || fallback;
    return chosen === 'ai' && !(o && o[kind].aiAllowed) ? fallback : chosen;
  }
  function draftMediaFields(where) {
    const o = state.data.draftMedia;
    const template = !!def().settings.template;
    const select = (kind, label, stock, none, ai) => {
      const v = draftMediaValue(kind, where);
      const opt = (value, text, off) => `<option value="${value}"${v === value ? ' selected' : ''}${off ? ' disabled' : ''}>${esc(text)}</option>`;
      return `<label class="block text-xs font-bold text-gray-700">${esc(label)}
        <select data-site-draft-${kind} class="${inputCls} mt-1 font-normal">${opt('stock', stock)}${o ? opt('ai', ai.text, !o[kind].aiAllowed) : ''}${opt('none', none)}</select></label>`;
    };
    const aiImages = !o ? {} : { text: o.images.aiAllowed ? `AI-made: ${taskWord(o.images.aiTasksEach)} each, up to ${taskWord(o.images.aiTasksEach * o.images.aiMax)}` : 'AI-made: not on your workspace' };
    const aiVideos = !o ? {} : { text: o.videos.aiAllowed ? `AI-made: ${taskWord(o.videos.aiTasksEach * o.videos.aiMax)} for one clip` : 'AI-made: not on your plan' };
    const why = o && [o.images.aiAllowed ? '' : o.images.aiWhyNot, o.videos.aiAllowed ? '' : o.videos.aiWhyNot].filter(Boolean).join(' ');
    return `<div class="grid gap-3 sm:grid-cols-2 mt-3" data-site-draft-media>
        ${select('images', 'Placeholder pictures', 'Stock photos (free)', template ? 'Keep the template\'s pictures' : 'No pictures', aiImages)}
        ${select('videos', 'Placeholder videos', 'Stock videos (free)', 'No videos', aiVideos)}
      </div>
      <p class="text-xs text-gray-500 mt-1">Saved to your library and placed in your sections, ready to swap for your own.${why ? ` ${esc(why)}` : ''}</p>`;
  }
  /** What the chosen media adds to the 1 task, for the confirmation. Empty when it adds nothing. */
  function draftMediaCostText(images, videos) {
    const o = state.data.draftMedia;
    if (!o) return '';
    const bits = [];
    if (images === 'ai') bits.push(`up to ${taskWord(o.images.aiTasksEach * o.images.aiMax)} for AI pictures`);
    if (videos === 'ai') bits.push(`${taskWord(o.videos.aiTasksEach * o.videos.aiMax)} for an AI video`);
    return bits.length ? `, plus ${bits.join(' and ')} (only what is made is charged)` : '';
  }

  // The AI writing every page from the business's details. Up front on a new site (Pages); on a site
  // that has been worked on it is "Start again", folded away at the end of Details — it replaces the
  // whole draft, so it should never sit under every panel looking like a next step (owner, 2026-10-16).
  function draftCard(where) {
    const s = state.data.site;
    if (s.drafting && state.data.import && state.data.import.status === 'reading') return '';
    if (s.drafting) return card(`<p class="text-sm font-semibold text-emerald-800">${s.draftNote ? esc(s.draftNote) : 'Drafting your whole site'} <span class="sb-dots" aria-hidden="true"><i></i><i></i><i></i></span> — this takes a few minutes. You can leave this page; you'll be notified when it's ready.</p>`);
    const who = esc(state.assistantName || 'Your Website Assistant');
    const form = `
      <textarea data-site-draft-request rows="2" class="${inputCls} mt-3" placeholder="Anything to include? e.g. a page for each service, a friendly tone, mention free delivery"></textarea>
      ${draftMediaFields(where)}
      ${s.draftNote ? `<p class="text-xs font-semibold text-amber-800 mt-2">${esc(s.draftNote)}</p>` : ''}`;
    if (where === 'start') {
      return card(`
        ${def().settings.template ? `<p class="text-sm font-black text-gray-900">Let ${who} write the words</p>
        <p class="text-xs text-gray-500 mt-1">It rewrites every section of your template for your business, from your details, products and set-up answers — the layout and design stay as they are, and so do its pictures unless you choose others below. Anything it doesn't know stays in [square brackets] for you. Uses ${window.taskCost('site_draft')}.</p>`
        : `<p class="text-sm font-black text-gray-900">Let ${who} write your site</p>
        <p class="text-xs text-gray-500 mt-1">It writes every page from your business details, products and set-up answers, using only the things you chose for your website. You then change anything you like. Uses ${window.taskCost('site_draft')}.</p>`}
        ${form}
        <div class="mt-3">${btn('data-site-draft', def().settings.template ? 'Write the words' : 'Write my site', true)}</div>`, 'border-emerald-200');
    }
    return `<details class="bg-white rounded-2xl border border-gray-200 shadow-sm p-5">
      <summary class="text-sm font-black text-gray-900 cursor-pointer">Start again from scratch</summary>
      <p class="text-xs text-gray-500 mt-2">${who} rewrites every page from your business details. <strong>It replaces everything in your draft</strong>, including your own changes (${s.status === 'published' ? 'your live site doesn\'t change until you publish' : 'nothing is live yet'}). Earlier published versions are kept. Uses ${window.taskCost('site_draft')}.</p>
      ${form}
      <div class="mt-3">${btn('data-site-draft', 'Replace my draft', false)}</div>
    </details>`;
  }

  // ── Import my current site (site-import.ts) ───────────────────────────────
  // Their old site, read into a DRAFT they review here before it replaces anything. Their words are
  // carried over unchanged; prices stay in Business Information; pictures only if they say so.
  function importCard(where) {
    const imp = state.data.import;
    const s = state.data.site;
    const who = esc(state.assistantName || 'Your Website Assistant');
    if (imp && imp.status === 'reading' && s.drafting) {
      return card(`<p class="text-sm font-semibold text-emerald-800">Reading your site at ${esc(imp.sourceUrl)} — this takes a minute or two. You can leave this page; you'll be notified when the imported draft is ready to look at.</p>`, 'border-emerald-200');
    }
    if (imp && imp.status === 'ready') return importReviewCard(imp);
    const f = state.importForm;
    const url = f.url != null ? f.url : (imp && imp.sourceUrl) || state.data.importSuggestUrl || '';
    const failed = imp && imp.status === 'failed' ? `<div class="bg-amber-50 border border-amber-200 rounded-lg p-3 mt-3">
        <p class="text-xs font-semibold text-amber-800">${esc(imp.message || 'The import didn\'t work.')}</p>
        ${importPagesList(imp.report)}
        <div class="flex flex-wrap gap-2 mt-2">${btn('data-site-import-words', 'Add your own words instead')}${btn('data-site-import-discard', 'Dismiss')}</div></div>` : '';
    const form = `
      ${failed}
      <label class="block text-xs font-bold text-gray-700 mt-3">Your current website's address
        <input data-site-import-url class="${inputCls} mt-1" inputmode="url" autocomplete="url" placeholder="e.g. yourbusiness.co.uk" value="${esc(url)}"></label>
      <fieldset class="mt-3"><legend class="text-xs font-bold text-gray-700">Its pictures</legend>
        <label class="flex items-start gap-2 text-xs text-gray-700 mt-1"><input type="radio" name="site-import-pictures" value="copy" ${f.pictures === 'copy' ? 'checked' : ''}> <span>Copy them into my picture library and use them on my new site</span></label>
        <label class="flex items-start gap-2 text-xs text-gray-700 mt-1"><input type="radio" name="site-import-pictures" value="skip" ${f.pictures === 'skip' ? 'checked' : ''}> <span>Leave them out — I'll choose pictures myself</span></label>
      </fieldset>
      <label class="flex items-start gap-2 text-xs text-gray-700 mt-3"><input type="checkbox" data-site-import-own ${f.own ? 'checked' : ''}> <span>This website belongs to my business, and I have the right to use its words and pictures.</span></label>
      ${f.error ? `<p class="text-xs font-semibold text-red-600 mt-2">${esc(f.error)}</p>` : ''}
      <div class="mt-3">${btn('data-site-import-go', 'Read my site', where === 'start')}</div>
      <p class="text-xs text-gray-500 mt-2">${who} reads your home page and the pages in its menu and lays your own words out as your new site. Nothing is reworded or made up — anything missing is left in [square brackets] for you. Prices aren't copied; they belong in Business Information. You see the result before it replaces anything. Uses ${window.taskCost('site_draft')}, only if a draft is made.</p>`;
    if (where === 'start') {
      return card(`<p class="text-sm font-black text-gray-900">Already have a website?</p>
        <p class="text-xs text-gray-500 mt-1">Bring it over from Wix, Squarespace, WordPress or anywhere else.</p>${form}`, 'border-emerald-200');
    }
    return `<details class="bg-white rounded-2xl border border-gray-200 shadow-sm p-5">
      <summary class="text-sm font-black text-gray-900 cursor-pointer">Import my current site</summary>${form}</details>`;
  }

  function importPagesList(report) {
    if (!report || !report.pages || !report.pages.length) return '';
    return `<ul class="mt-2 space-y-1">${report.pages.map((p) => `<li class="text-xs text-gray-700">${esc(p.title)} — ${p.read ? `${esc(p.words)} words read` : `<span class="text-amber-800">${esc(p.note || 'not read')}</span>`}</li>`).join('')}</ul>`;
  }

  /** Their old site's colours and lettering, as the import read them (site-import-theme.ts). */
  function importLookLine(look) {
    if (!look) return '<p class="text-xs text-gray-700 mt-1">Look: we couldn\'t read your old site\'s colours, so your current design is kept — change it in Design.</p>';
    const sw = (hex, name) => (hex ? `<span class="inline-flex items-center gap-1 mr-2"><span class="inline-block w-3.5 h-3.5 rounded-full border border-gray-300 align-middle" style="background:${esc(hex)}"></span>${esc(name)}</span>` : '');
    const pairs = { editorial: 'Fraunces & Inter', classic: 'Playfair Display & Lora', elegant: 'Cormorant Garamond & Work Sans', modern: 'Manrope', bold: 'Oswald & Inter', friendly: 'Nunito', tech: 'Space Grotesk & Inter', warm: 'DM Serif Display & Work Sans', expressive: 'Unbounded & Onest', characterful: 'Bricolage Grotesque & Onest', geometric: 'Outfit', startup: 'Plus Jakarta Sans', arty: 'Syne & Inter', poster: 'Montserrat', soft: 'Sora & Inter', serif: 'a classic serif', sans: 'a clean sans-serif' };
    return `<p class="text-xs text-gray-700 mt-1">Look: your old site's colours and lettering come across — ${sw(look.primaryColor, 'main colour')}${sw(look.backgroundColor, 'background')}${sw(look.textColor, 'words')}${sw(look.secondaryColor, 'second colour')}${sw(look.headerColor, 'header')}${sw(look.footerColor, 'footer')}${look.font ? `lettering ${esc(pairs[look.font] || look.font)}${look.headingFont && !String(pairs[look.font] || '').includes(look.headingFont) ? ` (closest to your ${esc(look.headingFont)})` : ''}` : ''}. Using this draft sets them in Design, where you can change them.</p>`;
  }

  // Products their old shop showed (report.products): ticked ones become Business Information products
  // (sites.ts import_products — the chat's site_import_products card sends the same). Prices go there,
  // never onto the site. Only while the import waits: using or discarding it ends the offer.
  function importProductsBlock(products) {
    if (!products || !products.length) return '';
    return `<details class="mt-2" open data-site-import-products-box><summary class="text-xs font-bold text-gray-800 cursor-pointer">Products we found on your shop (${esc(products.length)}) — add them to Business Information</summary>
      <p class="text-xs text-gray-500 mt-1">Each ticked one becomes a product in Business Information ▸ Products & Services, with its price and a link to its page on your old shop${state.data.import && state.data.import.pictures === 'copy' ? ', and its picture' : ''}. Prices never go on your website. Add them before you use or discard this import.</p>
      <ul class="mt-1 space-y-1">${products.slice(0, 60).map((p, i) => `<li class="text-xs text-gray-700"><label class="inline-flex items-start gap-2"><input type="checkbox" checked data-site-import-product="${esc(i)}" class="mt-0.5"> <span>${esc(p.name)}${p.price ? ` <span class="text-gray-500">— ${esc(p.price)}</span>` : ''}${p.options && p.options.options && p.options.options.length ? ` <span class="text-gray-500" data-site-import-product-options>· ${esc(p.options.options.length)} ${esc(String(p.options.group || 'option').toLowerCase())} options</span>` : ''}</span></label></li>`).join('')}</ul>
      ${products.some((p) => p.options && p.options.options && p.options.options.length) ? '<p class="text-xs text-gray-500 mt-1" data-site-import-options-note>Options (sizes, colours…) come with their own prices, and ones your old shop had sold out are marked sold out. Stock counts don\'t come across: set them on the Shopkeeper\'s Shop tab.</p>' : ''}
      <div class="mt-2">${btn('data-site-import-products', 'Add ticked products to Business Information')}</div>
    </details>`;
  }

  function importBlogCount() {
    const b = state.data && state.data.import && state.data.import.report && state.data.import.report.blog;
    return b && b.posts ? b.posts.length : 0;
  }

  // Posts from a blog on their old site (site-import-blog.ts): drafts for the Blog Assistant on "Use this as my draft".
  function importBlogList(b) {
    if (!b || !b.posts || !b.posts.length) return '';
    const n = b.posts.length;
    const when = (d) => { if (!d) return ''; const t = new Date(d); return isNaN(t) ? '' : ` · ${t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`; };
    const items = b.posts.map((p) => `<li class="text-xs text-gray-700">${esc(p.title)}<span class="text-gray-500">${esc(when(p.date))} · ${esc(p.words)} words${p.picture ? ' · picture' : ''}</span>${p.mentionsPrice ? ' <span class="font-semibold text-amber-800">· mentions a price — check it\'s still right</span>' : ''}</li>`).join('');
    const failed = (b.failed || []).length ? `<p class="text-xs text-amber-800 mt-1">${esc(b.failed.length)} post${b.failed.length === 1 ? '' : 's'} couldn't be read: ${esc(b.failed.slice(0, 5).map((f) => f.title).join(', '))}${b.failed.length > 5 ? '…' : ''}.</p>` : '';
    return `<details class="mt-2" open><summary class="text-xs font-bold text-gray-800 cursor-pointer">Posts from your blog (${esc(n)}${b.more ? ', the newest' : ''}) — become drafts in your Blog Assistant</summary>
      <ul class="mt-1 space-y-1 list-disc pl-5">${items}</ul>${failed}
      <p class="text-xs text-gray-500 mt-1">"Use this as my draft" adds ${n === 1 ? 'it' : 'them'} to your Blog Assistant as draft${n === 1 ? '' : 's'}, in your words as they were${b.pictures && b.pictures.copied ? `, with ${esc(b.pictures.copied)} picture${b.pictures.copied === 1 ? '' : 's'} copied into your library` : ''}. Nothing is published until you publish each one there; then its old address leads to the new one on your blog.</p></details>`;
  }

  function importReviewCard(imp) {
    const r = imp.report || {};
    const pics = r.pictures || {};
    const list = (title, items, tone) => (items && items.length ? `<details class="mt-2"><summary class="text-xs font-bold ${tone || 'text-gray-800'} cursor-pointer">${title}</summary><ul class="mt-1 space-y-1 list-disc pl-5">${items.slice(0, 30).map((x) => `<li class="text-xs text-gray-700">${esc(typeof x === 'string' ? x : x.title)}</li>`).join('')}</ul></details>` : '');
    const contact = r.contact || {};
    return card(`
      <p class="text-sm font-black text-gray-900">Your imported site is ready to look at</p>
      <p class="text-xs text-gray-500 mt-1">From ${esc(imp.sourceUrl)}: ${esc(imp.pages.length)} page${imp.pages.length === 1 ? '' : 's'}, ${esc(r.wordsRead || 0)} words of yours, laid out as sections — unchanged. Your current draft hasn't changed.</p>
      ${importPagesList(r)}
      <p class="text-xs text-gray-700 mt-2">${pics.choice === 'copy' ? `Pictures: ${esc(pics.copied || 0)} copied into your library${pics.failed ? `, ${esc(pics.failed)} couldn't be copied` : ''}.` : 'Pictures: left out, as you chose — add your own with "Choose picture".'}</p>
      ${pics.undescribed ? `<p class="text-xs font-semibold text-amber-800 mt-1">${esc(pics.undescribed)} picture${pics.undescribed === 1 ? '' : 's'} had no description on your old site, so each is described by the heading near it — check them, for people using screen readers.</p>` : ''}
      ${importLookLine(r.look)}
      ${contact.email || contact.phone ? `<p class="text-xs text-gray-700 mt-1">Contact details found: ${esc([contact.email, contact.phone].filter(Boolean).join(' · '))}.</p>` : ''}
      ${r.placeholders ? `<p class="text-xs font-semibold text-amber-800 mt-1">${esc(r.placeholders)} part${r.placeholders === 1 ? '' : 's'} in [square brackets] to fill in before you publish.</p>` : ''}
      ${importProductsBlock(r.products)}
      ${list(`Prices we found (${(r.prices || []).length}) — not copied: add them in Business Information ▸ Products & Services`, r.prices, 'text-amber-800')}
      ${list(`Left out as menus or notices (${(r.leftOut || []).length}) — check nothing important is here`, r.leftOut)}
      ${list(`Didn't fit on its page (${(r.notCarried || []).length})`, r.notCarried, 'text-amber-800')}
      ${list(`Pages in your menu not imported (${(r.notImported || []).length}) — add them yourself with + Page`, r.notImported)}
      ${importBlogList(r.blog)}
      ${r.hadForm ? `<p class="text-xs text-gray-500 mt-2">Your old site had a form${(r.formFields || []).length ? ` asking: ${esc(r.formFields.join(', '))}` : ''}. The new contact form asks for a name, email${(r.formFields || []).some((f) => /phone|tel\b|mobile|number/i.test(f)) || !(r.formFields || []).length ? ', phone' : ''} and message, and enquiries come to you on the Enquiries tab. For an email sign-up, add a sign-up section with one of your forms.</p>` : ''}
      <div class="flex flex-wrap gap-2 mt-3">
        ${btn('data-site-import-preview', state.previewImport ? 'Show my current draft' : 'Preview the imported site', !state.previewImport)}
        ${btn('data-site-import-use', 'Use this as my draft', state.previewImport)}
        ${btn('data-site-import-discard', 'Discard')}
      </div>
      <p class="text-xs text-gray-500 mt-2">"Use this as my draft" replaces your current draft with the imported pages, keeping your design. ${state.data.site.status === 'published' ? 'Your live site doesn\'t change until you publish.' : 'Nothing goes live until you publish.'}</p>`, 'border-emerald-200');
  }

  // ── Publish ────────────────────────────────────────────────────────────────
  function publishCard() {
    const s = state.data.site;
    const pnote = state.publishNote ? `<p class="text-xs font-semibold ${state.publishNote.tone === 'error' ? 'text-red-600' : 'text-green-700'} mt-3">${esc(state.publishNote.text)}</p>` : '';
    if (s.status === 'suspended') {
      return `<div class="bg-red-50 border border-red-200 rounded-2xl p-4">
        <p class="text-sm font-bold text-red-700">Your site has been taken offline by Be More Swan</p>
        <p class="text-xs text-red-700 mt-1">${esc(s.suspendedReason)}</p>
        <p class="text-xs text-red-700 mt-2">You can keep editing your draft, but it can't be published. If you think this is a mistake, <a href="/contact.html" class="underline">contact us</a>.</p></div>`;
    }
    const live = s.status === 'published';
    const address = (!s.slug || state.editingAddress)
      ? `<label class="block text-xs font-bold text-gray-700 mt-3" for="sitebuilder-slug">Your site's address</label>
         <div class="flex flex-wrap items-center gap-2 mt-1">
           <span class="flex items-center gap-1 min-w-0"><input id="sitebuilder-slug" data-site-slug class="${inputCls}" style="max-width:220px" value="${esc(state.slugTyped != null ? state.slugTyped : (s.slug || s.suggestedSlug || ''))}" autocomplete="off" spellcheck="false"><span class="text-xs text-gray-500">.${esc(s.domain)}</span></span>
           ${btn('data-site-address-save', 'Save address', true)}${s.slug ? btn('data-site-address-cancel', 'Cancel') : ''}
         </div>
         <p class="text-xs text-gray-500 mt-1">Lower-case letters, numbers and hyphens. You can connect your own domain name later.</p>`
      : `<p class="text-xs text-gray-600 mt-2">Address: <a href="${esc(s.url)}" target="_blank" rel="noopener" class="font-semibold underline">${esc(s.url.replace('https://', ''))}</a> ${btn('data-site-address-edit', 'Change')}</p>`;
    const status = live
      ? `<p class="text-sm font-black text-gray-900">Your site is live</p>
         <p class="text-xs text-gray-500 mt-1">${s.unpublishedChanges ? 'You have changes that aren\'t live yet — visitors see the version you last published until you press Publish.' : 'Visitors see exactly what is in the preview.'}</p>`
      : `<p class="text-sm font-black text-gray-900">Publish your site</p>
         <p class="text-xs text-gray-500 mt-1">${s.publishedVersion ? 'Your site is offline. Publish to put it back.' : 'Nothing is live yet. When you publish, anyone can visit your site and search engines can find it.'}</p>`;
    const canPublish = !s.publishBlocker && (!live || s.unpublishedChanges);
    const actions = `<div class="flex flex-wrap gap-2 mt-3">
        ${btn(`data-site-publish ${canPublish ? '' : 'disabled'}`, live ? 'Publish changes' : 'Publish', true)}
        ${live ? `<a href="${esc(s.url)}" target="_blank" rel="noopener" class="btn-secondary border px-3 py-1.5 text-xs font-bold rounded-lg">View live site</a>${btn('data-site-unpublish', 'Take offline')}` : ''}
        ${s.publishedVersion ? btn('data-site-versions', state.versions ? 'Hide earlier versions' : 'Earlier versions') : ''}
      </div>
      ${s.publishBlocker ? `<p class="text-xs font-semibold text-amber-800 mt-2">${esc(s.publishBlocker)}</p>` : ''}`;
    const versions = state.versions ? `<ul class="mt-3 space-y-1">${state.versions.length ? state.versions.map((v) => `
        <li class="flex flex-wrap items-center justify-between gap-2 text-xs border border-gray-200 rounded-lg px-3 py-2">
          <span>Version ${esc(v.version)} · ${esc(new Date(v.publishedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))} · ${esc(v.pages)} page${v.pages === 1 ? '' : 's'}${v.version === s.publishedVersion && live ? ' · <strong>live</strong>' : ''}</span>
          ${btn(`data-site-restore="${esc(v.version)}"`, 'Copy into my draft')}
        </li>`).join('') : '<li class="text-xs text-gray-500">No earlier versions.</li>'}</ul>
        <p class="text-xs text-gray-500 mt-1">Copying a version replaces your draft with it. Your live site only changes when you publish.</p>` : '';
    const credit = s.credit ? '<p class="text-xs text-gray-500 mt-2">The bottom of every page says “Made with Be More Swan”, linking to us, beside “Report this site”.</p>' : '';
    return card(`${status}${address}${actions}${credit}${versions}${pnote}${s.slug ? domainBlock() : ''}`, live ? 'border-green-200' : '');
  }

  // ── Their own domain (site-domains.ts) ─────────────────────────────────────────────────────
  // Owners and admins connect it (sites.ts gates it too); the steps are the records to add where
  // the domain was bought, then "Check now" until it is live.
  function domainLabel(phase) {
    return phase === 'live' ? 'Live'
      : phase === 'securing' ? 'Setting up https'
      : phase === 'connecting' ? 'DNS is right — connecting'
      : phase === 'held_elsewhere' ? 'Still attached to another Netlify site'
      : 'Waiting for your DNS settings';
  }
  // After "Check now": say what the check found, not just that it ran.
  function domainCheckNote(data) {
    const d = (data && data.site && data.site.customDomain) || {};
    const phase = d.phase || d.status;
    if (phase === 'live') return `Live — ${d.domain} now shows your website.`;
    if (phase === 'securing') return 'Your DNS is right and the domain is connected. The secure (https) connection is being set up — we\'ll email you when it\'s live.';
    if (phase === 'held_elsewhere') return 'Your DNS is right, but another Netlify site still has this domain. Remove it there, then press Check now.';
    if (phase === 'connecting') return 'Your DNS is right. We\'re finishing the connection and keep checking every 10 minutes — no need to press again.';
    return 'Not pointing here yet. DNS changes can take a few hours — we keep checking every 10 minutes for 3 days and email you when it\'s live.';
  }
  // Who manages the domain (site-domains.ts lookupDomainRegistry): say where to go, not "where you bought it".
  function whereToEdit(d) {
    const name = esc(d.altDomain || d.domain);
    const r = d.registry || {};
    if (r.netlifyDns) return `<strong>${name}</strong>'s DNS is on <strong>Netlify DNS</strong>. In the Netlify account that holds it, open <strong>Domains → ${name}</strong> and add:`;
    if (r.dnsManagedBy) return `<strong>${name}</strong>'s DNS is managed by <strong>${esc(r.dnsManagedBy)}</strong>. Log in to ${esc(r.dnsManagedBy)}, open the domain's <strong>DNS</strong> settings (sometimes "Manage DNS" or "DNS records") and add:`;
    return `Where you bought <strong>${name}</strong>, open its <strong>DNS</strong> settings and add:`;
  }
  // Bought through / renews by — and a warning when renewal is close, so a lapsed domain doesn't take the site down.
  function registryLine(d) {
    const r = d.registry || {};
    if (!r.boughtThrough && !r.expiresAt) return '';
    const exp = r.expiresAt ? new Date(r.expiresAt) : null;
    const days = exp ? Math.round((exp.getTime() - Date.now()) / 86400000) : null;
    const when = exp ? exp.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const parts = [r.boughtThrough ? `Registered through ${esc(r.boughtThrough)}` : '', exp ? `renews by ${esc(when)}` : ''].filter(Boolean).join(' · ');
    const soon = days != null && days <= 60;
    return `<p class="text-xs mt-2 ${soon ? 'text-amber-800 font-bold' : 'text-gray-500'}">${parts}${soon ? ` — ${days <= 0 ? 'it has expired' : `${days} day${days === 1 ? '' : 's'} left`}. If it lapses, your website goes offline: renew it with ${esc(r.boughtThrough || 'whoever you bought it from')}.` : '.'}</p>`;
  }
  function domainBlock() {
    const d = state.data.site.customDomain || {};
    const canEdit = (state.data.payments || {}).canConnect !== false;
    const head = '<p class="text-sm font-black text-gray-900 mt-5 pt-4 border-t border-gray-100">Your own domain</p>';
    if (!d.available && !d.domain) return `${head}<p class="text-xs text-gray-500 mt-1">Using a domain you own (like yourbusiness.co.uk) is coming soon.</p>`;
    if (!d.domain) {
      if (!canEdit) return `${head}<p class="text-xs text-gray-500 mt-1">The workspace owner or an admin can connect a domain you own.</p>`;
      return `${head}
        <p class="text-xs text-gray-500 mt-1">Already own a domain, like yourbusiness.co.uk? Use it for this site. You'll add one or two settings where you bought it (GoDaddy, 123 Reg, IONOS, Namecheap…) — we show you exactly what. Your ${esc(state.data.site.domain)} address keeps working and sends visitors to it.</p>
        <div class="flex flex-wrap items-center gap-2 mt-2"><input data-site-domain-input class="${inputCls}" style="max-width:260px" placeholder="yourbusiness.co.uk" value="${esc(state.domainTyped || '')}" autocomplete="off" spellcheck="false">${btn('data-site-domain-add', 'Connect', true)}</div>`;
    }
    // The heading follows the phase (site-domains.ts domainPhase), so it never says "waiting for your
    // DNS" above "Your DNS is right" — and the records table only shows while there's something to add.
    const phase = d.phase || (d.status === 'pending_dns' ? 'needs_dns' : d.status);
    const tone = phase === 'live' ? 'text-green-700' : 'text-amber-800';
    const label = domainLabel(phase);
    const records = phase === 'needs_dns' || (d.status === 'live' && d.altDomain && /without www/.test(d.detail || ''))
      ? `<p class="text-xs text-gray-700 mt-3">${whereToEdit(d)}</p>
         <div class="overflow-x-auto mt-1"><table class="text-xs w-full border border-gray-200 rounded-lg" style="border-collapse:separate">
           <tr class="bg-gray-50 text-gray-600"><th class="text-left px-2 py-1">Type</th><th class="text-left px-2 py-1">Name / Host</th><th class="text-left px-2 py-1">Value / Points to</th></tr>
           ${(d.records || []).map((r) => `<tr><td class="px-2 py-1 font-bold">${esc(r.type)}</td><td class="px-2 py-1 font-mono">${esc(r.name)}</td><td class="px-2 py-1 font-mono">${esc(r.value)} <span class="ml-1">${btn(`data-site-copy="${esc(r.value)}"`, 'Copy')}</span></td></tr>
             <tr><td></td><td colspan="2" class="px-2 pb-1 text-gray-500">${esc(r.note)}</td></tr>`).join('')}
         </table></div>
         <p class="text-xs text-gray-500 mt-1">Some providers call Name "Host" and want it left blank or "@" for the bare domain. Changes can take from a few minutes to a few hours.</p>
         <p class="text-xs text-gray-700 mt-2"><strong>Moving from another website?</strong> Keep it running until this says <strong>Live</strong> — visitors see the old one until then, and the new one straight after. Then you can cancel it.</p>`
      : '';
    return `${head}
      <p class="text-xs mt-1"><strong>${esc(d.domain)}</strong>${d.altDomain ? ` <span class="text-gray-500">(and ${esc(d.altDomain)})</span>` : ''} · <span class="font-bold ${tone}">${esc(label)}</span></p>
      ${d.detail ? `<p class="text-xs text-gray-600 mt-1">${esc(d.detail)}</p>` : ''}
      ${records}
      ${registryLine(d)}
      ${canEdit ? `<div class="flex flex-wrap gap-2 mt-3">${d.status !== 'live' ? btn('data-site-domain-check', 'Check now', true) : ''}${btn('data-site-domain-remove', 'Remove domain')}</div>` : ''}`;
  }

  function placeholdersCard() {
    const list = state.data.placeholders || [];
    if (!list.length) return '';
    return `<div class="bg-amber-50 border border-amber-200 rounded-2xl p-4">
      <p class="text-sm font-bold text-amber-800">${list.length} part${list.length === 1 ? '' : 's'} in [square brackets] to fill in with your real details before you publish</p>
      <p class="text-xs text-amber-800 mt-1">Tap one to go to it.</p>
      <ul class="mt-2 flex flex-wrap gap-2">${list.slice(0, 8).map((x, i) => `<li>${btn(`data-site-fix="${i}"`, `${esc(x.pageTitle)}: ${esc(x.text)}`)}</li>`).join('')}</ul>
      ${list.length > 8 ? `<p class="text-xs text-amber-800 mt-2">and ${esc(list.length - 8)} more.</p>` : ''}</div>`;
  }

  // ── Painting ───────────────────────────────────────────────────────────────
  // render() builds the tab as named blocks and paints them into wrappers that stay. A `keep` block
  // (the template galleries, full of live previews) is rewritten only when its HTML changed; the rest
  // are rewritten each time, keeping what was typed into a box the server hasn't changed since — so a
  // click, a save or the drafting poll no longer wipes a half-typed page title or draft request.
  // The section form is left out: syncEditing keeps it in state.editing, by position.
  const KEEP_TYPED = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]),textarea,select';
  function fieldKey(el) {
    if (el.closest('[data-site-section-form]')) return null;
    if (el.name) return `name=${el.name}`;
    const a = [...el.attributes].find((x) => x.name.startsWith('data-') && x.name !== 'data-max');
    return a ? `${a.name}=${a.value}` : null;
  }
  const defaultOf = (el) => (el.tagName === 'SELECT' ? ([...el.options].find((o) => o.defaultSelected) || el.options[0] || { value: '' }).value : el.defaultValue);
  function writeKeepingTyped(el, html) {
    const typed = new Map();
    const count = new Map();
    let focus = null;
    el.querySelectorAll(KEEP_TYPED).forEach((c) => {
      const k = fieldKey(c);
      if (!k) return;
      count.set(k, (count.get(k) || 0) + 1);
      if (c.value !== defaultOf(c)) typed.set(k, { value: c.value, was: defaultOf(c) });
      if (c === document.activeElement) focus = { k, from: c.selectionStart, to: c.selectionEnd };
    });
    el.innerHTML = html;
    el.querySelectorAll(KEEP_TYPED).forEach((c) => {
      const k = fieldKey(c);
      if (!k || count.get(k) !== 1) return;
      const t = typed.get(k);
      if (t && defaultOf(c) === t.was) { c.value = t.value; if (c.dataset.max) updateLenNote(c); }
      if (focus && focus.k === k) {
        c.focus({ preventScroll: true });
        try { if (focus.from != null) c.setSelectionRange(focus.from, focus.to); } catch { /* a select or colour box */ }
      }
    });
  }
  /** blocks: [key, html, { keep, live, attrs }] in order (attrs: set on the wrapper when it is made). An empty block is hidden; a `live` one (the note)
   *  stays in the page, empty and zero-height, so screen readers announce what is said in it. */
  function paintBlocks(parent, blocks) {
    const want = new Set(blocks.map(([key]) => key));
    [...parent.children].forEach((el) => { if (!want.has(el.dataset.siteBlock)) el.remove(); });
    let prev = null;
    for (const [key, html, opts = {}] of blocks) {
      let el = [...parent.children].find((x) => x.dataset.siteBlock === key);
      if (!el) {
        el = document.createElement('div');
        el.dataset.siteBlock = key;
        if (opts.live) { el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); }
        Object.entries(opts.attrs || {}).forEach(([k, v]) => el.setAttribute(k, v));
      }
      const at = prev ? prev.nextSibling : parent.firstChild;
      if (el !== at) parent.insertBefore(el, at);
      if (!opts.keep || el._html !== html) { writeKeepingTyped(el, html); el._html = html; }
      if (opts.live) el.style.marginTop = html ? '' : '0';
      else el.hidden = !html;
      prev = el;
    }
  }
  /** Ties each label to the box after it (for/id) and names boxes that have only a placeholder, so a
   *  screen reader says what each box is for. One pass after painting covers every field helper. */
  let fieldSeq = 0;
  function nameFields(root) {
    root.querySelectorAll('label:not([for])').forEach((l) => {
      if (l.querySelector('input,select,textarea')) return;
      const n = l.nextElementSibling;
      const box = n && (n.matches('input,select,textarea') ? n : n.querySelector('input:not([type=hidden]),select,textarea'));
      if (!box) return;
      if (!box.id) box.id = `sb-field-${++fieldSeq}`;
      l.htmlFor = box.id;
    });
    root.querySelectorAll('input[placeholder]:not([aria-label]),textarea[placeholder]:not([aria-label])').forEach((c) => {
      if (!c.labels || !c.labels.length) c.setAttribute('aria-label', c.placeholder);
    });
  }
  /** After painting: the saved section back in view, and a new note where it can be seen — the note
   *  sits above the tabs, far from a Save at the bottom of a long form. */
  function afterPaint(host) {
    nameFields(host);
    const form = state.editing && host.querySelector('[data-site-section-form]');
    if (form && state.editing.base == null) { syncEditing(form); state.editing.base = formSig(); }
    // Edit / Add a section: the form opens below the section list — bring it into view, focused.
    if (state.focusEditor) {
      state.focusEditor = false;
      if (form) {
        form.scrollIntoView({ block: 'start' });
        const first = form.querySelector('input:not([type=hidden]),textarea,select');
        (first || form.querySelector('button')).focus({ preventScroll: true });
      }
    }
    if (state.focusSel) {
      const el = host.querySelector(state.focusSel);
      state.focusSel = null;
      if (el) {
        el.scrollIntoView({ block: 'start' });
        const box = el.matches('input,textarea,select') ? el : el.querySelector('input:not([type=hidden]),textarea,select');
        if (box) box.focus({ preventScroll: true });
      }
    }
    if (state.focusSection) {
      const row = host.querySelector(`[data-site-edit="${CSS.escape(state.focusSection)}"]`);
      state.focusRow = state.focusSection;
      state.focusSection = null;
      if (row) { row.scrollIntoView({ block: 'center' }); row.focus({ preventScroll: true }); }
    }
    let beside = false;
    if (state.note && state.note !== state.noteShown && state.noteAt) {
      // Said again beside the button that was pressed (the live note above the tabs is what a
      // screen reader announces, so this copy is hidden from it).
      const a = host.querySelector(state.focusRow ? `[data-site-edit="${CSS.escape(state.focusRow)}"]` : state.noteAt);
      const at = a && (a.closest('li') || a.parentElement);
      if (at) {
        const cls = state.note.tone === 'error' ? 'text-red-600' : state.note.tone === 'warn' ? 'text-amber-800' : 'text-green-700';
        at.insertAdjacentHTML('beforeend', `<p data-site-beside class="w-full basis-full text-xs font-semibold mt-1 ${cls}"><span aria-hidden="true">${esc(state.note.text)}</span>${state.note.billing ? ` ${btn('data-site-billing', 'See plans')}` : ''}${state.note.undo && state.undo ? ` ${btn('data-site-undo data-beside', 'Undo')}` : ''}</p>`);
        beside = true;
      }
    }
    if (state.note && state.note !== state.noteShown) {
      state.noteAt = null;
      // The repaint replaced the button that was pressed: focus the same one again (or, after a
      // removal, its Undo), unless something above already moved focus on purpose.
      const want = state.refocus;
      state.refocus = null;
      const lost = !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;
      if (want && lost) {
        const el = host.querySelector(`${want}[data-beside]`) || host.querySelector(want);
        if (el && !el.disabled) el.focus({ preventScroll: true });
      }
    }
    state.focusRow = null;
    if (state.note && state.note !== state.noteShown && !beside) {
      const n = host.querySelector('[data-site-block="note"]');
      const r = n && n.getBoundingClientRect();
      if (r && (r.top < 0 || r.bottom > window.innerHeight)) {
        if (typeof window.showToast === 'function') window.showToast(state.note.text, { icon: state.note.tone === 'ok' ? '✅' : '⚠️' });
        else n.scrollIntoView({ block: 'center' });
      }
    }
    state.noteShown = state.note;
  }

  function render() {
    const host = document.querySelector(`[data-site-host="${state.surface}"]`);
    if (!host) return;
    if (!state.loaded) { host.innerHTML = card('<p class="text-sm text-gray-500 text-center">Loading your website…</p>'); return; }
    if (state.loadError && !state.data) { host.innerHTML = card(`<p class="text-sm font-bold text-gray-700 text-center">Could not load your website</p><p class="text-xs text-gray-500 mt-2 text-center">${esc(state.loadError)}</p><div class="mt-3 text-center">${btn('data-site-retry', 'Try again', true)}</div>`); return; }
    paintTabBadges();
    if (state.surface !== 'website') {
      // What was typed into the listing form survives the repaint.
      if (state.surface === 'listings' && state.listingEdit && document.querySelector('[data-listing-form]')) state.listingEdit = readListingForm();
      const body = state.surface === 'enquiries' ? enquiriesPanel() : state.surface === 'orders' ? ordersPanel() : state.surface === 'listings' ? listingsPanel() : bookingsPanel();
      if (!host.querySelector(':scope > [data-site-surface]')) host.innerHTML = '<div data-site-surface class="max-w-4xl space-y-4"></div>';
      paintBlocks(host.firstElementChild, [['note', noteHtml(), { live: true }], ['body', body]]);
      afterPaint(host);
      return;
    }
    if (!host.querySelector(':scope > [data-site-layout]')) {
      host.innerHTML = '<div data-site-layout class="grid gap-4 lg:grid-cols-2"><div data-site-head class="min-w-0"></div><div data-sb-work class="min-w-0 tab-card"><div data-site-subtabs></div><div id="site-subtab-panel" role="tabpanel" class="px-4 pb-4 pt-2"><div data-sb-blocks class="space-y-4"></div><div data-sb-preview-col class="min-w-0"></div></div></div><div data-sb-pane class="min-w-0"><div data-sb-chat></div></div></div>';
    }
    const layout = host.querySelector(':scope > [data-site-layout]');
    const blocksEl = layout.querySelector('[data-sb-blocks]');
    const s = state.data.site;
    const fresh = isFresh();
    const step = fresh ? setupStep() : 0;
    const imp = state.data.import;
    // Which tab. The Website tab (preview and chat) opens first, unless an imported draft is waiting to be
    // looked at, which is on Set up. Finishing set-up moves on to Pages once, so the words just written are
    // what the owner sees next.
    if (!state.landed) { state.landed = true; if (imp && imp.status === 'ready') state.panel = 'setup'; }
    if (!state.panel) state.panel = 'chat';
    if (state.wasFresh && !fresh && state.panel === 'setup') state.panel = 'pages';
    state.wasFresh = fresh;
    // During set-up the other tabs are for looking around: their buttons give way to the step's.
    quietPrimary = fresh && !state.editing && state.panel !== 'setup';
    const P = state.panel;
    paintSubtabs(host);
    layout.querySelector('#site-subtab-panel')?.setAttribute('aria-labelledby', `site-subtab-${P}`);
    // A new site's steps are one at a time, so none is hidden behind a click (fold.js).
    const stepOpen = { attrs: { 'data-no-fold': '' } };
    const blocks = P === 'chat' ? [] : P === 'setup' ? (fresh ? [
      ['first-setup', setupStepsHtml(step), stepOpen],
      ['first-features', step === 1 ? featuresCard(true) : '', stepOpen],
      ['first-templates', step === 2 && !def().settings.template ? templatesCard(true) : '', { keep: true, ...stepOpen }],
      ['first-import', imp || step === 2 ? importCard('start') : '', stepOpen],
      ['first-skip', step === 2 && !imp ? setupSkipHtml() : '', stepOpen],
      ['first-draft', step === 3 || s.drafting ? draftCard('start') : '', stepOpen],
    ] : [
      ['import', imp ? importCard('start') : ''],
      ['details', detailsPanel()],
      ['draft-again', draftCard('again')],
      ['import-again', imp ? '' : importCard('again')],
    ]) : P === 'design' ? [
      ['templates', templatesCard(false), { keep: true }],
      ['design', designPanel()],
    ] : P === 'pages' ? [
      // A template chosen but its words never written: writing them is the next step.
      ['draft', !fresh && (s.drafting || (def().settings.template && !s.publishedVersion)) ? draftCard('start') : ''],
      ['placeholders', placeholdersCard()],
      ['pages', pagesPanel()],
    ] : [
      ['placeholders', placeholdersCard()],
      // The tab's one job, so its buttons aren't behind a click.
      ['publish', fresh ? card(`<p class="text-sm font-black text-gray-900">Publish your site</p><p class="text-xs text-gray-500 mt-1">There's nothing to publish yet. Finish setting up your website first — ${btn('data-site-subtab="setup"', 'Go to Set up')}</p>`) : publishCard(), { attrs: { 'data-no-fold': '' } }],
    ];
    // Drafting takes a minute or two and can be started from more than one tab: say it on all of them.
    const drafting = s.drafting && !blocks.some(([k, h]) => (k === 'draft' || k === 'first-draft') && h) ? draftCard('start') : '';
    quietPrimary = false;
    layout.setAttribute('data-sb-mode', P === 'chat' ? 'chat' : 'edit');
    paintBlocks(blocksEl, [
      ['note', noteHtml(), { live: true }],
      ['drafting', drafting],
      ...blocks.map(([k, h, o]) => [`${P}-${k}`, h, o || {}]),
      // The preview is a button away in the tab header ("Preview my site", headHtml): it opens over the page.
    ]);
    paintChat(layout.querySelector('[data-sb-chat]'));
    paintPreview(layout.querySelector('[data-sb-preview-col]'));
    afterPaint(host);
  }

  // The counts on the Enquiries / Orders / Bookings tabs — visible from every tab.
  function paintTabBadges() {
    const set = (id, n) => {
      const b = document.getElementById(id);
      if (!b) return;
      b.textContent = n ? String(n) : '';
      b.style.display = n ? '' : 'none';
      b.classList.toggle('hidden', !n);
    };
    const d = state.data || {};
    // Orders and Bookings tabs follow what the website does.
    const show = (id, on) => { const b = document.getElementById(id); if (b) { b.classList.toggle('hidden', !on); b.style.display = on ? '' : 'none'; } };
    // The Calendar tab is this assistant's bookings calendar (assistant-calendar.js), so it goes with them.
    if (state.data) { show('maintab-btn-siteorders', featureOn('shop')); show('maintab-btn-sitebookings', featureOn('bookings')); show('maintab-btn-calendar', featureOn('bookings')); show('maintab-btn-sitelistings', listingsOn()); }
    set('site-listings-badge', (state.listings && state.listings.pending) || 0);
    // The card beside the hero: people waiting on an answer.
    if (state.data) {
      const waiting = [['siteenquiries', 'Enquiries', d.newEnquiries || 0], ['siteorders', 'Orders', d.newOrders || 0], ['sitebookings', 'Bookings', (d.booking && d.booking.waiting) || 0]].filter((x) => x[2]);
      window._setNeedsYouItems?.(waiting.map(([tab, label, n]) => ({ id: tab, tab, label, count: n, sub: `${n} new` })));
      window._setNeedsYouCount?.(waiting.reduce((sum, x) => sum + x[2], 0));
    }
    set('site-enquiries-badge', d.newEnquiries || 0);
    set('site-orders-badge', d.newOrders || 0);
    set('site-bookings-badge', (d.booking && d.booking.waiting) || 0);
  }

  function rerender() { if (state.rendered) render(); }
  const say = (text, tone) => { state.note = text ? { text, tone } : null; rerender(); };
  const hostOf = (e) => e.target.closest && e.target.closest('[data-site-host]');

  // ── Events (bound once) ────────────────────────────────────────────────────
  // The preview's swans: `load` does not bubble, so listen in the capture phase.
  document.addEventListener('load', (e) => {
    if (e.target && e.target.matches && e.target.matches('iframe[data-site-preview]')) {
      // With the chat docked, "Select" does what the preview's swans did — two ways to one thing
      // confused people (owner, 2026-11-05), so the swans stay only where there is no docked chat.
      if (!chatAvailable()) swanThePreview(e.target);
      if (picker.on) attachPicker(e.target);
      // A picture still being made: its placeholder again (a reload that isn't the picture landing).
      if (state.pictureWorking) paintPictureWorking(e.target);
    }
  }, true);
  document.addEventListener('submit', async (e) => {
    const form = e.target.closest && e.target.closest('[data-site-section-form]');
    if (!form || !state.assistantId) return;
    e.preventDefault();
    if (state.busy) return;
    // A picture with no description would be left out by the server: stop here and say so, beside Save.
    const noAlt = [...form.querySelectorAll('[data-alt-needed]')].filter((x) => !x.value.trim());
    if (noAlt.length) {
      noAlt.forEach(markAlt);
      let msg = form.querySelector('[data-site-form-error]');
      if (!msg) {
        form.querySelector('[data-site-section-save]').insertAdjacentHTML('afterend', '<p data-site-form-error role="alert" class="text-xs font-semibold text-red-600 mt-2"></p>');
        msg = form.querySelector('[data-site-form-error]');
      }
      msg.textContent = `${noAlt.length === 1 ? 'A picture still needs' : `${noAlt.length} pictures still need`} a few words on what ${noAlt.length === 1 ? 'it shows' : 'they show'} before you save.`;
      noAlt[0].scrollIntoView({ block: 'center' });
      noAlt[0].focus({ preventScroll: true });
      return;
    }
    state.trigger = e.submitter || form.querySelector('[data-site-section-save]');
    const ed = state.editing;
    const props = readForm(form, ed.type);
    const look = readLook(form);
    const toPageId = readPagePick(form);
    const moving = toPageId && toPageId !== ed.pageId;
    const ops = ed.sectionId
      ? [{ op: 'update_section', pageId: ed.pageId, sectionId: ed.sectionId, props, look },
        ...(moving ? [{ op: 'move_section', pageId: ed.pageId, sectionId: ed.sectionId, toPageId, toIndex: 99 }] : [])]
      : [{ op: 'add_section', pageId: moving ? toPageId : ed.pageId, section: { type: ed.type, props, look }, ...(ed.index != null && !moving ? { index: ed.index } : {}) }];
    await apply(ops, () => {
      state.editing = null;
      if (moving) state.pageId = toPageId;
      const sections = (page() || { sections: [] }).sections;
      const added = ed.index != null && !moving ? sections[ed.index] : sections[sections.length - 1];
      state.focusSection = ed.sectionId || (added || {}).id || null;
    });
  });

  document.addEventListener('click', async (e) => {
    if (!state.assistantId || !hostOf(e)) return;
    const t = (sel) => e.target.closest(sel);
    const p = page();
    state.trigger = t('button');
    if (t('[data-site-billing]')) { window.loadView?.('billing'); return; }
    if (t('[data-site-retry]')) { state.loaded = false; state.loadError = null; render(); load(); return; }
    const fix = t('[data-site-fix]');
    if (fix) {
      // A [placeholder]: open where it is — its section's form, the page's details, or Details.
      const x = (state.data.placeholders || [])[Number(fix.dataset.siteFix)];
      if (!x || !(await leaveEditor())) return;
      state.editing = null;
      const pg = def().pages.find((q) => q.id === x.pageId);
      const sec = pg && x.sectionId && pg.sections.find((q) => q.id === x.sectionId);
      if (!pg || x.pageTitle === 'Site details') { state.panel = 'setup'; state.focusSel = '[data-site-block^="panel-"]'; render(); return; }
      state.panel = 'pages'; state.pageId = pg.id; state.previewPath = pathOf(pg);
      if (sec && FORMS[sec.type]) {
        state.editing = { pageId: pg.id, sectionId: sec.id, type: sec.type, props: JSON.parse(JSON.stringify(sec.props)), look: { ...LOOK_DEFAULT, ...(sec.look || {}) } };
        state.focusEditor = true;
      } else state.focusSel = '[data-site-page-title]';
      render();
      return;
    }

    const panel = t('[data-site-panel]') || t('[data-site-subtab]');
    if (panel) {
      // The four panel buttons this replaced were Pages / Design / Templates / Details: the last two
      // live in Design and Set up now, so any old name still lands somewhere sensible.
      const want = { templates: 'design', details: 'setup' }[panel.dataset.sitePanel || panel.dataset.siteSubtab] || panel.dataset.sitePanel || panel.dataset.siteSubtab;
      // Enquiries, Orders and Bookings are tabs of their own now.
      if (want === 'enquiries' || want === 'orders' || want === 'bookings') { window._activateMainTab?.(`site${want}`); return; }
      if (want !== state.panel && !(await leaveEditor())) return;
      if (want !== state.panel) state.editing = null;
      state.panel = want;
      render();
      return;
    }
    // ── Listings tab ──
    if (t('[data-site-open-listings]')) { window._activateMainTab?.('sitelistings'); return; }
    if (t('[data-listing-new]')) { state.listingEdit = { kind: 'event' }; state.listingError = null; render(); document.querySelector('[data-listing-form] [name="l-title"]')?.focus(); return; }
    if (t('[data-listing-cancel]')) { state.listingEdit = null; state.listingError = null; render(); return; }
    const lEdit = t('[data-listing-edit]');
    if (lEdit) {
      const l = (state.listings.listings || []).find((x) => x.id === Number(lEdit.dataset.listingEdit));
      if (l) { state.listingEdit = { ...l }; state.listingError = null; render(); document.querySelector('[data-listing-form]')?.scrollIntoView({ block: 'start' }); }
      return;
    }
    if (t('[data-listing-picture]')) {
      state.listingEdit = readListingForm();
      window.MediaPicker.open({ title: 'Choose a picture', assistantName: state.assistantName, topic: state.listingEdit.title || '', onPick: (asset) => {
        state.thumbs[asset.id] = asset.url;
        state.listingEdit = { ...state.listingEdit, imageAssetId: asset.id, imageAlt: state.listingEdit.imageAlt || altFromName(asset.name || asset.title || '') };
        render();
      } });
      return;
    }
    if (t('[data-listing-picture-remove]')) { state.listingEdit = { ...readListingForm(), imageAssetId: null, imageAlt: null }; render(); return; }
    if (t('[data-listing-save]')) {
      const l = readListingForm();
      const fields = { kind: l.kind, title: l.title, category: l.category, summary: l.summary, body: l.body, location: l.location, linkUrl: l.linkUrl || null, linkLabel: l.linkLabel,
        imageAssetId: l.imageAssetId || null, imageAlt: l.imageAlt || null,
        ...(l.kind === 'event' ? { startsOn: l.startsOn || null, endsOn: l.endsOn || null, startTime: l.startTime || null, endTime: l.endTime || null } : { startsOn: null, endsOn: null, startTime: null, endTime: null }) };
      state.listingEdit = l;
      try {
        if (l.id) await lcall('PATCH', { id: l.id, ...fields }); else await lcall('POST', fields);
        state.listingEdit = null; state.listingError = null;
        state.note = { text: l.id ? 'Saved.' : 'Added.', tone: 'ok' };
        state.version++;
      } catch (err) { state.listingError = err.message; }
      await loadListings();
      return;
    }
    const lDecide = t('[data-listing-decide]');
    if (lDecide) {
      try { await lcall('PATCH', { id: Number(lDecide.dataset.id), decision: lDecide.dataset.listingDecide }); state.note = { text: lDecide.dataset.listingDecide === 'approve' ? 'Approved — it now shows in your listings.' : 'Declined — it won\'t be shown.', tone: 'ok' }; state.version++; }
      catch (err) { state.note = { text: err.message, tone: 'error' }; }
      await loadListings();
      return;
    }
    const lShow = t('[data-listing-show]');
    if (lShow) {
      try { await lcall('PATCH', { id: Number(lShow.dataset.id), status: lShow.dataset.listingShow }); state.version++; }
      catch (err) { state.note = { text: err.message, tone: 'error' }; }
      await loadListings();
      return;
    }
    const lDel = t('[data-listing-delete]');
    if (lDel) {
      const l = (state.listings.listings || []).find((x) => x.id === Number(lDel.dataset.listingDelete));
      const ok = typeof window.confirmModal === 'function'
        ? await window.confirmModal(`Delete <strong>${esc(l ? l.title : 'this listing')}</strong> for good? Its page on your site stops working. To take it off your site for now, choose Hide instead.`, { title: 'Delete this listing?', confirmLabel: 'Delete', cancelLabel: 'Keep it' })
        : true;
      if (!ok) return;
      try { await lcall('DELETE', null, `?id=${encodeURIComponent(lDel.dataset.listingDelete)}`); state.note = { text: 'Deleted.', tone: 'ok' }; state.version++; }
      catch (err) { state.note = { text: err.message, tone: 'error' }; }
      await loadListings();
      return;
    }
    const enq = t('[data-site-enquiry]');
    if (enq) {
      try {
        await post({ action: 'enquiry_done', assistantId: state.assistantId, id: Number(enq.dataset.siteEnquiry), done: enq.dataset.done === '1' });
        state.data = await post({ action: 'get', assistantId: state.assistantId });
      } catch (err) { state.note = { text: err.message, tone: 'error' }; }
      await loadEnquiries();
      return;
    }
    const toClient = t('[data-site-make-client]');
    if (toClient) {
      const bookings = toClient.dataset.siteMakeClient === 'bookings';
      const x = ((bookings ? state.bookings : state.enquiries) || []).find((r) => String(r.id) === toClient.dataset.id);
      if (x) window.ClientLink?.fromPerson(bookings ? { name: x.customerName, email: x.customerEmail } : { name: x.name, email: x.email });
      return;
    }
    const toAud = t('[data-site-enquiry-audience]');
    if (toAud) {
      const q = (state.enquiries || []).find((x) => String(x.id) === toAud.dataset.siteEnquiryAudience);
      if (!q) return;
      const ok = await window.confirmModal(`Add <strong>${esc(q.name)}</strong> (${esc(q.email)}) to your Audience? Only do this if they've told you they'd like your emails — your Email Marketing Assistant will be able to send them news and offers.`, { title: 'Add to your Audience?', confirmLabel: 'They agreed — add them', cancelLabel: 'Not now' });
      if (!ok) return;
      try {
        const r = await post({ action: 'enquiry_to_audience', assistantId: state.assistantId, id: q.id, agreed: true });
        state.note = { text: r.note || 'Added to your Audience.', tone: 'ok' };
      } catch (err) { state.note = { text: err.message, tone: 'error' }; }
      await loadEnquiries();
      return;
    }
    if (t('[data-site-enquiries-more]')) { state.enquiryShown += 20; render(); return; }
    const ord = t('[data-site-order]');
    if (ord) {
      try {
        await post({ action: 'order_done', assistantId: state.assistantId, id: Number(ord.dataset.siteOrder), done: ord.dataset.done === '1' });
        state.data = await post({ action: 'get', assistantId: state.assistantId });
      } catch (err) { state.note = { text: err.message, tone: 'error' }; }
      await loadOrders();
      return;
    }
    if (t('[data-site-orders-more]')) { state.orderShown += 20; render(); return; }
    // Keep the Delivery & returns details open across re-renders (orders loading, a save).
    if (t('[data-shop-details] > summary')) state.shopOpen = !t('[data-shop-details]').open;
    if (t('[data-shop-save]')) {
      const root = t('[data-shop-save]').closest('.rounded-2xl') || document;
      const settings = {};
      root.querySelectorAll('[data-shop-field]').forEach((el) => { settings[el.dataset.shopField] = el.dataset.shopField === 'returnsDays' ? Number(el.value) : el.value; });
      settings.exceptions = [...root.querySelectorAll('[data-shop-ex]')].filter((el) => el.checked).map((el) => el.dataset.shopEx);
      state.shopError = null; state.shopSaved = null;
      try {
        state.data = await post({ action: 'shop_settings', assistantId: state.assistantId, settings });
        const gaps = (state.data.payments || {}).shopMissing || [];
        state.shopSaved = gaps.length ? `Saved. Still needed: ${gaps.join(', ')}.` : 'Saved — your Delivery & returns page is ready.';
        state.shopOpen = false;
      } catch (err) { state.shopError = err.message; state.shopOpen = true; }
      render();
      return;
    }
    if (t('[data-site-connect]')) {
      // Stripe's own onboarding, in this tab; Stripe sends them back to this Website tab.
      // The message goes beside the button: the page-level note sits above the tabs, out of sight down
      // here, so a failure used to look like nothing happening but a preview refresh.
      state.paymentsError = null;
      try {
        const r = await post({ action: 'payments_connect', assistantId: state.assistantId });
        if (!r.url) throw new Error('Stripe didn\'t send a link to continue. Try again in a minute.');
        window.location.href = r.url;
      } catch (err) { state.paymentsError = err.message; render(); }
      return;
    }
    const pg = t('[data-site-page]');
    if (pg) {
      if (pg.dataset.sitePage !== p.id && !(await leaveEditor())) return;
      if (pg.dataset.sitePage !== p.id) state.editing = null;
      state.pageId = pg.dataset.sitePage; state.previewPath = pathOf(page()); render(); return;
    }
    if (t('[data-site-pick]')) { setPicker(!picker.on); return; }
    if (t('[data-site-editor-full]')) { setEditorFull(!state.editorFull); return; }
    if (t('[data-site-preview-full]')) { setPreviewFull(true); return; }
    if (t('[data-site-preview-close]')) { setPreviewFull(false); return; }
    const dev = t('[data-site-device]');
    if (dev) { state.device = dev.dataset.siteDevice; render(); return; }
    if (t('[data-site-edit-cancel]')) {
      if (!(await leaveEditor())) return;
      const was = state.editing && state.editing.sectionId;
      state.editing = null; state.focusSection = was || null; render(); return;
    }

    const edit = t('[data-site-edit]');
    if (edit) {
      const s = p.sections.find((x) => x.id === edit.dataset.siteEdit);
      if (state.editing && state.editing.sectionId === s.id) { state.focusEditor = true; render(); return; }
      if (!(await leaveEditor())) return;
      state.editing = { pageId: p.id, sectionId: s.id, type: s.type, props: JSON.parse(JSON.stringify(s.props)), look: { ...LOOK_DEFAULT, ...(s.look || {}) } };
      state.focusEditor = true;
      render();
      return;
    }
    const addOpen = t('[data-site-add-open]');
    if (addOpen) {
      state.adding = { pageId: p.id, at: addOpen.dataset.at != null ? Number(addOpen.dataset.at) : null };
      render();
      // The clicked button was replaced by the repaint, so find the tab again from the document.
      document.querySelector('[data-site-host="website"] [data-site-add-picker] [data-site-new-section]')?.focus();
      return;
    }
    if (t('[data-site-add-close]')) {
      const at = state.adding && state.adding.at;
      state.adding = null;
      render();
      document.querySelector(`[data-site-host="website"] ${at != null ? `[data-site-add-open][data-at="${at}"]` : '[data-site-add-open]:not([data-at])'}`)?.focus();
      return;
    }
    const newSection = t('[data-site-new-section]');
    if (newSection) {
      const type = newSection.dataset.siteNewSection;
      if (!FORMS[type]) return;   // a type this editor has no form for — nothing to open
      if (!(await leaveEditor())) return;
      const index = state.adding && state.adding.pageId === p.id ? state.adding.at : null;
      state.adding = null;
      state.editing = { pageId: p.id, sectionId: null, type, index, props: JSON.parse(JSON.stringify(BLANK[type] || {})), look: { ...LOOK_DEFAULT } };
      state.focusEditor = true;
      render();
      return;
    }
    // ── Add your own words ──
    if (t('[data-site-words-open]')) { Object.assign(state.words, { open: true, pageId: p.id, error: null, proposal: null }); render(); return; }
    if (t('[data-site-words-cancel]')) { Object.assign(state.words, { open: false, file: null, error: null, text: '', note: '' }); render(); return; }
    if (t('[data-site-words-discard]')) { Object.assign(state.words, { proposal: null, open: true }); render(); return; }
    if (t('[data-site-words-place]')) {
      keepWordsDraft(hostOf(e));
      const w = state.words;
      if (!w.text.trim() && !w.file) { w.error = 'Paste your words in, or choose a file.'; render(); return; }
      w.busy = true; w.error = null; render();
      try {
        const r = await post({ action: 'words', assistantId: state.assistantId, pageId: p.id, text: w.text, note: w.note, ...(w.file ? { file: w.file } : {}) });
        w.proposal = r.proposal;
      } catch (err) { w.error = err.message; }
      w.busy = false;
      render();
      return;
    }
    if (t('[data-site-words-apply]')) {
      const ops = state.words.proposal ? state.words.proposal.ops : [];
      await apply(ops, () => { Object.assign(state.words, { open: false, proposal: null, file: null, text: '', note: '', error: null }); });
      return;
    }

    // ── Pictures (media-picker.js) ──
    const pickField = t('[data-site-pick]');
    if (pickField && window.MediaPicker) {
      const form = pickField.closest('form');
      const k = pickField.dataset.sitePick;
      const field = (FORMS[state.editing.type] || []).find((x) => x.k === k) || {};
      syncEditing(form);
      window.MediaPicker.open({
        title: field.video ? 'Choose a picture or video' : 'Choose a picture',
        video: !!field.video, topic: topicOf(state.editing.props), assistantName: state.assistantName,
        onPick: (asset) => {
          state.thumbs[asset.id] = asset.url;
          syncEditing(form);
          const prev = state.editing.props[k] || {};
          state.editing.props[k] = { assetId: asset.id, url: '', alt: prev.alt || altFromName(asset.name), ...(asset.video ? { video: true } : {}) };
          render();
        },
      });
      return;
    }
    // A card's own picture (features / steps): the same picker, written into that card.
    const itemPick = t('[data-site-item-pick]');
    if (itemPick && window.MediaPicker) {
      const form = itemPick.closest('form');
      const [k, idx] = itemPick.dataset.siteItemPick.split(':');
      syncEditing(form);
      window.MediaPicker.open({
        title: 'Choose a picture', video: false, topic: topicOf(state.editing.props), assistantName: state.assistantName,
        onPick: (asset) => {
          state.thumbs[asset.id] = asset.url;
          syncEditing(form);
          const item = (state.editing.props[k] || [])[Number(idx)];
          if (item) item.image = { assetId: asset.id, url: '', alt: (item.image && item.image.alt) || item.title || altFromName(asset.name) };
          render();
        },
      });
      return;
    }
    const itemClear = t('[data-site-item-pick-clear]');
    if (itemClear) {
      const form = itemClear.closest('form');
      const [k, idx] = itemClear.dataset.siteItemPickClear.split(':');
      syncEditing(form);
      const item = (state.editing.props[k] || [])[Number(idx)];
      if (item) item.image = null;
      render();
      return;
    }
    const clearField = t('[data-site-pick-clear]');
    if (clearField) { const form = clearField.closest('form'); syncEditing(form); state.editing.props[clearField.dataset.sitePickClear] = null; render(); return; }
    if (t('[data-site-products-import]')) {
      // An older products section: its typed-in items become Business Information products.
      const ed = state.editing;
      const ok = await window.confirmModal('Each item becomes a product in Business Information ▸ Products & Services, with its price. From then on you change names and prices there, and every page and checkout follows.', { title: 'Move these items into Business Information?', confirmLabel: 'Move them', cancelLabel: 'Not now' });
      if (!ok || !ed) return;
      await publishAction({ action: 'products_import', sectionId: ed.sectionId }, 'Moved into Business Information.', () => { state.editing = null; });
      return;
    }
    // Products and stays open beside the site, in the drawer (site-facts-drawer.js), and are saved to
    // Business Information as before (docs/website-business-info-inline-plan.md §4).
    const openProducts = t('[data-site-open-products]');
    if (openProducts) { openFacts('products', openProducts.dataset.siteOpenProducts === 'new' ? { openNew: true } : {}); return; }
    const openStays = t('[data-site-open-stays]');
    if (openStays) { const v = openStays.dataset.siteOpenStays; openFacts('stays', v === 'whole' || v === 'room' ? { newType: v } : {}); return; }
    if (t('[data-site-open-reviews]')) { window._audienceInitialTab = 'reviews'; if (typeof window.loadView === 'function') window.loadView('audience'); return; }
    if (t('[data-site-open-hours]')) { window._bizinfoInitialTab = 'hours'; if (typeof window.loadView === 'function') window.loadView('assets'); return; }
    // The QR code's link (qrBlock): drawn by qr-code.ts, never in the browser.
    const qrMake = t('[data-site-qr-make]');
    if (qrMake) {
      const input = qrMake.closest('[data-site-qr-details]')?.querySelector('[data-site-qr-url]');
      const url = input ? input.value.trim() : '';
      state.qrOpen = true; state.qrTyped = url;
      if (!url) { say('Type the link the QR code should open.', 'error'); return; }
      qrMake.disabled = true;
      try {
        const res = await fetch('/.netlify/functions/qr-code', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || 'The QR code couldn\'t be made.');
        state.qrDrawn = d; state.qrTyped = null; state.note = null;
      } catch (err) { state.note = { text: err.message, tone: 'error' }; }
      rerender();
      return;
    }
    if (t('[data-site-qr-reset]')) { state.qrDrawn = null; state.qrTyped = null; state.qrOpen = true; rerender(); return; }
    const qrDetails = e.target.closest && e.target.closest('[data-site-qr-details] > summary');
    if (qrDetails) { state.qrOpen = !qrDetails.parentElement.open; }
    if (t('[data-site-open-bookings]')) { window._bizinfoInitialTab = 'bookings'; if (typeof window.loadView === 'function') window.loadView('assets'); return; }
    const sAdd = t('[data-session-add]');
    if (sAdd) {
      const draft = readSessionForm(sAdd.closest('[data-session-form]'));
      state.sessionDraft = draft;
      try {
        const r = await post({ action: 'session_add', assistantId: state.assistantId, session: { ...draft, serviceId: Number(draft.serviceId), capacity: Number(draft.capacity), repeatWeeks: Number(draft.repeatWeeks), resourceId: draft.resourceId ? Number(draft.resourceId) : null } });
        state.timetable = r.sessions || state.timetable;
        state.sessionDraft = { ...draft, date: '' };
        state.note = { text: r.added === 1 ? 'Date added.' : `${r.added} dates added.`, tone: 'ok' };
      } catch (err) { state.note = { text: err.message, tone: 'error' }; }
      rerender();
      return;
    }
    const sCancel = t('[data-session-cancel]');
    if (sCancel) {
      const series = sCancel.dataset.series === '1';
      const x = (state.timetable || []).find((s) => s.id === Number(sCancel.dataset.sessionCancel));
      const booked = x ? x.taken : 0;
      const ok = await window.confirmModal(`${series ? 'This date and every later one in the series are' : 'This date is'} cancelled.${booked ? ` Everyone booked is emailed to say so.` : ''}`, { title: series ? 'Cancel this and later dates?' : 'Cancel this date?', confirmLabel: 'Cancel it', cancelLabel: 'Keep it' });
      if (!ok) return;
      try {
        const r = await post({ action: 'session_cancel', assistantId: state.assistantId, id: Number(sCancel.dataset.sessionCancel), wholeSeries: series });
        state.timetable = r.sessions || state.timetable;
        state.note = { text: `${r.cancelled === 1 ? 'Cancelled' : `${r.cancelled} dates cancelled`}${r.told ? ` — ${r.told} booking${r.told === 1 ? '' : 's'} cancelled and emailed` : ''}.${r.notTold ? ` ${r.notTold} customer${r.notTold === 1 ? '' : 's'} couldn't be emailed: booking emails go only from your own address. Please tell them yourself.` : ''}`, tone: r.notTold ? 'error' : 'ok' };
      } catch (err) { state.note = { text: err.message, tone: 'error' }; }
      await loadBookings();
      return;
    }
    // A stay's damage deposit: return it all now, or keep part with a reason (sites.ts damage_return / damage_keep).
    if (t('[data-damage-keep-open]')) { state.damageKeep = Number(t('[data-damage-keep-open]').dataset.damageKeepOpen); rerender(); return; }
    if (t('[data-damage-keep-cancel]')) { state.damageKeep = null; rerender(); return; }
    const dmgReturn = t('[data-damage-return]');
    const dmgKeep = t('[data-damage-keep-save]');
    if (dmgReturn || dmgKeep) {
      const id = Number(dmgReturn ? dmgReturn.dataset.damageReturn : dmgKeep.dataset.damageKeepSave);
      const form = dmgKeep ? document.querySelector(`[data-damage-form="${id}"]`) : null;
      const keep = form ? form.querySelector('[data-damage-keep]').value : '';
      const reason = form ? form.querySelector('[data-damage-reason]').value : '';
      const ok = await window.confirmModal(dmgReturn ? 'All of it goes back to their card now, and they\'re emailed.' : `You keep ${keep || '0'} and the rest goes back to their card now. They're emailed your reason.`,
        { title: dmgReturn ? 'Return the damage deposit?' : 'Keep part of the damage deposit?', confirmLabel: dmgReturn ? 'Return it' : 'Keep and return the rest', cancelLabel: 'Not yet' });
      if (!ok) return;
      try {
        await post(dmgReturn ? { action: 'damage_return', assistantId: state.assistantId, id } : { action: 'damage_keep', assistantId: state.assistantId, id, keep, reason });
        state.damageKeep = null;
        state.note = { text: dmgReturn ? 'Damage deposit returned.' : 'Done — the rest is on its way back to them.', tone: 'ok' };
      } catch (err) { state.note = { text: err.message, tone: 'error' }; }
      await loadBookings();
      return;
    }
    const dec = t('[data-site-booking]');
    if (dec) {
      const decision = dec.dataset.decision;
      if (decision !== 'confirm') {
        const ok = await window.confirmModal(decision === 'decline' ? 'They\'ll get an email saying you can\'t take it, and the time is freed up.' : 'They\'ll get an email saying it\'s cancelled, and the time is freed up.', { title: decision === 'decline' ? 'Decline this booking?' : 'Cancel this booking?', confirmLabel: decision === 'decline' ? 'Decline' : 'Cancel booking', cancelLabel: 'Keep it' });
        if (!ok) return;
      }
      try {
        const r = await post({ action: 'booking_decide', assistantId: state.assistantId, id: Number(dec.dataset.siteBooking), decision });
        state.data = await post({ action: 'get', assistantId: state.assistantId });
        // The customer couldn't be emailed from the owner's own address: say so (business-email.ts).
        if (r && r.emailLine) state.note = { text: r.emailLine, tone: 'error' };
      } catch (err) { state.note = { text: err.message, tone: 'error' }; }
      await loadBookings();
      return;
    }
    if (t('[data-site-logo-pick]') && window.MediaPicker) {
      window.MediaPicker.open({ title: 'Choose your logo', assistantName: state.assistantName, topic: `${def().settings.siteName} logo`, onPick: (asset) => { state.thumbs[asset.id] = asset.url; apply([{ op: 'set_theme', theme: { logoAssetId: asset.id } }]); } });
      return;
    }
    if (t('[data-site-share-pick]') && window.MediaPicker) {
      window.MediaPicker.open({ title: 'Choose a picture for shared links', assistantName: state.assistantName, topic: def().settings.siteName, onPick: (asset) => { state.thumbs[asset.id] = asset.url; apply([{ op: 'set_settings', settings: { shareImage: { assetId: asset.id, alt: def().settings.siteName } } }]); } });
      return;
    }
    if (t('[data-site-share-clear]')) { await apply([{ op: 'set_settings', settings: { shareImage: null } }]); return; }
    if (t('[data-site-logo-clear]')) { await apply([{ op: 'set_theme', theme: { logoAssetId: null, logoUrl: null } }]); return; }

    const gAdd = t('[data-gallery-add]');
    if (gAdd && window.MediaPicker) {
      const form = gAdd.closest('form');
      window.MediaPicker.open({
        title: 'Choose pictures and videos for your gallery', multiple: true, video: true,
        topic: topicOf(state.editing.props), assistantName: state.assistantName,
        onPickMany: (assets) => {
          syncEditing(form);
          const have = state.editing.props.images || [];
          const fresh = assets.filter((a) => !have.some((im) => im.assetId === a.id));
          fresh.forEach((a) => { state.thumbs[a.id] = a.url; });
          state.editing.props.images = [...have, ...fresh.map((a) => ({ assetId: a.id, url: '', alt: altFromName(a.name), caption: '', ...(a.video ? { video: true } : {}) }))].slice(0, 24);
          render();
        },
      });
      return;
    }
    const gMove = t('[data-gallery-move]');
    if (gMove) {
      syncEditing(gMove.closest('form'));
      const list = state.editing.props.images;
      const [it] = list.splice(Number(gMove.dataset.galleryMove), 1);
      list.splice(Number(gMove.dataset.to), 0, it);
      render();
      return;
    }
    const gRm = t('[data-gallery-remove]');
    if (gRm) {
      syncEditing(gRm.closest('form'));
      state.editing.props.images.splice(Number(gRm.dataset.galleryRemove), 1);
      render();
      return;
    }
    const addGroup = t('[data-menu-group-add]');
    if (addGroup) {
      syncEditing(addGroup.closest('form'));
      state.editing.props.groups = [...(state.editing.props.groups || []), { title: '', productIds: [] }];
      render();
      return;
    }
    const rmGroup = t('[data-menu-group-remove]');
    if (rmGroup) {
      syncEditing(rmGroup.closest('form'));
      state.editing.props.groups.splice(Number(rmGroup.dataset.menuGroupRemove), 1);
      render();
      return;
    }
    const addItem = t('[data-item-add]');
    if (addItem) {
      const form = addItem.closest('form');
      syncEditing(form);
      state.editing.props[addItem.dataset.itemAdd] = [...(state.editing.props[addItem.dataset.itemAdd] || []), {}];
      render();
      return;
    }
    const rmItem = t('[data-item-remove]');
    if (rmItem) {
      const form = rmItem.closest('form');
      const key = rmItem.closest('[data-items]').dataset.items;
      syncEditing(form);
      state.editing.props[key].splice(Number(rmItem.dataset.itemRemove), 1);
      render();
      return;
    }

    // Undo the last removal: put the section back where it was, or the page back (at the end of the
    // menu) with its sections, search text and menu setting. Any other change in between ends it.
    if (t('[data-site-undo]')) {
      const u = state.undo;
      if (!u) return;
      state.undo = null;
      if (u.kind === 'section') {
        if (!def().pages.some((x) => x.id === u.pageId)) { say('That page has gone, so the section can\'t go back.', 'error'); return; }
        await apply([{ op: 'add_section', pageId: u.pageId, index: u.index, section: u.section }], () => {
          state.pageId = u.pageId; state.editing = null;
          const back = page().sections[u.index];
          state.focusSection = back ? back.id : null;
          state.note = { text: 'Section put back.', tone: 'ok' };
        });
        return;
      }
      const before = new Set(def().pages.map((x) => x.id));
      await apply([{ op: 'add_page', title: u.page.title, slug: u.page.slug }]);
      const np = def().pages.find((x) => !before.has(x.id));
      if (!np) return;   // refused (e.g. the plan's pages are full) — the note says why
      await apply([
        { op: 'update_page', pageId: np.id, seo: u.page.seo, hideFromMenu: !!u.page.hideFromMenu, ...(u.page.menuParent && def().pages.some((x) => x.id === u.page.menuParent) ? { menuParent: u.page.menuParent } : {}) },
        ...u.page.sections.map((x) => ({ op: 'add_section', pageId: np.id, section: { type: x.type, props: x.props, look: x.look || {} } })),
      ], () => {
        state.pageId = np.id; state.previewPath = pathOf(np); state.editing = null;
        state.note = { text: `Page "${np.title}" put back, at the end of your menu.`, tone: 'ok' };
        state.noteAt = `[data-site-page="${CSS.escape(np.id)}"]`;
        state.refocus = state.noteAt;
      });
      return;
    }
    const mv = t('[data-site-move]');
    if (mv) { await apply([{ op: 'move_section', pageId: p.id, sectionId: mv.dataset.siteMove, toIndex: Number(mv.dataset.to) }]); return; }
    const rs = t('[data-site-remove-section]');
    if (rs) {
      const ok = typeof window.confirmModal === 'function' ? await window.confirmModal('This section is removed from your draft.', { title: 'Remove this section?', confirmLabel: 'Remove', cancelLabel: 'Keep it' }) : true;
      if (!ok) return;
      const at = p.sections.findIndex((x) => x.id === rs.dataset.siteRemoveSection);
      const gone = p.sections[at];
      const near = p.sections[at + 1] || p.sections[at - 1];
      await apply([{ op: 'remove_section', pageId: p.id, sectionId: gone.id }], () => {
        state.undo = { kind: 'section', pageId: p.id, index: at, section: JSON.parse(JSON.stringify({ type: gone.type, props: gone.props, look: gone.look || {} })) };
        state.note = { text: `Removed the ${TYPE_LABEL[gone.type] || 'section'} section.`, tone: 'ok', undo: true };
        state.noteAt = near ? `[data-site-edit="${CSS.escape(near.id)}"]` : '[data-site-add-open]:not([data-at])';
        state.refocus = '[data-site-undo]';
      });
      return;
    }
    if (t('[data-site-add-page]')) {
      // dialogs.js owns every dialog (never window.prompt).
      const title = typeof window.promptModal === 'function'
        ? await window.promptModal('What is the new page called?', { title: 'Add a page', confirmLabel: 'Add page', placeholder: 'e.g. Services' })
        : null;
      // From the header's "+ New page" on any sub tab: the new page is shown where pages are changed.
      if (title && title.trim()) { state.panel = 'pages'; await apply([{ op: 'add_page', title: title.trim() }]); }
      return;
    }
    if (t('[data-site-remove-page]')) {
      const ok = typeof window.confirmModal === 'function' ? await window.confirmModal(`"${esc(p.title)}" and its sections are removed from your draft, and from the menu. You can undo it straight after; nothing changes on your live site until you publish.`, { title: 'Delete this page?', confirmLabel: 'Delete page', cancelLabel: 'Keep it' }) : true;
      if (!ok) return;
      const copy = JSON.parse(JSON.stringify(p));
      await apply([{ op: 'remove_page', pageId: p.id }], () => {
        state.undo = { kind: 'page', page: copy };
        state.note = { text: `Deleted the page "${copy.title}".`, tone: 'ok', undo: true };
        state.pageId = null; state.previewPath = '/';
        state.noteAt = '[data-site-page]';
        state.refocus = '[data-site-undo]';
      });
      return;
    }
    if (t('[data-site-page-save]')) {
      const host = hostOf(e);
      const op = { op: 'update_page', pageId: p.id, title: host.querySelector('[data-site-page-title]').value,
        seo: { title: host.querySelector('[data-site-seo-title]').value || null, description: host.querySelector('[data-site-seo-desc]').value || null } };
      if (p.slug) op.slug = host.querySelector('[data-site-page-slug]').value.replace(/^\//, '');
      const hidden = host.querySelector('[data-site-page-hidden]');
      if (hidden) op.hideFromMenu = hidden.checked;
      const under = host.querySelector('[data-site-page-under]');
      if (under && (under.value || null) !== (p.menuParent || null)) op.menuParent = under.value || null;
      await apply([op], () => { state.previewPath = pathOf(page()); });
      return;
    }
    const structure = t('[data-site-structure]');
    if (structure) {
      if (structure.value === def().structure) return;
      if (structure.value === 'pages') { await backToPages(); return; }
      await apply([{ op: 'set_structure', structure: structure.value }]);
      return;
    }
    const ask = t('[data-site-ask]');
    if (ask) { await askForChange(ask.dataset.page, ask.dataset.siteAsk); return; }
    if (t('[data-tpl-browse]')) { openTemplateGallery(); return; }
    const tplOpen = t('[data-tpl-open]');
    if (tplOpen) { openTemplate(tplOpen.dataset.tplOpen); return; }
    if (t('[data-site-split]')) { await backToPages(); return; }
    const stepBack = t('[data-site-setup-step]');
    if (stepBack) { state.setupStep = Number(stepBack.dataset.siteSetupStep); render(); return; }
    if (t('[data-site-setup-skip]')) { state.setupSkipped = true; state.setupStep = null; render(); return; }
    if (t('[data-site-features-save]')) {
      const host = hostOf(e);
      const features = [...host.querySelectorAll('[data-site-feature]:checked')].map((x) => x.dataset.siteFeature);
      // Switching off something already on the site: say what stays, rather than deleting their work.
      const off = (state.data.vocab.features || []).filter((f) => !features.includes(f.key));
      const inUse = off.filter((f) => def().pages.some((pg) => pg.sections.some((x) => f.sections.includes(x.type))));
      if (inUse.length) {
        const ok = await window.confirmModal(`Your site already has: ${inUse.map((f) => `<strong>${esc(f.label)}</strong>`).join(', ')}. Those sections stay where they are until you remove them — switching off only stops new ones being added or suggested.`, { title: 'Switch these off?', confirmLabel: 'Switch off', cancelLabel: 'Keep them on' });
        if (!ok) { rerender(); return; }
      }
      await apply([{ op: 'set_settings', settings: { features } }], () => { state.setupStep = null; });
      return;
    }
    if (t('[data-site-combine]')) {
      const n = def().pages.length;
      const ok = await window.confirmModal(`All ${n} pages become one: their sections are moved onto the home page in order, the other pages are removed, and the menu jumps down the page. Buttons that linked to those pages now jump to their part of the page. If your site is live, publish again to show it — earlier published versions are kept.`, { title: 'Combine into one page?', confirmLabel: 'Combine', cancelLabel: 'Keep my pages' });
      if (ok) await apply([{ op: 'combine_pages' }], () => { state.pageId = def().pages[0].id; state.previewPath = '/'; });
      return;
    }
    if (t('[data-site-theme-save]')) {
      const theme = {};
      hostOf(e).querySelectorAll('[data-theme]').forEach((el) => { theme[el.dataset.theme] = el.value || (el.dataset.theme === 'logoUrl' ? null : el.value); });
      // A web address typed for the logo replaces a library logo; left empty, the library logo stays.
      if (theme.logoUrl) theme.logoAssetId = null; else delete theme.logoUrl;
      if (hostOf(e).querySelector('[data-theme-accent-off]')?.checked) theme.accentColor = null;
      if (hostOf(e).querySelector('[data-theme-second-off]')?.checked) theme.secondaryColor = null;
      hostOf(e).querySelectorAll('[data-theme-off]').forEach((el) => { if (el.checked) theme[el.dataset.themeOff] = null; });
      await apply([{ op: 'set_theme', theme }]);
      return;
    }
    if (t('[data-site-blog-save]')) {
      const host = hostOf(e);
      await apply([{ op: 'set_settings', settings: { blog: { enabled: host.querySelector('[data-site-blog-on]').checked, menuLabel: host.querySelector('[data-site-blog-label]').value.trim() || 'Blog' } } }]);
      return;
    }
    const rmRedirect = t('[data-site-redirect-remove]');
    if (rmRedirect) {
      const keep = (def().redirects || []).filter((_, i) => i !== Number(rmRedirect.dataset.siteRedirectRemove));
      await apply([{ op: 'set_redirects', redirects: keep }]);
      return;
    }
    if (t('[data-site-details-save]')) {
      const settings = {};
      hostOf(e).querySelectorAll('[data-setting]').forEach((el) => { settings[el.dataset.setting] = el.value; });
      const social = hostOf(e).querySelector('[data-site-social]');
      if (social) settings.socialLinks = social.value.split(/\s+/).filter(Boolean);
      await apply([{ op: 'set_settings', settings }, { op: 'set_footer', text: hostOf(e).querySelector('[data-site-footer]').value || null }]);
      return;
    }
    if (t('[data-site-address-edit]')) { state.editingAddress = true; state.publishNote = null; render(); return; }
    if (t('[data-site-address-cancel]')) { state.editingAddress = false; state.slugTyped = null; render(); return; }
    if (t('[data-site-domain-add]')) {
      const v = hostOf(e).querySelector('[data-site-domain-input]').value;
      state.domainTyped = v;
      await publishAction({ action: 'domain_add', domain: v }, 'Saved. Now add the settings below where you bought your domain.', () => { state.domainTyped = null; });
      return;
    }
    if (t('[data-site-domain-check]')) {
      await publishAction({ action: 'domain_check' }, domainCheckNote);
      return;
    }
    if (t('[data-site-domain-remove]')) {
      const d = state.data.site.customDomain || {};
      const ok = await window.confirmModal(`${esc(d.domain)} stops showing your site${d.status === 'live' ? ` straight away, and visitors go back to ${esc((state.data.site.freeUrl || '').replace('https://', ''))}` : ''}. You can connect it again later.`, { title: 'Remove your domain?', confirmLabel: 'Remove', cancelLabel: 'Keep it' });
      if (!ok) return;
      await publishAction({ action: 'domain_remove' }, 'Domain removed.');
      return;
    }
    const copy = t('[data-site-copy]');
    if (copy) {
      try { await navigator.clipboard.writeText(copy.dataset.siteCopy); window.showToast?.('Copied.', { icon: '✅' }); } catch { /* the value is on screen to copy by hand */ }
      return;
    }
    if (t('[data-site-address-save]')) {
      const slug = hostOf(e).querySelector('[data-site-slug]').value;
      state.slugTyped = slug;   // kept if the address is refused, so what they typed isn't lost
      const s = state.data.site;
      if (s.status === 'published' && s.slug && slug.trim().toLowerCase() !== s.slug) {
        const ok = await window.confirmModal(`${(s.freeUrl || s.url).replace('https://', '')} stops working straight away and your site moves to the new address. Anyone with the old link will not find it.`, { title: 'Change your site\'s address?', confirmLabel: 'Change address', cancelLabel: 'Keep it' });
        if (!ok) return;
      }
      await publishAction({ action: 'address', slug }, 'Address saved.', () => { state.editingAddress = false; state.slugTyped = null; });
      return;
    }
    if (t('[data-site-publish]')) {
      const s = state.data.site;
      const where = s.url ? s.url.replace('https://', '') : 'your address';
      const ok = await window.confirmModal(s.status === 'published'
        ? `Visitors to ${where} will see your draft as it is now.`
        : `Your site goes live at ${where}. Anyone can visit it and search engines can find it.`, { title: s.status === 'published' ? 'Publish your changes?' : 'Publish your site?', confirmLabel: 'Publish', cancelLabel: 'Not yet' });
      if (!ok) return;
      await publishAction({ action: 'publish' }, 'Published — your site is live. It can take a minute to show everywhere.', () => {
        state.versions = null;
        if (state.data?.shopperRecheck) state.publishNote.text += ` ${state.data.shopperRecheck.assistantName} is checking the change now, which uses ${window.taskCost('site_audit')} if the score is worked out again.`;
      });
      return;
    }
    if (t('[data-site-unpublish]')) {
      const ok = await window.confirmModal('Visitors will see "There\'s no website here yet" until you publish again. Your pages and earlier versions are kept.', { title: 'Take your site offline?', confirmLabel: 'Take offline', cancelLabel: 'Keep it live' });
      if (!ok) return;
      await publishAction({ action: 'unpublish' }, 'Your site is offline.');
      return;
    }
    if (t('[data-site-versions]')) {
      if (state.versions) { state.versions = null; render(); return; }
      try { state.versions = (await post({ action: 'versions', assistantId: state.assistantId })).versions || []; } catch (err) { state.publishNote = { text: err.message, tone: 'error' }; }
      render();
      return;
    }
    const rv = t('[data-site-restore]');
    if (rv) {
      const ok = await window.confirmModal(`Your current draft is replaced with version ${rv.dataset.siteRestore}. Your live site doesn't change until you publish.`, { title: 'Copy this version into your draft?', confirmLabel: 'Copy into draft', cancelLabel: 'Not now' });
      if (!ok) return;
      await publishAction({ action: 'restore', version: Number(rv.dataset.siteRestore) }, `Version ${rv.dataset.siteRestore} is now your draft. Publish to make it live.`);
      return;
    }
    // ── Import my current site ──
    if (t('[data-site-import-go]')) {
      keepImportForm(hostOf(e));
      const f = state.importForm;
      f.error = !String(f.url || '').trim() ? 'Type your website\'s address.' : !f.pictures ? 'Choose what happens to your pictures.' : !f.own ? 'Tick the box to say this website is yours — only import your own site.' : null;
      if (f.error) { render(); return; }
      try {
        state.data = await post({ action: 'import', assistantId: state.assistantId, url: f.url, ownSite: true, pictures: f.pictures });
        state.previewImport = false;
        say(null);
      } catch (err) { f.error = err.message; }
      schedulePoll();
      rerender();
      return;
    }
    if (t('[data-site-import-preview]')) { state.previewImport = !state.previewImport; state.previewPath = '/'; state.version++; render(); return; }
    if (t('[data-site-import-words]')) {
      Object.assign(state.words, { open: true, pageId: page().id, error: null, proposal: null });
      state.panel = 'pages';
      render();
      return;
    }
    if (t('[data-site-import-use]')) {
      const ok = typeof window.confirmModal === 'function'
        ? await window.confirmModal(`Your current draft is replaced with the ${state.data.import.pages.length} imported page${state.data.import.pages.length === 1 ? '' : 's'}.${importBlogCount() ? ` ${importBlogCount()} post${importBlogCount() === 1 ? '' : 's'} from your old blog go${importBlogCount() === 1 ? 'es' : ''} to your Blog Assistant as draft${importBlogCount() === 1 ? '' : 's'}.` : ''} Your design stays. ${state.data.site.status === 'published' ? 'Your live site doesn\'t change until you publish.' : 'Nothing goes live until you publish.'}`, { title: 'Use the imported site as your draft?', confirmLabel: 'Use this as my draft', cancelLabel: 'Not now' })
        : true;
      if (!ok) return;
      try {
        state.data = await post({ action: 'import_accept', assistantId: state.assistantId });
        state.previewImport = false; state.previewPath = '/'; state.version++;
        state.pageId = def().pages[0].id;
        state.note = { text: (state.data.warnings || []).join(' ') || 'Your imported site is now your draft.', tone: 'ok' };
      } catch (err) { say(err.message, 'error'); }
      rerender();
      return;
    }
    if (t('[data-site-import-products]')) {
      const all = (state.data.import && state.data.import.report && state.data.import.report.products) || [];
      const box = t('[data-site-import-products]').closest('[data-site-import-products-box]');
      const names = [...(box ? box.querySelectorAll('[data-site-import-product]:checked') : [])].map((c) => all[Number(c.dataset.siteImportProduct)]).filter(Boolean).map((p) => p.name);
      if (!names.length) { say('Tick at least one product to add.', 'error'); rerender(); return; }
      try {
        state.data = await post({ action: 'import_products', assistantId: state.assistantId, names });
        state.note = { text: (state.data.warnings || []).join(' ') || 'Added to Business Information.', tone: 'ok' };
      } catch (err) { say(err.message, 'error'); }
      rerender();
      return;
    }
    if (t('[data-site-import-discard]')) {
      if (state.data.import && state.data.import.status === 'ready' && typeof window.confirmModal === 'function'
        && !(await window.confirmModal('The imported pages are thrown away. Your current draft stays as it is, and any pictures that were copied stay in your library.', { title: 'Discard the imported site?', confirmLabel: 'Discard', cancelLabel: 'Keep it' }))) return;
      try {
        state.data = await post({ action: 'import_discard', assistantId: state.assistantId });
        state.previewImport = false; state.version++;
        state.importForm = { url: null, own: false, pictures: null, error: null };
      } catch (err) { say(err.message, 'error'); }
      rerender();
      return;
    }
    if (t('[data-site-draft]')) {
      const form = hostOf(e);
      const mediaImages = form.querySelector('[data-site-draft-images]');
      const mediaVideos = form.querySelector('[data-site-draft-videos]');
      const media = { images: mediaImages ? mediaImages.value : 'none', videos: mediaVideos ? mediaVideos.value : 'none' };
      const costs = draftMediaCostText(media.images, media.videos);
      const keepsPictures = media.images === 'none' && media.videos === 'none';
      const ok = typeof window.confirmModal === 'function'
        ? await window.confirmModal(def().settings.template
            ? `Your Website Assistant rewrites the words in every section for your business. The layout and design stay${keepsPictures ? ', and so do the pictures' : ''}. ${state.data.site.status === 'published' ? 'Your live site doesn\'t change until you publish.' : 'Nothing is live yet.'} This uses ${window.taskCost('site_draft')}${costs}.`
            : `Your Website Assistant writes every page again, replacing your current draft. ${state.data.site.status === 'published' ? 'Your live site doesn\'t change until you publish.' : 'Nothing is live yet.'} This uses ${window.taskCost('site_draft')}${costs}.`,
          { title: def().settings.template ? 'Write the words?' : 'Draft your whole site?', confirmLabel: def().settings.template ? 'Write the words' : 'Draft my site', cancelLabel: 'Not now' })
        : true;
      if (!ok || state.busy) return;
      const release = markBusy();
      try {
        state.data = await post({ action: 'draft', assistantId: state.assistantId, request: form.querySelector('[data-site-draft-request]').value, media });
        state.note = null;
      } catch (err) {
        // Out of tasks (402): said straight away, with the way to more.
        state.note = { text: err.message, tone: 'error', billing: err.status === 402 };
      }
      release();
      schedulePoll();
      rerender();
    }
  });

  /** What they typed in the import form, kept across re-renders (a poll redraws the tab). */
  function keepImportForm(host) {
    if (!host) return;
    const u = host.querySelector('[data-site-import-url]');
    const o = host.querySelector('[data-site-import-own]');
    const p = host.querySelector('input[name="site-import-pictures"]:checked');
    if (u) state.importForm.url = u.value;
    if (o) state.importForm.own = o.checked;
    if (p) state.importForm.pictures = p.value;
  }
  document.addEventListener('input', (e) => { if (e.target.closest && e.target.closest('[data-site-import-url]')) keepImportForm(hostOf(e)); });
  document.addEventListener('change', (e) => { if (e.target.closest && e.target.closest('[data-site-import-own], input[name="site-import-pictures"]')) keepImportForm(hostOf(e)); });
  // Their picture and video choice, kept across re-renders (a poll redraws the tab).
  document.addEventListener('change', (e) => {
    if (!e.target.closest) return;
    if (e.target.closest('[data-site-draft-images]')) state.draftMedia.images = e.target.value;
    if (e.target.closest('[data-site-draft-videos]')) state.draftMedia.videos = e.target.value;
  });

  // The words file: picked, or dropped on the box (bound once, like every handler here).
  document.addEventListener('change', (e) => {
    const input = e.target.closest && e.target.closest('[data-site-words-file]');
    if (!input || !state.assistantId) return;
    keepWordsDraft(hostOf(e) || document);
    const f = input.files && input.files[0];
    input.value = '';
    if (f) chooseWordsFile(f);
  });
  // A product ticked in one menu group is greyed out in the others: redraw the form on each tick.
  document.addEventListener('change', (e) => {
    if (e.target.matches && e.target.matches('[data-listing-kind]')) { state.listingEdit = readListingForm(); render(); return; }
    // A booking section switching to or from "Classes and events" offers a different service list.
    const kindSel = e.target.closest && e.target.closest('select[name="f-kind"]');
    if (kindSel && state.editing && state.editing.type === 'booking') { syncEditing(kindSel.closest('form')); render(); return; }
    const pick = e.target.closest && e.target.closest('[data-menu-pick]');
    if (!pick || !state.editing) return;
    syncEditing(pick.closest('form'));
    render();
  });
  document.addEventListener('input', (e) => {
    if (e.target.matches && e.target.matches('[data-max]')) updateLenNote(e.target);
    if (e.target.matches && e.target.matches('[data-alt-needed]')) markAlt(e.target);
  });
  document.addEventListener('dragover', (e) => { if (e.target.closest && e.target.closest('[data-site-words-drop]')) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    const box = e.target.closest && e.target.closest('[data-site-words-drop]');
    if (!box || !state.assistantId) return;
    e.preventDefault();
    keepWordsDraft(hostOf(e) || document);
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) chooseWordsFile(f);
  });

  document.addEventListener('site:changed', (e) => {
    const id = e.detail && e.detail.assistantId;
    if (!state.assistantId || Number(id) !== Number(state.assistantId)) return;
    state.pictureWorking = null;
    load();
    if (state.listings || state.surface === 'listings') loadListings();
  });

  window.AssistantSiteEditor = {
    init({ assistantId, assistantName }) {
      clearTimeout(state.pollTimer);
      // Another assistant's page: its own chat thread, and no part of the old preview still selecting.
      picker.on = false;
      if (picker.off) { picker.off(); picker.off = null; }
      if (chatPane.assistantId !== assistantId) unmountChat();
      setEditorFull(false);
      Object.assign(state, { assistantId, assistantName: assistantName || null, landed: false, data: null, loaded: false, rendered: false, editing: null, pageId: null, previewPath: '/', note: null, editingAddress: false, slugTyped: null, versions: null, publishNote: null, enquiries: null, enquiryShown: 20, orders: null, orderShown: 20, refreshedPayments: false, domainChecked: false, domainTyped: null,
        words: { open: false, busy: false, file: null, error: null, proposal: null, pageId: null, text: '', note: '' },
        importForm: { url: null, own: false, pictures: null, error: null }, draftMedia: { images: null, videos: null }, previewImport: false, dataSig: null, noteShown: null, focusSection: null, setupStep: null, setupSkipped: false, adding: null, panel: null, wasFresh: false, wasDrafting: false, listings: null, listingEdit: null, listingError: null });
      load();
      // The Listings tab's badge (visitors' entries waiting) is visible from every tab.
      loadListings();
    },
    // surface: 'website' (pages, design, details, preview) or 'enquiries' | 'orders' | 'bookings',
    // each its own tab. A list re-reads every time its tab is opened.
    /** The assistant was renamed: this tab says the new name (assistants.js _assistantRenamed). */
    rename(name) { state.assistantName = name || state.assistantName; rerender(); },
    activate(surface, panel) {
      // Only a tab the user chose beats the landing rule (an imported draft opens on Set up): the Website
      // tab is also what the page opens on, before the site has loaded.
      if (panel) { state.panel = panel; if (panel !== 'chat') state.landed = true; }
      setPreviewFull(false);
      setEditorFull(false);
      if (picker.on && (surface || 'website') !== 'website') { picker.on = false; if (picker.off) { picker.off(); picker.off = null; } }
      // Leaving the Website tab keeps an open section form, with what was typed, for coming back.
      if (state.surface === 'website') keepEditing();
      // A note ("Saved.") belongs to the tab it was said on.
      if ((surface || 'website') !== state.surface) state.note = null;
      state.surface = surface || 'website';
      state.rendered = true;
      if (state.surface === 'enquiries') { state.enquiries = null; state.enquiryShown = 20; loadEnquiries(); }
      if (state.surface === 'orders') { state.orders = null; state.orderShown = 20; loadOrders(); }
      if (state.surface === 'bookings') { state.bookings = null; loadBookings(); }
      if (state.surface === 'listings') loadListings();
      render();
    },
  };
})();
