// netlify/functions/dispatch-engage-scans.ts
// The Engage tab's daily scan — scheduled on PRODUCTION by netlify.toml ([functions.dispatch-engage-scans]).
// Starts every enabled watch not scanned in the last 18 hours, in workspaces with the `engage_tab` flag
// on (src/utils/engage.ts dispatchDueScans), and takes each one's daily follower snapshot; each scan
// runs in run-engage-scan-background.ts.
//
// Staging never fires Netlify schedules, so run-engage-scan-dispatch.ts wraps the same function for
// .github/workflows/staging-crons.yml.

import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import { dispatchDueScans } from '../../src/utils/engage';

export default withLambda(async () => {
    try {
        const result = await dispatchDueScans(getDb());
        // One line per tick, so a schedule that has silently stopped firing is visible in the log.
        console.log('[dispatch-engage-scans]', JSON.stringify(result));
        return { statusCode: 200, body: JSON.stringify({ ok: true, ...result }) };
    } catch (err) {
        console.error('[dispatch-engage-scans] failed', err);
        return { statusCode: 500, body: JSON.stringify({ ok: false }) };
    }
});
