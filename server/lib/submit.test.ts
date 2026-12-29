import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import * as v from 'valibot'
import { setupViteHubTest } from 'vite-hub/test'
import { sanitizeSearchTerm } from '#shared/utils/search-term'
import { config } from './config.ts'
import { db } from './db/vitehub.ts'
import { queueProject, SubmitSchema, type Submission, type publishSubmission } from './submit.ts'

const hub = setupViteHubTest()

beforeEach(async () => {
  await hub.reset()
  await db.query('DELETE FROM fyi_projects')
  await db.query('DELETE FROM budgets')
})

test('SubmitSchema normalizes trimmed URLs and bare hostnames', async () => {
  assert.deepEqual(await v.parseAsync(SubmitSchema, { url: '  https://WWW.Example.com/docs?ref=1  ' }), {
    url: 'www.example.com',
  })
  assert.deepEqual(await v.parseAsync(SubmitSchema, { url: '  app.example.org/path  ' }), {
    url: 'app.example.org',
  })
})

test('SubmitSchema rejects empty, oversized, invalid, and skip-listed inputs with clear messages', async () => {
  const cases: Array<[string, string]> = [
    ['   ', 'Enter your site’s domain or URL.'],
    [`https://example.com/${'a'.repeat(500)}`, 'Enter just the domain or a URL of 512 characters or fewer.'],
    ['http://192.168.1.1', 'Enter a public site address like example.com.'],
    ['ftp://example.com', 'Enter a public site address like example.com.'],
    ['https://example.com:8080', 'Enter a public site address like example.com.'],
    ['https://youtube.com/watch?v=1', 'We can’t list this domain. Enter the address of your own site.'],
    ['https://m.youtube.com/watch?v=1', 'We can’t list this domain. Enter the address of your own site.'],
  ]

  for (const [input, message] of cases) {
    const parsed = await v.safeParseAsync(SubmitSchema, { url: input })
    assert.equal(parsed.success, false, `expected failure for ${input}`)
    assert.equal(parsed.issues[0]?.message, message, `unexpected message for ${input}`)
  }
})

test('sanitizeSearchTerm clamps length, strips ASCII control characters, and rejects non-strings', () => {
  assert.equal(sanitizeSearchTerm(null), '')
  assert.equal(sanitizeSearchTerm(undefined), '')
  assert.equal(sanitizeSearchTerm(42), '')
  assert.equal(sanitizeSearchTerm(['nuxt']), '')
  assert.equal(sanitizeSearchTerm('  \u0000nu\txt\r\n\u001f\u007f  '), 'nuxt')
  assert.equal(sanitizeSearchTerm('a'.repeat(120)).length, 100)
  assert.equal(sanitizeSearchTerm(`${'x'.repeat(98)}  tail`), 'x'.repeat(98))
})

test('queueProject uses a lock-free fast path without opening a transaction for duplicate, recently-scanned, and busy submits', async (t) => {
  const now = Date.UTC(2026, 11, 6, 12, 0)
  t.mock.method(Date, 'now', () => now)
  hub.setEnv({ MAX_DETECTS_PER_HOUR: '1', MAX_FIREHOSE_DETECTS_PER_HOUR: '1' })

  const published: Submission[] = []
  const publish: typeof publishSubmission = async (_queue, payload, transaction) => {
    assert.ok(transaction)
    published.push(payload)
  }

  // Seed recent listed, pending and rejected sites, and spend the hourly review budget.
  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status, title) VALUES
      ('listed.example', $1, 'listed', 'Listed Site'),
      ('pending.example', $1, 'pending', NULL),
      ('rejected.example', $1, 'rejected', NULL)`,
    [now],
  )
  assert.equal((await queueProject('seed.example', 'form', publish)).status, 'queued')
  assert.equal(published.length, 1)

  const txSpy = t.mock.method(db, 'transaction')
  assert.deepEqual(await queueProject('listed.example', 'form', publish), {
    domain: 'listed.example',
    status: 'recently-scanned',
    scannedAt: now,
  })
  assert.deepEqual(await queueProject('pending.example', 'bluesky', publish), {
    domain: 'pending.example',
    status: 'queued',
    scannedAt: null,
  })
  assert.equal((await queueProject('rejected.example', 'form', publish)).status, 'cooldown')
  assert.deepEqual(await queueProject('fresh-busy.example', 'form', publish), {
    domain: 'fresh-busy.example',
    status: 'busy',
    scannedAt: null,
  })
  assert.equal(txSpy.mock.callCount(), 0)
  assert.equal(published.length, 1)
  assert.equal(await db.one(`SELECT 1 FROM fyi_projects WHERE domain = 'fresh-busy.example'`), undefined)
})

test('queueProject handles concurrent duplicate races inside the transaction without spending budget or publishing twice', async (t) => {
  const now = Date.UTC(2026, 11, 6, 13, 0)
  t.mock.method(Date, 'now', () => now)
  hub.setEnv({ MAX_DETECTS_PER_HOUR: '2' })

  const published: Submission[] = []
  const publish: typeof publishSubmission = async (_queue, payload, transaction) => {
    assert.ok(transaction)
    published.push(payload)
  }

  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status, title) VALUES
      ('raced-pending.example', $1, 'pending', NULL),
      ('raced-listed.example', $1, 'listed', 'Already Listed')`,
    [now],
  )

  // Bypass the fast-path read to force both calls through the transactional CTE.
  t.mock.method(db, 'one', async () => undefined, { times: 2 })

  assert.deepEqual(await queueProject('raced-pending.example', 'form', publish), {
    domain: 'raced-pending.example',
    status: 'queued',
    scannedAt: null,
  })
  assert.deepEqual(await queueProject('raced-listed.example', 'form', publish), {
    domain: 'raced-listed.example',
    status: 'recently-scanned',
    scannedAt: now,
  })
  assert.equal(published.length, 0)
  assert.equal(await db.one('SELECT 1 FROM budgets'), undefined)
})

test('queueProject rolls back fyi_projects when the budget is exhausted mid-transaction', async (t) => {
  const now = Date.UTC(2026, 11, 6, 14, 0)
  t.mock.method(Date, 'now', () => now)
  hub.setEnv({ MAX_DETECTS_PER_HOUR: '1' })

  const published: Submission[] = []
  const publish: typeof publishSubmission = async (_queue, payload, transaction) => {
    assert.ok(transaction)
    published.push(payload)
  }

  // Spend the single hourly review slot and seed an old listed project eligible for rescan.
  const oldTime = now - config.rescanAfterMs - 1000
  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status, title) VALUES ('old-listed.example', $1, 'listed', 'Keep Me')`,
    [oldTime],
  )
  assert.equal((await queueProject('first.example', 'form', publish)).status, 'queued')
  assert.equal(published.length, 1)

  // Bypass the fast-path read so both fresh and rescan attempts hit the transactional CTE while budget is full.
  t.mock.method(db, 'one', async () => undefined, { times: 2 })

  assert.deepEqual(await queueProject('brand-new.example', 'form', publish), {
    domain: 'brand-new.example',
    status: 'busy',
    scannedAt: null,
  })
  assert.deepEqual(await queueProject('old-listed.example', 'form', publish), {
    domain: 'old-listed.example',
    status: 'busy',
    scannedAt: null,
  })
  assert.equal(published.length, 1)

  // Fresh domain must not be left stuck as pending, and old listed row must remain intact.
  assert.equal(await db.one(`SELECT 1 FROM fyi_projects WHERE domain = 'brand-new.example'`), undefined)
  const oldRow = await db.one<{ status: string, submitted_at: number, title: string }>(
    `SELECT status, submitted_at::float8, title FROM fyi_projects WHERE domain = 'old-listed.example'`,
  )
  assert.deepEqual(oldRow, { status: 'listed', submitted_at: oldTime, title: 'Keep Me' })
})

test('queueProject allows rescanning expired listed and rejected domains', async (t) => {
  const now = Date.UTC(2026, 11, 6, 15, 0)
  t.mock.method(Date, 'now', () => now)
  hub.setEnv({ MAX_DETECTS_PER_HOUR: '5' })

  const published: Submission[] = []
  const publish: typeof publishSubmission = async (_queue, payload, transaction) => {
    assert.ok(transaction)
    published.push(payload)
  }

  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status) VALUES
      ('expired-listed.example', $1, 'listed'),
      ('expired-rejected.example', $2, 'rejected')`,
    [now - config.rescanAfterMs, now - 60 * 60 * 1000],
  )

  assert.equal((await queueProject('expired-listed.example', 'form', publish)).status, 'queued')
  assert.equal((await queueProject('expired-rejected.example', 'form', publish)).status, 'queued')
  assert.deepEqual(published.map(p => p.domain), ['expired-listed.example', 'expired-rejected.example'])
})
