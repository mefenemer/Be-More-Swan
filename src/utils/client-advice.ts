// src/utils/client-advice.ts
// The Clients page's Advice tab: the Business Mentor's suggestions for each project and for the business as a
// whole. A mentor_jobs job of kind 'client_advice' (db/z-client-advice.sql): queued by client-work.ts, run by
// mentor-job-background.ts, 1 task when it delivers, free when it fails. Rules are in src/config/client-advice.ts.
//
// ⚠️ Everyone who can open the Clients page can read the advice, so the model gets only what that page shows
// plus the business's public details (name, industry, description, products). Not the workspace overview.

import Anthropic from '@anthropic-ai/sdk';
import { eq } from 'drizzle-orm';
import { organisations, orgProducts } from '../../db/schema';
import { adaptForModel, replyText } from '../config/model-options';
import { adviceFacts, parseAdvice, type AdviceResult } from '../config/client-advice';
import { hasClientWork, ukToday } from '../config/client-work';
import { MENTOR_CLIENT_ADVICE_CRAFT } from '../constants/mentor-craft';
import { SPECIAL_CATEGORY_RULE } from '../constants/special-category-rule';
import { logAiUsage } from './ai-usage';
import { loadRoleModel, withRoleModel } from './assistant-model';
import { loadClientWork } from './client-work';
import { MENTOR_ROLE_KEY } from './mentor-provision';
import { parseModelJson } from './model-json';
import { sanitizeForModel } from './text-safe';

type Db = any;

export const NOTHING_TO_ADVISE_ON = 'Add a fee, hours, an invoice or a task for an active client first, so there is something to advise on.';

async function businessFacts(db: Db, orgId: number): Promise<string> {
    const [[org], products] = await Promise.all([
        db.select({ name: organisations.name, industry: organisations.industry, description: organisations.businessDescription }).from(organisations).where(eq(organisations.id, orgId)).limit(1),
        db.select({ name: orgProducts.name, price: orgProducts.price }).from(orgProducts).where(eq(orgProducts.organisationId, orgId)).limit(10),
    ]);
    return [
        `Name: ${org?.name ?? 'not given'}`, org?.industry ? `Industry: ${org.industry}` : '', org?.description ? `What they do: ${String(org.description).slice(0, 600)}` : '',
        products.length ? `What they sell: ${products.map((p: any) => `${p.name}${p.price ? ` (${p.price})` : ''}`).join('; ')}` : '',
    ].filter(Boolean).join('\n');
}

/** Write the advice. Throws when nothing usable came back, which ends the job free (mentor-jobs.ts). */
export async function runClientAdvice(db: Db, job: { id: number; organisationId: number; userId: number | null; aiAssistantId: number | null }): Promise<AdviceResult> {
    // Tasks from a meeting of an assistant some members can't use are left out: the advice is for everyone.
    const work = await loadClientWork(db, job.organisationId, []);
    if (!hasClientWork(work)) throw new Error('nothing to advise on');
    const business = await businessFacts(db, job.organisationId);
    const clients = adviceFacts(work, ukToday());
    const system = [
        MENTOR_CLIENT_ADVICE_CRAFT, SPECIAL_CATEGORY_RULE,
        `THE BUSINESS:\n${business}`, `CLIENTS AND PROJECTS (typed in by the owner; [C…] and [P…] are keys for "about"):\n${clients}`,
    ].join('\n\n');
    const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const { response, model } = await withRoleModel(
        await loadRoleModel(db, MENTOR_ROLE_KEY), 'claude-opus-5-5',
        async (m, thinking) => ({ model: m, response: await anthropic.messages.create(adaptForModel({
            model: m, max_tokens: 4000, system: sanitizeForModel(system),
            messages: sanitizeForModel([{ role: 'user' as const, content: 'Write the advice now.' }]),
        }, m, thinking) as Anthropic.MessageCreateParamsNonStreaming, { timeout: 240_000 }) }),
        { label: 'mentor client advice' },
    );
    await logAiUsage({
        workspaceId: job.organisationId, userId: job.userId, assistantId: job.aiAssistantId, model,
        inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens,
        sessionId: `mentor:client_advice:${job.id}`, dataCategories: ['business_context'],
    });
    const advice = parseAdvice(parseModelJson(replyText(response.content)), work, `${business}\n${clients}`);
    if (!advice) throw new Error('The advice came back with nothing usable.');
    return advice;
}
