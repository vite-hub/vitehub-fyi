import { defineQueue } from 'vite-hub/queue'
import { reviewProject, retries } from '../lib/review.ts'
import type { Submission } from '../lib/submit.ts'

export default defineQueue<Submission>({
  concurrency: 8,
  // Cloudflare waits 5 s for a batch to fill by default, and most submissions arrive alone.
  maxBatchTimeout: '0s',
  retries,
  run: ({ payload }) => reviewProject(payload),
})
