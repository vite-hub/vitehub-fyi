import { AsyncLocalStorage } from 'node:async_hooks'
import {
  CDN_CACHE,
  HITS_CACHE_MAX_AGE,
  HITS_CACHE_STALE_WHILE_REVALIDATE,
  isCanonicalHitsQuery,
  normalizeHitsQuery,
  type HitsSort,
} from './hits-query.ts'

export type EdgeCachePathname = '/' | '/api/hits'
export type EdgeCacheStatus = 'hit' | 'stale' | 'miss'

export interface EdgeCacheStorage {
  match(request: Request | string): Promise<Response | undefined>
  put(request: Request | string, response: Response): Promise<void>
}

export interface CanonicalCacheTarget {
  pathname: EdgeCachePathname
  method: 'GET' | 'HEAD'
  cacheKeyUrl: string
  page: number
  sort: HitsSort
}

export interface EdgeCacheOptions {
  url: URL
  method: string
  cache?: EdgeCacheStorage
  waitUntil?: (promise: Promise<unknown>) => void
  fetchOrigin: () => Promise<Response>
  revalidate?: (cacheKeyUrl: string) => Promise<Response | undefined>
  now?: () => number
  maxAgeSeconds?: number
  staleWhileRevalidateSeconds?: number
  inFlightRevalidations?: Map<string, Promise<void>>
}

export const EDGE_CACHED_AT_HEADER = 'x-edge-cached-at'
export const EDGE_CACHE_STATUS_HEADER = 'x-edge-cache'

const revalidationScope = new AsyncLocalStorage<string>()

export function isEdgeRevalidating(): boolean {
  return revalidationScope.getStore() !== undefined
}

export function getRevalidatingCacheKeyUrl(): string | undefined {
  return revalidationScope.getStore()
}

const NON_CACHEABLE_CONTROL_RE = /(?:^|,)\s*(?:private|no-store)(?:\s*=|\s*,|\s*$)/i

function parseSearchParams(searchParams: URLSearchParams): Record<string, string | string[]> {
  const raw: Record<string, string | string[]> = Object.create(null)
  for (const [key, value] of searchParams) {
    const existing = raw[key]
    if (existing === undefined) raw[key] = value
    else if (Array.isArray(existing)) existing.push(value)
    else raw[key] = [existing, value]
  }
  return raw
}

/**
 * Resolves a request into a normalized canonical cache target for `/` or `/api/hits`.
 * Non-GET/HEAD requests, other routes, search queries, and non-canonical query parameters return `null`.
 */
export function resolveCanonicalCacheTarget(url: URL, method: string): CanonicalCacheTarget | null {
  const upperMethod = method.toUpperCase()
  if (upperMethod !== 'GET' && upperMethod !== 'HEAD') return null
  if (url.pathname !== '/' && url.pathname !== '/api/hits') return null

  const raw = parseSearchParams(url.searchParams)
  const { page, sort } = normalizeHitsQuery(raw)
  if (!isCanonicalHitsQuery(raw, { page: String(page), sort, q: '' })) return null

  return {
    pathname: url.pathname,
    method: upperMethod,
    cacheKeyUrl: `${url.origin}${url.pathname}?page=${page}&sort=${sort}`,
    page,
    sort,
  }
}

function isEdgeCacheStorage(value: unknown): value is EdgeCacheStorage {
  return (
    typeof value === 'object'
    && value !== null
    && typeof Reflect.get(value, 'match') === 'function'
    && typeof Reflect.get(value, 'put') === 'function'
  )
}

export function getDefaultEdgeCache(): EdgeCacheStorage | undefined {
  const cachesApi: unknown = Reflect.get(globalThis, 'caches')
  if (typeof cachesApi !== 'object' || cachesApi === null) return undefined
  const candidate: unknown = Reflect.get(cachesApi, 'default')
  return isEdgeCacheStorage(candidate) ? candidate : undefined
}

function hasSetCookie(headers: Headers): boolean {
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie().length > 0
  }
  return headers.has('set-cookie')
}

export function isCacheableResponse(pathname: EdgeCachePathname, response: Response): boolean {
  if (response.status !== 200) return false
  if (hasSetCookie(response.headers)) return false

  const cacheControl = response.headers.get('cache-control')
  if (cacheControl && NON_CACHEABLE_CONTROL_RE.test(cacheControl)) return false

  const vary = response.headers.get('vary')
  if (vary && vary.split(',').some(token => token.trim() === '*')) return false

  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (pathname === '/') return contentType.startsWith('text/html')
  return contentType.startsWith('application/json')
}

function getCachedAgeSeconds(cached: Response, nowMs: number): number | undefined {
  const stamped = cached.headers.get(EDGE_CACHED_AT_HEADER)
  if (stamped) {
    const parsed = Number(stamped)
    if (Number.isFinite(parsed)) return Math.max(0, nowMs - parsed) / 1000
  }
  const dateHeader = cached.headers.get('date')
  if (dateHeader) {
    const parsed = Date.parse(dateHeader)
    if (Number.isFinite(parsed)) return Math.max(0, nowMs - parsed) / 1000
  }
  return undefined
}

function buildEdgeCacheEntry(response: Response, cachedAtMs: number, storageTtlSeconds: number): Response {
  const headers = new Headers(response.headers)
  headers.set('cache-control', `public, max-age=${storageTtlSeconds}`)
  headers.set(EDGE_CACHED_AT_HEADER, String(cachedAtMs))
  headers.delete(EDGE_CACHE_STATUS_HEADER)
  headers.delete('age')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function toClientResponse(
  response: Response,
  method: 'GET' | 'HEAD',
  status?: EdgeCacheStatus,
  ageSeconds?: number,
): Response {
  const headers = new Headers(response.headers)
  headers.set('cache-control', CDN_CACHE)
  headers.delete(EDGE_CACHED_AT_HEADER)
  if (status) headers.set(EDGE_CACHE_STATUS_HEADER, status)
  if (ageSeconds !== undefined) headers.set('age', String(Math.floor(ageSeconds)))

  if (method === 'HEAD') {
    void response.body?.cancel().catch(() => {})
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

async function safeCacheMatch(cache: EdgeCacheStorage, key: Request): Promise<Response | undefined> {
  try {
    return await cache.match(key)
  } catch {
    return undefined
  }
}

async function safeCachePut(cache: EdgeCacheStorage, key: Request, response: Response): Promise<void> {
  try {
    await cache.put(key, response)
  } catch {
    void response.body?.cancel().catch(() => {})
  }
}

function triggerBackgroundRevalidation(params: {
  cache: EdgeCacheStorage
  cacheKey: Request
  target: CanonicalCacheTarget
  revalidate: (cacheKeyUrl: string) => Promise<Response | undefined>
  waitUntil: (promise: Promise<unknown>) => void
  now: () => number
  storageTtlSeconds: number
  inFlightRevalidations: Map<string, Promise<void>>
}): void {
  const existing = params.inFlightRevalidations.get(params.target.cacheKeyUrl)
  if (existing) {
    params.waitUntil(existing)
    return
  }

  const job = (async () => {
    try {
      const fresh = await revalidationScope.run(params.target.cacheKeyUrl, () => params.revalidate(params.target.cacheKeyUrl))
      if (!fresh) return
      if (!isCacheableResponse(params.target.pathname, fresh)) {
        await fresh.body?.cancel().catch(() => {})
        return
      }
      const entry = buildEdgeCacheEntry(fresh, params.now(), params.storageTtlSeconds)
      await safeCachePut(params.cache, params.cacheKey, entry)
    } catch {
      // Background revalidation errors never break the already-served stale response.
    } finally {
      params.inFlightRevalidations.delete(params.target.cacheKeyUrl)
    }
  })()

  params.inFlightRevalidations.set(params.target.cacheKeyUrl, job)
  params.waitUntil(job)
}

/**
 * Handles PoP edge caching (with stale-while-revalidate) and canonical `Cache-Control` headers
 * for `/` and `/api/hits`. Returns `undefined` when the request should bypass the edge cache.
 */
export async function handleEdgeCache(options: EdgeCacheOptions): Promise<Response | undefined> {
  const target = resolveCanonicalCacheTarget(options.url, options.method)
  if (!target) return undefined

  const cache = options.cache
  if (!cache) {
    if (target.pathname === '/api/hits') return undefined
    const response = await options.fetchOrigin()
    return isCacheableResponse('/', response) ? toClientResponse(response, target.method) : response
  }

  const now = options.now ?? Date.now
  const maxAgeSeconds = options.maxAgeSeconds ?? HITS_CACHE_MAX_AGE
  const swrSeconds = options.staleWhileRevalidateSeconds ?? HITS_CACHE_STALE_WHILE_REVALIDATE
  const storageTtlSeconds = maxAgeSeconds + swrSeconds
  const cacheKey = new Request(target.cacheKeyUrl, { method: 'GET' })

  const revalidating = isEdgeRevalidating()
  const cached = revalidating ? undefined : await safeCacheMatch(cache, cacheKey)
  if (cached) {
    const ageSeconds = getCachedAgeSeconds(cached, now())
    if (ageSeconds !== undefined && ageSeconds <= maxAgeSeconds) {
      return toClientResponse(cached, target.method, 'hit', ageSeconds)
    }
    if (ageSeconds !== undefined && ageSeconds <= storageTtlSeconds && options.waitUntil && options.revalidate) {
      triggerBackgroundRevalidation({
        cache,
        cacheKey,
        target,
        revalidate: options.revalidate,
        waitUntil: options.waitUntil,
        now,
        storageTtlSeconds,
        inFlightRevalidations: options.inFlightRevalidations ?? new Map(),
      })
      return toClientResponse(cached, target.method, 'stale', ageSeconds)
    }
    await cached.body?.cancel().catch(() => {})
  }

  const response = await options.fetchOrigin()
  if (!isCacheableResponse(target.pathname, response)) {
    return response
  }

  if (target.method === 'GET') {
    const cacheEntry = buildEdgeCacheEntry(response.clone(), now(), storageTtlSeconds)
    const putPromise = safeCachePut(cache, cacheKey, cacheEntry)
    if (revalidating) await putPromise
    else if (options.waitUntil) options.waitUntil(putPromise)
    else void putPromise
  }

  return toClientResponse(response, target.method, 'miss')
}
