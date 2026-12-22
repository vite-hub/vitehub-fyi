import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setupViteHubTest } from 'vite-hub/test'
import { claimBudget, pruneBudgets, releaseBudget } from './store.ts'

setupViteHubTest()

test('a budget allows its limit in one window and then refuses', async () => {
  const now = Date.UTC(2026, 11, 5, 10, 15)
  const results = []
  for (let i = 0; i < 4; i++) results.push(await claimBudget('t1', 3, 3_600_000, now))
  assert.deepEqual(results, [true, true, true, false])
})

test('the next window starts a fresh count', async () => {
  const now = Date.UTC(2026, 11, 5, 10, 15)
  for (let i = 0; i < 2; i++) await claimBudget('t2', 2, 3_600_000, now)
  assert.equal(await claimBudget('t2', 2, 3_600_000, now), false)
  assert.equal(await claimBudget('t2', 2, 3_600_000, now + 3_600_000), true)
})

test('budgets with different names count apart', async () => {
  const now = Date.UTC(2026, 11, 5, 10, 15)
  assert.equal(await claimBudget('t3a', 1, 3_600_000, now), true)
  assert.equal(await claimBudget('t3b', 1, 3_600_000, now), true)
})

test('a released use frees its slot in the same window', async () => {
  const now = Date.UTC(2026, 11, 5, 10, 15)
  assert.equal(await claimBudget('t4', 1, 3_600_000, now), true)
  assert.equal(await claimBudget('t4', 1, 3_600_000, now), false)
  await releaseBudget('t4', 3_600_000, now)
  assert.equal(await claimBudget('t4', 1, 3_600_000, now), true)
})

test('non-positive limits allow nothing and extra releases clamp used at zero', async () => {
  const now = Date.UTC(2026, 11, 5, 11, 15)
  assert.equal(await claimBudget('t5-zero', 0, 3_600_000, now), false)
  assert.equal(await claimBudget('t5-neg', -2, 3_600_000, now), false)

  assert.equal(await claimBudget('t5-floor', 1, 3_600_000, now), true)
  await releaseBudget('t5-floor', 3_600_000, now)
  await releaseBudget('t5-floor', 3_600_000, now)
  assert.equal(await claimBudget('t5-floor', 1, 3_600_000, now), true)
  assert.equal(await claimBudget('t5-floor', 1, 3_600_000, now), false)
})

test('pruneBudgets deletes only windows strictly before the cutoff', async () => {
  const w1 = Date.UTC(2026, 11, 5, 12, 0)
  const w2 = Date.UTC(2026, 11, 5, 13, 0)
  const w3 = Date.UTC(2026, 11, 5, 14, 0)
  assert.equal(await claimBudget('t6-prune', 1, 3_600_000, w1), true)
  assert.equal(await claimBudget('t6-prune', 1, 3_600_000, w2), true)
  assert.equal(await claimBudget('t6-prune', 1, 3_600_000, w3), true)

  const deleted = await pruneBudgets(w2)
  assert.ok(deleted >= 1)
  assert.equal(await claimBudget('t6-prune', 1, 3_600_000, w1), true)
  assert.equal(await claimBudget('t6-prune', 1, 3_600_000, w2), false)
  assert.equal(await claimBudget('t6-prune', 1, 3_600_000, w3), false)
})
