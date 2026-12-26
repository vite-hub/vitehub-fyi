import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { Socket } from 'node:net'
import { after, test } from 'node:test'
import { findChromiumExecutable, localBrowser } from '@vite-hub/browser/drivers/local'
import { createBrowser } from 'vite-hub/browser'
import capture from '../../server/browsers/capture.ts'
import { isEgressBlocked } from '../../server/lib/scan/egress.ts'

const PAGE = `<!doctype html><html><head><title>Fixture</title></head><body>
<main><h1>Gallery fixture</h1><p>A page with a late cookie banner.</p></main>
<script>setTimeout(() => {
  const banner = document.createElement('div')
  banner.id = 'cookie-banner'
  banner.textContent = 'We use cookies'
  document.body.append(banner)
}, 100)</script>
</body></html>`

// A page that renders from a fetch that returns 2 s after load.
const slowFetchPage = (api: string) => `<!doctype html><html><head><title>App</title></head><body><div id="app"></div>
<script>addEventListener('load', () => fetch('${api}').then(r => r.text()).then((text) => { document.getElementById('app').textContent = text }))</script>
</body></html>`

// A page that renders from a script that it adds after load and that takes 2 s.
const SLOW_SCRIPT_PAGE = `<!doctype html><html><head><title>App</title></head><body><div id="app"></div>
<script>addEventListener('load', () => document.body.append(Object.assign(document.createElement('script'), { src: '/slow-script.js' })))</script>
</body></html>`

// A page that renders after two `import()` calls in a row, 350 ms each.
const CHAINED_IMPORT_PAGE = `<!doctype html><html><head><title>App</title></head><body><div id="app"></div>
<script>addEventListener('load', async () => {
  await import('/chunk.js?1')
  await import('/chunk.js?2')
  document.getElementById('app').textContent = 'Rendered from the API'
})</script></body></html>`

// A page that never goes network idle: server-sent events, a long poll and a beacon every 300 ms.
const NEVER_IDLE_PAGE = `<!doctype html><html><head><title>Live</title></head><body><h1>Live dashboard</h1>
<script>
new EventSource('/events')
;(async function poll() { try { await fetch('/hold') } catch {} poll() })()
setInterval(() => fetch('/beacon'), 300)
</script></body></html>`

// Pages that move on their own after load: a script, a meta refresh, and a script that never stops.
const redirectPage = (head: string, body = '') => `<!doctype html><html><head><title>Origin</title>${head}</head><body><h1>Origin page</h1>${body}</body></html>`
const MOVING_PAGES: Record<string, string> = {
  '/script-redirect': redirectPage('', `<script>addEventListener('load', () => setTimeout(() => location.replace('/target'), 200))</script>`),
  '/meta-refresh': redirectPage('<meta http-equiv="refresh" content="0;url=/target">'),
  '/redirect-loop': redirectPage('', `<script>addEventListener('load', () => setTimeout(() => location.replace('/redirect-loop?' + Math.random()), 200))</script>`),
  '/target': '<!doctype html><html><head><title>Target</title></head><body><h1>Target page</h1></body></html>',
}

const sockets = new Set<Socket>()
const server = createServer((req, res) => {
  const route = req.url ?? '/'
  const moving = MOVING_PAGES[route.split('?')[0] ?? '']
  if (moving) return void res.end(moving)
  if (route === '/slow') return void setTimeout(() => res.end('Rendered from the API'), 2000)
  if (route === '/slow-script') return void res.end(SLOW_SCRIPT_PAGE)
  if (route === '/chained-import') return void res.end(CHAINED_IMPORT_PAGE)
  if (route.startsWith('/chunk.js')) {
    res.setHeader('content-type', 'text/javascript')
    return void setTimeout(() => res.end(), 350)
  }
  if (route === '/slow-script.js') {
    res.setHeader('content-type', 'text/javascript')
    return void setTimeout(() => res.end(`document.getElementById('app').textContent = 'Rendered from the API'`), 2000)
  }
  if (route === '/slow-body') {
    res.flushHeaders()
    return void setTimeout(() => res.end('Rendered from the API'), 2000)
  }
  if (route === '/events') return void res.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: x\n\n')
  if (route === '/hold') return void undefined
  if (route === '/beacon') return void res.end()
  if (route === '/dropped') return void req.socket.destroy()
  res.end(route === '/slow-fetch' ? slowFetchPage('/slow') : route === '/slow-body-fetch' ? slowFetchPage('/slow-body') : route === '/never-idle' ? NEVER_IDLE_PAGE : PAGE)
})
server.on('connection', (socket) => {
  sockets.add(socket)
  socket.once('close', () => sockets.delete(socket))
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
after(() => {
  for (const socket of sockets) socket.destroy()
  server.close()
})
const address = server.address()
const origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
const url = `${origin}/`
const skip = findChromiumExecutable() ? false : 'no Chromium on this machine (set BROWSER_EXECUTABLE_PATH)'
// This host blocks the user namespaces that the Chromium sandbox needs, and the page is our own.
const browser = createBrowser({ driver: localBrowser({ sandbox: false }) })

test('the capture Definition returns a JPEG and the page text', { skip, timeout: 60_000 }, async () => {
  // `network: 'any'` lets the capture load the page that this test serves on 127.0.0.1.
  const [error, shot] = await browser.run({ ...capture, network: 'any' }, { url })
  assert.equal(error, undefined)
  assert.deepEqual([...shot.image.subarray(0, 3)], [0xFF, 0xD8, 0xFF])
  assert.match(shot.pageText, /Gallery fixture/)
  // The banner appears 100 ms after load, so this text shows that the capture settled after load.
  assert.match(shot.pageText, /We use cookies/)
})

test('the capture waits for a fetch or a script that ends after load', { skip, timeout: 60_000 }, async (t) => {
  // `/slow-body-fetch` gets its headers at once and its body 2 s later.
  for (const path of ['/slow-fetch', '/slow-body-fetch', '/slow-script', '/chained-import']) {
    await t.test(path, async () => {
      const [error, shot] = await browser.run({ ...capture, network: 'any' }, { url: `${origin}${path}` })
      assert.equal(error, undefined)
      assert.match(shot.pageText, /Rendered from the API/)
    })
  }
})

test('the capture of a page that never goes network idle succeeds on the first attempt', { skip, timeout: 60_000 }, async () => {
  // `waitUntil: 'networkidle'` waits 30 s for this page and then fails, and the queue retries it.
  const [error, shot] = await browser.run({ ...capture, network: 'any' }, { url: `${origin}/never-idle` })
  assert.equal(error, undefined)
  assert.match(shot.pageText, /Live dashboard/)
})

test('the capture follows a redirect that starts after load', { skip, timeout: 60_000 }, async (t) => {
  for (const path of ['/script-redirect', '/meta-refresh']) {
    await t.test(path, async () => {
      const [error, shot] = await browser.run({ ...capture, network: 'any' }, { url: `${origin}${path}` })
      assert.equal(error, undefined)
      assert.match(shot.pageText, /Target page/)
    })
  }
})

test('the capture of a page that keeps redirecting to itself fails before the 30 s screenshot timeout', { skip, timeout: 60_000 }, async () => {
  const start = Date.now()
  const [error] = await browser.run({ ...capture, network: 'any' }, { url: `${origin}/redirect-loop` })
  assert.ok(error)
  assert.ok(Date.now() - start < 25_000)
})

test('the capture still throws when the connection drops before the document arrives', { skip, timeout: 60_000 }, async () => {
  const [error] = await browser.run({ ...capture, network: 'any' }, { url: `${origin}/dropped` })
  assert.ok(error)
})

test('the public capture refuses a private page with the error the scan stores as blocked', { skip, timeout: 60_000 }, async () => {
  const [error] = await browser.run(capture, { url })
  assert.ok(error)
  assert.equal(isEgressBlocked(error), true)
})
