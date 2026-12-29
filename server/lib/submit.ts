import { useQueue, type QueueTransaction } from 'vite-hub/queue'
import * as v from 'valibot'
import { config } from './config.ts'
import { db } from './db/vitehub.ts'
import { budgetWindowStart } from './store.ts'

export type SubmitResult = {
  domain: string
  /** `busy` means the detect budget of the hour is spent, and nothing was queued. */
  status: 'queued' | 'recently-scanned' | 'busy' | 'cooldown'
  /** When the domain was last scanned, for `recently-scanned`. */
  scannedAt: number | null
}

/** A URL or a bare hostname. The output `url` is the canonical domain to scan. */
export const SubmitSchema = v.objectAsync({
  url: v.pipeAsync(
    v.string(),
    v.trim(),
    v.nonEmpty('Enter your site’s domain or URL.'),
    v.maxLength(512, 'Enter just the domain or a URL of 512 characters or fewer.'),
    // Defer loading `domains.ts` (and `tldts`'s Public Suffix List) until a submission is validated.
    v.rawTransformAsync(async ({ dataset, addIssue, NEVER }) => {
      const { normaliseUrl, shouldSkipDomain } = await import('./domains.ts')
      const normalised = normaliseUrl(dataset.value)
      if (!normalised) {
        addIssue({ message: 'Enter a public site address like example.com.' })
        return NEVER
      }
      const domain = normalised.hostname
      if (shouldSkipDomain(domain) || shouldSkipDomain(normalised.registrable)) {
        addIssue({ message: 'We can’t list this domain. Enter the address of your own site.' })
        return NEVER
      }
      return domain
    }),
  ),
})

export interface Submission {
  domain: string
  submittedAt: number
  source: 'bluesky' | 'form'
}

export async function publishSubmission(queue: 'review' | 'preview', submission: Submission, transaction: QueueTransaction | undefined) {
  const [error] = await useQueue(queue).send(submission, {
    transaction,
    idempotencyKey: `${queue}:${submission.domain}:${submission.submittedAt}`,
  })
  if (error) throw error
}

const HOUR = 60 * 60 * 1000

class BusyError extends Error {}

function shortCircuitProject(
  domain: string,
  submittedAt: number,
  current: { submitted_at: number | null, status: string | null } | undefined,
): SubmitResult | null {
  if (!current?.status || current.submitted_at === null) return null
  if (current.status === 'listed' && current.submitted_at > submittedAt - config.rescanAfterMs) {
    return { domain, status: 'recently-scanned', scannedAt: current.submitted_at }
  }
  // A worker can take up to 20 minutes to finish its retries. Also limit rejected submissions.
  if (current.status !== 'listed' && current.submitted_at > submittedAt - HOUR) {
    if (current.status === 'rejected') return { domain, status: 'cooldown', scannedAt: null }
    return { domain, status: 'queued', scannedAt: null }
  }
  return null
}

/** Record the project, spend a slot and enqueue its review in the same transaction. */
export async function queueProject(domain: string, source: Submission['source'], publish = publishSubmission): Promise<SubmitResult> {
  const submittedAt = Date.now()
  const limit = source === 'form'
    ? config.maxDetectsPerHour
    : Math.min(config.maxDetectsPerHour, config.maxFirehoseDetectsPerHour)
  const windowStart = budgetWindowStart(HOUR, submittedAt)
  const rescanCutoff = submittedAt - config.rescanAfterMs
  const retryCutoff = submittedAt - HOUR

  // Lock-free fast path for recently-scanned, in-flight, or budget-exhausted submissions.
  const current = await db.one<{ submitted_at: number | null, status: string | null, budget_used: number | null }>(`
    SELECT
      p.submitted_at::float8 AS submitted_at,
      p.status,
      b.used AS budget_used
    FROM (SELECT 1) AS _
    LEFT JOIN fyi_projects p ON p.domain = $1
    LEFT JOIN budgets b ON b.name = 'review' AND b.window_start = $2
  `, [domain, windowStart])

  const fast = shortCircuitProject(domain, submittedAt, current)
  if (fast) return fast
  if (limit <= 0 || (current?.budget_used ?? 0) >= limit) {
    return { domain, status: 'busy', scannedAt: null }
  }

  try {
    return await db.transaction(async (tx) => {
      // Claim the project row before touching the global `review` budget row so duplicate
      // races never contend on `budgets`, and both writes happen in one roundtrip.
      const result = await tx.one<{
        project_claimed: boolean
        budget_claimed: boolean
        submitted_at: number | null
        status: string | null
      }>(`
        WITH
          project_claim AS (
            INSERT INTO fyi_projects (domain, submitted_at, status)
            VALUES ($1, $2, 'pending')
            ON CONFLICT (domain) DO UPDATE
              SET submitted_at = excluded.submitted_at, status = 'pending'
              WHERE (fyi_projects.status = 'listed' AND fyi_projects.submitted_at <= $3)
                 OR (fyi_projects.status <> 'listed' AND fyi_projects.submitted_at <= $4)
            RETURNING domain
          ),
          budget_claim AS (
            INSERT INTO budgets (name, window_start, used)
            SELECT 'review', $5, 1
            FROM project_claim
            WHERE $6 > 0
            ON CONFLICT (name, window_start) DO UPDATE
              SET used = budgets.used + 1
              WHERE budgets.used < $6
            RETURNING used
          )
        SELECT
          EXISTS (SELECT 1 FROM project_claim) AS project_claimed,
          EXISTS (SELECT 1 FROM budget_claim) AS budget_claimed,
          p.submitted_at::float8 AS submitted_at,
          p.status
        FROM (SELECT 1) AS _
        LEFT JOIN fyi_projects p ON p.domain = $1 AND NOT EXISTS (SELECT 1 FROM project_claim)
      `, [domain, submittedAt, rescanCutoff, retryCutoff, windowStart, limit])

      if (!result?.project_claimed) {
        return shortCircuitProject(domain, submittedAt, result) ?? { domain, status: 'queued', scannedAt: null }
      }
      if (!result.budget_claimed) {
        // Roll back the `fyi_projects` upsert so the domain is not left stuck in `pending`.
        throw new BusyError()
      }
      await publish('review', { domain, submittedAt, source }, tx.queueTransaction)
      return { domain, status: 'queued', scannedAt: null }
    })
  }
  catch (error) {
    if (error instanceof BusyError) return { domain, status: 'busy', scannedAt: null }
    throw error
  }
}
