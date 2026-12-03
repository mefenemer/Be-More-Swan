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
// Two rules, each printed beside its rename:
//   • title-names-domain — a title segment names the domain (cleanCompanyName confident). No lookup.
//   • a title that still names nothing, and looks like a page title ("A | B", "Welcome to …"), goes
//     through betterLeadName (src/lib/company-name.ts): the domain as initials, then the company's
//     HOME PAGE, read with the same fetchSiteIdentity discovery uses for new leads. Directory and
//     listing domains (locrating.com, yell.com…) are skipped. `--no-fetch` skips the home pages.
//
// What it changes:
//   • discovered_leads.company_name, only while it still equals the old title
//   • the promoted lead's assistant_records.title, and data.leadName — each only while it still
//     equals the old page title, so a name the user typed themselves is never overwritten.
//
// Flags: --apply (write), --no-fetch, --limit=N (title-like rows looked up), --concurrency=N (8),
//        --out=<file> (JSON of every proposal and every skip, for review),
//        --from=<file> (with --apply: write EXACTLY the proposals in a reviewed --out file, no
//        re-reading of home pages — a site can change its title between the dry run and the write).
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
const noFetch = args.includes('--no-fetch');
const limit = Number(flag('limit') ?? '0') || Infinity;
const concurrency = Math.max(1, Number(flag('concurrency') ?? '8') || 8);
const outFile = flag('out');
const fromFile = flag('from');

(async () => {
    const raw = process.env[urlVar];
    if (!raw) { console.error(`${urlVar} is not set.`); process.exit(1); }
    let host = 'unparseable';
    try { host = new URL(raw).host; } catch { /* printed as unparseable */ }
    process.env.NETLIFY_DATABASE_URL = raw;
    console.log(`Target: ${host}  [${urlVar}]  ${apply ? 'APPLY' : 'dry run'}`);
    // Outside staging, write only a list someone reviewed: home pages change between runs.
    if (apply && !fromFile && urlVar !== 'NETLIFY_DATABASE_URL') {
        console.error('Refusing --apply outside staging without --from=<reviewed --out file>.');
        process.exit(1);
    }

    // Imported after the env is set: db/client reads NETLIFY_DATABASE_URL on first use.
    const { getDb } = await import('../db/client');
    const { sql } = await import('drizzle-orm');
    const { cleanCompanyName, betterLeadName, looksLikePageTitle, isDirectoryDomain } = await import('../src/lib/company-name');
    const { fetchSiteIdentity } = await import('../src/lib/discovery-search');
    const db = getDb();

    const res = await db.execute(sql`
        SELECT id, company_name, domain, assistant_record_id, status
        FROM discovered_leads
        WHERE domain IS NOT NULL AND company_name IS NOT NULL
        ORDER BY id`);
    const rows = ((res as unknown as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as Array<{
        id: number; company_name: string; domain: string; assistant_record_id: number | null; status: string;
    }>;

    type Proposal = { id: number; domain: string; status: string; from: string; to: string; reason: string; recordId: number | null };
    const proposals: Proposal[] = [];
    const skipped: Array<{ id: number; domain: string; name: string; why: string }> = [];
    const lookups: typeof rows = [];

    for (const row of rows) {
        const cleaned = cleanCompanyName(row.company_name, row.domain);
        if (cleaned.confident) {
            if (cleaned.name && cleaned.name !== row.company_name) {
                proposals.push({ id: row.id, domain: row.domain, status: row.status, from: row.company_name, to: cleaned.name, reason: 'title-names-domain', recordId: row.assistant_record_id });
            }
            continue;
        }
        if (!looksLikePageTitle(row.company_name)) continue;
        if (isDirectoryDomain(row.domain)) { skipped.push({ id: row.id, domain: row.domain, name: row.company_name, why: 'directory' }); continue; }
        lookups.push(row);
    }

    // One home-page read per domain, however many campaigns found it.
    const toLookUp = fromFile ? [] : lookups.slice(0, limit);
    const domains = [...new Set(toLookUp.map((r) => r.domain))];
    const homes = new Map<string, Awaited<ReturnType<typeof fetchSiteIdentity>>>();
    if (!noFetch && toLookUp.length) {
        console.log(`Reading ${domains.length} home pages for ${toLookUp.length} title-like leads…`);
        let next = 0;
        await Promise.all(Array.from({ length: concurrency }, async () => {
            while (next < domains.length) {
                const d = domains[next++];
                homes.set(d, await fetchSiteIdentity(d, { timeoutMs: 10000 }));
            }
        }));
    }
    for (const row of toLookUp) {
        const home = homes.get(row.domain) ?? null;
        const better = betterLeadName(row.company_name, row.domain, home);
        if (better) {
            proposals.push({ id: row.id, domain: row.domain, status: row.status, from: row.company_name, to: better.name, reason: better.reason, recordId: row.assistant_record_id });
        } else {
            skipped.push({ id: row.id, domain: row.domain, name: row.company_name, why: noFetch ? 'no-fetch' : home ? 'home page names nothing safe' : 'home page unreadable' });
        }
    }

    if (fromFile) {
        const fs = await import('fs');
        const reviewed = JSON.parse(fs.readFileSync(fromFile, 'utf8')) as { target: string; proposals: Proposal[] };
        if (reviewed.target !== host) { console.error(`${fromFile} was made against ${reviewed.target}, not ${host}.`); process.exit(1); }
        proposals.length = 0;
        proposals.push(...reviewed.proposals);
        console.log(`Using ${proposals.length} reviewed proposals from ${fromFile}.`);
    }

    let renamed = 0;
    let records = 0;
    for (const p of proposals) {
        console.log(`  #${p.id} ${p.domain} [${p.reason}${p.status === 'discarded' ? ', discarded' : ''}]: "${p.from}" → "${p.to}"`);
        if (!apply) { renamed++; continue; }
        const u = await db.execute(sql`
            UPDATE discovered_leads SET company_name = ${p.to}, updated_at = NOW()
            WHERE id = ${p.id} AND company_name = ${p.from}
            RETURNING id`);
        if (((u as unknown as { rows?: unknown[] }).rows ?? (u as unknown as unknown[])).length === 0) continue;
        renamed++;
        if (p.recordId) {
            const r = await db.execute(sql`
                UPDATE assistant_records
                SET title = CASE WHEN title = ${p.from} THEN ${p.to} ELSE title END,
                    data = CASE WHEN data->>'leadName' = ${p.from}
                                THEN jsonb_set(data, '{leadName}', to_jsonb(${p.to}::text))
                                ELSE data END,
                    updated_at = NOW()
                WHERE id = ${p.recordId}
                  AND (title = ${p.from} OR data->>'leadName' = ${p.from})
                RETURNING id`);
            records += ((r as unknown as { rows?: unknown[] }).rows ?? (r as unknown as unknown[])).length;
        }
    }

    const byReason = proposals.reduce<Record<string, number>>((acc, p) => { acc[p.reason] = (acc[p.reason] ?? 0) + 1; return acc; }, {});
    const bySkip = skipped.reduce<Record<string, number>>((acc, s) => { acc[s.why] = (acc[s.why] ?? 0) + 1; return acc; }, {});
    console.log(`By rule: ${JSON.stringify(byReason)}`);
    console.log(`Left alone: ${JSON.stringify(bySkip)} (of ${lookups.length} title-like leads${toLookUp.length < lookups.length ? `; ${toLookUp.length} looked up` : ''})`);
    if (outFile) {
        const fs = await import('fs');
        fs.writeFileSync(outFile, JSON.stringify({ target: host, proposals, skipped }, null, 2));
        console.log(`Wrote ${outFile}`);
    }
    console.log(`${apply ? 'Renamed' : 'Would rename'} ${renamed} of ${rows.length} leads${apply ? `; ${records} lead cards updated` : ''}.`);
    if (!apply && renamed) console.log('Re-run with --apply to write.');
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
