import { useNitroApp } from 'nitro/app'
import { defineMiddleware, toResponse, type H3Event } from 'nitro/h3'
import { getDefaultEdgeCache, handleEdgeCache, resolveCanonicalCacheTarget } from '../lib/edge-cache.ts'

const revalidatingRequests = new WeakSet<Request>()
const inFlightRevalidations = new Map<string, Promise<void>>()

function getWaitUntil(event: H3Event): ((promise: Promise<unknown>) => void) | undefined {
  const reqWaitUntil = event.req.waitUntil
  if (typeof reqWaitUntil === 'function') {
    return promise => reqWaitUntil.call(event.req, promise)
  }
  const runtime: unknown = event.runtime
  if (typeof runtime !== 'object' || runtime === null) return undefined
  const cloudflare: unknown = Reflect.get(runtime, 'cloudflare')
  if (typeof cloudflare !== 'object' || cloudflare === null) return undefined
  const context: unknown = Reflect.get(cloudflare, 'context')
  if (typeof context !== 'object' || context === null) return undefined
  const waitUntil: unknown = Reflect.get(context, 'waitUntil')
  if (typeof waitUntil === 'function') {
    return promise => { Reflect.apply(waitUntil, context, [promise]) }
  }
  return undefined
}

export default defineMiddleware(async (event, next) => {
  if (revalidatingRequests.has(event.req)) {
    return next()
  }

  const target = resolveCanonicalCacheTarget(event.url, event.req.method)
  if (!target) {
    return next()
  }

  const cache = getDefaultEdgeCache()
  if (!cache && target.pathname === '/api/hits') {
    return next()
  }

  const waitUntil = getWaitUntil(event)
  const response = await handleEdgeCache({
    url: event.url,
    method: event.req.method,
    cache,
    waitUntil,
    inFlightRevalidations,
    fetchOrigin: async () => toResponse(await next(), event, event.app?.config),
    revalidate: async (cacheKeyUrl) => {
      const req = new Request(cacheKeyUrl, {
        method: 'GET',
        headers: { accept: target.pathname === '/' ? 'text/html' : 'application/json' },
      })
      if (event.runtime) {
        Reflect.set(req, 'runtime', event.runtime)
      }
      revalidatingRequests.add(req)
      return useNitroApp().fetch(req)
    },
  })

  return response ?? next()
})
