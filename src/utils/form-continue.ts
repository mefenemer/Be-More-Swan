// src/utils/form-continue.ts — the token between the two steps of a two-step sign-up form
// (form-definition.ts secondStep; owner, 2026-12-31). tests/form-two-step.test.ts.
//
// Step one saves the email address (the ordinary sign-up, audience-public.ts). Step two sends the rest
// of the answers, and has to say WHOSE they are without the browser naming an address: this token does.
// It is encrypted (so an address never sits readable in a page or a log), names the one form it is for,
// and expires. It names the ONE sign-up step one stored: step two may add to that and nothing else.
// Every step-one answer carries a token, whatever happened to the address, so it tells a stranger
// nothing about who is on the list — but when nothing was stored (a caught bot, a suppressed address)
// it names no sign-up, and step two then writes nothing (review of #1180).

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/** As long as a form page may stay open (site-forms.ts MAX_FORM_AGE_MS). */
export const CONTINUE_TTL_MS = 7 * 24 * 3600 * 1000;

function keyFrom(secret: string | undefined): Buffer | null {
    return secret ? createHash('sha256').update(`form-continue:${secret}`).digest() : null;
}

/** Null only when this environment has no signing secret: the form then ends after its first step. */
export function mintContinueToken(formId: number, email: string, submissionId: number | null, now = Date.now(), secret = process.env.JWT_SECRET): string | null {
    const key = keyFrom(secret);
    if (!key) return null;
    // The id is a fixed width, so a token's length doesn't say whether anything was stored.
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(JSON.stringify({ f: formId, e: email, s: String(submissionId ?? 0).padStart(12, '0'), x: now + CONTINUE_TTL_MS }), 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}

/** The address and stored sign-up (null = none was stored) a token was made for, or null: altered, for another form, or too old. */
export function readContinueToken(formId: number, token: unknown, now = Date.now(), secret = process.env.JWT_SECRET): { email: string; submissionId: number | null } | null {
    const key = keyFrom(secret);
    if (!key || typeof token !== 'string' || token.length > 2000 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
    try {
        const raw = Buffer.from(token, 'base64url');
        const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
        d.setAuthTag(raw.subarray(12, 28));
        const v = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8')) as { f?: unknown; e?: unknown; s?: unknown; x?: unknown };
        return v.f === formId && typeof v.e === 'string' && typeof v.x === 'number' && v.x > now ? { email: v.e, submissionId: Number(v.s) || null } : null;
    } catch { return null; }
}
