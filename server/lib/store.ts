import { db } from './db/vitehub.ts'
import type { Db } from './db/client.ts'

export interface BudgetClaim {
  name: string
  limit: number
}

export function budgetWindowStart(windowMs: number, now: number): number {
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
  `, [name, budgetWindowStart(windowMs, now), limit])
  return row !== undefined
}

/**
 * Atomically claims one use from each budget in `claims` in a single statement. Returns `null`
 * when every budget had room, or the first name in `claims` order whose budget was spent
 * without modifying any row.
 */
export async function claimBudgets(claims: readonly BudgetClaim[], windowMs: number, now: number, tx: Db = db): Promise<string | null> {
  if (claims.length === 0) return null
  for (const claim of claims) {
    if (claim.limit <= 0) return claim.name
  }
  const start = budgetWindowStart(windowMs, now)
  const names = claims.map(claim => claim.name)
  const limits = claims.map(claim => claim.limit)
  const row = await tx.one<{ exhausted: string | null, claimed: string[] }>(`
    WITH
      req(name, lim, ord) AS (
        SELECT u.name, u.lim, u.ord
        FROM unnest($2::text[], $3::int[]) WITH ORDINALITY AS u(name, lim, ord)
      ),
      existing AS (
        SELECT name, used
        FROM budgets
        WHERE window_start = $1 AND name = ANY($2::text[])
        ORDER BY name
        FOR UPDATE
      ),
      first_exhausted AS (
        SELECT r.name
        FROM req r
        LEFT JOIN existing e ON e.name = r.name
        WHERE COALESCE(e.used, 0) >= r.lim
        ORDER BY r.ord
        LIMIT 1
      ),
      claimed AS (
        INSERT INTO budgets (name, window_start, used)
        SELECT r.name, $1, 1
        FROM req r
        WHERE NOT EXISTS (SELECT 1 FROM first_exhausted)
        ORDER BY r.name
        ON CONFLICT (name, window_start) DO UPDATE
          SET used = budgets.used + 1
          WHERE budgets.used < (SELECT MIN(r.lim) FROM req r WHERE r.name = budgets.name)
        RETURNING name
      )
    SELECT
      (SELECT name FROM first_exhausted) AS exhausted,
      ARRAY(SELECT name FROM claimed) AS claimed
  `, [start, names, limits])

  const claimed = row?.claimed ?? []
  if (claimed.length === claims.length) return null
  if (claimed.length > 0) await releaseBudgets(claimed, windowMs, now, tx)
  if (row?.exhausted) return row.exhausted
  const claimedSet = new Set(claimed)
  return claims.find(claim => !claimedSet.has(claim.name))?.name ?? claims[0]?.name ?? null
}

/** Gives back one use that `claimBudget` counted with the same `now`, for work that did not run. */
export async function releaseBudget(name: string, windowMs: number, now: number, tx: Db = db): Promise<void> {
  await tx.query(
    'UPDATE budgets SET used = GREATEST(used - 1, 0) WHERE name = $1 AND window_start = $2',
    [name, budgetWindowStart(windowMs, now)],
  )
}

/** Gives back one use from each budget in `names` in a single statement. */
export async function releaseBudgets(names: readonly string[], windowMs: number, now: number, tx: Db = db): Promise<void> {
  if (names.length === 0) return
  await tx.query(
    'UPDATE budgets SET used = GREATEST(used - 1, 0) WHERE window_start = $1 AND name = ANY($2::text[])',
    [budgetWindowStart(windowMs, now), [...names]],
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
