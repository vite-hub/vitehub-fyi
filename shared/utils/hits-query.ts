import { sanitizeSearchTerm } from './search-term.ts'

/** The last page `/api/hits` serves. Higher pages get this page. */
export const HITS_MAX_PAGE = 1000

export type HitsSort = 'latest' | 'oldest'

/** A whole page number from 1 to `HITS_MAX_PAGE`. Anything else gives page 1. */
export function parseHitsPage(raw: unknown): number {
  const page = Number(raw)
  if (!Number.isInteger(page) || page < 1) return 1
  return Math.min(page, HITS_MAX_PAGE)
}

/** Normalizes raw route or request query params into canonical `/api/hits` parameters. */
export function normalizeHitsQuery(raw: { page?: unknown, sort?: unknown, q?: unknown }): {
  page: number
  sort: HitsSort
  q: string
} {
  return {
    page: parseHitsPage(raw.page),
    sort: raw.sort === 'oldest' ? 'oldest' : 'latest',
    q: sanitizeSearchTerm(raw.q),
  }
}
