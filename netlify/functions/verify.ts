// verify.ts
import { Handler, HandlerResponse } from '@netlify/functions';
import { eq, and, gt, inArray, isNull, desc, sql } from 'drizzle-orm';
import * as crypto from 'crypto';
import { getDb } from '../../db/client';
import { createNotification } from '../../src/utils/notify';
import { users, plans, aiAssistants, onboardingDrafts, notifications, userProfiles } from '../../db/schema';
import { sendEmail } from '../../src/utils/email';
import { getEmailStrings } from '../../src/utils/email-i18n';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { resolveActiveOrg } from '../../src/utils/tenant';
import { findReferralOffer } from '../../src/utils/referral-offer';
import { startTrialIfEligible } from '../../src/utils/trial';
import { sendNewTrialAlert } from '../../src/utils/founder-alerts';
import { BETA_PLAN_TYPE } from '../../src/utils/beta-testers';
import { findOpenFreeInvite, findUnfinishedFreeInvite, freeCheckoutPath } from '../../src/utils/free-workspace-invites';
import { recordLogin } from '../../src/utils/login-events';
import { isSameLoginBrowser, maskEmail, readLoginRef, sessionUserId } from '../../src/utils/login-link';
import jwt from 'jsonwebtoken';
import Stripe from 'stripe';
import { withLambda } from '@netlify/aws-lambda-compat';

// Define a helper to ensure type safety for headers
const getHeaders = (cookie?: string): Record<string, string> => {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json'
    };
    if (cookie) {
        headers['Set-Cookie'] = cookie;
    }
    return headers;
};

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') {
        return {
            statusCode: 405,
            headers: getHeaders(),
            body: JSON.stringify({ error: 'Method Not Allowed' })
        };
    }

    try {
        const jwtSecret = process.env.JWT_SECRET;
        const stripeSecret = process.env.STRIPE_SECRET_KEY;

        if (!jwtSecret || !stripeSecret) {
            console.error('CRITICAL: JWT_SECRET or STRIPE_SECRET_KEY env var is missing.');
            return {
                statusCode: 500,
                headers: getHeaders(),
                body: JSON.stringify({ error: 'Server configuration error. Please contact support.' })
            };
        }

        const stripe = new Stripe(stripeSecret, { apiVersion: '2026-05-27.dahlia' });
        const body = JSON.parse(event.body || '{}');
        const { token: plainToken, tier: pendingTier } = body;
        // US-ONB-2.1.2 AC9: safe relative post-login redirect (must start with / to prevent open redirect)
        const postLoginRedirect: string | undefined = typeof body.redirect === 'string' && body.redirect.startsWith('/') && !body.redirect.startsWith('//') ? body.redirect : undefined;

        if (!plainToken) {
            return {
                statusCode: 400,
                headers: getHeaders(),
                body: JSON.stringify({ error: 'Verification token is required.' })
            };
        }

        const hashedToken = crypto.createHash('sha256').update(plainToken).digest('hex');
        const db = getDb();

        const [user] = await db.select()
            .from(users)
            .where(and(eq(users.verificationToken, hashedToken), gt(users.tokenExpiresAt, new Date())))
            .limit(1);

        if (!user) {
            // A used or expired link. `r` still says whose it was (src/utils/login-link.ts).
            const linkUserId = readLoginRef(body.r);
            if (linkUserId !== null && linkUserId === sessionUserId(event.headers.cookie)) {
                // Already logged in as this person: the second click on a link, say. No new session.
                const here = resolveBaseUrl(event.headers);
                if (!here) return { statusCode: 500, headers: getHeaders(), body: JSON.stringify({ error: 'Server misconfigured.' }) };
                return {
                    statusCode: 200,
                    headers: getHeaders(),
                    body: JSON.stringify({ success: true, alreadyLoggedIn: true, redirect: `${here}${postLoginRedirect || '/workspace.html'}` })
                };
            }
            return {
                statusCode: 400,
                headers: getHeaders(),
                body: JSON.stringify({ error: 'Invalid or expired verification link.', spent: true, canRequestNew: linkUserId !== null })
            };
        }

        // US-ADM-1.1.1: Block locked accounts from logging in
        if (user.status === 'locked') {
            return {
                statusCode: 403,
                headers: getHeaders(),
                body: JSON.stringify({ error: 'Your account has been locked. Please contact support@bemoreswan.com for assistance.' })
            };
        }

        // The page asks on load, and email scanners run that script too. Nothing below this may run
        // for them: it spends the token, starts the trial and logs in. So on load, only the browser
        // that asked for this link, or one already logged in as this person, goes on. Anyone else
        // must click, which scanners don't do.
        const provenOnLoad = isSameLoginBrowser(event.headers.cookie, String(plainToken), body.b)
            || sessionUserId(event.headers.cookie) === user.id;
        if (body.auto === true && !provenOnLoad) {
            return {
                statusCode: 200,
                headers: getHeaders(),
                body: JSON.stringify({ confirm: true, email: maskEmail(user.email) })
            };
        }

        // Detect first-ever login (was 'pending_verification' → now 'active')
        const isFirstLogin = user.status === 'pending_verification';

        await db.update(users)
            .set({ status: 'active', verificationToken: null, tokenExpiresAt: null, updatedAt: new Date() })
            .where(eq(users.id, user.id));

        // ── Free 14-day trial (src/utils/trial.ts): starts the moment a NEW workspace's owner verifies.
        // No card. Ineligible (a workspace that has ever had a plan — beta, paid, anything — or a
        // person who has had a trial) gets nothing and lands on the plan picker as before. Never
        // blocks the login: a failure here just means no trial.
        let trialEndsAt: Date | null = null;
        if (isFirstLogin && user.organisationId) {
            try {
                const t = await startTrialIfEligible(db, { userId: user.id, organisationId: user.organisationId });
                if (t.started && t.endsAt) trialEndsAt = t.endsAt;
                // #91: a trial never reaches Stripe, so tell the founder here (never throws).
                if (t.started) await sendNewTrialAlert({ db, userId: user.id, organisationId: user.organisationId, endsAt: t.endsAt ?? null });
                // Beta sign-up: register.ts already gave THIS person's new workspace the free beta plan, so no
                // trial and no Stripe either. Their own plan row is the test: a person joining an existing
                // workspace has none, so they are not announced as a new beta tester.
                // Any reason (has_plan, or no_trial_plan if the trial tier were missing): the row decides.
                else {
                    const [beta] = await db.select({ planName: plans.planName }).from(plans).where(and(
                        eq(plans.organisationId, user.organisationId),
                        eq(plans.userId, user.id),
                        eq(plans.planType, BETA_PLAN_TYPE),
                    )).limit(1);
                    if (beta) await sendNewTrialAlert({ db, userId: user.id, organisationId: user.organisationId, endsAt: null, planName: beta.planName, kind: 'beta' });
                }
            } catch (err) {
                console.error('[verify] could not start the free trial (non-blocking)', { userId: user.id, err });
            }
        }

        // ── US3 Sc3 + US2 Sc1: Welcome + onboard prompt on first login ───────
        if (isFirstLogin) {
            await createNotification(db, 'welcome_verified', { userId: user.id });
            await createNotification(db, 'onboarding_prompt', {
                userId: user.id,
                metadata: { action: 'open_wizard', ctaLabel: 'Open Setup Wizard' },
            });

            // US-GAP-6.1.1 SC1/SC2: Welcome email — sent exactly once (SC3: gated by isFirstLogin)
            // SC4: arrives before the 24h onboarding reminder (onboarding-reminder.ts fires at 24h)
            const emailBaseUrl  = resolveBaseUrl(event.headers) || 'https://bemoreswan.com';
            // Choosing an assistant happens in the workspace catalogue (onboarding.html was a blank page).
            const onboardingUrl = `${emailBaseUrl}/workspace.html?view=catalog`;
            const helpUrl       = `${emailBaseUrl}/help.html`;
            const [verifyProfile] = await getDb().select({ language: userProfiles.language })
                .from(userProfiles).where(eq(userProfiles.userId, user.id)).limit(1);
            const emailStr = getEmailStrings(verifyProfile?.language);
            sendEmail({
                to: user.email,
                subject: emailStr.welcome_subject(user.firstName || 'there'),
                html: `<p>Hi ${user.firstName || 'there'},</p>
                       <p>Your email is verified — welcome to Be More Swan! You're moments away from having your own AI team member handling the work you don't have time for.</p>
                       ${trialEndsAt ? `<p><strong>Your 14-day free trial has started.</strong> Every assistant is yours to try until ${trialEndsAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Europe/London' })} — no card needed, and nothing is charged when it ends.</p>` : ''}
                       <h3 style="margin-top:24px;">Here's how to get started in 3 steps:</h3>
                       <ol style="padding-left:1.2rem;line-height:2">
                         <li><strong>Complete your business profile</strong> — tell us about your business so your assistant understands your brand</li>
                         <li><strong>Choose your assistant</strong> — pick the role that matches the work you want automated</li>
                         <li><strong>Connect your tools</strong> — link your social accounts, calendar, or CRM to let your assistant get to work</li>
                       </ol>
                       <p style="margin-top:24px;">
                         <a href="${onboardingUrl}" style="background:#2563eb;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold;">
                           Set Up My First Assistant →
                         </a>
                       </p>
                       <p style="margin-top:16px;font-size:0.875rem;color:#6b7280;">
                         Need help? Visit our <a href="${helpUrl}">Help Centre</a> or reply to this email.
                       </p>
                       <p>The Be More Swan Team</p>`,
            }).catch(err => console.warn('[verify] Welcome email failed (non-blocking):', err));
        }

        // US-ADM-5.2.2: embed adminRole in JWT so the workspace sidebar can show the Admin Portal launcher
        const ADMIN_ROLES = ['admin', 'super_admin', 'platform_admin', 'billing_admin', 'support_agent'];
        const tokenPayload: Record<string, unknown> = { userId: user.id, email: user.email };
        if (user.role && ADMIN_ROLES.includes(user.role)) tokenPayload.adminRole = user.role;
        // Select the active tenant for the session (sole / most-recently-joined membership).
        const activeOrg = await resolveActiveOrg(db, user.id);
        if (activeOrg) tokenPayload.activeOrganisationId = activeOrg.organisationId;
        const signedToken = jwt.sign(tokenPayload, jwtSecret, { expiresIn: '7d' });
        const sessionCookie = `aura_session=${signedToken}; Path=/; Secure; SameSite=Lax; Max-Age=${7 * 24 * 60 * 60}`;
        await recordLogin(db, { userId: user.id, organisationId: activeOrg?.organisationId, method: 'magic_link', headers: event.headers });

        const baseUrl = resolveBaseUrl(event.headers);
        if (!baseUrl) return { statusCode: 500, body: 'Server misconfigured.' };

        // Valid subscription tier keys (master_plans.tier_key). A new registration carries the
        // chosen tier straight through the magic link (?tier=…); a returning-user login carries none.
        // ('employee' — The Digital Employee — stopped being sold on 17 Oct 2026.)
        const VALID_TIERS = ['saver', 'buster'];

        // Onboarding path → HTML page map (mirrors onboarding-reminder.ts)
        // custom / inventory / performance deliberately fall through (|| 'workspace.html' below)
        // rather than resolving to their own wizards: those three end at a placeholder alert and
        // persist nothing, so resuming a draft into one cannot complete it. Reaching this needs an
        // onboarding_drafts row with one of those paths, which nothing currently creates — this is
        // defensive, not a live leak. Restore the direct routes when the wizards POST to onboarding.ts.
        const ONBOARDING_PAGE: Record<string, string> = {
            'social-media':  'onboarding-social-media.html',
            'social_media':  'onboarding-social-media.html',
        };

        // If no pending tier — this is a returning user logging in (not a new registration).
        // Priority order:
        //   0. super_admin / admin role                    → admin portal
        //   1. active plan + incomplete onboarding draft   → resume onboarding step
        //   2. active plan + at least one assistant        → workspace (P3: re-discovery)
        //   3. active plan + no assistant                  → pricing / onboarding
        //   4. past_due plan (grace period) + assistants   → workspace with billing warning
        //   5. cancelled / no plan + existing assistants   → workspace (can view, not use)
        //   6. no plan + no assistants                     → pricing
        if (!pendingTier || !VALID_TIERS.includes(pendingTier)) {
            // Case 0: Admin / superuser
            // US-ADM-5.2.2: Dual-role — if the admin also has an active workspace plan, send them
            // to workspace.html (the Admin Portal launcher appears in the sidebar).
            // Admin-only accounts (no active plan) still go straight to the admin portal.
            if (user.role && ADMIN_ROLES.includes(user.role)) {
                const [adminPlan] = await db
                    .select({ id: plans.id })
                    .from(plans)
                    .where(and(eq(plans.userId, user.id), eq(plans.status, 'active')))
                    .limit(1);
                if (adminPlan) {
                    // Dual-role: has an active workspace — land on workspace dashboard
                    return {
                        statusCode: 200,
                        headers: getHeaders(sessionCookie),
                        body: JSON.stringify({ success: true, redirect: `${baseUrl}/workspace.html` })
                    };
                }
                // Admin-only: no active workspace plan → go straight to admin portal
                return {
                    statusCode: 200,
                    headers: getHeaders(sessionCookie),
                    body: JSON.stringify({ success: true, redirect: `${baseUrl}/admin.html` })
                };
            }
            // A free workspace invite (Admin → Workspaces) who left checkout and came back: their £0
            // checkout, code applied. Before every plan case below, because their automatic free
            // trial reads as an active plan and would send them to the dashboard instead.
            const freeInvite = postLoginRedirect ? null : await findUnfinishedFreeInvite(db, user, activeOrg?.organisationId);
            if (freeInvite) {
                return {
                    statusCode: 200,
                    headers: getHeaders(sessionCookie),
                    body: JSON.stringify({ success: true, redirect: `${baseUrl}${freeCheckoutPath(freeInvite)}` })
                };
            }

            // The plan that decides where they land: active first, then past_due (grace period), then
            // the newest of anything else. Ordering by startedAt alone picked the OLDEST row, so a
            // customer who cancelled and later re-subscribed read as "subscription ended" at every
            // login (staging workspace 58, 2026-10-25: cancelled plan 12 hid active plan 19).
            const [existingPlan] = await db
                .select({ id: plans.id, status: plans.status })
                .from(plans)
                .where(eq(plans.userId, user.id))
                .orderBy(sql`CASE ${plans.status} WHEN 'active' THEN 0 WHEN 'past_due' THEN 1 ELSE 2 END`, desc(plans.startedAt))
                .limit(1);

            // P3: Always check for existing assistants — even without an active plan
            // a user may have paused assistants they want to see in the workspace.
            const [existingAssistant] = await db
                .select({ id: aiAssistants.id, provisioningStatus: aiAssistants.provisioningStatus })
                .from(aiAssistants)
                .where(eq(aiAssistants.userId, user.id))
                .limit(1);

            const hasActivePlan   = existingPlan?.status === 'active';
            const hasPastDuePlan  = existingPlan?.status === 'past_due';
            const hasAnyAssistant = !!existingAssistant;

            // Case 1: Has active plan — check onboarding completeness
            if (hasActivePlan) {
                if (!hasAnyAssistant) {
                    // Incomplete onboarding — US2 Sc2: fire reminder notification (best-effort).
                    // Dedup: this runs on EVERY login, so only insert if there isn't already an
                    // open (unresolved) setup reminder — otherwise they pile up (the "3 reminders" bug).
                    try {
                        const [existingReminder] = await db.select({ id: notifications.id })
                            .from(notifications)
                            .where(and(
                                eq(notifications.userId, user.id),
                                inArray(notifications.type, ['onboarding_incomplete', 'onboarding_prompt']),
                                isNull(notifications.resolvedAt),
                            ))
                            .limit(1);
                        if (!existingReminder) {
                            await createNotification(db, 'onboarding_incomplete', { userId: user.id });
                        }
                    } catch { /* non-blocking */ }

                    // Route back to the exact step they left off
                    const [draft] = await db
                        .select({ currentStep: onboardingDrafts.currentStep, onboardingPath: onboardingDrafts.onboardingPath })
                        .from(onboardingDrafts)
                        .where(eq(onboardingDrafts.userId, user.id))
                        .limit(1);

                    if (draft) {
                        const page = ONBOARDING_PAGE[draft.onboardingPath] || 'workspace.html';
                        return {
                            statusCode: 200,
                            headers: getHeaders(sessionCookie),
                            body: JSON.stringify({
                                success: true,
                                redirect: `${baseUrl}/${page}?step=${draft.currentStep}&resumed=true`
                            })
                        };
                    }
                }

                // Active plan + assistants → straight to workspace (honour post-login redirect if present)
                return {
                    statusCode: 200,
                    headers: getHeaders(sessionCookie),
                    body: JSON.stringify({ success: true, redirect: postLoginRedirect ? `${baseUrl}${postLoginRedirect}` : `${baseUrl}/workspace.html` })
                };
            }

            // Case 4 & 5: past_due / cancelled / no plan — if they have assistants
            // send to workspace so they can see their existing setup and take action.
            // The workspace will show a payment warning banner via check-capacity.ts.
            if (hasAnyAssistant) {
                // Free trial removed: a user can no longer reach "has assistants but never had a
                // plan" through normal signup, so the former no_plan case collapses into the
                // subscription-ended banner (server-side gates still block hiring/tasks).
                const suffix = hasPastDuePlan ? '?alert=payment_overdue' : '?alert=subscription_ended';
                return {
                    statusCode: 200,
                    headers: getHeaders(sessionCookie),
                    body: JSON.stringify({ success: true, redirect: postLoginRedirect ? `${baseUrl}${postLoginRedirect}` : `${baseUrl}/workspace.html${suffix}` })
                };
            }

            // Case 6: No plan, no assistants → send to the workspace and open the (non-dismissible)
            // plan-selection gate via ?action=select-plan (workspace.html shows it immediately), rather
            // than the standalone pricing page. Honour an explicit post-login redirect if present.
            // A referred friend's code rides along so the gate shows the "first month free" banner
            // (the discount itself is applied server-side at checkout either way).
            const referralOffer = await findReferralOffer(db, user.id).catch(() => null);
            const refSuffix = referralOffer ? `&ref=${encodeURIComponent(referralOffer.referralCode)}` : '';
            return {
                statusCode: 200,
                headers: getHeaders(sessionCookie),
                body: JSON.stringify({ success: true, redirect: postLoginRedirect ? `${baseUrl}${postLoginRedirect}` : `${baseUrl}/workspace.html?action=select-plan${refSuffix}` })
            };
        }

        // Free workspace invite: the same checkout with their 100%-off code already applied, so they
        // pay £0 without typing anything (src/utils/free-workspace-invites.ts).
        const freeInvite = await findOpenFreeInvite(db, user.email);
        const checkoutPath = freeInvite && freeInvite.tierKey === pendingTier
            ? freeCheckoutPath(freeInvite)
            : `/checkout.html?tier=${pendingTier}`;
        return {
            statusCode: 200,
            headers: getHeaders(sessionCookie),
            body: JSON.stringify({ success: true, redirect: `${baseUrl}${checkoutPath}` })
        };
    } catch (error: any) {
        // BUG-P1-5: Log full error server-side; never return internal detail to the client.
        console.error('[verify] Unhandled error:', error);
        return {
            statusCode: 500,
            headers: getHeaders(),
            body: JSON.stringify({ error: 'Verification failed. Please try again or request a new link.' }),
        };
    }
});