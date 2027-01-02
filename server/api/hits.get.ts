import { defineCachedFunction } from 'nitro/cache'
import { defineEventHandler, getQuery } from 'nuxt/server'
import { isEdgeRevalidating } from '../lib/edge-cache.ts'
import { CDN_CACHE, HITS_CACHE_MAX_AGE, isCanonicalHitsQuery, normalizeHitsQuery, queryHits } from '../lib/hits-query.ts'

const cachedHits = defineCachedFunction(queryHits, {
  maxAge: HITS_CACHE_MAX_AGE,
  getKey: ({ page, sort }) => `fyi:${page}:${sort}`,
  shouldInvalidateCache: () => isEdgeRevalidating(),
})

export default defineEventHandler((event) => {
  const raw = getQuery(event)
  const { page, sort, q } = normalizeHitsQuery(raw)
  const cacheable = isCanonicalHitsQuery(raw, { page: String(page), sort, q: '' })
  event.res.headers.set('cache-control', cacheable ? CDN_CACHE : 'no-store')
  return cacheable ? cachedHits({ page, sort, q }) : queryHits({ page, sort, q })
})
