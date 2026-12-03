// scripts/backfill-lead-company-names.ts
// Rename leads that were saved under a page title instead of the company's name.
//
// Discovery used to file a lead under the title of the page that found it, e.g. smythson.com as
// "All Stationery | Smythson United Kingdom". New leads are cleaned at discovery
// (src/lib/company-name.ts); this fixes the ones already saved.
//
//   npx tsx scripts/backfill-lead-company-names.ts                                   (staging, dry run)
//   npx tsx scripts/backfill-lead-company-names.ts --apply                           (staging, writes)
//   npx tsx scripts/backfill-lead-company-names.ts --url-var=DATABASE_URL_PROD       (prod, dry run)
//   npx tsx scripts/backfill-lead-company-names.ts --url-var=DATABASE_URL_PROD --apply
//
// What it changes, and only when the cleaned name is CONFIDENT (a title segment names the domain):
//   • discovered_leads.company_name
//   • the promoted lead's assistant_records.title, and data.leadName — each only while it still
//     equals the old page title, so a name the user typed themselves is never overwritten.
// No web lookups: a title that names nothing is left as it is.
//
// ⚠️ --url-var takes a VARIABLE NAME, never a connection string. No flag = NETLIFY_DATABASE_URL
// (staging); there is no fallback to any other variable, and the target host is printed first.

import { config } from 'dotenv';
import * as path from 'path';

config({ path: path.resolve(process.cwd(), '.env') });

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const urlVar = flag('url-var') ?? 'NETLIFY_DATABASE_URL';
const apply = args.includes('--apply');

(async () => {
    const raw = process.env[urlVar];
    if (!raw) { console.error(`${urlVar} is not set.`); process.exit(1); }
    let host = 'unparseable';
    try { host = new URL(raw).host; } catch { /* printed as unparseable */ }
    process.env.NETLIFY_DATABASE_URL = raw;
    console.log(`Target: ${host}  [${urlVar}]  ${apply ? 'APPLY' : 'dry run'}`);

    // Imported after the env is set: db/client reads NETLIFY_DATABASE_URL on first use.
    const { getDb } = await import('../db/client');
    const { sql } = await import('drizzle-orm');
    const { cleanCompanyName } = await import('../src/lib/company-name');
    const db = getDb();

    const res = await db.execute(sql`
        SELECT id, company_name, domain, assistant_record_id
        FROM discovered_leads
        WHERE domain IS NOT NULL AND company_name IS NOT NULL`);
    const rows = ((res as unknown as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as Array<{
        id: number; company_name: string; domain: string; assistant_record_id: number | null;
    }>;

    let renamed = 0;
    let records = 0;
    for (const row of rows) {
        const cleaned = cleanCompanyName(row.company_name, row.domain);
        if (!cleaned.confident || !cleaned.name || cleaned.name === row.company_name) continue;
        renamed++;
        console.log(`  #${row.id} ${row.domain}: "${row.company_name}" → "${cleaned.name}"`);
        if (!apply) continue;

        await db.execute(sql`
            UPDATE discovered_leads SET company_name = ${cleaned.name}, updated_at = NOW()
            WHERE id = ${row.id} AND company_name = ${row.company_name}`);
        if (row.assistant_record_id) {
            const r = await db.execute(sql`
                UPDATE assistant_records
                SET title = CASE WHEN title = ${row.company_name} THEN ${cleaned.name} ELSE title END,
                    data = CASE WHEN data->>'leadName' = ${row.company_name}
                                THEN jsonb_set(data, '{leadName}', to_jsonb(${cleaned.name}::text))
                                ELSE data END,
                    updated_at = NOW()
                WHERE id = ${row.assistant_record_id}
                  AND (title = ${row.company_name} OR data->>'leadName' = ${row.company_name})
                RETURNING id`);
            const n = ((r as unknown as { rows?: unknown[] }).rows ?? (r as unknown as unknown[])).length;
            records += n;
        }
    }

    console.log(`${apply ? 'Renamed' : 'Would rename'} ${renamed} of ${rows.length} leads${apply ? `; ${records} lead cards updated` : ''}.`);
    if (!apply && renamed) console.log('Re-run with --apply to write.');
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
