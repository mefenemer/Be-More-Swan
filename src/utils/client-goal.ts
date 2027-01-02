// src/utils/client-goal.ts
// The Clients page's monthly income goal, read and saved. Rules: src/config/client-goal.ts.

import { eq } from 'drizzle-orm';
import { workIncomeGoals } from '../../db/schema';
import { readGoal, type GoalRow } from '../config/client-goal';
import { ukToday } from '../config/client-work';

type Db = any;

export const loadGoals = (db: Db, orgId: number): Promise<GoalRow[]> =>
    db.select({ fromMonth: workIncomeGoals.fromMonth, pence: workIncomeGoals.pence }).from(workIncomeGoals).where(eq(workIncomeGoals.organisationId, orgId));

/** Set, change or (blank) remove the goal from this month on. Earlier months keep the goal they had. */
export async function saveGoal(db: Db, orgId: number, b: Record<string, unknown>): Promise<void> {
    const pence = readGoal(b.amount) ?? 0;
    await db.insert(workIncomeGoals).values({ organisationId: orgId, fromMonth: ukToday().slice(0, 7), pence })
        .onConflictDoUpdate({ target: [workIncomeGoals.organisationId, workIncomeGoals.fromMonth], set: { pence, updatedAt: new Date() } });
}
