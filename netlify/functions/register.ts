// netlify/functions/register.ts
import { Handler } from '@netlify/functions';
import { eq, and } from 'drizzle-orm';
import * as crypto from 'crypto';
import { loginBrowserCookie, loginLinkParams } from '../../src/utils/login-link';
import { getDb } from '../../db/client';
import { users, organisations, userOrganisations, userProfiles, userReferrals, referralInvites, plans, signupSources } from '../../db/schema';
import { sendMagicLinkEmail } from '../../src/utils/email';
import { checkRateLimit, getClientIp } from '../../src/utils/rate-limit';
import { isRegistrationLocked } from '../../src/utils/platform-config';
import { BETA_PLAN_TYPE, getBetaMasterPlan, isBetaApplicant } from '../../src/utils/beta-testers';
import { claimPartnerInvite, findPartnerByInviteToken } from '../../src/utils/partner-applications';
import { findOpenFreeInvite, markFreeInviteRegistered } from '../../src/utils/free-workspace-invites';
import { resolveInviteCode } from '../../src/utils/invite-codes';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { businessDomainOf } from '../../src/utils/email-domain';
import { findPaidDomainWorkspace } from '../../src/utils/domain-workspace';
import { isEuCountry } from '../../src/config/compliance';
import { cleanSignupSource } from '../../src/utils/visit-source';
import { withLambda } from '@netlify/aws-lambda-compat';

const slugify = (str: string) =>
    str.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');

// EU AI Act Article 50: EU-jurisdiction orgs must have aiDisclosureFooterEnabled=true by default.
// Jurisdiction list lives in src/config/compliance.ts (AC4.1 modular compliance layer).
function isEuJurisdiction(headers: Record<string, string | undefined>): boolean {
    // Netlify edge provides x-nf-country on all requests
    return isEuCountry(headers['x-nf-country'] || headers['x-country']);
}

const SUPPORTED_LANGS = ['en', 'fr', 'de', 'es', 'pt'];

function detectLangFromHeader(acceptLanguage: string | undefined): string {
    if (!acceptLanguage) return 'en';
    const preferred = acceptLanguage.split(',').map(s => s.split(';')[0].trim().slice(0, 2).toLowerCase());
    return preferred.find(l => SUPPORTED_LANGS.includes(l)) || 'en';
}


export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    // TEMP DEBUG (staging): track how far we get so a 500 names the failing phase. Remove after diagnosis.
    let phase = 'init';
    try {
        // SC1 — US-GAP-7.1.1: IP-level rate limit: 5 requests per IP per 60 seconds
        phase = 'rate-limit';
        const db = getDb();
        const ip = getClientIp(event.headers);
        const rl = await checkRateLimit(db, 'register', ip, { maxAttempts: 5, windowSecs: 60 });
        if (!rl.allowed) {
            return {
                statusCode: 429,
                headers: { 'Retry-After': String(rl.retryAfterSecs) },
                body: JSON.stringify({ error: 'Too many requests. Please try again later.' }),
            };
        }

        phase = 'parse-validate';
        const body = JSON.parse(event.body || '{}');

        const rawEmail = body.email || '';
        const email = rawEmail.trim().toLowerCase();
        const firstName = body.firstName?.trim();
        const lastName = body.lastName?.trim();
        const businessName = body.businessName?.trim() || `${firstName}'s Workspace`;
        let planTier = body.planTier?.trim() || null;
        const attributionRef = body.attributionRef?.trim() || null; // US-AUD-5.3.1 SC5
        const referralRef = body.referralRef?.trim().toUpperCase() || null;   // US-GAP-8.2: workspace referral code (codes are upper case)
        const signupSource = cleanSignupSource(body.signupSource);   // growth funnel: the marketing source visit-count.js credited
        const partnerToken = typeof body.partnerToken === 'string' ? body.partnerToken.trim() : '';   // approved partner's private link
        // US4 (Domain Consolidation): set once the user has seen the consolidation prompt and
        // explicitly chose to create their own separate workspace anyway.
        const forceNewWorkspace = body.forceNewWorkspace === true || body.forceNewWorkspace === 'true';
        const preferredLang = detectLangFromHeader(event.headers['accept-language']);

        if (!email || !firstName || !lastName) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Missing required fields.' }) };
        }

        // BETA TESTERS (src/utils/beta-testers.ts): whoever applied through /beta may register even
        // while registration is locked, and gets the free beta plan instead of a checkout. Checked
        // on the email AFTER parsing, which is why the lock check moved down here from the top.
        phase = 'beta-check';
        let isBeta = false;
        try { isBeta = await isBetaApplicant(db, email); }
        catch (err) { console.error('[register] beta applicant check failed (treated as not beta):', err); }
        if (isBeta) planTier = null;   // never route a beta tester to checkout

        // APPROVED PARTNERS (src/utils/partner-applications.ts): their private link from the approval
        // email lets them create their account even while registration is locked — for the email
        // they applied with only. A bad or spent link is refused outright rather than falling through
        // to an ordinary sign-up the applicant didn't mean to make.
        phase = 'partner-check';
        const partnerInvite = partnerToken ? await findPartnerByInviteToken(db, partnerToken) : null;
        if (partnerToken && !partnerInvite) {
            return { statusCode: 400, body: JSON.stringify({ error: 'This partner sign-up link has expired or has already been used. Reply to your approval email and we’ll send a new one.' }) };
        }
        if (partnerInvite && (partnerInvite.applicantEmail || '').toLowerCase() !== email) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Please use the email address this link was sent to — the one you applied with.' }) };
        }
        if (partnerInvite) planTier = null;   // a partner account starts on the normal free trial, no checkout

        // FREE WORKSPACES (src/utils/free-workspace-invites.ts): an admin invited this email from
        // Admin → Workspaces. It may register while registration is locked, and it goes to checkout
        // for the invited plan, where verify.ts adds the 100%-off code. The admin's choice beats the
        // beta plan — it was made for this person on purpose.
        phase = 'free-invite-check';
        const freeInvite = partnerInvite ? null : await findOpenFreeInvite(db, email);
        if (freeInvite) { isBeta = false; planTier = freeInvite.tierKey; }
        // They came from the invite link (register.html?free=1) with an email nobody invited: say so,
        // rather than quietly making an ordinary trial account they would take for the free plan.
        if (body.freeInvite === true && !partnerInvite && !freeInvite) {
            return { statusCode: 400, body: JSON.stringify({
                error: 'We could not find an open free workspace invite for that email address. Please use the address your invite was sent to.',
                notInvited: true,
            }) };
        }

        // US-ADM-3.2.1: New registration lock
        if (!isBeta && !partnerInvite && !freeInvite && await isRegistrationLocked()) {
            // `waitlist: true` sends register.html on to /waitlist — the edge redirect is the first
            // line, but it fails open, so this is the one that actually holds. The beta hint is for
            // the beta sign-up link (register.html?beta=1), which is let past the edge.
            return { statusCode: 403, body: JSON.stringify({
                error: 'New registrations are temporarily paused. If you applied to be a beta tester, use the same email address you applied with.',
                waitlist: true,
            }) };
        }
        const betaPlan = isBeta ? await getBetaMasterPlan(db) : null;
        if (isBeta && !betaPlan) {
            console.error('[register] beta applicant but no master_plans tier "beta" — apply db/beta-tester-plan.sql. Account will have no plan.');
        }

        // Resolve the verification-link origin up front — BEFORE any DB writes — so a missing
        // BASE_URL can never leave behind a half-registered user with no email sent.
        const baseUrl = resolveBaseUrl(event.headers);
        if (!baseUrl) {
            console.error('[register] Could not resolve base URL (BASE_URL unset and no host header)');
            return { statusCode: 500, body: JSON.stringify({ error: 'Registration failed. Please try again.' }) };
        }

        // BUG-P2-9: Enforce maximum field lengths to prevent oversized DB inserts
        if (firstName.length > 100 || lastName.length > 100 || businessName.length > 200) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Input fields exceed maximum length.' }) };
        }

        // --- SCENARIO 5: ENUMERATION PROTECTION ---
        // Check if user already exists BEFORE doing anything else
        phase = 'duplicate-check';
        const browser = loginBrowserCookie(event.headers.cookie);
        const browserHeaders: Record<string, string> = { 'Set-Cookie': browser.setCookie };
        const [existingUser] = await db.select({ id: users.id, status: users.status })
            .from(users).where(eq(users.email, email)).limit(1);
        if (existingUser) {
            // Silently return success to the UI to prevent scraping, do not create a duplicate.
            // An UNVERIFIED account now survives 24h (purge-ghost-accounts), so someone who comes
            // back and registers again would otherwise get nothing: send them a fresh link instead.
            // Same response body either way, so this reveals nothing about the address.
            if (existingUser.status === 'pending_verification') {
                const token = crypto.randomBytes(32).toString('hex');
                await db.update(users).set({
                    verificationToken: crypto.createHash('sha256').update(token).digest('hex'),
                    tokenExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
                    updatedAt: new Date(),
                }).where(eq(users.id, existingUser.id));
                const link = `${baseUrl}/verify-account.html?token=${token}${planTier ? `&tier=${encodeURIComponent(planTier)}` : ''}${loginLinkParams({ plainToken: token, userId: existingUser.id, browser: browser.value })}`;
                await sendMagicLinkEmail({
                    to: email,
                    subject: 'Welcome to Be More Swan - Verify your email',
                    html: `
                        <div style="font-family: sans-serif; text-align: center; padding: 40px 20px; background-color: #fdfcf9;">
                            <div style="max-width: 500px; margin: 0 auto; background-color: white; padding: 40px; border-radius: 16px; border: 1px solid #eae4d7; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
                                <h2 style="color: #1f1e1b; margin-top: 0;">Welcome back, ${firstName}!</h2>
                                <p style="color: #5c564b; font-size: 16px; line-height: 1.5;">Your account is already set up — it just needs verifying. Click the button below to verify it and finish your workspace setup.</p>
                                <a href="${link}" style="background-color: #00e55c; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; display: inline-block; margin: 24px 0; font-weight: bold; font-size: 16px;">
                                    Verify & Log In
                                </a>
                                <p style="color: #787263; font-size: 14px; margin-bottom: 0;">This secure link expires in 15 minutes.</p>
                            </div>
                        </div>
                    `,
                }).catch((err: unknown) => console.error('[register] Re-send to pending account failed:', err));
                console.log(`[register] Re-sent verification to existing pending account ${existingUser.id}`);
            } else {
                console.log(`[Security] Blocked duplicate registration attempt for: ${email}`);
            }
            // An approved partner who already has an account (made after they applied): the link
            // proves they own this email, so attach the partnership to that account.
            if (partnerInvite) await claimPartnerInvite(db, partnerInvite.id, existingUser.id).catch((err) => console.error('[register] partner claim (existing account) failed:', err));
            return { statusCode: 200, headers: browserHeaders, body: JSON.stringify({ success: true }) };
        }

        // --- US4: CORPORATE DOMAIN CONSOLIDATION ---
        // Before creating anything, if this is a non-public business email whose domain already
        // belongs to a PAID workspace, pause onboarding and offer to request to join it (AC4.2/4.3)
        // — unless the user already saw the prompt and chose to make their own workspace anyway.
        // The silent domain AUTO-JOIN path (allow_domain_join && domain_verified) takes precedence
        // and is handled inside the transaction below, so we never prompt when we'd auto-join.
        phase = 'domain-consolidation';
        if (!forceNewWorkspace) {
            const businessDomain = businessDomainOf(email);
            if (businessDomain) {
                const target = await findPaidDomainWorkspace(db, businessDomain);
                const willAutoJoin = !!target && target.allowDomainJoin && target.domainVerified;
                if (target && !willAutoJoin) {
                    // Pause: surface the consolidation prompt. We deliberately do NOT reveal the
                    // workspace name or owner — only that the company already uses Be More Swan.
                    return {
                        statusCode: 200,
                        body: JSON.stringify({
                            consolidation: { domain: businessDomain, appName: 'Be More Swan' },
                        }),
                    };
                }
            }
        }

        // Generate Security Tokens (15 min expiry per AC)
        const plainToken = crypto.randomBytes(32).toString('hex');
        const hashedToken = crypto.createHash('sha256').update(plainToken).digest('hex');
        const tokenExpiresAt = new Date(Date.now() + 15 * 60 * 1000);

        phase = 'transaction';
        // --- SCENARIO 2: NEW REGISTRATION & DATA CAPTURE ---
        const resultUser = await db.transaction(async (tx) => {

            // 1. Create User
            const [newUser] = await tx.insert(users).values({
                email,
                firstName,
                lastName,
                status: 'pending_verification',
                verificationToken: hashedToken, // Save the HASHED token
                tokenExpiresAt
            }).returning();

            // 2. Resolve the organisation — join an existing one by business domain, or create.
            // #2: if the email is a NON-public business domain and an existing org has opted in
            // to domain join (allow_domain_join + domain_verified), the user joins THAT org as a
            // member instead of getting their own isolated workspace. Public providers
            // (gmail/outlook/…) resolve to null here, so unrelated users are never merged.
            const businessDomain = businessDomainOf(email);
            let joinOrg: { id: number } | null = null;
            if (businessDomain) {
                const [match] = await tx.select({ id: organisations.id })
                    .from(organisations)
                    .where(and(
                        eq(organisations.businessDomain, businessDomain),
                        eq(organisations.allowDomainJoin, true),
                        eq(organisations.domainVerified, true),
                    ))
                    .limit(1);
                joinOrg = match ?? null;
            }

            let orgId: number;
            if (joinOrg) {
                // Join the existing workspace as a member (no new org/plan — shares the org's plan).
                orgId = joinOrg.id;
                await tx.insert(userOrganisations).values({
                    userId: newUser.id, organisationId: orgId, role: 'member',
                });
            } else {
                // Create a fresh organisation owned by this user.
                // EU AI Act Art. 50: enable disclosure footer by default for EU workspaces.
                const euJurisdiction = isEuJurisdiction(event.headers);
                const [newOrg] = await tx.insert(organisations).values({
                    name: businessName,
                    slug: `${slugify(businessName)}-${crypto.randomBytes(3).toString('hex')}`,
                    businessDomain: businessDomain ?? null, // stored for a future opt-in; join stays OFF by default
                    ...(euJurisdiction ? { aiDisclosureFooterEnabled: true } : {}),
                }).returning();
                orgId = newOrg.id;
                await tx.insert(userOrganisations).values({
                    userId: newUser.id, organisationId: orgId, role: 'owner',
                });
                // Beta tester: the free beta plan, so there is no checkout to pass. No Stripe ids —
                // plan_type 'beta' is what billing and reconcile-billing recognise it by.
                if (betaPlan) {
                    await tx.insert(plans).values({
                        userId: newUser.id,
                        organisationId: orgId,
                        masterPlanId: betaPlan.id,
                        planName: betaPlan.name,
                        planType: BETA_PLAN_TYPE,
                        status: 'active',
                    });
                }
            }

            // 4. Update User with Org ID
            await tx.update(users)
                .set({ organisationId: orgId, updatedAt: new Date() })
                .where(eq(users.id, newUser.id));

            // 5. Create default User Profile (Crucial for Account Settings hydration)
            await tx.insert(userProfiles).values({
                userId: newUser.id,
                timezone: 'Europe/London',
                language: preferredLang,
                notifyWins: true,
                notifyBilling: true,
                notifyAvailability: false,
                // Default email delivery preferences (Scenario 3)
                // Transactional types are always true; others default as shown.
                emailPreferences: {
                    payment_confirmation:    true,  // transactional — locked on
                    account_creation:        true,  // transactional — locked on
                    account_cancellation:    true,  // transactional — locked on
                    invoice_ready:           true,
                    assistant_tasks:         true,
                    onboarding_reminders:    true,
                    new_role_availability:   false,
                    content_calendar:        true,
                },
            });

            // No plan is created at registration. The free trial was removed (product
            // decision): after verifying their email, a brand-new user lands hard-gated on
            // the workspace plan picker (verify.ts → ?action=select-plan) and must choose a
            // paid plan before they can hire an assistant or run any task.
            return newUser;
        });

        // Send the First-Time Verification Email — baseUrl was resolved above (prefers BASE_URL env,
        // falls back to the request host for deploy previews). Resolved before the DB transaction
        // so a missing config fails fast rather than orphaning a half-created user.
        const magicLink = `${baseUrl}/verify-account.html?token=${plainToken}${planTier ? `&tier=${encodeURIComponent(planTier)}` : ''}${loginLinkParams({ plainToken, userId: resultUser.id, browser: browser.value })}`;

        // Verification email is BEST-EFFORT: the account + workspace are already committed
        // above, so a transient email failure (Resend outage, unverified domain, missing key)
        // must NOT 500 the request and orphan an account the user can never get into. We record
        // whether it actually sent so the client can surface a "Resend verification" affordance.
        // (sendMagicLinkEmail returns null when no Resend key is configured — nothing was sent.)
        phase = 'send-email';
        let emailSent = false;
        try {
            const sendResult = await sendMagicLinkEmail({
                to: email,
                subject: 'Welcome to Be More Swan - Verify your email',
                html: `
                    <div style="font-family: sans-serif; text-align: center; padding: 40px 20px; background-color: #fdfcf9;">
                        <div style="max-width: 500px; margin: 0 auto; background-color: white; padding: 40px; border-radius: 16px; border: 1px solid #eae4d7; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
                            <h2 style="color: #1f1e1b; margin-top: 0;">Welcome, ${firstName}!</h2>
                            <p style="color: #5c564b; font-size: 16px; line-height: 1.5;">Click the button below to securely verify your account and complete your workspace setup.</p>
                            <a href="${magicLink}" style="background-color: #00e55c; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; display: inline-block; margin: 24px 0; font-weight: bold; font-size: 16px;">
                                Verify & Log In
                            </a>
                            <p style="color: #787263; font-size: 14px; margin-bottom: 0;">This secure link expires in 15 minutes.</p>
                        </div>
                    </div>
                `
            });
            emailSent = sendResult !== null;
        } catch (emailErr) {
            console.error('[register] Verification email failed to send (account created; user can resend):', emailErr);
        }

        // Approved partner: the new account is theirs, and the link is spent.
        if (partnerInvite && resultUser) {
            try { await claimPartnerInvite(db, partnerInvite.id, resultUser.id); }
            catch (err) { console.error('[register] partner claim failed — link the account in Admin → Partners:', err); }
        }

        // Free workspace invite: note that they have signed up (Admin → Workspaces shows it).
        if (freeInvite && resultUser) await markFreeInviteRegistered(db, freeInvite.id, resultUser.id);

        // US-GAP-8.2: Record workspace referral if signup came from a referral link
        if (referralRef && resultUser) {
            try {
                // SC5: Prevent self-referral — look up owner of this code. A referral code or an
                // approved partner's memorable partner code (src/utils/invite-codes.ts).
                const invite = await resolveInviteCode(db, referralRef);
                const referrer = invite ? { id: invite.referrerUserId } : null;

                if (invite && referrer && referrer.id !== resultUser.id) {
                    // SC6: Only create one referral row per referred user (unique constraint on referredUserId)
                    await db.insert(userReferrals).values({
                        referrerId: referrer.id,
                        referredUserId: resultUser.id,
                        referralCode: invite.code,
                        status: 'pending',
                    }).onConflictDoNothing();

                    // Close the loop on a sent invite: if this email was invited by the
                    // referrer, mark it accepted so it advances past "awaiting sign-up".
                    await db.update(referralInvites)
                        .set({ status: 'accepted', acceptedUserId: resultUser.id, acceptedAt: new Date() })
                        .where(and(
                            eq(referralInvites.referrerId, referrer.id),
                            eq(referralInvites.email, email),   // already normalized lowercase
                            eq(referralInvites.status, 'invited'),
                        ));
                }
            } catch (refErr) {
                console.warn('[referral] Failed to record referral:', refErr);
            }
        }

        // Growth funnel (db/z-growth-funnel.sql): which marketing brought this account. Never blocks a
        // sign-up — before the SQL is applied, or on any error, the account simply has no source.
        if (signupSource && resultUser) {
            try {
                await db.insert(signupSources).values({ userId: resultUser.id, ...signupSource }).onConflictDoNothing();
            } catch (srcErr) {
                const code = (srcErr as { code?: string; cause?: { code?: string } })?.code ?? (srcErr as { cause?: { code?: string } })?.cause?.code;
                if (code !== '42P01') console.warn('[register] signup source not saved:', srcErr);
            }
        }

        // US-AUD-5.3.1 SC5: Record referral attribution if signup came from agency badge link
        if (attributionRef && resultUser) {
            try {
                const { organisations: orgsTable, referralAttribution } = await import('../../db/schema');
                const { and: andOp } = await import('drizzle-orm');
                const [referrerOrg] = await db
                    .select({ id: orgsTable.id })
                    .from(orgsTable)
                    .where(andOp(eq(orgsTable.slug, attributionRef), eq(orgsTable.agencyAttributionEnabled, true)))
                    .limit(1);
                if (referrerOrg) {
                    await db.insert(referralAttribution).values({
                        referrerOrgId: referrerOrg.id,
                        newUserId: resultUser.id,
                        sourceType: 'agency_badge',
                    });
                }
            } catch (refErr) {
                console.warn('[attribution] Failed to record referral:', refErr);
            }
        }

        return {
            statusCode: 200,
            headers: browserHeaders,
            body: JSON.stringify({
                success: true,
                emailSent,
                message: emailSent
                    ? 'Registration processed.'
                    : 'Your account was created, but we could not send the verification email. Please use the “Resend verification” option to receive your link.',
            }),
        };
    } catch (error: any) {
        // BUG-P1-5: Log full error server-side but never return internal detail to the client.
        // DB constraint names, column names, and query fragments aid attacker reconnaissance.
        console.error(`[register] Unhandled error at phase "${phase}":`, error);
        return {
            statusCode: 500,
            // TEMP DEBUG (staging): _debug surfaces the failing phase + error message in the
            // response so it can be read from the Network tab while function logs are unavailable.
            // REMOVE _debug (and the phase tracking) once the cause is identified.
            body: JSON.stringify({
                error: 'Registration failed. Please try again.',
                _debug: { phase, detail: String(error?.message || error) },
            }),
        };
    }
});