import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { readDeclaration, resetGithubRepoCache } from './html.ts'

const realFetch = globalThis.fetch
const realDateNow = Date.now
const realGithubToken = process.env.GITHUB_TOKEN
afterEach(() => {
  globalThis.fetch = realFetch
  Date.now = realDateNow
  if (realGithubToken === undefined) delete process.env.GITHUB_TOKEN
  else process.env.GITHUB_TOKEN = realGithubToken
  resetGithubRepoCache()
})

const HTML_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Built-With': 'ViteHub' }

test('only the exact attribution on a successful HTML response counts', async () => {
  let calls = 0
  for (const [status, type, value] of [
    [200, 'text/html', ''],
    [200, 'text/html', 'ViteHub/1'],
    [200, 'text/html', 'Other, ViteHub'],
    [404, 'text/html', 'ViteHub'],
    [200, 'application/json', 'ViteHub'],
  ] as const) {
    globalThis.fetch = async () => {
      calls++
      return new Response('Built-With: ViteHub', { status, headers: { 'content-type': type, 'built-with': value } })
    }
    assert.equal(await readDeclaration('example.com'), null)
  }
  assert.equal(calls, 5)
})

test('the title is decoded only for attributed pages', async () => {
  globalThis.fetch = async () => new Response('<title>Fish &amp; Chips &mdash; Home</title>', {
    headers: HTML_HEADERS,
  })
  assert.deepEqual(await readDeclaration('example.com'), { title: 'Fish & Chips — Home', githubRepo: null })
})

test('title and GitHub link matching handles case, attributes, quotes, trailing slash and length caps', async () => {
  const cases: Array<{ html: string, title: string | null, repo: string | null }> = [
    {
      html: `<titles>Ignored</titles><TITLE lang="en">  ${'a'.repeat(296)}  </TITLE><abbr href="https://github.com/wrong/repo"></abbr><A data-href="https://github.com/wrong/two" rel="noopener"\tHREF='HTTPS://GITHUB.COM/Org-1/Repo.js/'>Code</A>`,
      title: 'a'.repeat(296),
      repo: 'Org-1/Repo.js',
    },
    {
      html: `<title>${'a'.repeat(301)}</title><title>Fallback &amp; Co</title><a href="https://github.com/org/repo/issues">Issues</a><a\nhref="https://github.com/org/repo">Repo</a>`,
      title: 'Fallback & Co',
      repo: 'org/repo',
    },
    {
      html: '<title>   </title><title>Second</title><a href="https://github.com/org.bad/repo">Bad</a>',
      title: null,
      repo: null,
    },
  ]

  for (const tc of cases) {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://api.github.com/repos/')) {
        return Response.json({ private: false, homepage: 'https://example.com/' })
      }
      return new Response(tc.html, { headers: HTML_HEADERS })
    }) as typeof fetch
    assert.deepEqual(await readDeclaration('example.com'), { title: tc.title, githubRepo: tc.repo })
  }
})

test('malformed 128 KB HTML scans in linear time without regex backtracking', async () => {
  const payloads = [
    '<title '.repeat(18000),
    '<a '.repeat(42000),
    '<a x>'.repeat(25000),
    '<title '.repeat(8000) + '<a '.repeat(15000) + '<a x>'.repeat(4000) + '<title>'.repeat(1000),
  ]

  for (const html of payloads) {
    globalThis.fetch = async () => new Response(html, { headers: HTML_HEADERS })
    const start = performance.now()
    const result = await readDeclaration('example.com')
    const elapsedMs = performance.now() - start
    assert.deepEqual(result, { title: null, githubRepo: null })
    assert.ok(elapsedMs < 500, `expected linear-time scan, took ${elapsedMs.toFixed(1)}ms`)
  }
})

test('non-OK GitHub API responses cancel their body stream', async () => {
  let cancelled = 0
  for (const status of [403, 404, 503]) {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://api.github.com/')) {
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"message":"error"}'))
          },
          cancel() {
            cancelled++
          },
        })
        return new Response(body, { status })
      }
      return new Response('<a href="https://github.com/acme/docs">GitHub</a>', { headers: HTML_HEADERS })
    }) as typeof fetch

    assert.deepEqual(await readDeclaration('example.com'), { title: null, githubRepo: null })
  }
  assert.equal(cancelled, 3)
})

test('GitHub API sends Accept and optional GITHUB_TOKEN and caches resolved repos', async () => {
  process.env.GITHUB_TOKEN = 'ghp_test_token'
  let githubCalls = 0
  let seenAccept: string | null = null
  let seenAuth: string | null = null

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith('https://api.github.com/repos/')) {
      githubCalls++
      const headers = new Headers(init?.headers)
      seenAccept = headers.get('accept')
      seenAuth = headers.get('authorization')
      return Response.json({ private: false, homepage: 'https://example.com/' })
    }
    return new Response('<a href="https://github.com/Acme/Docs">GitHub</a>', { headers: HTML_HEADERS })
  }) as typeof fetch

  assert.deepEqual(await readDeclaration('example.com'), { title: null, githubRepo: 'Acme/Docs' })
  // Second scan of the same repo (even with different casing) hits the in-memory TTL cache.
  assert.deepEqual(await readDeclaration('example.com'), { title: null, githubRepo: 'Acme/Docs' })
  assert.deepEqual(await readDeclaration('other.com'), { title: null, githubRepo: null })
  assert.equal(githubCalls, 1)
  assert.equal(seenAccept, 'application/vnd.github+json')
  assert.equal(seenAuth, 'Bearer ghp_test_token')
})

test('GitHub 403 rate-limit backoff short-circuits uncached lookups until reset and recovers afterwards', async () => {
  let now = 1_700_000_000_000
  Date.now = () => now
  const resetAtSec = Math.floor((now + 120_000) / 1000)
  let githubCalls = 0
  let rateLimited = true

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith('https://api.github.com/repos/')) {
      githubCalls++
      if (rateLimited) {
        return new Response('{"message":"API rate limit exceeded"}', {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(resetAtSec),
          },
        })
      }
      return Response.json({ private: false, homepage: 'https://recovered.com/' })
    }
    const host = new URL(url).hostname
    const slug = host.split('.')[0]
    return new Response(`<a href="https://github.com/acme/${slug}">GitHub</a>`, { headers: HTML_HEADERS })
  }) as typeof fetch

  // First call hits 403 rate-limit and records backoff until resetAtSec.
  assert.deepEqual(await readDeclaration('first.com'), { title: null, githubRepo: null })
  assert.equal(githubCalls, 1)

  // Subsequent calls before reset short-circuit without hitting GitHub API.
  assert.deepEqual(await readDeclaration('second.com'), { title: null, githubRepo: null })
  assert.deepEqual(await readDeclaration('third.com'), { title: null, githubRepo: null })
  assert.equal(githubCalls, 1)

  // Once past x-ratelimit-reset, GitHub API lookups resume normally.
  rateLimited = false
  now = resetAtSec * 1000
  assert.deepEqual(await readDeclaration('recovered.com'), { title: null, githubRepo: 'acme/recovered' })
  assert.equal(githubCalls, 2)
})

test('secondary GitHub limits expire after Retry-After when primary quota remains', async () => {
  let now = 1_700_000_000_000
  Date.now = () => now
  let calls = 0
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith('https://api.github.com/')) {
      return new Response('<a href="https://github.com/acme/docs">GitHub</a>', { headers: HTML_HEADERS })
    }
    calls++
    now += 1000
    return new Response(null, {
      status: 403,
      headers: {
        'retry-after': '60',
        'x-ratelimit-remaining': '42',
        'x-ratelimit-reset': String(now / 1000 + 2700),
      },
    })
  }) as typeof fetch

  await readDeclaration('example.com')
  now += 59_999
  await readDeclaration('example.com')
  assert.equal(calls, 1)
  now++
  await readDeclaration('example.com')
  assert.equal(calls, 2)
})
