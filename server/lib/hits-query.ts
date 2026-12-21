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

interface HitRow {
  domain: string
  github_repo: string | null
  scanned_at: number
  title: string | null
  screenshot_key: string | null
  alt_text: string | null
  site_category: string | null
}

// Alias the float8 projection so ORDER BY resolves to the indexed bigint submitted_at column.
const HIT_COLUMNS = 'domain, github_repo, submitted_at::float8 AS scanned_at, title, screenshot_key, alt_text, site_category'
const SEARCH_WHERE = `status = 'listed' AND (strpos(lower(domain), lower($1)) > 0 OR strpos(lower(title), lower($1)) > 0)`

export async function queryHits({ page, sort, q }: { page: number, sort: 'latest' | 'oldest', q: string }): Promise<HitsResponse> {
  const order = sort === 'oldest' ? 'ASC' : 'DESC'
  const offset = (page - 1) * PAGE_SIZE
  let total: number
  let rows: HitRow[]
  if (!q) {
    const [count, pageRows] = await Promise.all([
      db.one<{ total: number }>(`SELECT count(*)::int AS total FROM fyi_projects WHERE status = 'listed'`),
      db.query<HitRow>(`
        SELECT ${HIT_COLUMNS}
        FROM fyi_projects WHERE status = 'listed'
        ORDER BY fyi_projects.submitted_at ${order}, domain ASC
        LIMIT $1 OFFSET $2
      `, [PAGE_SIZE, offset]),
    ])
    total = count?.total ?? 0
    rows = pageRows
  }
  else {
    const searchRows = await db.query<HitRow & { total: number }>(`
      SELECT count(*) OVER()::int AS total, ${HIT_COLUMNS}
      FROM fyi_projects WHERE ${SEARCH_WHERE}
      ORDER BY fyi_projects.submitted_at ${order}, domain ASC
      LIMIT $2 OFFSET $3
    `, [q, PAGE_SIZE, offset])
    rows = searchRows
    if (searchRows.length > 0) total = searchRows[0]!.total
    else if (page === 1) total = 0
    else total = (await db.one<{ total: number }>(`SELECT count(*)::int AS total FROM fyi_projects WHERE ${SEARCH_WHERE}`, [q]))?.total ?? 0
  }
  return {
    total, page, pageSize: PAGE_SIZE, pageCount: Math.min(HITS_MAX_PAGE, Math.ceil(total / PAGE_SIZE)),
    sort, order: order.toLowerCase(),
    hits: rows.map(row => ({
      domain: row.domain,
      githubRepo: row.github_repo,
      scannedAt: row.scanned_at,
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
