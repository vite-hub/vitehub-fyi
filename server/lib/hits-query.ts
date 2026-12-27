import type { HitsResponse } from '#shared/api'
import { HITS_MAX_PAGE, normalizeHitsQuery, parseHitsPage, type HitsSort } from '#shared/utils/hits-query'
import { db } from './db/vitehub.ts'

export { HITS_MAX_PAGE, normalizeHitsQuery, parseHitsPage, type HitsSort }

/** Seconds to cache canonical `/api/hits` responses in both the CDN and the Nitro function cache. */
export const HITS_CACHE_MAX_AGE = 30

/** Seconds a stale canonical response may be served while revalidating in the background. */
export const HITS_CACHE_STALE_WHILE_REVALIDATE = 300

/** What the CDN keeps a cacheable read API response for. */
export const CDN_CACHE = `public, max-age=0, s-maxage=${HITS_CACHE_MAX_AGE}, stale-while-revalidate=${HITS_CACHE_STALE_WHILE_REVALIDATE}`

/**
 * Whether a `/api/hits` query names only parameters the handler reads, each in the form the
 * handler uses it. `parsed` holds those forms; an empty value means no filter. A query with
 * a search term or an invented value is not canonical, so it cannot mint cache entries.
 */
export function isCanonicalHitsQuery(raw: Record<string, unknown>, parsed: Record<string, string | null>): boolean {
  return Object.entries(raw).every(([key, value]) => Object.hasOwn(parsed, key) && value === (parsed[key] ?? ''))
}

const PAGE_SIZE = 24
// A deferred join pays 24 PK lookups, so it beats a direct index scan once OFFSET skips enough heap rows.
const DEFERRED_JOIN_MIN_PAGE = 20

interface HitRow {
  domain: string
  github_repo: string | null
  scanned_at: number
  title: string | null
  screenshot_key: string | null
  alt_text: string | null
  site_category: string | null
}

type ListedPageRow = (HitRow & { total: number }) | { total: number, domain: null }

// Alias the float8 projection so ORDER BY resolves to the indexed bigint submitted_at column.
const HIT_COLUMNS = 'domain, github_repo, submitted_at::float8 AS scanned_at, title, screenshot_key, alt_text, site_category'
const PAGE_ROW_COLUMNS = 'domain, github_repo, submitted_at, title, screenshot_key, alt_text, site_category'
const PROJECTED_PAGE_ROWS = 'page_rows.domain, page_rows.github_repo, page_rows.submitted_at::float8 AS scanned_at, page_rows.title, page_rows.screenshot_key, page_rows.alt_text, page_rows.site_category'
const SEARCH_WHERE = `status = 'listed' AND (lower(domain) LIKE lower($1) ESCAPE '\\' OR lower(title) LIKE lower($1) ESCAPE '\\')`

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

export async function queryHits({ page, sort, q }: { page: number, sort: HitsSort, q: string }): Promise<HitsResponse> {
  const order = sort === 'oldest' ? 'ASC' : 'DESC'
  // `fyi_projects_published_idx` is `(submitted_at DESC, domain ASC)`, so scanning it backwards for
  // `oldest` yields `(submitted_at ASC, domain DESC)`. Matching that tie-breaker avoids an Incremental Sort.
  const domainOrder = sort === 'oldest' ? 'DESC' : 'ASC'
  const offset = (page - 1) * PAGE_SIZE
  let total: number
  let rows: HitRow[]
  if (!q) {
    const pageCte = page >= DEFERRED_JOIN_MIN_PAGE
      ? `
        page_ids AS (
          SELECT domain
          FROM fyi_projects WHERE status = 'listed'
          ORDER BY submitted_at ${order}, domain ${domainOrder}
          LIMIT $1 OFFSET $2
        ),
        page_rows AS (
          SELECT fyi_projects.domain, fyi_projects.github_repo, fyi_projects.submitted_at,
                 fyi_projects.title, fyi_projects.screenshot_key, fyi_projects.alt_text, fyi_projects.site_category
          FROM page_ids
          JOIN fyi_projects USING (domain)
        )
      `
      : `
        page_rows AS (
          SELECT ${PAGE_ROW_COLUMNS}
          FROM fyi_projects WHERE status = 'listed'
          ORDER BY submitted_at ${order}, domain ${domainOrder}
          LIMIT $1 OFFSET $2
        )
      `
    const pageRows = await db.query<ListedPageRow>(`
      WITH stats AS (
        SELECT COALESCE((SELECT value FROM fyi_stats WHERE key = 'listed_count'), 0)::int AS total
      ),
      ${pageCte}
      SELECT stats.total, ${PROJECTED_PAGE_ROWS}
      FROM stats
      LEFT JOIN page_rows ON true
      ORDER BY page_rows.submitted_at ${order}, page_rows.domain ${domainOrder}
    `, [PAGE_SIZE, offset])
    total = pageRows[0]?.total ?? 0
    rows = []
    for (const row of pageRows) {
      if (row.domain !== null) rows.push(row)
    }
  }
  else {
    const pattern = `%${escapeLike(q)}%`
    const searchRows = await db.query<HitRow & { total: number }>(`
      SELECT count(*) OVER()::int AS total, ${HIT_COLUMNS}
      FROM fyi_projects WHERE ${SEARCH_WHERE}
      ORDER BY fyi_projects.submitted_at ${order}, fyi_projects.domain ${domainOrder}
      LIMIT $2 OFFSET $3
    `, [pattern, PAGE_SIZE, offset])
    rows = searchRows
    if (searchRows.length > 0) total = searchRows[0]!.total
    else if (page === 1) total = 0
    else total = (await db.one<{ total: number }>(`SELECT count(*)::int AS total FROM fyi_projects WHERE ${SEARCH_WHERE}`, [pattern]))?.total ?? 0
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
