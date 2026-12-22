import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { setupViteHubTest } from 'vite-hub/test'
import { db } from './db/vitehub.ts'
import { HITS_MAX_PAGE, isCanonicalHitsQuery, parseHitsPage, queryHits } from './hits-query.ts'

const hub = setupViteHubTest()

beforeEach(async () => {
  await hub.reset()
  await db.query('DELETE FROM fyi_projects')
})

test('the hits page is a whole number from 1 to the cap', () => {
  assert.equal(parseHitsPage('3'), 3)
  assert.equal(parseHitsPage(undefined), 1)
  assert.equal(parseHitsPage('0'), 1)
  assert.equal(parseHitsPage('-2'), 1)
  assert.equal(parseHitsPage('1.5'), 1)
  assert.equal(parseHitsPage('abc'), 1)
  assert.equal(parseHitsPage(['2', '3']), 1)
  assert.equal(parseHitsPage('99999999'), HITS_MAX_PAGE)
  assert.equal(parseHitsPage('1e300'), HITS_MAX_PAGE)
})

test('only a canonical hits query may be cached', () => {
  const parsed = { page: '1', sort: 'latest', q: '' }
  assert.equal(isCanonicalHitsQuery({ page: '1', sort: 'latest' }, parsed), true)
  assert.equal(isCanonicalHitsQuery({}, parsed), true)
  assert.equal(isCanonicalHitsQuery({ q: '' }, parsed), true)
  assert.equal(isCanonicalHitsQuery({ version: 'invented' }, parsed), false)
  assert.equal(isCanonicalHitsQuery({ page: '01' }, parsed), false)
  assert.equal(isCanonicalHitsQuery({ q: 'nuxt' }, parsed), false)
  assert.equal(isCanonicalHitsQuery({ buster: '1' }, parsed), false)
})

test('queryHits paginates unfiltered and searched results including out-of-range pages', async () => {
  for (let i = 1; i <= 3; i++) {
    await db.query(
      `INSERT INTO fyi_projects (domain, submitted_at, status, title) VALUES ($1, $2, 'listed', $3)`,
      [`alpha-${i}.example`, 1000 + i, `Alpha Project ${i}`],
    )
  }
  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status, title) VALUES ('beta.example', 2000, 'listed', 'Beta Site')`,
  )
  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status, title) VALUES ('hidden.example', 3000, 'rejected', 'Alpha Hidden')`,
  )

  const latest = await queryHits({ page: 1, sort: 'latest', q: '' })
  assert.equal(latest.total, 4)
  assert.deepEqual(latest.hits.map(h => h.domain), ['beta.example', 'alpha-3.example', 'alpha-2.example', 'alpha-1.example'])

  const oldest = await queryHits({ page: 1, sort: 'oldest', q: '' })
  assert.deepEqual(oldest.hits.map(h => h.domain), ['alpha-1.example', 'alpha-2.example', 'alpha-3.example', 'beta.example'])

  const searched = await queryHits({ page: 1, sort: 'latest', q: 'ALPHA' })
  assert.equal(searched.total, 3)
  assert.equal(searched.pageCount, 1)
  assert.deepEqual(searched.hits.map(h => h.domain), ['alpha-3.example', 'alpha-2.example', 'alpha-1.example'])

  const pastEnd = await queryHits({ page: 2, sort: 'latest', q: 'alpha' })
  assert.equal(pastEnd.total, 3)
  assert.equal(pastEnd.pageCount, 1)
  assert.deepEqual(pastEnd.hits, [])

  const empty = await queryHits({ page: 1, sort: 'latest', q: 'missing' })
  assert.equal(empty.total, 0)
  assert.equal(empty.pageCount, 0)
  assert.deepEqual(empty.hits, [])
})

test('queryHits treats percent and underscore literally and maps screenshot metadata', async () => {
  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status, title, screenshot_key, alt_text)
     VALUES ('plain.example', 1000, 'listed', 'Plain Site', NULL, NULL),
            ('discount.example', 2000, 'listed', '50% off_sale', 'shots/discount.png', 'Discount hero')`,
  )

  const percent = await queryHits({ page: 1, sort: 'latest', q: '%' })
  assert.deepEqual(percent.hits.map(h => h.domain), ['discount.example'])
  assert.deepEqual(percent.hits[0]?.image, {
    screenshotKey: 'shots/discount.png',
    ogImageKey: null,
    nsfwLabel: 'safe',
    altText: 'Discount hero',
    captureQuality: 'ok',
  })

  const underscore = await queryHits({ page: 1, sort: 'latest', q: '_' })
  assert.deepEqual(underscore.hits.map(h => h.domain), ['discount.example'])

  const all = await queryHits({ page: 1, sort: 'oldest', q: '' })
  assert.deepEqual(all.hits[0]?.image, {
    screenshotKey: null,
    ogImageKey: null,
    nsfwLabel: null,
    altText: null,
    captureQuality: null,
  })
})
