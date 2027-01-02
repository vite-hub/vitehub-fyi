import assert from 'node:assert/strict'
import { test } from 'node:test'
import { H3, toResponse } from 'nitro/h3'
import {
  EDGE_CACHED_AT_HEADER,
  EDGE_CACHE_STATUS_HEADER,
  getDefaultEdgeCache,
  getRevalidatingCacheKeyUrl,
  handleEdgeCache,
  isCacheableResponse,
  isEdgeRevalidating,
  resolveCanonicalCacheTarget,
  type EdgeCacheStorage,
} from './edge-cache.ts'
import { CDN_CACHE, HITS_CACHE_MAX_AGE, HITS_CACHE_STALE_WHILE_REVALIDATE } from './hits-query.ts'

class MockEdgeCache implements EdgeCacheStorage {
  entries = new Map<string, { status: number, statusText: string, headers: [string, string][], body: Uint8Array }>()
  matchCalls = 0
  putCalls = 0
  failMatch = false
  failPut = false

  private keyOf(request: Request | string): string {
    return typeof request === 'string' ? request : request.url
  }

  async match(request: Request | string): Promise<Response | undefined> {
    this.matchCalls++
    if (this.failMatch) throw new Error('cache.match failed')
    const entry = this.entries.get(this.keyOf(request))
    if (!entry) return undefined
    return new Response(new Uint8Array(entry.body), {
      status: entry.status,
      statusText: entry.statusText,
      headers: entry.headers,
    })
  }

  async put(request: Request | string, response: Response): Promise<void> {
    this.putCalls++
    if (this.failPut) throw new Error('cache.put failed')
    const body = new Uint8Array(await response.arrayBuffer())
    this.entries.set(this.keyOf(request), {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers.entries()],
      body,
    })
  }
}

function createWaitUntil() {
  const pending: Promise<unknown>[] = []
  return {
    waitUntil: (promise: Promise<unknown>) => { pending.push(promise) },
    flush: async () => { await Promise.all(pending.splice(0)) },
    get count() { return pending.length },
  }
}

function htmlResponse(body: string, init?: ResponseInit): Response {
  const headers = new Headers(init?.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'text/html;charset=utf-8')
  return new Response(body, { status: init?.status ?? 200, headers })
}

function jsonResponse(data: unknown, init?: ResponseInit): Response {
  const headers = new Headers(init?.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json;charset=UTF-8')
  if (!headers.has('cache-control')) headers.set('cache-control', CDN_CACHE)
  return new Response(JSON.stringify(data), { status: init?.status ?? 200, headers })
}

test('resolveCanonicalCacheTarget normalizes equivalent canonical URLs to one cache key', () => {
  const rootVariants = [
    'https://fyi.vitehub.dev/',
    'https://fyi.vitehub.dev/?',
    'https://fyi.vitehub.dev/?page=1',
    'https://fyi.vitehub.dev/?sort=latest',
    'https://fyi.vitehub.dev/?page=1&sort=latest&q=',
    'https://fyi.vitehub.dev/?q=&sort=latest&page=1',
  ]
  for (const href of rootVariants) {
    const target = resolveCanonicalCacheTarget(new URL(href), 'GET')
    assert.deepEqual(target, {
      pathname: '/',
      method: 'GET',
      cacheKeyUrl: 'https://fyi.vitehub.dev/?page=1&sort=latest',
      page: 1,
      sort: 'latest',
    }, `expected canonical target for ${href}`)
  }

  assert.deepEqual(resolveCanonicalCacheTarget(new URL('https://fyi.vitehub.dev/api/hits?sort=oldest&page=2'), 'head'), {
    pathname: '/api/hits',
    method: 'HEAD',
    cacheKeyUrl: 'https://fyi.vitehub.dev/api/hits?page=2&sort=oldest',
    page: 2,
    sort: 'oldest',
  })
})

test('resolveCanonicalCacheTarget bypasses dirty queries, searches, other paths, and write methods', () => {
  const bypassed = [
    ['GET', 'https://fyi.vitehub.dev/?q=nuxt'],
    ['GET', 'https://fyi.vitehub.dev/?q=%20'],
    ['GET', 'https://fyi.vitehub.dev/?page=99999'],
    ['GET', 'https://fyi.vitehub.dev/?page=0'],
    ['GET', 'https://fyi.vitehub.dev/?page=01'],
    ['GET', 'https://fyi.vitehub.dev/?page=abc'],
    ['GET', 'https://fyi.vitehub.dev/?foo=bar'],
    ['GET', 'https://fyi.vitehub.dev/?sort=bogus'],
    ['GET', 'https://fyi.vitehub.dev/?page=1&page=1'],
    ['GET', 'https://fyi.vitehub.dev/?page=1&page=2'],
    ['GET', 'https://fyi.vitehub.dev/?__proto__=polluted'],
    ['GET', 'https://fyi.vitehub.dev/api/hits?q=vite'],
    ['GET', 'https://fyi.vitehub.dev/api/hits?utm_source=bluesky'],
    ['GET', 'https://fyi.vitehub.dev/api/submit'],
    ['GET', 'https://fyi.vitehub.dev/blobs/shot.png'],
    ['POST', 'https://fyi.vitehub.dev/'],
    ['POST', 'https://fyi.vitehub.dev/api/hits'],
    ['PUT', 'https://fyi.vitehub.dev/api/hits'],
  ] as const

  for (const [method, href] of bypassed) {
    assert.equal(resolveCanonicalCacheTarget(new URL(href), method), null, `expected bypass for ${method} ${href}`)
  }
})

test('without caches.default, canonical / HTML gets CDN Cache-Control and /api/hits passes through', async () => {
  const rootRes = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    fetchOrigin: async () => htmlResponse('<html>ok</html>'),
  })
  assert.ok(rootRes)
  assert.equal(rootRes.headers.get('cache-control'), CDN_CACHE)
  assert.equal(rootRes.headers.get(EDGE_CACHE_STATUS_HEADER), null)
  assert.equal(await rootRes.text(), '<html>ok</html>')

  const cookieRes = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    fetchOrigin: async () => htmlResponse('<html>priv</html>', { headers: { 'set-cookie': 'sid=1' } }),
  })
  assert.ok(cookieRes)
  assert.equal(cookieRes.headers.get('cache-control'), null)

  let apiOriginCalled = false
  const apiRes = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/api/hits'),
    method: 'GET',
    fetchOrigin: async () => {
      apiOriginCalled = true
      return jsonResponse({ hits: [] })
    },
  })
  assert.equal(apiRes, undefined)
  assert.equal(apiOriginCalled, false)
})

test('cold miss populates caches.default and equivalent canonical URLs serve fresh hits without hitting origin', async () => {
  const cache = new MockEdgeCache()
  const bg = createWaitUntil()
  let now = 1_700_000_000_000
  let originCalls = 0

  const first = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    now: () => now,
    fetchOrigin: async () => {
      originCalls++
      return htmlResponse(`<html>render-${originCalls}</html>`)
    },
  })
  assert.ok(first)
  assert.equal(originCalls, 1)
  assert.equal(first.headers.get(EDGE_CACHE_STATUS_HEADER), 'miss')
  assert.equal(first.headers.get('cache-control'), CDN_CACHE)
  assert.equal(first.headers.get(EDGE_CACHED_AT_HEADER), null)
  assert.equal(await first.text(), '<html>render-1</html>')

  await bg.flush()
  assert.equal(cache.putCalls, 1)
  assert.equal(cache.entries.size, 1)
  assert.ok(cache.entries.has('https://fyi.vitehub.dev/?page=1&sort=latest'))

  // Stored entry keeps full maxAge + SWR TTL so Cloudflare caches.default retains it through SWR.
  const stored = await cache.match('https://fyi.vitehub.dev/?page=1&sort=latest')
  assert.equal(stored?.headers.get('cache-control'), `public, max-age=${HITS_CACHE_MAX_AGE + HITS_CACHE_STALE_WHILE_REVALIDATE}`)

  now += 15_000
  const second = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/?page=1&sort=latest&q='),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    now: () => now,
    fetchOrigin: async () => {
      originCalls++
      return htmlResponse(`<html>render-${originCalls}</html>`)
    },
  })
  assert.ok(second)
  assert.equal(originCalls, 1)
  assert.equal(second.headers.get(EDGE_CACHE_STATUS_HEADER), 'hit')
  assert.equal(second.headers.get('cache-control'), CDN_CACHE)
  assert.equal(second.headers.get('age'), '15')
  assert.equal(second.headers.get(EDGE_CACHED_AT_HEADER), null)
  assert.equal(await second.text(), '<html>render-1</html>')
})

test('stale-while-revalidate serves stale immediately, deduplicates concurrent refreshes, and warms fresh cache', async () => {
  const cache = new MockEdgeCache()
  const bg = createWaitUntil()
  const inFlight = new Map<string, Promise<void>>()
  let now = 1_700_000_000_000
  let originCalls = 0
  let revalidateCalls = 0

  const cold = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/api/hits'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    inFlightRevalidations: inFlight,
    now: () => now,
    fetchOrigin: async () => {
      originCalls++
      return jsonResponse({ version: 1 })
    },
  })
  assert.equal(await cold?.text(), '{"version":1}')
  await bg.flush()

  // Advance into the stale window (45s > 30s, <= 330s).
  now += 45_000
  let releaseRevalidation!: () => void
  const gate = new Promise<void>(resolve => { releaseRevalidation = resolve })

  const staleResponses = await Promise.all(Array.from({ length: 10 }, () => handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/api/hits?page=1&sort=latest&q='),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    inFlightRevalidations: inFlight,
    now: () => now,
    fetchOrigin: async () => {
      originCalls++
      return jsonResponse({ version: 99 })
    },
    revalidate: async () => {
      revalidateCalls++
      await gate
      return jsonResponse({ version: 2 })
    },
  })))

  for (const res of staleResponses) {
    assert.ok(res)
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'stale')
    assert.equal(res.headers.get('cache-control'), CDN_CACHE)
    assert.equal(await res.text(), '{"version":1}')
  }
  assert.equal(originCalls, 1)
  assert.equal(revalidateCalls, 1)

  releaseRevalidation()
  await bg.flush()
  assert.equal(inFlight.size, 0)

  now += 1_000
  const refreshed = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/api/hits'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    inFlightRevalidations: inFlight,
    now: () => now,
    fetchOrigin: async () => {
      originCalls++
      return jsonResponse({ version: 3 })
    },
  })
  assert.ok(refreshed)
  assert.equal(refreshed.headers.get(EDGE_CACHE_STATUS_HEADER), 'hit')
  assert.equal(await refreshed.text(), '{"version":2}')
  assert.equal(originCalls, 1)
})

test('expired entries (> maxAge + SWR) and stale entries without waitUntil refresh synchronously', async () => {
  const cache = new MockEdgeCache()
  const bg = createWaitUntil()
  let now = 1_700_000_000_000

  await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    now: () => now,
    fetchOrigin: async () => htmlResponse('<html>v1</html>'),
  })
  await bg.flush()

  // Stale without waitUntil refreshes synchronously instead of serving stuck stale data.
  now += 40_000
  const syncStale = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    now: () => now,
    fetchOrigin: async () => htmlResponse('<html>v2</html>'),
  })
  assert.equal(syncStale?.headers.get(EDGE_CACHE_STATUS_HEADER), 'miss')
  assert.equal(await syncStale?.text(), '<html>v2</html>')

  // Beyond maxAge + SWR (331s) is treated as a full miss even with waitUntil.
  now += (HITS_CACHE_MAX_AGE + HITS_CACHE_STALE_WHILE_REVALIDATE + 1) * 1000
  const expired = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    now: () => now,
    fetchOrigin: async () => htmlResponse('<html>v3</html>'),
    revalidate: async () => {
      throw new Error('should not use SWR for expired entry')
    },
  })
  assert.equal(expired?.headers.get(EDGE_CACHE_STATUS_HEADER), 'miss')
  assert.equal(await expired?.text(), '<html>v3</html>')
})

test('HEAD misses never poison caches.default and HEAD hits serve empty body with headers', async () => {
  const cache = new MockEdgeCache()
  const bg = createWaitUntil()
  let originCalls = 0

  const headMiss = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'HEAD',
    cache,
    waitUntil: bg.waitUntil,
    fetchOrigin: async () => {
      originCalls++
      return new Response(null, { status: 200, headers: { 'content-type': 'text/html;charset=utf-8' } })
    },
  })
  await bg.flush()
  assert.equal(headMiss?.headers.get('cache-control'), CDN_CACHE)
  assert.equal(headMiss?.headers.get(EDGE_CACHE_STATUS_HEADER), 'miss')
  assert.equal(await headMiss?.text(), '')
  assert.equal(cache.entries.size, 0)

  const getMiss = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    fetchOrigin: async () => {
      originCalls++
      return htmlResponse('<html>full-body</html>')
    },
  })
  await bg.flush()
  assert.equal(await getMiss?.text(), '<html>full-body</html>')
  assert.equal(cache.entries.size, 1)

  const headHit = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'HEAD',
    cache,
    waitUntil: bg.waitUntil,
    fetchOrigin: async () => {
      originCalls++
      return htmlResponse('<html>unexpected</html>')
    },
  })
  assert.equal(originCalls, 2)
  assert.equal(headHit?.headers.get(EDGE_CACHE_STATUS_HEADER), 'hit')
  assert.equal(headHit?.headers.get('cache-control'), CDN_CACHE)
  assert.equal(await headHit?.text(), '')
})

test('errors, Set-Cookie, private/no-store, Vary: *, and mismatched content types are never cached', async () => {
  const cache = new MockEdgeCache()
  const bg = createWaitUntil()

  const nonCacheableCases: Array<{ url: string, response: () => Response }> = [
    { url: 'https://fyi.vitehub.dev/', response: () => htmlResponse('err', { status: 500 }) },
    { url: 'https://fyi.vitehub.dev/', response: () => htmlResponse('ok', { headers: { 'set-cookie': 'a=1' } }) },
    { url: 'https://fyi.vitehub.dev/', response: () => htmlResponse('ok', { headers: { 'cache-control': 'private, max-age=60' } }) },
    { url: 'https://fyi.vitehub.dev/', response: () => htmlResponse('ok', { headers: { 'cache-control': 'no-store' } }) },
    { url: 'https://fyi.vitehub.dev/', response: () => htmlResponse('ok', { headers: { vary: '*' } }) },
    { url: 'https://fyi.vitehub.dev/', response: () => new Response('plain', { status: 200, headers: { 'content-type': 'text/plain' } }) },
    { url: 'https://fyi.vitehub.dev/api/hits', response: () => jsonResponse({ err: true }, { status: 500 }) },
    { url: 'https://fyi.vitehub.dev/api/hits', response: () => jsonResponse({ ok: true }, { headers: { 'set-cookie': 'a=1' } }) },
    { url: 'https://fyi.vitehub.dev/api/hits', response: () => jsonResponse({ ok: true }, { headers: { 'cache-control': 'no-store' } }) },
    { url: 'https://fyi.vitehub.dev/api/hits', response: () => htmlResponse('<html>not-json</html>') },
  ]

  for (const tc of nonCacheableCases) {
    assert.equal(isCacheableResponse(new URL(tc.url).pathname as '/' | '/api/hits', tc.response()), false)
    const res = await handleEdgeCache({
      url: new URL(tc.url),
      method: 'GET',
      cache,
      waitUntil: bg.waitUntil,
      fetchOrigin: async () => tc.response(),
    })
    assert.ok(res)
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), null)
  }

  await bg.flush()
  assert.equal(cache.entries.size, 0)
  assert.equal(cache.putCalls, 0)
})

test('caches.default match and put errors fall through cleanly to origin', async () => {
  const cache = new MockEdgeCache()
  cache.failMatch = true
  cache.failPut = true
  const bg = createWaitUntil()

  const res = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    fetchOrigin: async () => htmlResponse('<html>origin-ok</html>'),
  })
  await bg.flush()

  assert.ok(res)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), CDN_CACHE)
  assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'miss')
  assert.equal(await res.text(), '<html>origin-ok</html>')
})

test('integrates cleanly with H3 middleware chain and preserves outer route-rule headers', async () => {
  const cache = new MockEdgeCache()
  const bg = createWaitUntil()
  let apiCalls = 0

  const app = new H3()
  app.use(async (event, next) => {
    const result = await next()
    if (event.url.pathname.startsWith('/api/')) {
      event.res.headers.set('x-robots-tag', 'noindex')
    }
    return result
  })
  app.use(async (event, next) => {
    const response = await handleEdgeCache({
      url: event.url,
      method: event.req.method,
      cache,
      waitUntil: bg.waitUntil,
      fetchOrigin: async () => toResponse(await next(), event, event.app?.config),
    })
    return response ?? next()
  })
  app.get('/api/hits', (event) => {
    apiCalls++
    const q = event.url.searchParams.get('q') ?? ''
    event.res.headers.set('cache-control', q ? 'no-store' : CDN_CACHE)
    return { total: 1, q, call: apiCalls }
  })

  const miss = await app.fetch(new Request('https://fyi.vitehub.dev/api/hits'))
  await bg.flush()
  assert.equal(miss.headers.get('x-robots-tag'), 'noindex')
  assert.equal(miss.headers.get('cache-control'), CDN_CACHE)
  assert.equal(miss.headers.get(EDGE_CACHE_STATUS_HEADER), 'miss')
  assert.deepEqual(await miss.json(), { total: 1, q: '', call: 1 })

  const hit = await app.fetch(new Request('https://fyi.vitehub.dev/api/hits?page=1&sort=latest&q='))
  assert.equal(hit.headers.get('x-robots-tag'), 'noindex')
  assert.equal(hit.headers.get('cache-control'), CDN_CACHE)
  assert.equal(hit.headers.get(EDGE_CACHE_STATUS_HEADER), 'hit')
  assert.deepEqual(await hit.json(), { total: 1, q: '', call: 1 })
  assert.equal(apiCalls, 1)

  const search = await app.fetch(new Request('https://fyi.vitehub.dev/api/hits?q=nuxt'))
  assert.equal(search.headers.get('x-robots-tag'), 'noindex')
  assert.equal(search.headers.get('cache-control'), 'no-store')
  assert.equal(search.headers.get(EDGE_CACHE_STATUS_HEADER), null)
  assert.deepEqual(await search.json(), { total: 1, q: 'nuxt', call: 2 })
  assert.equal(cache.entries.size, 1)
})

test('failed background revalidation leaves existing cached entry intact', async () => {
  const cache = new MockEdgeCache()
  const bg = createWaitUntil()
  let now = 1_700_000_000_000

  await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    now: () => now,
    fetchOrigin: async () => htmlResponse('<html>good-v1</html>'),
  })
  await bg.flush()

  now += 45_000
  const stale = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    now: () => now,
    fetchOrigin: async () => htmlResponse('<html>unexpected</html>'),
    revalidate: async () => htmlResponse('<html>error</html>', { status: 500 }),
  })
  assert.equal(stale?.headers.get(EDGE_CACHE_STATUS_HEADER), 'stale')
  assert.equal(await stale?.text(), '<html>good-v1</html>')
  await bg.flush()

  const stored = await cache.match('https://fyi.vitehub.dev/?page=1&sort=latest')
  assert.equal(await stored?.text(), '<html>good-v1</html>')
})

test('200 text/html with Cache-Control: no-store keeps no-store, is not cached, and preserves good HTML on SWR refresh', async () => {
  const ssrErrorFallback = () => htmlResponse('<html>Couldn’t load the gallery</html>', {
    status: 200,
    headers: { 'cache-control': 'no-store' },
  })

  // Without caches.default, no-store is preserved instead of being overwritten with CDN_CACHE.
  const withoutCache = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    fetchOrigin: async () => ssrErrorFallback(),
  })
  assert.ok(withoutCache)
  assert.equal(withoutCache.status, 200)
  assert.equal(withoutCache.headers.get('cache-control'), 'no-store')
  assert.equal(withoutCache.headers.get(EDGE_CACHE_STATUS_HEADER), null)
  assert.equal(await withoutCache.text(), '<html>Couldn’t load the gallery</html>')

  // Cold miss with caches.default does not cache and preserves Cache-Control: no-store.
  const cache = new MockEdgeCache()
  const bg = createWaitUntil()
  let now = 1_700_000_000_000

  const coldError = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    now: () => now,
    fetchOrigin: async () => ssrErrorFallback(),
  })
  await bg.flush()
  assert.ok(coldError)
  assert.equal(coldError.status, 200)
  assert.equal(coldError.headers.get('cache-control'), 'no-store')
  assert.equal(coldError.headers.get(EDGE_CACHE_STATUS_HEADER), null)
  assert.equal(cache.entries.size, 0)
  assert.equal(cache.putCalls, 0)

  // Seed a good HTML entry, then revalidate with a 200 text/html no-store fallback.
  const seeded = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    now: () => now,
    fetchOrigin: async () => htmlResponse('<html>good-gallery</html>'),
  })
  await bg.flush()
  assert.equal(await seeded?.text(), '<html>good-gallery</html>')
  assert.equal(cache.putCalls, 1)

  now += 45_000
  const stale = await handleEdgeCache({
    url: new URL('https://fyi.vitehub.dev/'),
    method: 'GET',
    cache,
    waitUntil: bg.waitUntil,
    now: () => now,
    fetchOrigin: async () => htmlResponse('<html>unexpected</html>'),
    revalidate: async () => ssrErrorFallback(),
  })
  assert.equal(stale?.headers.get(EDGE_CACHE_STATUS_HEADER), 'stale')
  assert.equal(await stale?.text(), '<html>good-gallery</html>')
  await bg.flush()

  assert.equal(cache.putCalls, 1)
  const stored = await cache.match('https://fyi.vitehub.dev/?page=1&sort=latest')
  assert.equal(await stored?.text(), '<html>good-gallery</html>')
})

test('getDefaultEdgeCache returns caches.default when available and undefined otherwise', () => {
  const original = (globalThis as { caches?: unknown }).caches
  try {
    ;(globalThis as { caches?: unknown }).caches = undefined
    assert.equal(getDefaultEdgeCache(), undefined)

    const mockCache = new MockEdgeCache()
    ;(globalThis as { caches?: unknown }).caches = { default: mockCache }
    assert.equal(getDefaultEdgeCache(), mockCache)
  } finally {
    ;(globalThis as { caches?: unknown }).caches = original
  }
})

test('SWR revalidation of / bypasses stale /api/hits edge and memory caches and refreshes both synchronously', async () => {
  const cache = new MockEdgeCache()
  const bg = createWaitUntil()
  const inFlight = new Map<string, Promise<void>>()
  let now = 1_700_000_000_000
  let dbVersion = 1
  let apiOriginCalls = 0
  let cachedHitsEntry: { at: number, value: { version: number } } | null = null

  const app = new H3()
  app.use(async (event, next) => {
    const target = resolveCanonicalCacheTarget(event.url, event.req.method)
    if (!target || getRevalidatingCacheKeyUrl() === target.cacheKeyUrl) {
      return next()
    }
    const response = await handleEdgeCache({
      url: event.url,
      method: event.req.method,
      cache,
      waitUntil: bg.waitUntil,
      inFlightRevalidations: inFlight,
      now: () => now,
      fetchOrigin: async () => toResponse(await next(), event, event.app?.config),
      revalidate: async (cacheKeyUrl) => app.fetch(new Request(cacheKeyUrl, { method: 'GET' })),
    })
    return response ?? next()
  })

  app.get('/api/hits', (event) => {
    event.res.headers.set('cache-control', CDN_CACHE)
    if (!isEdgeRevalidating() && cachedHitsEntry && now - cachedHitsEntry.at < HITS_CACHE_MAX_AGE * 1000) {
      return cachedHitsEntry.value
    }
    apiOriginCalls++
    const fresh = { version: dbVersion }
    cachedHitsEntry = { at: now, value: fresh }
    return fresh
  })

  app.get('/', async () => {
    // Mirrors Nuxt SSR internal $fetch('/api/hits'), which creates a fresh Request object.
    const apiRes = await app.fetch(new Request('https://fyi.vitehub.dev/api/hits?page=1&sort=latest&q='))
    const data = await apiRes.json() as { version: number }
    return htmlResponse(`<html>v${data.version}</html>`)
  })

  assert.equal(isEdgeRevalidating(), false)

  // Cold miss populates both / and /api/hits with v1.
  const cold = await app.fetch(new Request('https://fyi.vitehub.dev/'))
  assert.equal(cold.headers.get(EDGE_CACHE_STATUS_HEADER), 'miss')
  assert.equal(await cold.text(), '<html>v1</html>')
  await bg.flush()
  assert.equal(apiOriginCalls, 1)

  // Simulate in-memory cachedHits still warm at t=45s (populated at t=20s) while DB moves to v2.
  cachedHitsEntry = { at: now + 20_000, value: { version: 1 } }
  dbVersion = 2
  now += 45_000

  // Stale request to / serves v1 immediately and triggers background SWR revalidation.
  const stale = await app.fetch(new Request('https://fyi.vitehub.dev/'))
  assert.equal(stale.headers.get(EDGE_CACHE_STATUS_HEADER), 'stale')
  assert.equal(await stale.text(), '<html>v1</html>')
  await bg.flush()

  assert.equal(isEdgeRevalidating(), false)
  assert.equal(apiOriginCalls, 2)

  // Both / and /api/hits in caches.default must now serve fresh v2 as cache hits.
  now += 1_000
  const refreshedRoot = await app.fetch(new Request('https://fyi.vitehub.dev/'))
  assert.equal(refreshedRoot.headers.get(EDGE_CACHE_STATUS_HEADER), 'hit')
  assert.equal(await refreshedRoot.text(), '<html>v2</html>')

  const refreshedApi = await app.fetch(new Request('https://fyi.vitehub.dev/api/hits'))
  assert.equal(refreshedApi.headers.get(EDGE_CACHE_STATUS_HEADER), 'hit')
  assert.deepEqual(await refreshedApi.json(), { version: 2 })
  assert.equal(apiOriginCalls, 2)
})
