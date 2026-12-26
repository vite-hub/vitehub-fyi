import { defineQueue } from 'vite-hub/queue'
import { previewProject, retries } from '../lib/review.ts'
import type { Submission } from '../lib/submit.ts'

export default defineQueue<Submission>({
  concurrency: 2,
  // Cloudflare waits 5 s for a batch to fill by default, and most submissions arrive alone.
  maxBatchTimeout: '0s',
  retries,
  run: ({ payload }) => previewProject(payload),
})
