import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import * as v from 'valibot'
import { setupViteHubTest } from 'vite-hub/test'
import { useQueue } from 'vite-hub/queue'
import { blob } from 'vite-hub/blob'
import { setVisionVerdict } from '../../test/vision-model.ts'
import { db } from './db/vitehub.ts'
import { announcedProjects } from './extract.ts'
import { queryHits } from './hits-query.ts'
import { previewProject, reviewProject as review } from './review.ts'
import { queueProject as enqueue, SubmitSchema, type Submission, type publishSubmission } from './submit.ts'

const hub = setupViteHubTest()
const realFetch = globalThis.fetch
const page = { page: 1, q: '', sort: 'latest' } as const
const verdict = { safety: 'safe', capture: 'ok', category: 'docs', altText: 'A docs page' }
const submission = v.object({ domain: v.string(), submittedAt: v.number(), source: v.picklist(['form', 'bluesky']) })
const job = (index: number) => v.parse(submission, hub.jobs[index]?.payload)

// The in-memory Queue records sends, but has no Database outbox. Check the transaction here.
const dispatch: typeof publishSubmission = async (queue, payload, transaction) => {
  assert.ok(transaction)
  const [error] = await useQueue(queue).send(payload)
  if (error) throw error
}
const queueProject = (domain: string, source: Submission['source']) => enqueue(domain, source, dispatch)
const reviewProject = (payload: Submission) => review(payload, dispatch)

beforeEach(async () => {
  await hub.reset()
  await db.query('DELETE FROM fyi_projects')
  await db.query('DELETE FROM budgets')
  hub.setEnv({ AI_GATEWAY_API_KEY: 'test' })
  hub.setBrowser('capture', () => ({ image: new Uint8Array([0xFF, 0xD8, 0xFF]), pageText: 'Docs' }))
  setVisionVerdict(verdict)
  globalThis.fetch = async () => new Response('<title>Homemade &amp; 100%</title>', {
    headers: { 'Built-With': 'ViteHub', 'Content-Type': 'text/html' },
  })
})

afterEach(() => { globalThis.fetch = realFetch })

test('a shared project goes live only after both declaration and moderation', async () => {
  const post = { commit: { operation: 'create', record: { text: '#BuiltWithViteHub https://example.com' } } }
  for (const domain of announcedProjects([post])) await queueProject(domain, 'bluesky')
  await queueProject('example.com', 'form')
  assert.deepEqual(hub.jobs.map(row => row.queue), ['review'])
  assert.equal((await queryHits(page)).total, 0)

  await reviewProject(job(0))
  await reviewProject(job(0))
  assert.deepEqual(hub.jobs.map(row => row.queue), ['review', 'preview'])
  assert.equal((await queryHits(page)).total, 0)

  await previewProject(job(1))
  await previewProject(job(1))
  const { hits, total } = await queryHits(page)
  assert.equal(total, 1)
  assert.equal(hits[0]?.title, 'Homemade & 100%')
  assert.equal(hits[0]?.image.altText, 'A docs page')
  assert.ok(hits[0]?.image.screenshotKey)
  assert.equal(hub.browserRuns.length, 1)
  assert.equal((await queueProject('example.com', 'form')).status, 'recently-scanned')
  assert.equal((await queryHits({ ...page, q: 'HOME' })).total, 1)
  assert.equal((await queryHits({ ...page, q: '_' })).total, 0)
})

test('the gallery ignores legacy hits and rejects missing attribution without opening Chromium', async () => {
  await db.query(`INSERT INTO scans (domain, scanned_at, is_nuxt, confidence, signals)
    VALUES ('legacy.example', 100, true, 10, '[]')`)
  let calls = 0
  globalThis.fetch = async () => { calls++; return new Response('unrelated') }
  await reviewProject({ domain: 'legacy.example', submittedAt: 100, source: 'form' })
  assert.equal(calls, 0)
  await queueProject('example.com', 'form')
  await reviewProject(job(0))
  assert.equal(calls, 1)
  assert.equal(hub.jobs.length, 1)
  assert.equal(hub.browserRuns.length, 0)
  assert.equal((await queryHits(page)).total, 0)
  assert.ok(await db.one("SELECT 1 FROM scans WHERE domain = 'legacy.example'"))
})

test('a project without a safe verdict stays out of the gallery and Blob', async () => {
  setVisionVerdict({ ...verdict, safety: 'nsfw' })
  await queueProject('example.com', 'form')
  await reviewProject(job(0))
  await previewProject(job(1))
  assert.equal((await queryHits(page)).total, 0)
  const [, listed] = await blob.list()
  assert.deepEqual(listed?.items, [])
})

test('template projects can publish a domain without a model key', async () => {
  hub.setEnv({ AI_GATEWAY_API_KEY: '' })
  const { url } = await v.parseAsync(SubmitSchema, { url: 'https://www.example.com/docs' })
  await queueProject(url, 'form')
  await reviewProject(job(0))
  const { hits } = await queryHits(page)
  assert.equal(hits[0]?.domain, 'www.example.com')
  assert.equal(hits[0]?.title, null)
  assert.equal(hits[0]?.image.screenshotKey, null)
  assert.equal(hub.jobs.length, 1)
  assert.equal(hub.browserRuns.length, 0)
})

test('the Bluesky budget leaves room for the submit form', async () => {
  hub.setEnv({ MAX_FIREHOSE_DETECTS_PER_HOUR: '1', MAX_DETECTS_PER_HOUR: '2' })
  assert.equal((await queueProject('one.com', 'bluesky')).status, 'queued')
  assert.equal((await queueProject('two.com', 'bluesky')).status, 'busy')
  assert.equal((await queueProject('two.com', 'form')).status, 'queued')
  assert.equal((await queueProject('three.com', 'form')).status, 'busy')
  assert.equal(hub.jobs.length, 2)
})

test('two first submissions for the same project spend one review slot', async (t) => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  hub.setEnv({ MAX_DETECTS_PER_HOUR: '2' })
  await queueProject('one.com', 'form')

  // Simulate the second submission seeing no project before the first one committed.
  const transaction = db.transaction.bind(db)
  t.mock.method(db, 'transaction', (run: Parameters<typeof db.transaction>[0]) => transaction(async (tx) => {
    t.mock.method(tx, 'one', async () => undefined, { times: 1 })
    return run(tx)
  }), { times: 1 })
  assert.equal((await queueProject('one.com', 'form')).status, 'queued')
  assert.equal(hub.jobs.length, 1)
  assert.equal((await queueProject('two.com', 'form')).status, 'queued')
  assert.equal((await queueProject('three.com', 'form')).status, 'busy')
  assert.equal(hub.jobs.length, 2)
})

test('a failed dispatch rolls the submission and its budget back together', async () => {
  await assert.rejects(enqueue('example.com', 'form', async () => { throw new Error('unavailable') }), /unavailable/)
  assert.equal(await db.one('SELECT 1 FROM fyi_projects'), undefined)
  assert.equal(await db.one('SELECT 1 FROM budgets'), undefined)
})

test('only a public repository linking back to the submitted site gets a GitHub link', async () => {
  for (const [domain, repository, expected] of [
    ['docs.example.com', { private: false, homepage: 'https://docs.example.com/' }, 'org/project'],
    ['other.example.com', { private: false, homepage: 'https://docs.example.com/' }, null],
    ['private.example.com', { private: true, homepage: 'https://private.example.com/' }, null],
    ['missing.example.com', null, null],
  ] as const) {
    globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === 'https://api.github.com/repos/org/project')
        return repository ? Response.json(repository) : new Response(null, { status: 404 })
      return new Response('<a href="https://github.com/org/project">GitHub</a>', {
        headers: { 'Built-With': 'ViteHub', 'Content-Type': 'text/html' },
      })
    }
    const index = hub.jobs.length
    await queueProject(domain, 'form')
    await reviewProject(job(index))
    await previewProject(job(index + 1))
    const { hits } = await queryHits({ ...page, q: domain })
    assert.equal(hits[0]?.githubRepo, expected)
  }
})
