import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { readDeclaration } from './html.ts'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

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
