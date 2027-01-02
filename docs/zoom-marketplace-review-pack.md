# Zoom Marketplace review pack: the Note Taker's bot on Zoom (DRAFT, 2026-11-27)

**What this is:** everything needed to get Be More Swan's own Zoom app approved, so the Note Taker's bot can join
Zoom calls hosted on our customers' accounts. Owner decision, 27 Nov 2026: **bot only, no Zoom transcript pick-up**.
Pick-up can be added to the same app in a later version if paid Zoom customers ask for "no bot".

**Why we need it:** since March 2026, Zoom only lets a bot into a meeting on someone else's account "on behalf of"
(OBF) a Zoom user who:
- has authorised **our** Zoom app;
- **is in that meeting**.

Recall can't do this for us. Every bot vendor needs the customer's own app approval (`docs/note-taker-bot-plan.md` §10).
Our development credentials only reach meetings on Be More Swan's own Zoom account, which is enough for testing and
the demo video, but not for customers.

**✅ Phase 0 passed on staging, 27 Nov 2026:** the bot joined a Zoom meeting hosted by hello@bemoreswan.com through
our token URL, the minutes were written (record 931) and Recall's media was deleted. The app is created (§1, done).

**What's built (#935, merged to staging; flag `meeting_bot_zoom` OFF on prod):**
- **Connect Zoom** in the "Send to a call" dialog: `oauth-integrations.ts`, provider `zoom`.
- **The signed OBF token URL** Recall calls as the bot joins: `zoom-obf-token.ts`. Each bot's Recall request carries
  `zoom.obf_token_url`.
- **The deauthorization endpoint Zoom requires:** `zoom-deauthorize.ts`.
- **A clear reason when it fails:** the strip says "The person who connected Zoom wasn't in the call" when Zoom
  refuses the bot for that reason.

**Submitted 29 Nov 2026; sent back 30 Nov with three notes** (app page → speech-bubble icon):
1. **Free account:** add a card to the Zoom account, or fill in Zoom's compliance form (linked in the note). The owner does this.
2. **Landing page:** "From your site" needs a page where signed-in people connect Zoom and signed-out people log in first.
   The help article doesn't count. Use `https://bemoreswan.com/connect-zoom.html` (live before resubmitting).
3. **Test credentials:** the reviewer login for workspace 46 (§7). Send the reviewer to
   `https://bemoreswan.com/review-login.html?next=connect-zoom`. The owner types the password.

**Before resubmitting:** the Development and Production tabs share scopes, so `meeting:write:meeting` shows on the
version under review. Take it off unless the menu Calendar's meeting form is live: a reviewer can't test it otherwise, and
the release notes and demo video don't cover it.

## 1. App set-up (the owner, in marketplace.zoom.us, signed in to Be More Swan's Zoom account)

1. Develop → Build App → **General App** → **User-managed**.
2. Name: **Be More Swan Note Taker**. Company: Be More Swan Ltd.
3. **OAuth redirect URLs**, also on the allow list:
   - `https://staging--bemoreswan.netlify.app/api/oauth/zoom/callback`
   - `https://bemoreswan.com/api/oauth/zoom/callback` (set on the Production tab, strict mode)
4. **Scopes:** `user:read:token` (mint the OBF token) and `user:read:user` (show which account is connected, and match
   a deauthorization to the right connection). `meeting:write:meeting` (added 2 Jan 2027: make a Zoom link from the menu
   Calendar's meeting form, `src/utils/client-meeting.ts`). Optional in the code: without it the bot still joins, and the
   form asks them to connect Zoom again. Someone connected before it was added has to reconnect once.
5. **Features → Embed → Meeting SDK: on**, with "Are you developing a meeting bot or AI notetaker use case?" ON (OBF
   only, no ZAK) and "Request anonymous join exception" OFF. Recall needed nothing uploaded (Phase 0).
6. **Uninstall notice:** Zoom's event list has NO "app deauthorized" event for General apps. It is the **Production tab →
   Basic information → Deauthorization URL** box (the Development tab has none, so it can't be tested on staging):
   `https://bemoreswan.com/.netlify/functions/zoom-deauthorize` (✅ filled in 28 Nov 2026; #935 is on prod). The **Secret
   Token** is on Features → Access.
7. **Netlify (the owner pastes these; Claude never types them):**
   - `ZOOM_CLIENT_ID` and `ZOOM_CLIENT_SECRET`: the Development keys on branch:staging, the Production-tab keys on
     production (both set 27 Nov 2026).
   - `ZOOM_WEBHOOK_SECRET_TOKEN`: the secret token from step 6.

   The OBF token URL is signed with the client secret under its own label, so no extra secret is needed.
8. **SQL:** run `db/z-meeting-bot-zoom-flag.sql` on both databases (it seeds the flag OFF). For the staging test, turn
   it on for org 58 only (`allowed_workspace_ids = {58}`).

## 2. Phase 0: prove it on our own account (before submitting)

Development credentials reach only meetings on Be More Swan's own Zoom account, so the test is:

1. Set up the app (§1) and turn the flag on for org 58 on staging.
2. Note Taker → Inbox → **Send to a call** → **Connect Zoom** → sign in to Be More Swan's Zoom → Allow.
3. Start a Zoom meeting from that same account, and stay in it.
4. Paste its `zoom.us/j/…` link → **Send the Note Taker**.
5. Expect the following:
   - Recall calls the token URL. The function log shows `[zoom-obf-token] issued`.
   - The bot joins and its tile shows.
   - When the call ends, the minutes land in the Inbox.
6. Check the failure case: send a bot to a meeting, then leave before it joins. The strip should say the connected
   person wasn't in the call.

## 3. Listing text

- **Short description (≤ 100 characters):** Your Note Taker joins your Zoom call, then writes the minutes for you to approve.
- **Long description:**
  > Be More Swan's Note Taker writes up your meetings for you. Paste your Zoom meeting link into Be More Swan and the
  > Note Taker joins the call as a participant called "Note Taker for <your business>". It shows a tile saying it is taking
  > notes and posts a message in the chat so everyone knows it is there. After the call it writes the minutes: a
  > summary, the decisions, and each action item with its owner. The minutes wait in your Be More Swan Inbox until you
  > approve them. Nothing is posted, emailed or shared before you approve it.
  >
  > Zoom lets the Note Taker in on behalf of the Zoom account you connect, so that person must be in the call.
  > Everyone in the meeting can see it, and the host can remove it at any time.
- **Category:** Productivity (or Note-taking / Meeting tools if offered).
- **Links:**
  - Privacy Policy: `https://bemoreswan.com/privacy.html` (its "Meetings the Note Taker joins" section already covers
    the bot).
  - Terms: `https://bemoreswan.com/terms_of_service.html` (clause 9.3 covers meetings).
  - Support: `https://bemoreswan.com/contact.html` (form plus hello@bemoreswan.com; the Help Centre links to it).
  - Documentation: `https://bemoreswan.com/help#the-note-taker-on-zoom` (§6; `db/help-articles-note-taker-zoom-2026-11-28.sql`,
    inserted unpublished: publish it on submission day so the link works for the reviewer).
- **Screenshots (1280×720), from staging:**
  1. "Send to a call" with the Zoom line;
  2. Zoom's consent screen;
  3. the bot in a Zoom call with its tile and chat message;
  4. "Live & upcoming" with the bot in the call;
  5. the minutes in the Inbox.

## 4. Scope justifications

| Scope | Why |
|---|---|
| `user:read:token` | When the user sends the Note Taker to a Zoom meeting they are in, we fetch a one-time on-behalf-of token for that one meeting, as Zoom's Meeting SDK rule requires. It is only requested when the bot joins, only for meetings the user sent it to, and never stored. |
| `user:read:user` | Show which Zoom account is connected ("connected as …"), and remove that connection when Zoom tells us the app was uninstalled. |

| `meeting:write:meeting` | When the user adds a meeting on their Be More Swan calendar and chooses Zoom, we create that one meeting on their own Zoom account so the invitation carries its link. We send only its name, time and length. We never read, change or delete their other meetings. |

We don't read recordings, chat history, contacts, calendars or meetings the user didn't send the Note Taker to.

## 5. Privacy and security answers (Zoom's security questionnaire)

- **What we receive from Zoom's API:**
  - the connected user's id and email;
  - a short-lived OBF token per meeting, used immediately and never stored;
  - OAuth tokens.
- **In the meeting:**
  - Our meeting-bot provider, **Recall.ai** (with AssemblyAI for transcription), joins as a visible participant.
  - It makes a transcript with speaker names.
  - Recall's copy of the media is kept at most 48 hours; we ask Recall to delete it once the call is over.
  - UK and EU workspaces are processed in the EU (Frankfurt); US workspaces in the US. This matches the Trust page.
- **Minutes:** written by our AI provider (Anthropic) and stored in the customer's workspace until they delete them.
- **Tokens:** OAuth tokens are encrypted with AES-256-GCM in a secrets vault, never in table columns or logs. Zoom's
  rotating refresh token is saved on every refresh.
- **OBF token URL:** signed per bot (HMAC-SHA256). It works only for that bot, only while the bot is on its way in or
  in the call, and only within 12 hours of its join time. The token is never logged.
- **Deauthorization:**
  - The endpoint checks Zoom's signature (`x-zm-signature`, with a five-minute window).
  - It deletes that Zoom user's connection in every workspace, and no further Zoom bots can be sent.
  - Minutes already written stay the customer's.
- **Consent:**
  - The bot is a named, visible participant with a "Taking notes" tile, and it posts a pinned chat message on joining.
  - Our Terms (clause 9.3) require the customer to tell attendees and get any consent the law requires.
  - The host can remove the bot at any time.
- **Transport and access:** HTTPS only (TLS 1.2+); least-privilege production access with MFA.
- **Sub-processors:** Netlify, Neon, Anthropic, Recall.ai, AssemblyAI (all listed on the Trust page).
- **Certifications:** none (no SOC 2). Answer honestly. Recall.ai holds SOC 2 Type II.
- **Pen test:** none done. ⚠️ Answer honestly, or run a basic scan of the connect, token and deauthorize endpoints first.

## 6. Help article (also the "Documentation" link)

1. **Connect Zoom:** Note Taker → Inbox → **Send to a call** → **Connect Zoom** → sign in → Allow. Any Zoom plan works.
2. **Use:**
   - Paste a Zoom meeting link with the meeting number in it (`zoom.us/j/…`). Personal links (`zoom.us/my/…`) can't be
     used.
   - Press **Send the Note Taker**.
   - **The person who connected Zoom must be in the call**, or Zoom won't let the Note Taker in.
3. **In the call:** the Note Taker shows up as "Note Taker for <business>" with a tile, and posts a message in the chat.
   Tell everyone it is recording.
4. **After the call:** the minutes appear in your Inbox for you to approve.
5. **Remove:** Send to a call → **Disconnect Zoom**, or in Zoom: App Marketplace → Manage → Added apps → Remove.
6. **Cost:** as for Meet and Teams, 1 task for each started 5 minutes in the call (free until 1 January 2027).

## 7. Test plan for the reviewer

- **Test account: on PROD, not staging.** Zoom's reviewers install the app with its **Production** credentials, whose
  redirect URL is bemoreswan.com. Staging runs the Development credentials, which only work for meetings on our own
  Zoom account, so a reviewer can't use it.
  - The existing reviewer slot `meta-review@bemoreswan.com` (prod user 47, workspace 46, `/review-login.html`,
    `META_REVIEW_LOGIN_EXPIRES` 2027-11-30), already shared with LinkedIn's review.
  - Workspace 46 needs: a Note Taker, DPA 1.2 accepted, Terms 2.5 accepted by user 47, and `meeting_bot_zoom` on for
    it only (`allowed_workspace_ids = {46}` on prod). The other workspaces stay off.
- **Steps:**
  1. Sign in.
  2. Open the Note Taker → Inbox → Send to a call → Connect Zoom → authorise with the reviewer's Zoom account.
  3. Start a Zoom meeting from that account and stay in it.
  4. Paste its link → Send the Note Taker. Admit it if the waiting room is on.
  5. Talk for 2–3 minutes about a short agenda with one task, then end the meeting.
  6. Within a few minutes the minutes appear in the Inbox. Approve them.
  7. Remove the app in the Zoom Marketplace. Reopen Send to a call: it says Connect Zoom again.
- **Demo video (≤ 5 min):** the shot list below.

### 7b. Demo video shot list (about 4 minutes, record on PROD)

Record on **bemoreswan.com** signed in to reviewer workspace 46 (the only prod workspace with Zoom on), so the video
uses the **Production** Zoom app, the one being reviewed. Use hello@bemoreswan.com's Zoom; remove the app first
(marketplace.zoom.us/user/installed) so Zoom shows its consent page. Screen at 1280×720 or larger, browser address bar
visible, no other tabs or notifications. Record with QuickTime (File → New Screen Recording) and narrate, or add captions.
Upload unlisted to YouTube (or attach the .mp4, < 40 MB, as the 6th gallery item).

| # | Time | Show | Say / caption |
|---|---|---|---|
| 1 | 0:00–0:15 | bemoreswan.com home page, then the Note Taker's page | "Be More Swan's Note Taker joins your Zoom call and writes the minutes for you to approve." |
| 2 | 0:15–0:45 | Sign in → My Assistants → Note Taker → Inbox → **Send to a call**. The dialog shows **Connect Zoom** | "To use Zoom, you connect your Zoom account once." |
| 3 | 0:45–1:15 | Click **Connect Zoom** → Zoom's **consent page**. Hold on it: app name, "View a user", "View a user's token". Address bar visible (marketplace.zoom.us/v2/authorize). Click **Allow** | "We ask for two scopes: user:read:user, to show which account is connected, and user:read:token, to get a one-time pass for each meeting you send the Note Taker to." |
| 4 | 1:15–1:30 | Back in Be More Swan: "Zoom connected", and Send to a call says "connected as hello@bemoreswan.com" | "user:read:user in use: we show which Zoom account is connected." |
| 5 | 1:30–1:50 | In another tab, start a Zoom meeting **from the same Zoom account** (Join audio, unmute). Copy its zoom.us/j/… link | "Zoom lets the Note Taker in on behalf of the connected user, so that person must be in the call." |
| 6 | 1:50–2:10 | Paste the link into Send to a call → **Send the Note Taker**. Live & upcoming shows "Joining the call" | "user:read:token in use: as the bot joins, we fetch a one-time token for this one meeting. It is never stored." |
| 7 | 2:10–2:40 | Zoom tab: admit "Note Taker for Meta App Review Test" from the waiting room if asked. Show its "Taking notes" tile and its chat message | "It's a visible participant with a notice tile and a chat message. The host can remove it at any time." |
| 8 | 2:40–3:20 | Hold a short meeting **after the bot is in**, slowly: agenda, one decision ("the open day is Saturday 14 March"), two tasks with owners. End the meeting for all | (no narration; let the call speak) |
| 9 | 3:20–3:50 | Back in Be More Swan: Live & upcoming says "Done · Minutes in your Inbox". Open the minutes: summary, decision, action items, drafted follow-up. Click **Approve** | "Nothing is shared until a person approves it." |
| 10 | 3:50–4:15 | Zoom Marketplace → Manage → Added Apps → **Remove** Be More Swan Note Taker. Back in Be More Swan, reopen Send to a call: it says **Connect Zoom** again | "Removing the app in Zoom disconnects it in Be More Swan straight away (deauthorization event)." |

**Before recording:** the prod deauthorization URL must be set (✅ 28 Nov). After recording, reconnect if the
reviewer slot should keep a connection (it shouldn't: the reviewer connects their own Zoom).
**Don't show:** client secrets, the Netlify dashboard, other workspaces, or any real customer's data.


## 8. Questions for Recall (sent 27 Nov 2026)

Phase 0 answered 1 and 2 in practice: nothing was uploaded and no flag was needed; the bot joined with our token. 3 is
still open (it only affects how we answer a failed request).

1. For OBF, does Recall need **our** Zoom app's Meeting SDK client id and secret uploaded (dashboard or the Zoom
   OAuth app API), or does Recall's own SDK app accept OBF tokens minted by our app?
2. Is `zoom.obf_token_url` on by default for pay-as-you-go accounts, both EU and US, or does it need a feature flag?
3. How do you call the URL: which headers, how often, the timeout, and how do you treat a non-200 answer?

## 8b. The Production listing form (filled 29 Nov 2026)

Zoom wants gallery images at **1200×780** (not 1280×720), an icon of at least 160×160 and a cover of 1824×176. They are
in `docs/zoom-marketplace-assets/` (the gallery is the five review shots padded to 1200×780; `architecture.png` is the
Technical Design diagram).

**Filled in by Claude:** company name, short and long description (§3), icon (light and dark), cover, the 5 gallery
images, "From your site" with the help article as the direct landing URL (refused; now `connect-zoom.html`), not listed elsewhere, categories (Note Taking,
Productivity, Transcription & Translation), industry Other; all four links (§3) with the data-subject-rights box ticked;
technology stack and architecture diagram; the 3 Security answers (TLS 1.2+ yes, x-zm-signature yes, stores tokens yes,
with how they are protected at rest).

**Also filled in by Claude (29 Nov, later):** developer contact name (the owner typed the email, which the form
wouldn't take from automation); the 3 Application development answers, all **No** (no written SSDLC policy, no SAST/DAST
tool in CI, no pen test); EU business name, registered office, hello@ email and company number 17378263; the union-law
declaration ticked; discoverability **Unlisted**.

**Still required by Zoom (29 Nov):** business telephone number, last 4 digits of the bank account, bank name, the
identification document (certificate of incorporation), and "Compliance declaration of the trader" (the box shows ticked
and saved, but the Publish page still lists it; check again after the document is uploaded).

**Original list, for reference (Zoom showed these as required):**
- Basic information → **Developer contact** (name and email).
- Technical Design → the 3 **Application development** questions: SSDLC, SAST/DAST, 3rd-party pen test. A "Yes" needs
  evidence documents; answer honestly (there is no pen test).
- EU & discoverability → **trader details** (business name, address, email, phone; last 4 digits of the bank account,
  bank name, company number, an incorporation document) and the union-law declaration. Claude never types bank details.
- EU & discoverability → **Publish publicly or Unlisted**.
- Then **Submit** on the Publish page.

## 8c. Submit page (29 Nov 2026)

- Domain bemoreswan.com **verified** (TXT `zoom-domain-verification=…` added in Netlify DNS; keep it).
- Release notes for the reviewer, as filled in (1,754 of 2,000 characters):

```text
Be More Swan Note Taker sends a visible meeting bot (via Recall.ai, Zoom Meeting SDK) into a Zoom meeting the user chooses, then writes minutes that wait in the user's Be More Swan Inbox for approval. It joins on behalf of the connected user (OBF), so that user must be in the meeting.

Scopes: user:read:user (show the connected account; match deauthorization) and user:read:token (one-time OBF token for the one meeting the user sent the Note Taker to; never stored).

How to test (about 10 minutes):
1. Open https://bemoreswan.com/review-login.html and sign in with the test credentials provided. This workspace has Zoom switched on for review.
2. My Assistants > Note Taker > Inbox tab > Send to a call > Connect Zoom. Sign in with your Zoom account and press Allow. The dialog then shows "connected as <your email>".
3. Start a Zoom meeting from that same Zoom account and stay in it with audio joined. Copy its zoom.us/j/... link (personal zoom.us/my/... links are not supported).
4. Paste the link into Send to a call and press Send the Note Taker. Admit "Note Taker for Meta App Review Test" from the waiting room if asked. It shows a "Taking notes" tile and posts a chat message.
5. Talk for 2-3 minutes after it joins (an agenda, one decision, one task with an owner), then end the meeting for all.
6. Within a few minutes the minutes appear in the Inbox (Live & upcoming shows "Minutes in your Inbox"). Open them and Approve.
7. Remove the app in Zoom (App Marketplace > Manage > Added Apps > Remove). Reopen Send to a call: it asks to Connect Zoom again.

If the bot is refused, the strip says why (for example, the connected person was not in the call). Recall's copy of the recording is deleted after the call. Support: hello@bemoreswan.com
```

## 9. Before submitting (checklist)

- [x] Recall's §8 questions sent; 1 and 2 answered by Phase 0 (nothing to upload)
- [x] App created (§1); env vars in Netlify (staging + prod); flag SQL on both databases; flag on for org 58 (staging)
- [x] Phase 0 (§2) passed: bot joined a call on our own account through the token URL; minutes written (record 931)
- [ ] The "not in the call" failure shows its reason in the strip
- [x] Prod redirect URL and deauthorization endpoint set; Production credentials in Netlify (28 Nov 2026)
- [x] Reviewer workspace 46 on prod ready (read 29 Nov 2026: Note Taker 43 working, DPA 1.2, user 47 Terms 2.5, `meeting_bot` on, `meeting_bot_zoom` allowed {46} only, not blocked; no Zoom connection yet)
- [x] Help article published on prod (29 Nov 2026; the listing link opens it); screenshots ✅; demo video not recorded
- [ ] After approval: turn `meeting_bot_zoom` on for everyone; update /connections, the help article, the chat's
      capability wording ("Meet or Teams" → "Meet, Teams or Zoom") and What's New
