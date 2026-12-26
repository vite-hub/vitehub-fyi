import { useQueue, type QueueTransaction } from 'vite-hub/queue'
import * as v from 'valibot'
import { config } from './config.ts'
import { db } from './db/vitehub.ts'
import { claimBudget, releaseBudget } from './store.ts'

export type SubmitResult = {
  domain: string
  /** `busy` means the detect budget of the hour is spent, and nothing was queued. */
  status: 'queued' | 'recently-scanned' | 'busy'
  /** When the domain was last scanned, for `recently-scanned`. */
  scannedAt: number | null
}

/** A URL or a bare hostname. The output `url` is the canonical domain to scan. */
export const SubmitSchema = v.objectAsync({
  url: v.pipeAsync(
    v.string(),
    v.trim(),
    v.nonEmpty('enter a domain or url first'),
    v.maxLength(512, 'url too long'),
    // Defer loading `domains.ts` (and `tldts`'s Public Suffix List) until a submission is validated.
    v.rawTransformAsync(async ({ dataset, addIssue, NEVER }) => {
      const { normaliseUrl, shouldSkipDomain } = await import('./domains.ts')
      const normalised = normaliseUrl(dataset.value)
      if (!normalised) {
        addIssue({ message: 'invalid url' })
        return NEVER
      }
      const domain = normalised.hostname
      if (shouldSkipDomain(domain) || shouldSkipDomain(normalised.registrable)) {
        addIssue({ message: 'domain is on the global skip list' })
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

/** Record the project, spend a slot and enqueue its review in the same transaction. */
export function queueProject(domain: string, source: Submission['source'], publish = publishSubmission): Promise<SubmitResult> {
  const submittedAt = Date.now()
  const limit = source === 'form'
    ? config.maxDetectsPerHour
    : Math.min(config.maxDetectsPerHour, config.maxFirehoseDetectsPerHour)

  return db.transaction(async (tx) => {
    const current = await tx.one<{ submitted_at: number, status: string }>(
      'SELECT submitted_at::float8, status FROM fyi_projects WHERE domain = $1 FOR UPDATE', [domain],
    )
    if (current?.status === 'listed' && current.submitted_at > submittedAt - config.rescanAfterMs) {
      return { domain, status: 'recently-scanned', scannedAt: current.submitted_at }
    }
    const queued = { domain, status: 'queued', scannedAt: null } as const
    // A worker can take up to 20 minutes to finish its retries. Also limit rejected submissions.
    if (current && current.status !== 'listed' && current.submitted_at > submittedAt - HOUR) return queued
    if (!await claimBudget('review', limit, HOUR, submittedAt, tx)) {
      return { domain, status: 'busy', scannedAt: null }
    }

    // Only the first of two concurrent initial submissions owns the row.
    const claimed = await tx.one(`
      INSERT INTO fyi_projects (domain, submitted_at, status) VALUES ($1, $2, 'pending')
      ON CONFLICT (domain) DO UPDATE SET submitted_at = excluded.submitted_at, status = 'pending'
      WHERE fyi_projects.submitted_at = $3
      RETURNING domain
    `, [domain, submittedAt, current?.submitted_at ?? null])
    if (claimed) await publish('review', { domain, submittedAt, source }, tx.queueTransaction)
    else await releaseBudget('review', HOUR, submittedAt, tx)
    return queued
  })
}
