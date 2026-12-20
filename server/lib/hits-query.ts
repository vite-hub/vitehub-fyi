import type { HitsResponse } from '#shared/api'
import { db } from './db/vitehub.ts'

/** The last page `/api/hits` serves. Higher pages get this page. */
export const HITS_MAX_PAGE = 1000

/** A whole page number from 1 to `HITS_MAX_PAGE`. Anything else gives page 1. */
export function parseHitsPage(raw: unknown): number {
  const page = Number(raw)
  if (!Number.isInteger(page) || page < 1) return 1
  return Math.min(page, HITS_MAX_PAGE)
}

/** What the CDN keeps a cacheable read API response for. */
export const CDN_CACHE = 'public, max-age=0, s-maxage=30, stale-while-revalidate=300'

/**
 * Whether a `/api/hits` query names only parameters the handler reads, each in the form the
 * handler uses it. `parsed` holds those forms; an empty value means no filter. A query with
 * a search term or an invented value is not canonical, so it cannot mint cache entries.
 */
export function isCanonicalHitsQuery(raw: Record<string, unknown>, parsed: Record<string, string | null>): boolean {
  return Object.entries(raw).every(([key, value]) => Object.hasOwn(parsed, key) && value === (parsed[key] ?? ''))
}

const PAGE_SIZE = 24

export async function queryHits({ page, sort, q }: { page: number, sort: 'latest' | 'oldest', q: string }): Promise<HitsResponse> {
  const order = sort === 'oldest' ? 'ASC' : 'DESC'
  const where = `status = 'listed' AND (
    $1 = '' OR strpos(lower(domain), lower($1)) > 0 OR strpos(lower(title), lower($1)) > 0
  )`
  const [count, rows] = await Promise.all([
    db.one<{ total: number }>(`SELECT count(*)::int AS total FROM fyi_projects WHERE ${where}`, [q]),
    db.query<{
      domain: string
      github_repo: string | null
      submitted_at: number
      title: string | null
      screenshot_key: string | null
      alt_text: string | null
      site_category: string | null
    }>(`
      SELECT domain, github_repo, submitted_at::float8, title, screenshot_key, alt_text, site_category
      FROM fyi_projects WHERE ${where}
      ORDER BY submitted_at ${order}, domain ASC
      LIMIT $2 OFFSET $3
    `, [q, PAGE_SIZE, (page - 1) * PAGE_SIZE]),
  ])
  const total = count?.total ?? 0
  return {
    total, page, pageSize: PAGE_SIZE, pageCount: Math.min(HITS_MAX_PAGE, Math.ceil(total / PAGE_SIZE)),
    sort, order: order.toLowerCase(),
    hits: rows.map(row => ({
      domain: row.domain,
      githubRepo: row.github_repo,
      scannedAt: row.submitted_at,
      title: row.title,
      siteCategory: row.site_category,
      image: {
        screenshotKey: row.screenshot_key,
        ogImageKey: null,
        nsfwLabel: row.screenshot_key ? 'safe' : null,
        altText: row.alt_text,
        captureQuality: row.screenshot_key ? 'ok' : null,
      },
    })),
  }
}
