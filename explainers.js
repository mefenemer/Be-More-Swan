// What work costs comes from Admin → Money → Task costs (/task-costs.js); this keeps a page that didn't load it working.
window.taskCost = window.taskCost || ((kind, fallback) => fallback || '1 task');
/* ==========================================================================
   BE MORE SWAN — Jargon Explainers
   --------------------------------------------------------------------------
   A tiny, self-contained "What's this?" helper. Marketing terms (tone of
   voice, content pillars, CTA…) are second nature to a marketeer but opaque
   to the busy founder using the app. This drops a friendly 🦢 info icon next
   to any element that carries a `data-explain="<slug>"` attribute. Click /
   tap (or hover on desktop) pops a plain-English, Swan-flavoured explanation.

   Usage — just add the attribute, no per-call wiring:
     <label data-explain="brand-voice">Brand Voice & Tone:</label>

   The script injects its own CSS (so it never depends on the prebuilt
   Tailwind style.css) and re-scans on DOM changes, so it also covers the
   workspace view partials that are swapped in dynamically by loadView().
   ========================================================================== */
(function () {
  'use strict';
  if (window.BMSExplainers) return; // idempotent — never double-init

  /* ----------------------------------------------------------------------
     GLOSSARY — single source of truth.
     Keep it warm, plain and a little playful. No marketing-speak in the
     explanations themselves; that's the whole point.
     Shape: slug -> { term, emoji, plain, example? }
     ---------------------------------------------------------------------- */
  var GLOSSARY = {
    'brand-voice': {
      term: 'Brand Voice & Tone',
      emoji: '🦢',
      plain: "It's how your brand would sound if it could talk — the personality behind the words. Friendly and cheeky? Calm and expert? Pick the vibe and your assistant keeps every post sounding like you, not a robot.",
      example: 'e.g. "Warm, encouraging, a little playful — never stuffy."'
    },
    'tone-of-voice': {
      term: 'Tone of Voice',
      emoji: '🗣️',
      plain: "The mood and manner of your writing — the difference between “Hey lovely, guess what!” and “Please find our latest update below.” Same facts, very different feeling. This sets which one sounds like you.",
      example: 'e.g. "Chatty and upbeat, like texting a friend."'
    },
    'brand-style': {
      term: 'Brand Style',
      emoji: '🎨',
      plain: "The look-and-feel that makes your stuff recognisably yours — colours, fonts, the kind of photos you use. It's why you can spot a brand's post before you even read the name.",
      example: 'e.g. "Soft pastels, hand-drawn icons, lots of white space."'
    },
    'visual-strategy': {
      term: 'Visual Strategy',
      emoji: '📸',
      plain: "Your plan for how posts should look so they feel like a set, not random snaps. Think consistent colours, a go-to photo style, and templates — so your feed looks intentional and on-brand.",
      example: 'e.g. "Bright product shots on a clean background, bold captions."'
    },
    'target-audience': {
      term: 'Target Audience',
      emoji: '🎯',
      plain: "The specific people you most want to reach — not “everyone”. The clearer the picture (who they are, what keeps them up at night), the better your assistant can write things they actually care about.",
      example: 'e.g. "Time-strapped founders of small service businesses."'
    },
    'content-pillars': {
      term: 'Content Pillars',
      emoji: '🏛️',
      plain: "The handful of core topics you post about again and again. They stop you staring at a blank screen — every idea ladders back to one of your pillars, so your feed stays focused and useful.",
      example: 'e.g. "Behind-the-scenes, customer wins, quick how-to tips."'
    },
    'core-message': {
      term: 'Core Message',
      emoji: '💬',
      plain: "The one idea you want to stick in people's heads. Every post is a different way of saying it. If someone forgot everything else, this is the thing you'd want them to remember.",
      example: 'e.g. "We help busy founders reclaim their time."'
    },
    'cta': {
      term: 'Call-to-Action (CTA)',
      emoji: '👉',
      plain: "The nudge that tells people what to do next. Without one, a great post just… ends. With one, readers know exactly the next step — tap, book, reply, shop.",
      example: 'e.g. "Book a free 15-minute call." / "Comment YES for the guide."'
    },
    'incentive': {
      term: 'The Incentive',
      emoji: '🎁',
      plain: "The little reason to act now instead of “later” (which usually means never). A bonus, a freebie, a deadline — something that makes saying yes today feel like a no-brainer.",
      example: 'e.g. "First month free." / "Only 5 spots this week."'
    },
    'value-proposition': {
      term: 'Value Proposition',
      emoji: '✨',
      plain: "Your one-line answer to “why you, and why should I care?” It names what you do, who it's for, and the good thing they get — in plain words a stranger would instantly get.",
      example: 'e.g. "Done-for-you social posts so founders never miss a week."'
    },
    'guardrails': {
      term: 'Guardrails & Rules',
      emoji: '🛡️',
      plain: "Your hard “always do this / never do that” list. Words to avoid, claims you can't make, topics that are off-limits. Your assistant treats these as non-negotiable, so nothing dodgy slips out.",
      example: 'e.g. "Never promise medical results. Always say \'team\', not \'staff\'."'
    },
    'hashtags-keywords': {
      term: 'Hashtags & Keywords',
      emoji: '#️⃣',
      plain: "The tags and search words that help the right strangers stumble onto your posts. Think of them as little signposts telling the app “show this to people interested in X.”",
      example: 'e.g. "#smallbusinessuk, #founderlife, sustainable skincare"'
    },
    'ai-disclosure': {
      term: 'AI Disclosure',
      emoji: '🤖',
      plain: "A short, honest note letting people know some of this content was made with AI. New rules (like the EU AI Act) ask for it, and being upfront builds trust rather than eroding it.",
      example: 'e.g. "Some content on this account is created with the help of Be More Swan AI."'
    },
    'posting-schedule': {
      term: 'Posting Schedule',
      emoji: '📅',
      plain: "How often and when your posts go out. Showing up regularly beats posting ten times then vanishing — the app (and your audience) reward a steady, predictable rhythm.",
      example: 'e.g. "3 times a week — Mon, Wed, Fri at 9am."'
    },
    'posting-cadence': {
      term: 'Posting Cadence',
      emoji: '🥁',
      plain: "Just a fancy word for your posting rhythm — how frequently content goes out. Consistent beats sporadic every time.",
      example: 'e.g. "A steady 3 posts a week."'
    },
    'draft-horizon': {
      term: 'Draft Horizon',
      emoji: '🔭',
      plain: "How far ahead your assistant prepares posts. A bigger horizon means more content sitting ready for your review — so you're never scrambling on the day.",
      example: 'e.g. "Keep 2 weeks of drafts queued up at all times."'
    },
    'content-calendar': {
      term: 'Content Calendar',
      emoji: '🗓️',
      plain: "A simple map of what's posting, where, and when — so nothing clashes and nothing's forgotten. It turns “what do I post today?” into “it's already planned.”",
      example: 'e.g. "Tips on Monday, a customer story on Thursday."'
    },
    'knowledge-base': {
      term: 'Knowledge Base',
      emoji: '🧠',
      plain: "Your assistant's memory bank — the stories, facts and documents that make it sound like you and not generic. The more real detail you feed it, the more authentic the posts.",
      example: 'e.g. "How you started, your founding story, FAQ answers."'
    },
    'service-offerings': {
      term: 'What you sell',
      emoji: '🛒',
      plain: "The actual things people can buy or book from you — courses, calls, packages. They're kept in one place, Business Information ▸ Products & Services, and every assistant uses that list, so names and prices never disagree.",
      example: 'e.g. "1:1 coaching (£500/mo), free discovery call, online course."'
    },
    'sales-objections': {
      term: 'Sales Objections',
      emoji: '🤔',
      plain: "The “yeah, but…” reasons people hesitate to buy — too pricey, no time, not sure it works. Jot down how you'd answer each, and your assistant can handle them in replies for you.",
      example: 'e.g. "\'Too expensive\' → break it down to cost-per-day."'
    },
    'facebook-strategy': {
      term: 'Facebook Strategy',
      emoji: '👍',
      plain: "Your game plan for Facebook — what you post, how often, and whether you also want versions tailored for niche Facebook Groups, which often get more engagement than your main Page.",
      example: 'e.g. "Share updates on the Page, plus a friendlier version for local community groups."'
    },
    'instagram-strategy': {
      term: 'Instagram Strategy',
      emoji: '📱',
      plain: "Your simple game plan for Instagram — what you post, how often, and what you want it to achieve (more followers? more sales?). A strategy just means you're posting on purpose, not just hoping.",
      example: 'e.g. "3 reels a week to grow reach, with a monthly offer."'
    },
    'linkedin-strategy': {
      term: 'LinkedIn Strategy',
      emoji: '💼',
      plain: "How you show up on LinkedIn — the work-and-business network. It rewards genuine, useful posts and quietly punishes anything that feels like an ad, so the tactics here are about playing nicely with it.",
      example: 'e.g. "Share a lesson learned each week, keep links out of the post itself."'
    },
    'x-strategy': {
      term: 'X (Twitter) Strategy',
      emoji: '🐦',
      plain: "Your plan for X (formerly Twitter) — a fast, text-first feed. Posts are short, so it's about picking the right mix of quick one-liners and longer “threads” to get your point across.",
      example: 'e.g. "A daily tip, plus one longer thread a week."'
    },
    'content-formats': {
      term: 'Reels, Carousels & Static',
      emoji: '🎞️',
      plain: "The three main kinds of Instagram post. Reels are short videos (great for reaching new people), Carousels are swipeable multi-image posts (great for tips), and Static is a single image. A mix keeps your feed varied.",
      example: 'e.g. "Reels to get discovered, carousels to teach, statics for quick updates."'
    },
    'trending-audio': {
      term: 'Trending Audio',
      emoji: '🎵',
      plain: "The songs and sounds lots of people are using on Reels right now. Instagram pushes posts that ride a trending sound to more viewers — so adding one is a free little boost to your reach.",
      example: 'e.g. "Pair your behind-the-scenes clip with this week\'s viral sound."'
    },
    'link-first-comment': {
      term: 'Link in First Comment',
      emoji: '🔗',
      plain: "A LinkedIn trick: the app shows your post to fewer people if it has an outside link in it. So you leave the link out of the post and drop it in the first comment instead — same link, no penalty.",
      example: 'e.g. "Post the story, then comment \'Full guide here: …\'"'
    },
    'pdf-carousel': {
      term: 'PDF Slider / Carousel',
      emoji: '📑',
      plain: "A swipeable, multi-page post on LinkedIn (it's really a PDF behind the scenes). Brilliant for step-by-step tips or mini-guides people can flick through — they tend to get lots of engagement.",
      example: 'e.g. "A 6-slide \'how to write a great bio\' walkthrough."'
    },
    'media-placeholders': {
      term: 'Media Placeholders',
      emoji: '🖼️',
      plain: "Little reminders left in a draft post that say “add a photo or video here.” Posts with an image or clip get noticed far more, so the assistant flags the best spot for you to pop one in.",
      example: 'e.g. "[add product photo here] before this line."'
    },
    'engagement': {
      term: 'Engagement',
      emoji: '❤️',
      plain: "How much people interact with your posts — likes, comments, shares, saves. It's the difference between people scrolling past and actually stopping to care. The app shows your stuff to more people when engagement is high.",
      example: 'e.g. "50 likes and 12 comments on your tips post."'
    },
    'reach': {
      term: 'Reach',
      emoji: '🌍',
      plain: "The number of different people who saw your post. Reach is about how far you spread — brand-new eyeballs, not the same fans seeing it twice.",
      example: 'e.g. "This reel reached 4,000 people, 3,200 of them new."'
    },
    'impressions': {
      term: 'Impressions',
      emoji: '👀',
      plain: "How many times your post was shown in total — including the same person seeing it more than once. So impressions are usually a bit higher than reach.",
      example: 'e.g. "1,000 people saw it (reach) a total of 1,400 times."'
    },
    'conversion': {
      term: 'Conversion',
      emoji: '🎯',
      plain: "When someone goes from “just looking” to actually doing the thing you wanted — booking, buying, signing up. It's the moment a follower becomes a customer.",
      example: 'e.g. "10 people clicked, 2 booked a call — that’s 2 conversions."'
    },
    'funnel': {
      term: 'The Funnel',
      emoji: '🥋',
      plain: "The journey from “never heard of you” to “happy customer.” It's wide at the top (lots of people discover you) and narrows down as people get more interested, then buy. Different posts help at different stages.",
      example: 'e.g. "A fun reel for discovery, a testimonial to convince, an offer to close."'
    },
    'lead-magnet': {
      term: 'Lead Magnet',
      emoji: '🧲',
      plain: "A handy freebie you give away in exchange for an email — a guide, checklist or template. It “attracts” interested people so you can stay in touch and sell to them later.",
      example: 'e.g. "Free \'5-day social media starter\' checklist."'
    },
    'brand-assets': {
      term: 'Brand Assets',
      emoji: '🖼️',
      plain: "Your reusable brand bits — logo, colours, fonts, photos, templates. Keeping them in one place means every post stays consistent and looks unmistakably yours.",
      example: 'e.g. "Logo files, your pink-and-cream palette, headshot photos."'
    },
    'smart-goals': {
      term: 'SMART Goals',
      emoji: '🎯',
      plain: "Goals that are clear enough to actually hit — Specific, Measurable, with a deadline. “Grow my following” is a wish; “reach 1,000 followers by August” is a SMART goal your assistant can aim at.",
      example: 'e.g. "Get 30 discovery-call bookings by the end of Q3."'
    },

    /* ── The Goal Builder fields ──────────────────────────────────────────
       One entry per field on the Add New Goal form. Each names the letter of
       SMART it earns, because the form only deserves the name if every letter
       is actually carried by something the user fills in:
         S — Goal Name + Why does this matter
         M — Target Metric + Target Value
         A — Target Value, checked against the Target Date
         R — Objective + Why does this matter
         T — Target Date
       -------------------------------------------------------------------- */
    'goal-name': {
      term: 'Goal Name',
      emoji: '🏷️',
      plain: "A short label so you can tell your goals apart at a glance. Write it the way you'd say it out loud to a colleague — what you're going after, and ideally who for. This is the “Specific” in SMART, and it's a useful smell test: if the name comes out vague, the goal underneath it usually is too.",
      example: 'e.g. "Reach wholesale buyers before the Q4 launch" — rather than "More followers".'
    },
    'goal-objective': {
      term: 'Objective',
      emoji: '🧭',
      plain: "What job this goal is doing — growing your audience, getting more interaction, or driving traffic. Pick one and we'll only offer you metrics that genuinely measure it. It also changes how your assistant writes: each objective has its own set of tactics, so an audience-growth goal and an interaction goal produce different posts. This is the “Relevant” in SMART.",
      example: 'e.g. Choose "Grow my Audience" and you\'ll be offered followers and reach — not engagement rate, which measures something else.'
    },
    'goal-metric': {
      term: 'Target Metric',
      emoji: '📊',
      plain: "The exact number we track for you, pulled automatically from your connected accounts — no spreadsheets, no manual updates. This is the “Measurable” in SMART. If a metric you want isn't in the list, it's either waiting on a connection or it's something we can't read honestly yet — and we'd rather not let you set a goal that could never move.",
      example: 'e.g. "Instagram Followers" refreshes itself from the Instagram account you connected on the Connections tab.'
    },
    'goal-target-value': {
      term: 'Target Value',
      emoji: '🎯',
      plain: "The number you want to reach — the total, not the increase. We check it against your deadline and only block the genuinely impossible, so ambitious is welcome; “a million by Friday” isn't. This is the “Achievable” in SMART, and if we do push back we'll suggest a figure that would work.",
      example: 'e.g. On 8,400 followers and aiming for 20,000? Enter 20000 — not 11600.'
    },
    'goal-target-date': {
      term: 'Target Date',
      emoji: '📅',
      plain: "Your deadline — the “Time-bound” in SMART, and the thing that makes progress meaningful. We compare the pace you'd need to hit it against the pace you're actually managing, so you hear “At Risk” with weeks to spare instead of finding out on the last day.",
      example: 'e.g. Tie it to something real — a launch date, the end of the quarter, a trade show.'
    },
    'goal-why': {
      term: 'Why does this matter?',
      emoji: '💡',
      plain: "The most valuable box on this form. Your assistant reads it every single time it drafts, and uses it to pick topics, angles and calls to action. On its own, “reach 20,000 followers” tells it nothing useful — the reason behind the number tells it almost everything. Sharpens both the “Specific” and the “Relevant” in SMART.",
      example: 'e.g. "We\'re launching a wholesale range in Q4 and need independent retailers to find us. Most of our followers are direct consumers, so we need content aimed at buyers."'
    },
    'review-queue': {
      term: 'Review',
      emoji: '✅',
      plain: "Your inbox of posts the assistant has drafted and is waiting on your thumbs-up. Nothing goes live without you — skim, tweak if needed, and approve.",
      example: 'e.g. "5 posts ready for Monday — approve the batch in one click."'
    },
    'response-formatting': {
      term: 'Response Formatting',
      emoji: '📝',
      plain: "How your assistant lays out what it writes — short paragraphs or long ones, emoji or none, bullet points or plain prose. This is the shape of the message, separate from the tone.",
      example: 'e.g. "Always use short paragraphs; never use technical jargon."'
    },
    'core-business-facts': {
      term: 'Core Business Facts',
      emoji: '📌',
      plain: "The must-get-right details about your business that your assistant should always have straight — what you sell, when you launched, prices, hours. Get these wrong once and it looks careless.",
      example: 'e.g. "Our flagship service is X, launched in 2024."'
    },
    'media-source-manual': {
      term: 'Manual Upload',
      emoji: '📤',
      plain: "Free — pulls from photos and videos you've already uploaded to your content library. It never uses extra tasks.",
    },
    'media-source-stock': {
      term: 'AI Stock Search',
      emoji: '🔍',
      plain: "Free — searches Pexels for a ready-made stock photo or video that fits the post. It never uses extra tasks.",
    },
    'media-source-brand_card': {
      term: 'Branded Text Card',
      emoji: '🎨',
      plain: "Free — sets the post's key line as large type in your brand colours, so a post with no photo still looks like you. It takes turns with stock photos, so your feed mixes words and pictures rather than only ever showing one.",
    },
    'media-source-ai': {
      term: 'AI Generation',
      emoji: '🎨',
      get plain() { return `Comes out of your monthly task allowance — a generated image counts as ${window.taskCost('ai_image')} and a generated video as ${window.taskCost('ai_video', '20 tasks')}. If your tasks run out, your assistant falls back to the free sources and nothing is charged.`; },
    },
    // ── Sign-up form builder (src/components/form-builder.js) ──────────────────────────────────
    'form-live': { term: 'Live', emoji: '🟢', plain: "Whether this form is taking sign-ups. Switched off, it shows nothing — on your website and on its own page — so you can build it in peace and switch it on when it's ready." },
    'form-add-question': { term: 'Add a question', emoji: '➕', plain: "Every form asks for an email address. Add only what you'll actually use — each extra question means fewer people finish. A first name lets your emails say hello properly.", example: 'e.g. First name and "What are you most interested in?"' },
    'form-q-label': { term: 'Question', emoji: '❓', plain: "The words people see above the box. Keep it short and plain — it's a question, not a sentence about the question." },
    'form-q-placeholder': { term: 'Placeholder', emoji: '👻', plain: "Faint example text inside the box that disappears when someone starts typing. Handy for showing the kind of answer you're after.", example: 'e.g. "Jane"' },
    'form-q-help': { term: 'Help text', emoji: '💡', plain: "A small line under the question for anything people need to know to answer it — why you're asking, or what format you want." },
    'form-q-currency': { term: 'Currency symbol', emoji: '💱', plain: "Type your amounts once, with £. Someone who picks another country in your country question sees its symbol instead. Only the symbol changes: £100 becomes $100, with no conversion." },
    'form-q-fold': { term: 'Fold away', emoji: '📂', plain: "Keeps an optional question out of sight until someone chooses to open it, so the form looks short. All the folded questions sit together in one place." },
    'form-fold-label': { term: 'Folded questions heading', emoji: '🏷️', plain: "The words people press to open the questions you've folded away.", example: 'Tell us more (optional)' },
    'form-two-step': { term: 'Ask in two steps', emoji: '👣', plain: "Long forms lose people part way. In two steps, the first asks only for an email address and saves it straight away. The other questions come next. If someone stops there, you still have their email.", example: 'Step 1: email. Step 2: business name, budget and what they need.' },
    'form-step-heading': { term: 'Second step: heading', emoji: '🔤', plain: "The title above your other questions. Say what answering gets them.", example: 'e.g. "Which offers should reach you?"' },
    'form-step-intro': { term: 'Second step: line under it', emoji: '✏️', plain: "One short line above the questions. Leave it empty if the heading says enough." },
    'form-step-button': { term: 'Second step: button', emoji: '🔘', plain: "The button that sends the answers.", example: 'e.g. "Finish my profile"' },
    'form-q-required': { term: 'Required', emoji: '⭐', plain: "People can't sign up without answering this one. Use it sparingly — a required question nobody wants to answer is how a sign-up gets abandoned." },
    'form-q-choices': { term: 'Choices', emoji: '☑️', plain: "The options people pick from — one per line. Short and distinct works best; if two choices sound alike, people hesitate." },
    'form-q-saves-to': { term: 'Save the answer as', emoji: '🗂️', plain: "Where the answer lands in your Audience. 'A field on the contact' keeps it on their record so you can filter and personalise on it. 'Tags' turns each choice someone ticks into a tag — great for grouping people by interest." },
    'form-match-brand': { term: 'Match my brand', emoji: '🎨', plain: "Uses the colours from your brand kit, so the form looks like the rest of your business. Pick a button colour yourself and this switches off." },
    'form-colour-button': { term: 'Button colour', emoji: '🔘', plain: "The colour of the sign-up button and the outline when someone clicks into a box. Pick something that stands out against the form's background." },
    'form-colour-text': { term: 'Text colour', emoji: '✍️', plain: "The colour of the headline, questions and words on the form. Dark text on a light background is easiest to read." },
    'form-colour-background': { term: 'Form background', emoji: '⬜', plain: "The colour of the card the form sits on, on its own sign-up page." },
    'form-colour-page': { term: 'Page background', emoji: '🖼️', plain: "The colour behind the form on its own sign-up page — the space around the card." },
    'form-font': { term: 'Font', emoji: '🔤', plain: "The style of lettering. 'My website's font' makes the form pick up whatever font your own website uses, so it blends in when you paste it there." },
    'form-corners': { term: 'Corners', emoji: '⬛', plain: "How rounded the boxes and button are. Square feels crisp and formal; very rounded feels softer and friendlier." },
    'form-layout': { term: 'Layout', emoji: '📐', plain: "'Stacked' puts each question under the last. 'One line' puts the email box and button side by side — tidy for a footer or sidebar, and only possible when you're asking for email alone." },
    'form-logo': { term: 'Logo', emoji: '🏷️', plain: "A logo shown at the top of the form's own sign-up page, so people know who they're signing up to. Choose one you've uploaded to your Assets." },
    'form-headline': { term: 'Headline', emoji: '📣', plain: "The big line at the top. Say what people get, not what the form is.", example: 'e.g. "Get the 2026 pricing guide" beats "Newsletter sign-up"' },
    'form-intro': { term: 'Intro', emoji: '📝', plain: "A line or two under the headline about what people are signing up to and how often you'll email. Setting expectations now means fewer unsubscribes later." },
    'form-button-label': { term: 'Button', emoji: '👆', plain: "The words on the button. Make it about what they get.", example: 'e.g. "Send me the guide" rather than "Submit"' },
    'form-consent': { term: 'Consent sentence', emoji: '🤝', plain: "The plain sentence beside the button that says what people are agreeing to. It's saved with every sign-up as the record of what they saw — so say what they'll receive and that they can unsubscribe any time." },
    'form-consent-checkbox': { term: 'Tick to agree', emoji: '✅', plain: "Makes people tick a box before they can sign up, instead of just reading the sentence. Some businesses and regions prefer an explicit tick." },
    'form-success': { term: 'Message after signing up', emoji: '🎉', plain: "What people see once they've pressed the button. If you ask them to confirm by email, this is where you tell them to check their inbox. Leave it blank for a sensible standard message." },
    'form-redirect': { term: 'Send them to a page', emoji: '➡️', plain: "Instead of a message, take people to a page on your own website after they sign up — a thank-you page, or the download they asked for. Must be a full https:// address." },
    'form-on-website': { term: 'On my website', emoji: '🌐', plain: "You get a short piece of code to paste into your website — Squarespace, WordPress, Wix or any site that takes an embed code — and the form appears right where you paste it." },
    'form-allowed-websites': { term: 'Only these websites', emoji: '🔒', plain: "Lists the websites allowed to use this form. Leave it blank and the code works anywhere you paste it; add your own address and it only works there — so nobody can copy your form onto their site." },
    'form-own-page': { term: 'Its own page', emoji: '📄', plain: "We host a simple page with just this form on it, at its own link — perfect for an Instagram bio, a link tree, an email signature or a QR code on a poster. No website needed." },
    'form-page-address': { term: 'Page address', emoji: '🔗', plain: "The end of your sign-up page's link. Short and memorable works best. It has to be unique, so if someone else has it, try another.", example: 'e.g. bemoreswan.com/f/pricing-guide' },
    'form-double-opt-in': { term: 'Confirm by email', emoji: '📬', plain: "After signing up, people get an email with a link to confirm. Only those who click it join your list — it keeps typos, fake addresses and bots out, and it's the gold standard for proving consent." },
    'form-segment': { term: 'Add to a segment', emoji: '🧩', plain: "Puts everyone who signs up through this form into one of your Audience segments, so you can send them their own emails." },
    'form-tags': { term: 'Tags', emoji: '🏷️', plain: "Labels added to everyone who signs up here, so you always know where they came from. Separate several with commas.", example: 'e.g. "pricing-guide, spring-event"' },
    'form-campaign': { term: 'Start an email flow', emoji: '📨', plain: "A series of emails that starts by itself when someone signs up through this form — say, the guide they asked for, then a few helpful follow-ups. Leave it as 'None' and they get your welcome sequence instead." },
    'form-skip-welcome': { term: 'Instead of the welcome sequence', emoji: '🔀', plain: "When ticked, people who sign up here get only this form's campaign — not your general welcome sequence as well. Two series starting on the same day can feel like a lot." },
    'form-quiz': { term: 'Quiz', emoji: '🧩', plain: "Visitors answer your multiple-choice questions and get a result written by you — say, which of your treatments or packages suits them. Each result tags the contact, so you can follow up with the right emails." },
    'form-quiz-results': { term: 'Quiz results', emoji: '🏁', plain: "The answers a quiz can give — two to five. Everyone who finishes sees exactly one of them, instead of the usual thank-you message." },
    'form-quiz-points': { term: 'Which result each answer points to', emoji: '➡️', plain: "Pick a result for each answer. When someone finishes, the result most of their answers point to is the one they see. If two results tie, the one higher up the list wins." },
    'form-quiz-result-title': { term: 'Result title', emoji: '🏷️', plain: "The headline the visitor sees as their result — for example 'The deep-clean facial is for you'." },
    'form-quiz-result-body': { term: 'What they read', emoji: '📝', plain: "A few lines explaining the result: why it suits them, what it includes, and what to do next." },
    'form-quiz-result-button': { term: 'Result button', emoji: '🔘', plain: "Optional. A button under the result — 'Book this', 'See prices'. It only appears when you also give it a link." },
    'form-quiz-result-link': { term: 'Button link', emoji: '🔗', plain: "The full web address the button opens, starting with https:// — a booking page, a product, a price list." },
    'form-quiz-result-tag': { term: 'Tag the contact', emoji: '🔖', plain: "The tag added to everyone who gets this result, so you can send them emails about it. Leave it blank to use the result's title." },
    'form-q-number-min': { term: 'Lowest allowed', emoji: '⬇️', plain: "The smallest number someone can enter. Leave it blank for no limit. We check it when they press the button." },
    'form-q-number-max': { term: 'Highest allowed', emoji: '⬆️', plain: "The biggest number someone can enter — stops a typo like 10000 instead of 100 giving a silly answer. Leave it blank for no limit." },
    'form-calc': { term: 'Calculator', emoji: '🧮', plain: "Visitors answer your questions and get a number — a rough price, a saving, a size. You write the sum; we work it out on our side when they press the button, so nobody can see or change your figures." },
    'form-calc-formula': { term: 'The sum', emoji: '➗', plain: "How the number is worked out, using your questions' names — for example area * 45 + extras. You can use + − × ÷, brackets, min( ), max( ), round( ), ceil( ), floor( ) and price( ). Click the buttons below to add names without typing them." },
    'form-calc-names': { term: 'Your questions', emoji: '🏷️', plain: "Each Number, Multiple choice, Dropdown or Checkboxes question saved to a field has a short name. Use that name in the sum and it stands for the visitor's answer. A question they skip counts as 0." },
    'form-calc-price': { term: 'Your prices', emoji: '💷', plain: "Adds price(…) for one of your products. It always uses the price in Products & Services today, so changing a price there changes every new estimate. Only products with a set or \"from\" price can be used." },
    'form-calc-amounts': { term: 'What each choice is worth', emoji: '🔢', plain: "The number each answer stands for in the sum — for example Standard = 400, Premium = 650. For checkboxes, the ticked answers are added together. A blank counts as 0." },
    'form-calc-label': { term: 'Above the number', emoji: '🏷️', plain: "The words shown above the result, such as \"Your estimate\" or \"You could save\"." },
    'form-calc-format': { term: 'Show it as', emoji: '💡', plain: "Money adds a currency sign, a percentage adds %, and a number shows it plain." },
    'form-calc-currency': { term: 'Currency', emoji: '💱', plain: "The currency sign shown with the number. It doesn't convert anything — it's the currency your sum is in." },
    'form-calc-decimals': { term: 'Decimal places', emoji: '🔟', plain: "How many digits after the point. For prices, 0 usually reads best — it's an estimate." },
    'form-calc-spread': { term: 'Show a range', emoji: '↔️', plain: "Show the answer as a range — say ± 10% turns £1,000 into £900 – £1,100. Honest for estimates, and people trust a range more than an exact figure they can't hold you to." },
    'form-calc-unit': { term: 'After the number', emoji: '📏', plain: "Words shown after the number, such as \"per month\" or \"a year\". Optional." },
    'form-calc-body': { term: 'What they read', emoji: '📝', plain: "A sentence or two under the number — what it means and what to do next. Say it's a guide if it's an estimate." },
    'form-calc-button': { term: 'Button', emoji: '🔘', plain: "Optional words for a button under the result, such as \"Book a free visit\"." },
    'form-calc-link': { term: 'Button link', emoji: '🔗', plain: "Where the button goes. It must be a full web address starting with https://." },
    // ── Email editor (newsletter.html) ─────────────────────────────────────────────────────────
    'email-subject': { term: 'Subject line', emoji: '✉️', plain: "The first thing people see in their inbox — it decides whether they open. Be specific about what's inside, and keep it under about 60 characters so it isn't cut off on a phone." },
    'email-preheader': { term: 'Preview line', emoji: '👀', plain: "The grey line most inboxes show next to or under the subject. Use it to add to the subject rather than repeat it — it's a second chance to earn the open." },

    // ── Marketing Campaign Assistant (assistant-campaigns.js, plan §9) ─────────────────────
    // Each answers "what is this, and what happens if I use it?" — the second half matters most
    // here, because several of these controls commission real work or change other assistants.
    'campaign': { term: 'Campaign', emoji: '🎯', plain: "One goal you want to hit — say, 50 new leads by March — and a plan for getting there. Your Campaign Assistant turns it into work for your other assistants (posts, articles, lead searches, emails) and keeps track of what that work produced. Nothing starts until you press Start or approve its plan.", example: 'e.g. "Win 20 new accountancy clients before the end of the quarter."' },
    'campaign-objective': { term: 'What should this campaign achieve?', emoji: '🏁', plain: "The goal, in your own words. Your assistants quote it when they write, so say the result you want, not the activity.", example: 'e.g. "50 trial sign-ups from UK dental practices by 31 March" beats "post more on LinkedIn".' },
    'campaign-funnel-stage': { term: 'What is this campaign for?', emoji: '🪜', plain: "Where it sits in a customer's journey. Awareness: get seen by new people. Consideration: get them looking closer. Conversion: turn interest into leads and sign-ups. Retention: look after the customers you have. It changes how your assistants write — awareness posts never push a sale — and what the campaign is measured by." },
    'campaign-outcome': { term: 'What counts as success', emoji: '📏', plain: "The one number this campaign is judged on — leads found, sign-ups, replies, engagement and so on. Only measures this stage can honestly be judged by are offered. The campaign counts only what its own work produced, never things that happened to land at the same time." },
    'campaign-target': { term: 'Aiming for', emoji: '🎯', plain: "How many of that measure you want. The campaign shows its progress against it, like '37 of 500'. Leave it blank if you just want to see what happens." },
    'campaign-end-date': { term: 'Ends', emoji: '📅', plain: "When the campaign stops on its own. After this date it is marked Finished and stops steering what your assistants write. Leave blank (or tick Always on) for no end date." },
    'campaign-task-budget': { term: 'Task budget', emoji: '🧮', plain: "The most of your monthly task allowance this campaign is allowed to use. Every piece of work it commissions costs a few tasks — a post is 1, a pillar article 6. When it reaches the budget it stops commissioning. It never costs money and never bills you extra." },
    'campaign-capacity': { term: 'Capacity — your plan', emoji: '🔋', plain: "How much of this month's task allowance your whole workspace has used, across every assistant. Campaigns draw from the same allowance. When it runs out, work pauses until next month — nothing is ever charged on top." },
    'campaign-stop-everything': { term: 'Stop everything', emoji: '🛑', plain: "Pauses every running campaign at once and cancels work that hasn't started yet. Anything already drafted or published stays exactly as it is. Each campaign can be resumed from its own row afterwards." },
    'campaign-audience': { term: 'Who is it for?', emoji: '👥', plain: "The kind of person this campaign is talking to. Every assistant it briefs writes for them. Give it a short name and a sentence about what they care about — the clearer the picture, the less generic the work.", example: 'e.g. "SMB founders — owners of 5–50 person firms who do their own marketing."' },
    'campaign-exclude-customers': { term: 'Leave out existing customers', emoji: '🚫', plain: "When ticked, this campaign's lead searches skip companies you've already marked as won, so it doesn't spend effort 'finding' people who already buy from you. Untick it only for a campaign aimed at your customers, like an upsell." },
    'campaign-also-leave-out': { term: 'Also leave out', emoji: '✂️', plain: "Web addresses of companies this campaign must never go looking for — customers or partners who aren't in Be More Swan yet. One per line or separated by commas.", example: 'e.g. acme.co.uk, example.com' },
    'campaign-tone': { term: 'Tone for this campaign', emoji: '🎨', plain: "A short note on how this campaign should sound, on top of your usual brand voice. It narrows your voice for these few weeks — it never overrides your brand rules.", example: 'e.g. "Warm and celebratory, no discount language."' },
    'campaign-umbrella': { term: 'Umbrella campaign', emoji: '☂️', plain: "A bigger campaign that groups smaller ones — a Summer Rebrand holding a webinar, a social burst and a blog series. The umbrella shows their totals together, but each one keeps its own budget, so one can never eat into another. Only one level deep." },
    'campaign-always-on': { term: 'Always on', emoji: '♾️', plain: "Business-as-usual work with no end date — the steady posting that runs underneath your bigger campaigns. It never finishes by itself; pause it when you want it to stop." },
    'campaign-usual-posting': { term: 'Your usual posts', emoji: '🔀', plain: "What your assistants' regular Autopilot posting does while this campaign runs. Make way (the default) skips usual social posts on the days the campaign posts, and holds usual articles while the campaign's own are being written and reviewed. Pause stops them until the campaign ends. They start again by themselves when it finishes, is paused or is stopped." },
    'team-feed': { term: 'Team Chat', emoji: '💬', plain: "Where your assistants tell you — and each other — what they are doing: a brief received, work started, ready for you, done. Their questions have answer buttons. Write to any assistant here; a note about a campaign changes what it drafts for that campaign from then on." },
    'campaign-plan': { term: 'Plan waiting for you', emoji: '📋', plain: "The work your Campaign Assistant proposes — which assistant does what, and how many tasks it uses. Nothing is briefed until you approve it. Approving a draft campaign's plan also starts the campaign. Turn it down and say why; it remembers your reason next time." },
    'campaign-add-work': { term: 'Add work', emoji: '➕', plain: "Brief one of your assistants yourself — some posts, an article, a lead search, an email series, a task for a teammate, or an A/B test. It starts straight away and uses the tasks shown. Everything it produces still comes to you for approval." },
    'campaign-hold-until': { term: 'Hold this until', emoji: '⏸️', plain: "Makes this work wait until a teammate's task is done — for example, posts that wait until Legal has checked the claims. It starts the moment that task is marked done." },
    'campaign-human-tasks': { term: 'Waiting on people', emoji: '🙋', plain: "Jobs only a person can do — a designer, an agency, Legal. Be More Swan never messages them; you let them know. Press Mark done when it's finished and any work waiting on it starts. Won't happen cancels that waiting work." },
    'campaign-ticket': { term: 'File in Jira or Asana', emoji: '🎫', plain: "Creates a ticket for this task in your own Jira or Asana (once connected on the Integrations page). When someone closes that ticket, the campaign notices within the hour, marks the task done and starts anything waiting on it." },
    'campaign-ab-test': { term: 'A/B test', emoji: '⚖️', plain: "Tries two different angles side by side — the same number of posts each, on alternating days — to see which one people engage with more. With fewer than four published posts per angle it says there isn't enough data yet, rather than guessing a winner." },
    'campaign-pictures': { term: "This campaign's pictures", emoji: '🖼️', plain: "Pictures from your library that this campaign's posts should use first, so the whole campaign looks like it belongs together. They rotate, least-used first. Upload new pictures in your content library, then attach them here." },
    'campaign-summary': { term: 'Summary', emoji: '📊', plain: "How the campaign is going (or went): progress against its target, tasks spent, what happened to the work, and what its tests showed. Built only from real counts — no guesswork. It suggests lessons worth keeping, and you can add your own." },
    'campaign-lessons': { term: 'Lessons kept', emoji: '🧠', plain: "Things you've learned from past campaigns. Your Campaign Assistant reads them every time it plans a new one, so you don't start from zero. You can also turn a lesson into a rule for the assistants that write your posts and articles." },
    'campaign-results': { term: 'What the work turned into', emoji: '🔗', plain: "Follows your campaigns from clicks on their tracked links through to sign-ups and revenue. Anything it can't see — like ad impressions without an ad account — is listed as not shown, rather than counted as zero." },
    'campaign-tracked-links': { term: 'Tracked links', emoji: '🔗', plain: "Special links that point to your own pages but tell the campaign when someone clicks and later signs up. Use one in a post, an email or an advert, and that sign-up counts towards this campaign." },
    'campaign-year': { term: 'Campaign year', emoji: '🗓️', plain: "Every campaign on one timeline. Bars are each campaign's dates, pale bands are always-on campaigns, small marks are the posts and articles it produced, and campaigns inside an umbrella sit indented under it." },
    'campaign-orders': { term: 'Briefs', emoji: '📦', plain: "Every piece of work your Campaign Assistant has asked your other assistants (or your team) to do — what it asked for, who got it, how many tasks it used, and what came back." },
    'campaign-decisions': { term: 'Decisions', emoji: '⚖️', plain: "Plans and changes your Campaign Assistant wants to make, each with the evidence behind it. Approving one briefs your assistants; turning one down asks why, so it doesn't suggest the same thing again." },
    'video-videos': { term: 'Videos', emoji: '🎬', plain: "Short videos for social media, your website or anywhere else. Your Video Producer plans each one as a storyboard for free, you check every scene, and nothing is made until you press “Make the video”. A finished video is saved in My Content to download or use. Tick videos to archive or delete them." },
    'brand-briefs': { term: 'Briefs', emoji: '🎨', plain: "A brief says what you need, whether a picture, a printed flyer or a video, and what it is for. Your Brand Designer makes options from it, and nothing is used anywhere until you approve one. The one you approve goes into your library for every assistant to use." },
    'brand-brief-sources': { term: 'Where options come from', emoji: '🧺', get plain() { return `Stock photos and videos come free from Pexels, and branded cards are drawn free in your own colours, font and logo. AI images use ${window.taskCost('ai_image')} for a round of four; an AI video uses ${window.taskCost('ai_video', '20 tasks')} for one short clip, on the Busywork Buster plan. Untick a source and that brief never uses it.`; } },
    'brand-brief-own': { term: 'Your own pictures', emoji: '📎', plain: "Put your own picture or video in as an option: upload one, or choose from your library — designs you've imported from Canva are there too. If someone on your team is making it, name them on the brief; nothing is sent to them, so let them know yourself." },
    'brand-guidelines': { term: 'Picture guidelines', emoji: '📐', plain: "Your house rules for pictures: the style, what to include, what never to show and any extra colours. Every AI image your assistants make reads them. Stock photo search can't filter by them, so check stock picks yourself." },
    'brand-art-direction': { term: 'How the designer read your brief', emoji: '🔍', plain: "The words your Brand Designer actually used: the description given to the AI, the stock search, and the words put on the cards. If a round missed, this shows why — then turn options down with a reason and the next round reads it." },

    // ── My Account (user-settings.html + the Business Information tabs in assets.html) ─────────
    // These answer "what do I type here?" — the one question a form label can't. Keep each to what
    // to enter, where it's used, and an example in the format we expect.
    'acct-first-name': { term: 'First name', emoji: '👋', plain: "Your own first name. Your assistants use it when they talk to you, and teammates see it beside the work you approve.", example: 'e.g. "Sam"' },
    'acct-last-name': { term: 'Last name', emoji: '🪪', plain: "Your surname. It appears on your account and in the team list, so colleagues know who's who." },
    'acct-email': { term: 'Email address', emoji: '📧', plain: "The address you log in with. Account alerts, approvals and receipts go here — use one you check every day.", example: 'e.g. "sam@yourbusiness.com"' },
    'acct-language': { term: 'Language', emoji: '🌍', plain: "The language your workspace's buttons, menus and pages are shown in. The first switch can take a few seconds while pages are translated." },
    'acct-timezone': { term: 'Timezone', emoji: '🕰️', plain: "Where you are in the world. Your assistants schedule tasks and send reports by this clock, so times on screen match your local time.", example: 'e.g. "Greenwich Mean Time (London)"' },
    'acct-working-hours': { term: 'Working hours', emoji: '⏰', plain: "When your assistant should be busy on your behalf, and when it should leave you in peace. Pick a preset, or choose Custom and set a start time, an end time and the days you work.", example: 'e.g. 9:00–17:00, Monday to Friday' },
    'acct-hourly-rate': { term: 'Your hourly rate', emoji: '💷', plain: "Roughly what an hour of your time is worth, in pounds. We only use it to turn the hours your assistants save into money on your dashboard. Nobody else sees it, and you can leave it blank.", example: 'e.g. 50' },
    'acct-ai-footer-text': { term: 'Footer text', emoji: '🤖', plain: "The short note added to the bottom of emails and posts your assistants send, saying AI helped make them. Leave it blank to use ours. Type {assistant} and it's swapped for your assistant's name.", example: 'e.g. "Written with help from {assistant}, our AI assistant."' },

    'acct-business-name': { term: 'Business name', emoji: '🏷️', plain: "The name your customers know you by — the one on your sign, website or socials. Your assistants use it whenever they write about you.", example: 'e.g. "Willowbrook Coffee"' },
    'acct-industry': { term: 'Industry / sector', emoji: '🏭', plain: "The kind of business you are. Start typing and pick from the list, or type your own. It helps your assistants use the words and examples your customers expect.", example: 'e.g. "Food & Beverage"' },
    'acct-website': { term: 'Website', emoji: '🌐', plain: "Your main website address. Your assistants link to it and read it to learn about you.", example: 'e.g. "https://willowbrookcoffee.co.uk"' },
    'acct-postal-address': { term: 'Business postal address', emoji: '📮', plain: "Your registered business address, written on one line. The law in the US and Canada says every marketing email must show one, so outreach can't be sent without it. Prospects will see it — don't use a home address.", example: 'e.g. "Unit 4, 12 High Street, Manchester, M1 2AB, United Kingdom"' },
    'acct-social-accounts': { term: 'Social media accounts', emoji: '📱', plain: "Your business's profile on each platform. The web address is already filled in — type only the part that comes after it. Leave any you don't use empty. Adding one here is what lets you connect that account later." },
    'acct-social-instagram': { term: 'Instagram', emoji: '📸', plain: "Your Instagram username, without the @. It's the name at the top of your profile.", example: 'e.g. instagram.com/willowbrookcoffee → type "willowbrookcoffee"' },
    'acct-social-facebook': { term: 'Facebook', emoji: '👍', plain: "The end of your Facebook Page's web address. Open your Page and copy what comes after facebook.com/ — or paste the whole link and we'll tidy it.", example: 'e.g. facebook.com/WillowbrookCoffee → type "WillowbrookCoffee"' },
    'acct-social-linkedin': { term: 'LinkedIn', emoji: '💼', plain: "First choose what kind of page it is — company/ for a business page, in/ for a personal profile — then type the name at the end of its web address.", example: 'e.g. linkedin.com/company/willowbrook-coffee → choose company/, type "willowbrook-coffee"' },
    'acct-social-x': { term: 'X (Twitter)', emoji: '✖️', plain: "Your X username, without the @.", example: 'e.g. x.com/willowbrookco → type "willowbrookco"' },
    'acct-social-tiktok': { term: 'TikTok', emoji: '🎵', plain: "Your TikTok username, without the @ — the @ is already there.", example: 'e.g. tiktok.com/@willowbrook → type "willowbrook"' },
    'acct-social-youtube': { term: 'YouTube', emoji: '▶️', plain: "Your channel's handle, without the @. Older channels without a handle can paste their full channel link instead.", example: 'e.g. youtube.com/@willowbrook → type "willowbrook"' },
    'acct-social-pinterest': { term: 'Pinterest', emoji: '📌', plain: "Your Pinterest username — the end of your profile's web address.", example: 'e.g. pinterest.com/willowbrook → type "willowbrook"' },
    'acct-social-threads': { term: 'Threads', emoji: '🧵', plain: "Your Threads username, without the @. It's usually the same as your Instagram one.", example: 'e.g. threads.com/@willowbrookcoffee → type "willowbrookcoffee"' },
    'acct-other-links': { term: 'Other links', emoji: '🔗', plain: "Any other pages your assistants should know about and can point people to — your Linktree, booking page, Google reviews, online shop. One link per row.", example: 'e.g. "https://linktr.ee/willowbrook"' },
    'acct-business-description': { term: 'What your business does', emoji: '📝', plain: "A couple of plain sentences on what you sell and what makes you different. Your assistants read this before they write anything, so the more specific, the better.", example: 'e.g. "Small-batch coffee roastery in Leeds. We roast to order and deliver within 48 hours."' },

    'acct-product-kind': { term: 'Product or service', emoji: '📦', plain: "Something you sell and hand over (a product) or something you do for people (a service). It changes how your assistants talk about it — \"buy\" or \"book\"." },
    'acct-product-name': { term: 'Name', emoji: '🏷️', plain: "What you call it — exactly as customers see it on your website or menu. Your assistants use this name word for word.", example: 'e.g. "Sourdough Starter Kit"' },
    'acct-product-price': { term: 'Price', emoji: '💰', plain: "How the price is shown, and in which currency: pounds, US dollars, euros, Australian or Canadian dollars. Your assistants and your website quote it exactly as set, and a fixed price can be bought online in that currency. Leave it as No price shown and they never mention one.", example: 'e.g. "£29", "from $450", "€15 a month"' },
    'acct-product-description': { term: 'What it is', emoji: '📝', plain: "A sentence or two on what the customer actually gets.", example: 'e.g. "A live starter, a proving basket and our step-by-step guide."' },
    'acct-product-benefits': { term: 'Key benefits', emoji: '⭐', plain: "Why people buy it — the results or features you want your assistants to mention.", example: 'e.g. "Your first loaf in 5 days. Lifetime email support."' },
    'acct-product-audience': { term: "Who it's for", emoji: '🎯', plain: "The kind of customer this one suits best, so your assistants pitch it to the right people.", example: 'e.g. "home bakers starting out"' },
    'acct-product-url': { term: 'Link', emoji: '🔗', plain: "The page where people can see or buy it. Your assistants use this link when they mention it.", example: 'e.g. "https://yourbusiness.com/starter-kit"' },

    'acct-legal-name': { term: 'Legal name / company name', emoji: '⚖️', plain: "Your business's official name — as registered with Companies House or your tax office, if that's different from the name customers know. It's printed on your invoices.", example: 'e.g. "Willowbrook Coffee Ltd"' },
    'acct-billing-email': { term: 'Billing email', emoji: '🧾', plain: "Where invoices and receipts are sent. Handy if your bookkeeper or accounts inbox should get them instead of you.", example: 'e.g. "accounts@yourbusiness.com"' },
    'acct-vat': { term: 'VAT / Tax ID', emoji: '🔢', plain: "Your VAT or tax registration number, if you have one, including the country letters. It's printed on your invoices. Leave blank if you're not registered.", example: 'e.g. "GB123456789"' },
    'acct-address-1': { term: 'Address line 1', emoji: '🏢', plain: "The first line of your registered or billing address — building number and street. It's printed on your invoices.", example: 'e.g. "12 High Street"' },
    'acct-address-2': { term: 'Address line 2', emoji: '🏢', plain: "Anything else in the address — a unit, floor or building name. Optional.", example: 'e.g. "Unit 4"' },
    'acct-city': { term: 'City', emoji: '🏙️', plain: "The town or city of your billing address.", example: 'e.g. "Manchester"' },
    'acct-postcode': { term: 'Postcode / ZIP', emoji: '📮', plain: "The postcode (or ZIP code) of your billing address.", example: 'e.g. "M1 2AB"' },
    'acct-state': { term: 'County / State', emoji: '🗺️', plain: "The county, state or region, if your address uses one. Optional in the UK.", example: 'e.g. "Greater Manchester"' },
    'acct-country': { term: 'Country', emoji: '🌍', plain: "The country of your billing address, written in full. It's printed on your invoices.", example: 'e.g. "United Kingdom"' },

    'acct-invite-email': { term: 'Email address', emoji: '✉️', plain: "Your colleague's work email. They get an invitation link there and join this workspace when they accept it.", example: 'e.g. "alex@yourbusiness.com"' },
    'acct-invite-role': { term: 'Role', emoji: '🔑', plain: "How much they can do. Viewer: look, but not change anything. Member: use the assistants and manage content. Admin: everything, including the team and settings. You can change it later." },

    'acct-brand-accent': { term: 'Accent colour', emoji: '🎨', plain: "Your main brand colour, used for the highlights on your branded cards. Pick it from the swatch or type its hex code.", example: 'e.g. "#FF007F"' },
    'acct-brand-background': { term: 'Background colour', emoji: '⬜', plain: "The colour behind the words on your branded cards. Light backgrounds with dark text are easiest to read.", example: 'e.g. "#FFFFFF"' },
    'acct-brand-text': { term: 'Text colour', emoji: '🖋️', plain: "The colour of the words on your branded cards. Make sure it stands out clearly against your background colour.", example: 'e.g. "#1F1E1B"' },
    'acct-brand-wordmark': { term: 'Wordmark', emoji: '🔤', plain: "A short line shown at the top of every branded card — usually just your business name. Up to 32 characters.", example: 'e.g. "Willowbrook Coffee"' },
    'acct-brand-footer': { term: 'Footer line', emoji: '🔻', plain: "A short line along the bottom of each branded card — most people use their website address or handle.", example: 'e.g. "willowbrookcoffee.co.uk"' },
    'acct-brand-font': { term: 'Font', emoji: '🔠', plain: "The name of any Google Font, spelled exactly as it appears on fonts.google.com. Leave blank for our default.", example: 'e.g. "Plus Jakarta Sans"' },
    'acct-brand-logo': { term: 'Logo URL', emoji: '🖼️', plain: "A web link to your logo as a PNG or JPG. It replaces the wordmark on your cards. Optional — check the preview to make sure it reads well.", example: 'e.g. "https://yourbusiness.com/logo.png"' },
    'acct-photo-style': { term: 'Photo style', emoji: '📷', plain: "Describe the look of pictures that feel like you — light, mood, setting, people or no people. Every AI image your assistants make follows it.", example: 'e.g. "Bright and natural, real people at work, never posed."' },
    'acct-must-include': { term: 'Include where it fits', emoji: '✅', plain: "Things you'd like to see in your pictures when they make sense — your product, your shopfront, a signature colour.", example: 'e.g. "Our green cups, the shop counter"' },
    'acct-must-avoid': { term: 'Never show', emoji: '🚫', plain: "Things that must never appear in your pictures. AI images treat these as hard rules.", example: 'e.g. "Alcohol, competitor logos, children"' },
    'acct-extra-colours': { term: 'Extra colours', emoji: '🌈', plain: "Up to four more brand colours as hex codes, separated by commas. AI images may use them alongside your accent colour.", example: 'e.g. "#2D6A4F, #F4A261"' },
    'acct-asset-category': { term: 'Asset category', emoji: '🗂️', plain: "What kind of file this is, so your assistants know how to use it. Tone of Voice: writing guides and example posts. Brand Logo: logos and visuals. Product Knowledge: price lists, brochures, specs. General Context: anything else about your business." },
    'acct-external-url': { term: 'External resource URL', emoji: '🔗', plain: "A link to a page or document your assistants should read — a brand guide, a Google Doc, a product page. Paste it and press Enter.", example: 'e.g. "https://yourbusiness.com/brand-guide"' }
  };

  /* ----------------------------------------------------------------------
     Styles — injected once. Plain CSS only (no Tailwind utility classes,
     because style.css is prebuilt and won't compile new ones). Uses the
     remapped brand accent vars where present, with safe hex fallbacks.
     ---------------------------------------------------------------------- */
  var CSS = [
    '.bms-explain-btn{',
    '  display:inline-flex;align-items:center;justify-content:center;',
    '  width:16px;height:16px;margin-left:5px;padding:0;vertical-align:middle;',
    '  border:none;border-radius:9999px;cursor:pointer;line-height:1;',
    '  font-size:11px;font-weight:700;font-family:inherit;',
    '  color:#fff;background:var(--color-emerald-700,#ff007f);',
    '  box-shadow:0 1px 2px rgba(0,0,0,.15);transition:transform .12s ease,filter .12s ease;',
    '  position:relative;top:-1px;',
    '}',
    '.bms-explain-btn:hover{filter:brightness(1.08);transform:scale(1.12);}',
    '.bms-explain-btn:focus-visible{outline:2px solid var(--color-emerald-700,#ff007f);outline-offset:2px;}',
    '.bms-explain-pop{',
    '  position:fixed;z-index:100000;max-width:300px;width:max-content;',
    '  background:#fff;color:var(--color-gray-800,#2d2a23);',
    '  border:1px solid var(--color-emerald-100,#ffd6e8);border-radius:14px;',
    '  box-shadow:0 18px 40px -12px rgba(31,30,27,.28);',
    '  padding:14px 16px;font-family:inherit;font-size:13px;line-height:1.5;',
    '  opacity:0;transform:translateY(4px);transition:opacity .14s ease,transform .14s ease;',
    '  pointer-events:none;',
    '}',
    '.bms-explain-pop.is-open{opacity:1;transform:translateY(0);pointer-events:auto;}',
    '.bms-explain-pop .bms-pop-title{display:flex;align-items:center;gap:6px;',
    '  font-weight:800;font-size:13px;color:var(--color-gray-900,#1f1e1b);margin-bottom:5px;}',
    '.bms-explain-pop .bms-pop-emoji{font-size:15px;}',
    '.bms-explain-pop .bms-pop-body{color:var(--color-gray-700,#444036);}',
    '.bms-explain-pop .bms-pop-eg{display:block;margin-top:8px;padding-top:8px;',
    '  border-top:1px dashed var(--color-emerald-100,#ffd6e8);',
    '  font-style:italic;color:var(--color-gray-500,#787263);font-size:12px;}',
    '.bms-explain-pop .bms-pop-arrow{position:absolute;width:12px;height:12px;',
    '  background:#fff;border-left:1px solid var(--color-emerald-100,#ffd6e8);',
    '  border-top:1px solid var(--color-emerald-100,#ffd6e8);transform:rotate(45deg);}',
    '@media (max-width:480px){.bms-explain-pop{max-width:calc(100vw - 24px);}}',
    '@media (prefers-reduced-motion:reduce){',
    '  .bms-explain-btn,.bms-explain-pop{transition:none;}',
    '}'
  ].join('');

  function injectStyles() {
    if (document.getElementById('bms-explainer-styles')) return;
    var style = document.createElement('style');
    style.id = 'bms-explainer-styles';
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ----------------------------------------------------------------------
     Popover singleton — only one open at a time.
     ---------------------------------------------------------------------- */
  var pop = null;
  var arrow = null;
  var activeBtn = null;

  function ensurePop() {
    if (pop) return pop;
    pop = document.createElement('div');
    pop.className = 'bms-explain-pop';
    pop.setAttribute('role', 'tooltip');
    arrow = document.createElement('div');
    arrow.className = 'bms-pop-arrow';
    pop.appendChild(arrow);
    document.body.appendChild(pop);
    return pop;
  }

  function fillPop(entry) {
    // Rebuild content but keep the arrow node.
    pop.querySelectorAll('.bms-pop-content').forEach(function (n) { n.remove(); });
    var wrap = document.createElement('div');
    wrap.className = 'bms-pop-content';

    var title = document.createElement('div');
    title.className = 'bms-pop-title';
    if (entry.emoji) {
      var em = document.createElement('span');
      em.className = 'bms-pop-emoji';
      em.textContent = entry.emoji;
      title.appendChild(em);
    }
    var tName = document.createElement('span');
    tName.textContent = entry.term;
    title.appendChild(tName);
    wrap.appendChild(title);

    var body = document.createElement('div');
    body.className = 'bms-pop-body';
    body.textContent = entry.plain;
    wrap.appendChild(body);

    if (entry.example) {
      var eg = document.createElement('span');
      eg.className = 'bms-pop-eg';
      eg.textContent = entry.example;
      wrap.appendChild(eg);
    }
    pop.appendChild(wrap);
  }

  function positionPop(btn) {
    var r = btn.getBoundingClientRect();
    var pr = pop.getBoundingClientRect();
    var gap = 10;
    var margin = 8;
    var vw = document.documentElement.clientWidth;
    var vh = document.documentElement.clientHeight;

    // Prefer below the icon; flip above if it would overflow the bottom.
    var below = (r.bottom + gap + pr.height) <= vh;
    var top = below ? (r.bottom + gap) : (r.top - gap - pr.height);

    // Horizontally centre on the icon, clamped to the viewport.
    var left = r.left + r.width / 2 - pr.width / 2;
    left = Math.max(margin, Math.min(left, vw - pr.width - margin));

    pop.style.top = Math.round(top) + 'px';
    pop.style.left = Math.round(left) + 'px';

    // Point the arrow at the icon centre.
    var arrowLeft = r.left + r.width / 2 - left - 6;
    arrowLeft = Math.max(10, Math.min(arrowLeft, pr.width - 22));
    arrow.style.left = Math.round(arrowLeft) + 'px';
    if (below) {
      arrow.style.top = '-6px';
      arrow.style.bottom = '';
      arrow.style.transform = 'rotate(45deg)';
    } else {
      arrow.style.top = '';
      arrow.style.bottom = '-6px';
      arrow.style.transform = 'rotate(225deg)';
    }
  }

  function openPop(btn, entry) {
    ensurePop();
    fillPop(entry);
    pop.style.opacity = '0';
    pop.classList.add('is-open');
    // Measure after content is in, then place.
    positionPop(btn);
    pop.style.opacity = '';
    if (activeBtn && activeBtn !== btn) activeBtn.setAttribute('aria-expanded', 'false');
    activeBtn = btn;
    btn.setAttribute('aria-expanded', 'true');
  }

  function closePop() {
    if (!pop) return;
    pop.classList.remove('is-open');
    if (activeBtn) { activeBtn.setAttribute('aria-expanded', 'false'); activeBtn = null; }
  }

  function isOpenFor(btn) {
    return pop && pop.classList.contains('is-open') && activeBtn === btn;
  }

  /* ----------------------------------------------------------------------
     Scan + render icons.
     ---------------------------------------------------------------------- */
  var hasFinePointer = window.matchMedia
    ? window.matchMedia('(hover:hover) and (pointer:fine)').matches
    : false;

  function makeButton(entry) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bms-explain-btn';
    btn.textContent = 'i';
    btn.setAttribute('aria-label', "What does '" + entry.term + "' mean?");
    btn.setAttribute('aria-expanded', 'false');

    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (isOpenFor(btn)) { closePop(); } else { openPop(btn, entry); }
    });

    if (hasFinePointer) {
      btn.addEventListener('mouseenter', function () { openPop(btn, entry); });
      btn.addEventListener('mouseleave', function () {
        // Don't close if the pointer moved onto the bubble.
        setTimeout(function () {
          if (pop && !pop.matches(':hover') && !btn.matches(':hover')) closePop();
        }, 80);
      });
    }
    return btn;
  }

  function scan(root) {
    injectStyles();
    var scope = root && root.querySelectorAll ? root : document;
    var nodes = scope.querySelectorAll('[data-explain]:not([data-explain-ready])');
    nodes.forEach(function (el) {
      var key = el.getAttribute('data-explain');
      var entry = GLOSSARY[key];
      el.setAttribute('data-explain-ready', '1'); // mark even if unknown, so we don't re-check forever
      if (!entry) {
        if (window.console) console.warn('[explainers] no glossary entry for "' + key + '"');
        return;
      }
      el.appendChild(makeButton(entry));
    });
  }

  /* ----------------------------------------------------------------------
     Global close handlers + keep the bubble glued to its icon on scroll.
     ---------------------------------------------------------------------- */
  document.addEventListener('click', function (e) {
    if (!pop || !pop.classList.contains('is-open')) return;
    if (e.target.closest('.bms-explain-pop') || e.target.closest('.bms-explain-btn')) return;
    closePop();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closePop();
  });
  window.addEventListener('scroll', function () {
    if (pop && pop.classList.contains('is-open') && activeBtn) {
      // If the icon scrolled out of view, close; otherwise reposition.
      var r = activeBtn.getBoundingClientRect();
      if (r.bottom < 0 || r.top > document.documentElement.clientHeight) closePop();
      else positionPop(activeBtn);
    }
  }, true);
  window.addEventListener('resize', function () {
    if (pop && pop.classList.contains('is-open') && activeBtn) positionPop(activeBtn);
  });

  /* ----------------------------------------------------------------------
     Re-scan on dynamic content (workspace partials are injected by
     loadView()). Debounced so a burst of mutations costs one scan.
     ---------------------------------------------------------------------- */
  var scanTimer = null;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(function () { scanTimer = null; scan(document); }, 120);
  }

  function start() {
    scan(document);
    if (window.MutationObserver) {
      var mo = new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          if (muts[i].addedNodes && muts[i].addedNodes.length) { scheduleScan(); break; }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
  }

  window.BMSExplainers = { scan: scan, GLOSSARY: GLOSSARY };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
