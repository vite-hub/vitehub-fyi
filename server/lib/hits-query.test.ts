import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { setupViteHubTest } from 'vite-hub/test'
import { db } from './db/vitehub.ts'
import { CDN_CACHE, HITS_CACHE_MAX_AGE, HITS_MAX_PAGE, isCanonicalHitsQuery, normalizeHitsQuery, parseHitsPage, queryHits } from './hits-query.ts'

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

test('oldest sort breaks timestamp ties in reverse domain order to match the published index backward', async () => {
  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status, title) VALUES
      ('a.example', 1000, 'listed', 'Tie Match A'),
      ('b.example', 1000, 'listed', 'Tie Match B'),
      ('c.example', 1000, 'listed', 'Tie Match C'),
      ('d.example', 2000, 'listed', 'Tie Match D'),
      ('e.example', 2000, 'listed', 'Tie Match E')`,
  )

  const latest = await queryHits({ page: 1, sort: 'latest', q: '' })
  assert.deepEqual(latest.hits.map(h => h.domain), ['d.example', 'e.example', 'a.example', 'b.example', 'c.example'])

  const oldest = await queryHits({ page: 1, sort: 'oldest', q: '' })
  assert.deepEqual(oldest.hits.map(h => h.domain), [...latest.hits.map(h => h.domain)].reverse())

  const latestSearch = await queryHits({ page: 1, sort: 'latest', q: 'tie match' })
  const oldestSearch = await queryHits({ page: 1, sort: 'oldest', q: 'tie match' })
  assert.deepEqual(oldestSearch.hits.map(h => h.domain), [...latestSearch.hits.map(h => h.domain)].reverse())
})

test('deep pagination across the deferred-join threshold matches the exact global order including timestamp ties', async () => {
  const total = 500
  const domains: string[] = []
  const timestamps: number[] = []
  for (let i = 1; i <= total; i++) {
    domains.push(`site-${String(i).padStart(4, '0')}.example`)
    // Group rows in buckets of 10 so timestamp ties straddle the page 19 -> page 20 boundary (row 456).
    timestamps.push(1_000_000 + Math.floor((i - 1) / 10) * 1000)
  }
  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status, title)
     SELECT d, t, 'listed', 'Site ' || d
     FROM unnest($1::text[], $2::bigint[]) AS rows(d, t)`,
    [domains, timestamps],
  )

  const expectedLatest = domains
    .map((domain, i) => ({ domain, ts: timestamps[i]! }))
    .sort((a, b) => (b.ts - a.ts) || a.domain.localeCompare(b.domain))
    .map(r => r.domain)
  const expectedOldest = [...expectedLatest].reverse()

  for (const [sort, expected] of [['latest', expectedLatest], ['oldest', expectedOldest]] as const) {
    const p19 = await queryHits({ page: 19, sort, q: '' })
    const p20 = await queryHits({ page: 20, sort, q: '' })
    const p21 = await queryHits({ page: 21, sort, q: '' })
    const pastEnd = await queryHits({ page: 1000, sort, q: '' })

    assert.equal(p19.total, total)
    assert.equal(p20.total, total)
    assert.equal(p21.total, total)
    assert.equal(p20.pageCount, Math.ceil(total / 24))
    assert.deepEqual(p19.hits.map(h => h.domain), expected.slice(18 * 24, 19 * 24))
    assert.deepEqual(p20.hits.map(h => h.domain), expected.slice(19 * 24, 20 * 24))
    assert.deepEqual(p21.hits.map(h => h.domain), expected.slice(20 * 24))
    assert.deepEqual(pastEnd.hits, [])
    assert.equal(pastEnd.total, total)
  }
})

test('normalizeHitsQuery produces canonical cacheable parameters for dirty non-search URLs', () => {
  const dirtyNonSearch = [
    { page: '99999' },
    { page: '-1' },
    { page: '0' },
    { page: '1.5' },
    { page: 'Infinity' },
    { page: '1e300' },
    { page: 'abc' },
    { page: ['2', '3'] },
    { q: '   ' },
    { q: '\t\n\u0000' },
    { page: '99999', sort: 'invalid', q: '  ' },
    { page: '2', sort: 'oldest', utm_source: 'bluesky' },
  ]

  for (const input of dirtyNonSearch) {
    const normalized = normalizeHitsQuery(input)
    const serialized = { page: String(normalized.page), sort: normalized.sort, q: normalized.q }
    assert.equal(
      isCanonicalHitsQuery(serialized, { page: String(normalized.page), sort: normalized.sort, q: '' }),
      true,
      `expected canonical query for ${JSON.stringify(input)}`,
    )
  }

  assert.deepEqual(normalizeHitsQuery({ page: '99999', sort: 'oldest', q: '  nuxt\t ' }), {
    page: HITS_MAX_PAGE,
    sort: 'oldest',
    q: 'nuxt',
  })
  const searchSerialized = { page: '1', sort: 'latest', q: normalizeHitsQuery({ q: '  nuxt ' }).q }
  assert.equal(isCanonicalHitsQuery(searchSerialized, { page: '1', sort: 'latest', q: '' }), false)
  assert.equal(HITS_CACHE_MAX_AGE, 30)
  assert.match(CDN_CACHE, /s-maxage=30\b/)
})

test('fyi_stats listed_count trigger stays exact across insert, status transitions, upsert, delete, and empty table', async () => {
  const empty = await queryHits({ page: 1, sort: 'latest', q: '' })
  assert.equal(empty.total, 0)
  assert.equal(empty.pageCount, 0)
  assert.deepEqual(empty.hits, [])

  const pastEndEmpty = await queryHits({ page: 5, sort: 'latest', q: '' })
  assert.equal(pastEndEmpty.total, 0)
  assert.deepEqual(pastEndEmpty.hits, [])

  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status, title) VALUES
      ('one.example', 1000, 'pending', 'One'),
      ('two.example', 2000, 'listed', 'Two'),
      ('three.example', 3000, 'rejected', 'Three')`,
  )
  assert.equal((await queryHits({ page: 1, sort: 'latest', q: '' })).total, 1)

  // pending -> preview -> listed
  await db.query(`UPDATE fyi_projects SET status = 'preview' WHERE domain = 'one.example'`)
  assert.equal((await queryHits({ page: 1, sort: 'latest', q: '' })).total, 1)

  await db.query(`UPDATE fyi_projects SET status = 'listed' WHERE domain = 'one.example'`)
  assert.equal((await queryHits({ page: 1, sort: 'latest', q: '' })).total, 2)

  // Updating non-status column or same status leaves count unchanged.
  await db.query(`UPDATE fyi_projects SET title = 'One Updated' WHERE domain = 'one.example'`)
  await db.query(`UPDATE fyi_projects SET status = 'listed' WHERE domain = 'one.example'`)
  assert.equal((await queryHits({ page: 1, sort: 'latest', q: '' })).total, 2)

  // listed -> rejected -> listed
  await db.query(`UPDATE fyi_projects SET status = 'rejected' WHERE domain = 'one.example'`)
  assert.equal((await queryHits({ page: 1, sort: 'latest', q: '' })).total, 1)

  await db.query(`UPDATE fyi_projects SET status = 'listed' WHERE domain = 'one.example'`)
  assert.equal((await queryHits({ page: 1, sort: 'latest', q: '' })).total, 2)

  // ON CONFLICT DO UPDATE transitioning listed -> pending decrements count.
  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status) VALUES ('two.example', 4000, 'pending')
     ON CONFLICT (domain) DO UPDATE SET submitted_at = EXCLUDED.submitted_at, status = EXCLUDED.status`,
  )
  assert.equal((await queryHits({ page: 1, sort: 'latest', q: '' })).total, 1)

  // Out-of-range page still returns exact total with empty hits.
  const pastEnd = await queryHits({ page: 2, sort: 'latest', q: '' })
  assert.equal(pastEnd.total, 1)
  assert.equal(pastEnd.pageCount, 1)
  assert.deepEqual(pastEnd.hits, [])

  // Deleting a non-listed row does not change listed_count; deleting a listed row decrements it.
  await db.query(`DELETE FROM fyi_projects WHERE domain = 'three.example'`)
  assert.equal((await queryHits({ page: 1, sort: 'latest', q: '' })).total, 1)

  await db.query(`DELETE FROM fyi_projects WHERE domain = 'one.example'`)
  assert.equal((await queryHits({ page: 1, sort: 'latest', q: '' })).total, 0)
})

test('queryHits LIKE search escapes backslash, percent, and underscore and does not match across domain and title', async () => {
  await db.query(
    `INSERT INTO fyi_projects (domain, submitted_at, status, title) VALUES
      ('foo.com', 1000, 'listed', 'bar'),
      ('slash.example', 2000, 'listed', 'C:\\Users\\100%_raw'),
      ('plain.example', 3000, 'listed', 'Users 100 raw'),
      ('notitle.example', 4000, 'listed', NULL)`,
  )

  // Must not match across the domain/title boundary ('foo.com' + ' ' + 'bar').
  const crossField = await queryHits({ page: 1, sort: 'latest', q: 'com b' })
  assert.equal(crossField.total, 0)
  assert.deepEqual(crossField.hits, [])

  const backslash = await queryHits({ page: 1, sort: 'latest', q: '\\' })
  assert.deepEqual(backslash.hits.map(h => h.domain), ['slash.example'])

  const combined = await queryHits({ page: 1, sort: 'latest', q: '\\100%_' })
  assert.deepEqual(combined.hits.map(h => h.domain), ['slash.example'])

  const nullTitleDomainMatch = await queryHits({ page: 1, sort: 'latest', q: 'notitle' })
  assert.deepEqual(nullTitleDomainMatch.hits.map(h => h.domain), ['notitle.example'])
})

test('queryHits uses database case folding for both the title and search pattern', async () => {
  await db.query("INSERT INTO fyi_projects (domain, submitted_at, status, title) VALUES ('city.example', 1000, 'listed', 'İstanbul')")
  const result = await queryHits({ page: 1, sort: 'latest', q: 'İstanbul' })
  assert.deepEqual(result.hits.map(h => h.domain), ['city.example'])
})
