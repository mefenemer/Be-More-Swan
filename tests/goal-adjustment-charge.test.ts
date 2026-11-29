// Goals that correct themselves are on every plan, and the customer pays for each change
// (owner, 2026-11-29). The cost is a task kind the owner sets in Admin → Money → Task costs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_TASK_WEIGHTS, WORK_KIND_LABELS } from '../src/config/task-weights';

const optimizer = readFileSync('netlify/functions/autonomous-goal-optimizer.ts', 'utf8');

test('goal_adjustment is a task kind, seeded for Admin, free until announced', () => {
    assert.equal(DEFAULT_TASK_WEIGHTS.goal_adjustment, 0, 'a price rise for Busywork Buster: 30 days notice via Admin first');
    assert.equal(WORK_KIND_LABELS.goal_adjustment, 'Goal adjustments');
    assert.match(readFileSync('db/z-task-costs.sql', 'utf8'), /\(1, 'goal_adjustment', 0\)/);
});

test('the optimizer asks for capacity before the model call and charges only after the change lands', () => {
    const ask = optimizer.indexOf('hasTaskCapacity(db, a.organisationId, goalAdjustmentTasks)');
    const model = optimizer.indexOf('gatewayGenerate({');
    const save = optimizer.indexOf('db.update(aiAssistants).set({ onboardingContext: newCtx');
    const notify = optimizer.indexOf("createNotification(db, 'goal_autonomous_adjustment'");
    const charge = optimizer.indexOf("recordCompletedWork(db, a.organisationId, 'goal_adjustment'");
    for (const [name, i] of Object.entries({ ask, model, save, notify, charge })) assert.ok(i > -1, `${name} missing`);
    assert.ok(ask < model, 'capacity is asked before the model is paid for');
    assert.ok(save < charge && notify < charge, 'charged only once the change is saved and the owner told');
});

test('the cost is read from Admin task costs, never typed in', () => {
    assert.match(optimizer, /\(await getTaskCosts\(\)\)\.weights\.goal_adjustment/);
});

test('archived and paused assistants are never rewritten or charged', () => {
    assert.match(optimizer, /isNull\(aiAssistants\.archivedAt\)/);
    assert.match(optimizer, /eq\(aiAssistants\.isActive, true\)/);
    assert.match(optimizer, /notInArray\(aiAssistants\.lifecycleStatus, \[\.\.\.OPTIMIZER_SKIPPED_STATES\]\)/);
    assert.match(optimizer, /OPTIMIZER_SKIPPED_STATES = \['paused', 'system_paused', 'archived'\]/);
});

test('every eligible assistant gets a turn, and the run stops on a background-sized budget', () => {
    // Was a random 50 and a 7-second stop (PR #950's stopgap inside a scheduled function).
    assert.doesNotMatch(optimizer, /random\(\)/, 'paging is by id cursor now, not a random batch');
    assert.doesNotMatch(optimizer, /START_BUDGET_MS/);
    assert.match(optimizer, /shouldStop: \(\) => Date\.now\(\) - startedAt > RUN_BUDGET_MS/);
});
