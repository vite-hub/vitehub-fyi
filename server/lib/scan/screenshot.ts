import { blob } from 'vite-hub/blob'
import { useBrowser } from 'vite-hub/browser'
import { config } from '../config.ts'
import type { Db } from '../db/client.ts'
import { db } from '../db/vitehub.ts'
import { log } from '../log.ts'
import { claimBudget, releaseBudget } from '../store.ts'
import { analyseImageDetailed, type VisionResult } from '../vision/vision.ts'
import { isEgressBlocked } from './egress.ts'

interface ScreenshotResult {
  imageKey: string
  vision: VisionResult
}

/** The domain as one Blob path segment. */
function blobSegment(domain: string): string {
  return domain.replace(/[^a-z0-9.-]/gi, '_')
}

/** Deletes a screenshot that no project points to. A failure only leaves an orphan, so it is logged. */
export async function deleteImage(key: string): Promise<void> {
  const [error] = await blob.delete(key)
  if (error) log.warn(`[capture] could not delete ${key}: ${error.message}`)
}

interface CaptureOptions {
  /** The scan came from the public submit form. */
  submitted?: boolean
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Counts one vision call against today's budget (`MAX_VISION_PER_DAY`). A submitted scan also
 * needs room in `MAX_SUBMIT_VISION_PER_DAY`, so the form cannot use the whole budget. Throws when
 * the budget is spent. Returns a function that gives the claim back, for a call that did not run.
 */
async function claimVision(submitted: boolean): Promise<() => Promise<void>> {
  const now = Date.now()
  const update = (run: (tx: Db) => Promise<void>) => submitted ? db.transaction(run) : run(db)
  await update(async (tx) => {
    if (submitted && !await claimBudget('vision-submit', config.maxSubmitVisionPerDay, DAY_MS, now, tx)) {
      throw new Error('vision: the submit share of today\'s budget is spent')
    }
    if (!await claimBudget('vision', config.maxVisionPerDay, DAY_MS, now, tx)) {
      throw new Error('vision: today\'s budget is spent')
    }
  })
  return () => update(async (tx) => {
    if (submitted) await releaseBudget('vision-submit', DAY_MS, now, tx)
    await releaseBudget('vision', DAY_MS, now, tx)
  })
}

/**
 * Runs the `capture` Browser Definition, reads the JPEG with the vision model, and stores it
 * in Blob as `screenshots/<domain>/<id>.jpg` only for safe, usable previews. Each capture
 * has its own key, so a slow capture cannot overwrite the image of a newer one. A screenshot that
 * no moderation read is never stored, so it can never be served.
 *
 * Without `AI_GATEWAY_API_KEY` nothing can moderate a screenshot, so none is taken. A page that
 * the egress policy refused is a final outcome. Every other failure throws, so the Queue tries
 * again: a spent vision budget, a Browser error, a missing verdict or a failed upload.
 */
export async function captureScreenshot(url: string, domain: string, options: CaptureOptions = {}): Promise<ScreenshotResult | null> {
  if (!config.visionEnabled) return null
  const release = await claimVision(options.submitted === true)
  const [browserError, shot] = await useBrowser('capture').run({ url })
  if (browserError) {
    await release()
    const message = browserError.cause instanceof Error ? `${browserError.message}: ${browserError.cause.message}` : browserError.message
    if (isEgressBlocked(browserError)) return null
    throw new Error(`browser: ${message}`, { cause: browserError })
  }
  const { result: vision, finishReason } = await analyseImageDetailed(config.visionModel, shot.image, 'image/jpeg', { url, domain, kind: 'screenshot', pageText: shot.pageText })
  if (!vision) {
    if (finishReason === null) await release()
    throw new Error('vision: no verdict, screenshot not stored')
  }
  if (vision.safety !== 'safe' || vision.capture !== 'ok') return null
  const imageKey = `screenshots/${blobSegment(domain)}/${crypto.randomUUID()}.jpg`
  const [blobError] = await blob.put(imageKey, shot.image, { contentType: 'image/jpeg' })
  if (blobError) throw blobError
  return { imageKey, vision }
}
