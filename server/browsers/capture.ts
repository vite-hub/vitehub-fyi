/// <reference lib="dom" />
import { defineBrowser } from 'vite-hub/browser'
import { composePageText, type PageTextFields } from '../lib/vision/page-text.ts'

const CONSENT_COOKIE = { name: 'gtm_cookie_consent', value: 'functional:1|analytics:1|customization:1|advertising:1' }

const CONSENT_HIDE_CSS = `
  [id*="cookie" i], [class*="cookie-banner" i], [class*="cookie-consent" i], [class*="cookieConsent" i],
  [id^="onetrust-" i], [class^="onetrust-" i], #CybotCookiebotDialog, #CookiebotWidget, .didomi-notice,
  #didomi-host, [aria-label*="consent" i], [aria-label*="cookie" i], [data-testid*="cookie" i],
  [data-cy*="cookie" i], div.fc-consent-root, div.qc-cmp2-container, .truste_overlay, .truste_box_overlay {
    display: none !important; visibility: hidden !important; opacity: 0 !important; pointer-events: none !important;
  }
  html, body { overflow: auto !important; }
`

// `waitUntil: 'networkidle'` never returns on a page that keeps a request open or sends one every few hundred
// milliseconds (server-sent events, long polling, a beacon), and its timeout invalidates the page. So the capture
// waits for `load`, then up to SETTLE_MAX_MS for fetches, XHRs, images, scripts and styles to stay quiet for
// SETTLE_QUIET_MS.
const SETTLE_QUIET_MS = 500
const SETTLE_MAX_MS = 4000
// A screenshot of a page that keeps moving hangs for 30 s, so the capture fails after this many moves.
const SETTLE_MAX_MOVES = 5

/** Whether the browser rejected a page call because the page navigated away from the context that ran it. */
function pageNavigated(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (/navigated or closed|context was destroyed|cannot find context/i.test(cause.message)) return true
  }
  return false
}

/** A 1280x800 JPEG of the page, with cookie banners and large overlays hidden, and the page text for the vision model. */
export default defineBrowser({
  // Request checks, because Browser Run (Cloudflare) and a browser service (Vercel) check no
  // more, and the build of those hosts refuses `connections`. On Docker the ViteHub Browser
  // sidecar checks every connection too, and a local Chromium gets the per-connection checks.
  network: { access: 'public', enforce: 'requests' },
  viewport: { width: 1280, height: 800 },
  userAgent: 'Mozilla/5.0 (compatible; vitehub.fyi)',
  run: async (input: { url: string }, { browser }) => {
    const [openError, session] = await browser.open()
    if (openError) throw openError
    const { page } = session
    const host = new URL(input.url).hostname
    await page.setCookies([
      { ...CONSENT_COOKIE, domain: host, path: '/' },
      { ...CONSENT_COOKIE, domain: `.${host.replace(/^www\./, '')}`, path: '/' },
    ])
    await page.addInitScript(() => {
      const consent = { 'cookieconsent_status': 'allow', 'cookie-consent': 'accepted', 'OptanonAlertBoxClosed': new Date().toISOString() }
      for (const [key, value] of Object.entries(consent)) localStorage.setItem(key, value)
      // Count the fetches and XHRs in flight, which the settle below waits for. A fetch is in flight until its body ends.
      const state = Object.assign(window, { __pending: 0 })
      const done = () => { state.__pending-- }
      const nativeFetch = window.fetch
      window.fetch = (...args) => {
        state.__pending++
        const response = nativeFetch.apply(window, args)
        response.then(r => r.clone().body?.pipeTo(new WritableStream())).then(done, done)
        return response
      }
      const nativeSend = XMLHttpRequest.prototype.send
      XMLHttpRequest.prototype.send = function (body?: XMLHttpRequestBodyInit | null) {
        state.__pending++
        this.addEventListener('loadend', done, { once: true })
        return nativeSend.call(this, body)
      }
      // A single-page app adds a script or a link for each code chunk that it loads after `load`.
      new MutationObserver((records) => {
        for (const node of records.flatMap(record => Array.from(record.addedNodes))) {
          if (!(node instanceof HTMLScriptElement && node.src) && !(node instanceof HTMLLinkElement && /^(stylesheet|modulepreload)$/.test(node.rel))) continue
          if (document.readyState !== 'complete') continue
          state.__pending++
          node.addEventListener('load', done, { once: true })
          node.addEventListener('error', done, { once: true })
        }
      }).observe(document, { childList: true, subtree: true })
    })
    await page.goto(input.url, { timeout: '30s' })
    // A script or a meta refresh can move the page during the wait, which destroys the page context and rejects
    // the evaluate. Settle again on the page that it landed on, inside the same cap, and let any other error through.
    const deadline = Date.now() + SETTLE_MAX_MS
    for (let moves = 0; ;) {
      try {
        await page.evaluate(({ quiet, max }) => new Promise<void>((resolve) => {
          const start = Date.now()
          let quietSince = start
          let loaded = 0
          const timer = setInterval(() => {
            const now = Date.now()
            const busy = Reflect.get(window, '__pending') > 0
              || Array.from(document.images).some(img => !img.complete && img.loading !== 'lazy')
            // BrowserPage exposes no request-start events. A native import() without a preload
            // link appears only on completion, so a slow import can outlast the quiet window.
            const resources = performance.getEntriesByType('resource').length
            if (busy || resources !== loaded) quietSince = now
            loaded = resources
            if (now - quietSince >= quiet || now - start >= max) {
              clearInterval(timer)
              resolve()
            }
          }, 50)
        }), { quiet: SETTLE_QUIET_MS, max: deadline - Date.now() })
        break
      }
      catch (error) {
        if (!pageNavigated(error) || ++moves >= SETTLE_MAX_MOVES || Date.now() >= deadline) throw error
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    }
    const pageText = await page.evaluate((): PageTextFields => {
      const meta = (selector: string): string => document.querySelector<HTMLMetaElement>(selector)?.content ?? ''
      return {
        title: document.title,
        description: meta('meta[name="description"]'),
        ogTitle: meta('meta[property="og:title"]'),
        ogDescription: meta('meta[property="og:description"]'),
        body: document.body?.innerText ?? '',
      }
    }).then(composePageText, () => '')
    await page.addStyle(CONSENT_HIDE_CSS)
    // Hide fixed overlays with a high z-index that cover a quarter of the viewport or more.
    await page.evaluate(() => {
      const { innerWidth: width, innerHeight: height } = window
      const area = width * height
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
        const style = getComputedStyle(el)
        if (style.position !== 'fixed' && style.position !== 'absolute') continue
        if (style.display === 'none' || style.visibility === 'hidden' || Number.parseFloat(style.opacity) < 0.1) continue
        if ((Number.parseInt(style.zIndex, 10) || 0) < 100) continue
        const r = el.getBoundingClientRect()
        if (r.width < 200 || r.height < 200) continue
        const overlap = Math.max(0, Math.min(r.right, width) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, height) - Math.max(r.top, 0))
        if (overlap / area < 0.25 || (el.textContent ?? '').trim().length > 2000) continue
        el.style.setProperty('display', 'none', 'important')
      }
    })
    return { image: await page.screenshot({ type: 'jpeg', quality: 80 }), pageText }
  },
})
