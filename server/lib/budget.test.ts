import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setupViteHubTest } from 'vite-hub/test'
import { db } from './db/vitehub.ts'
import { claimBudget, claimBudgets, pruneBudgets, releaseBudget, releaseBudgets } from './store.ts'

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

test('claimBudgets atomically claims multiple budgets or leaves all untouched when any is spent', async (t) => {
  const now = Date.UTC(2026, 11, 5, 15, 0)
  const txSpy = t.mock.method(db, 'transaction')

  // First budget spent while second has room -> returns first name, second stays untouched.
  assert.equal(await claimBudget('t7-sub', 1, 3_600_000, now), true)
  assert.equal(await claimBudgets([{ name: 't7-sub', limit: 1 }, { name: 't7-total', limit: 2 }], 3_600_000, now), 't7-sub')
  assert.equal(await claimBudget('t7-total', 1, 3_600_000, now), true)

  // Second budget spent while first has room -> returns second name, first stays untouched.
  assert.equal(await claimBudget('t7-b', 1, 3_600_000, now), true)
  assert.equal(await claimBudgets([{ name: 't7-a', limit: 1 }, { name: 't7-b', limit: 1 }], 3_600_000, now), 't7-b')
  assert.equal(await claimBudget('t7-a', 1, 3_600_000, now), true)

  // Both spent -> returns the first name in caller order.
  assert.equal(await claimBudgets([{ name: 't7-a', limit: 1 }, { name: 't7-b', limit: 1 }], 3_600_000, now), 't7-a')

  // Non-positive limits fail immediately without touching other budgets.
  assert.equal(await claimBudgets([{ name: 't7-zero', limit: 0 }, { name: 't7-fresh', limit: 1 }], 3_600_000, now), 't7-zero')
  assert.equal(await claimBudget('t7-fresh', 1, 3_600_000, now), true)

  // Only the non-positive limit skips the transaction.
  assert.equal(txSpy.mock.callCount(), 3)
})

test('claimBudgets and releaseBudgets use transactions only for claims', async (t) => {
  const now = Date.UTC(2026, 11, 5, 16, 0)
  const txSpy = t.mock.method(db, 'transaction')

  assert.equal(await claimBudgets([{ name: 't8-a', limit: 1 }, { name: 't8-b', limit: 1 }], 3_600_000, now), null)
  assert.equal(await claimBudgets([{ name: 't8-a', limit: 1 }, { name: 't8-b', limit: 1 }], 3_600_000, now), 't8-a')

  // Extra releases clamp at zero.
  await releaseBudgets(['t8-a', 't8-b'], 3_600_000, now)
  await releaseBudgets(['t8-a', 't8-b'], 3_600_000, now)
  assert.equal(await claimBudgets([{ name: 't8-a', limit: 1 }, { name: 't8-b', limit: 1 }], 3_600_000, now), null)
  assert.equal(await claimBudgets([{ name: 't8-a', limit: 1 }, { name: 't8-b', limit: 1 }], 3_600_000, now), 't8-a')
  assert.equal(txSpy.mock.callCount(), 4)
})

test('a short RETURNING result rolls back even the successful budget insert', async (t) => {
  // Model a concurrent insert winning the submit slot after the statement snapshot.
  await db.exec(`
    CREATE FUNCTION skip_submit_slot() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.name = 'race-submit' THEN RETURN NULL; END IF;
      RETURN NEW;
    END $$;
  `)
  t.after(() => db.exec('DROP FUNCTION skip_submit_slot() CASCADE'))
  await db.exec(`
    CREATE TRIGGER skip_submit BEFORE INSERT ON budgets
      FOR EACH ROW EXECUTE FUNCTION skip_submit_slot();
  `)
  assert.equal(await claimBudgets([
    { name: 'race-submit', limit: 1 },
    { name: 'race', limit: 2 },
  ], 3_600_000, 0), 'race-submit')
  assert.equal(await db.one("SELECT used FROM budgets WHERE name = 'race'"), undefined)
})
