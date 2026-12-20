import { db } from './db/vitehub.ts'
import type { Db } from './db/client.ts'

function windowStart(windowMs: number, now: number): number {
  return Math.floor(now / windowMs) * windowMs
}

/**
 * Counts one use of `name` in the window that holds `now`, and says whether it fits under
 * `limit`. A limit of 0 or less allows none. The conditional upsert makes the check and the
 * count one step, so concurrent callers cannot pass the limit together.
 */
export async function claimBudget(name: string, limit: number, windowMs: number, now: number, tx: Db = db): Promise<boolean> {
  if (limit <= 0) return false
  const row = await tx.one<{ used: number }>(`
    INSERT INTO budgets (name, window_start, used) VALUES ($1, $2, 1)
    ON CONFLICT (name, window_start) DO UPDATE SET used = budgets.used + 1
    WHERE budgets.used < $3
    RETURNING used
  `, [name, windowStart(windowMs, now), limit])
  return row !== undefined
}

/** Gives back one use that `claimBudget` counted with the same `now`, for work that did not run. */
export async function releaseBudget(name: string, windowMs: number, now: number, tx: Db = db): Promise<void> {
  await tx.query(
    'UPDATE budgets SET used = GREATEST(used - 1, 0) WHERE name = $1 AND window_start = $2',
    [name, windowStart(windowMs, now)],
  )
}

/** Deletes the budget windows that started before `before`. Returns how many it deleted. */
export async function pruneBudgets(before: number): Promise<number> {
  const row = await db.one<{ c: number }>(`
    WITH deleted AS (DELETE FROM budgets WHERE window_start < $1 RETURNING 1)
    SELECT COUNT(*)::int AS c FROM deleted
  `, [before])
  return row?.c ?? 0
}
