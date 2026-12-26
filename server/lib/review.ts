import { blob } from 'vite-hub/blob'
import type { QueueRetries } from 'vite-hub/queue'
import { config } from './config.ts'
import { db } from './db/vitehub.ts'
import { log } from './log.ts'
import { readDeclaration } from './scan/html.ts'
import { publishSubmission, type Submission } from './submit.ts'

export const retries = { limit: 9, delay: '5s', backoff: 'exponential', maxDelay: '5m' } as const satisfies QueueRetries

/** Deletes a screenshot that no project points to. A failure only leaves an orphan, so it is logged. */
async function deleteImage(key: string): Promise<void> {
  const [error] = await blob.delete(key)
  if (error) log.warn(`[capture] could not delete ${key}: ${error.message}`)
}

async function current({ domain, submittedAt }: Submission, status: 'pending' | 'preview') {
  return db.one<{ screenshot_key: string | null }>(
    'SELECT screenshot_key FROM fyi_projects WHERE domain = $1 AND submitted_at = $2 AND status = $3',
    [domain, submittedAt, status],
  )
}

/** An unmoderated template can list the domain alone. Images and titles require a safe verdict. */
export async function reviewProject(submission: Submission, publish = publishSubmission): Promise<void> {
  const existing = await current(submission, 'pending')
  if (!existing) return

  const { domain, submittedAt } = submission
  const declaration = await readDeclaration(domain)
  const status = !declaration ? 'rejected' : config.visionEnabled ? 'preview' : 'listed'
  const updated = await db.transaction(async (tx) => {
    const row = await tx.one(`
      UPDATE fyi_projects SET status = $3, title = $4, github_repo = $5, screenshot_key = NULL, site_category = NULL, alt_text = NULL
      WHERE domain = $1 AND submitted_at = $2 AND status = 'pending' RETURNING domain
    `, [domain, submittedAt, status, status === 'preview' ? declaration?.title : null, declaration?.githubRepo ?? null])
    if (row && status === 'preview') await publish('preview', submission, tx.queueTransaction)
    return row
  })
  if (updated && existing.screenshot_key) await deleteImage(existing.screenshot_key)
}

export async function previewProject(submission: Submission): Promise<void> {
  if (!await current(submission, 'preview')) return
  const { domain, submittedAt, source } = submission
  const { captureScreenshot } = await import('./scan/screenshot.ts')
  const shot = await captureScreenshot(`https://${domain}/`, domain, { submitted: source === 'form' })
  const row = await db.one(`
    UPDATE fyi_projects SET status = $3, screenshot_key = $4, site_category = $5, alt_text = $6
    WHERE domain = $1 AND submitted_at = $2 AND status = 'preview' RETURNING domain
  `, [domain, submittedAt, shot?.imageKey ? 'listed' : 'rejected', shot?.imageKey ?? null,
    shot?.vision.category ?? null, shot?.vision.altText ?? null])
  if (!row && shot?.imageKey) await deleteImage(shot.imageKey)
}
