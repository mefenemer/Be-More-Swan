-- db/z-lead-phone-website-help-2026-12-02.sql — Help Centre: a lead's Phone and Website, and changing a
-- lead's details from chat (PR #1002 + its follow-up).
--
-- Adds a "## Phone and website" part to the live 'Why Can''t This Lead Be Emailed?' article, under its
-- Contact section (where the two now show), so Ask Your Team — which answers ONLY from published
-- help_articles — can explain them.
--
-- Written from the code:
--   phone read only where the page states it — src/lib/discovery-enrich.ts extractPhones
--   website from the address the search found it on — process-discovery-jobs.ts promoteOne, recordEnrichment
--   never overwrites a typed value, never refills an emptied box — lead-enrichment.ts recordEnrichment
--   Research / Look again read a corrected Website, nothing after it is removed — lead-generation.ts
--   chat card — src/config/lead-detail-edit.ts, chat-lead-action.ts edit_details
--
-- Guarded: changes nothing where the Contact list's last line isn't there, or where this has already
-- been applied. Dollar-quoted body, no semicolons inside it. Apply on each database only once the code
-- is live there (staging after #1002 and its follow-up merge, prod at release):
--   node scripts/db-migrate.mjs apply --only z-lead-phone-website-help-2026-12-02 --execute --yes
--   node scripts/db-migrate.mjs apply --only z-lead-phone-website-help-2026-12-02 --url-var DATABASE_URL_PROD --execute --yes

BEGIN;

UPDATE help_articles
SET content_md = replace(content_md,
$old$- **The general address** the email will go to.
$old$,
$new$- **The general address** the email will go to.
- **Phone** and **Website**, described below.

## Phone and website

Every lead has a **Phone** and a **Website**, shown in its **Contact** section.

- **Website** is filled in when the lead is filed, from the website the search found the company on. Click it to open their site in a new tab. It's the quickest way to find the best person to contact when the search didn't name anyone.
- **Phone** is the main number from their own website. It's only taken where the page clearly gives it as a phone number: a call link, the business details in the page, or text such as "Tel:" or "Call us on". A number on its own is never taken, because order numbers and company numbers look the same. The panel says which page it was found on. On a phone, tap it to call.

A search never overwrites a phone number or website you typed. If you empty either box in **Edit**, a search won't fill it in again, and **Research this lead** won't read that website. If you correct the website, **Research this lead** reads the one you entered.

## Changing a lead's details from chat

You can ask your Lead Generator in chat to change a lead's company name, contact name, email address, phone number, website, notes or rating. For example: "Bloom Florist's number is 01603 123456". It shows a card with each detail's current value beside the new one. Nothing changes until you press **Save changes**, and nothing is sent to anyone. It follows the same rules as **Edit**: a new email address becomes the one a drafted email (not yet sent) goes to.
$new$),
    updated_at = NOW()
WHERE title = 'Why Can''t This Lead Be Emailed?'
  AND position($old$- **The general address** the email will go to.
$old$ in content_md) > 0
  AND position('## Phone and website' in content_md) = 0
RETURNING id, title;

COMMIT;

-- Check (expect 1 row, true):
--   SELECT title, position('## Phone and website' in content_md) > 0 AS added
--     FROM help_articles WHERE title = 'Why Can''t This Lead Be Emailed?';
