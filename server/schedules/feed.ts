import { defineSchedule } from 'vite-hub/schedule'
import { config } from '../lib/config.ts'
import { feedRunsOnSchedule, readFeed } from '../lib/feed.ts'

/** Ten minutes of posts take about three seconds. After a long stop, each run reads what fits in this time. */
const MAX_RUN_MS = 40_000

export default defineSchedule({
  cron: '*/10 * * * *',
  // Reads the posts since the last run on Cloudflare. Other hosts read them live in the Daemon.
  run: async () => {
    if (!config.firehoseEnabled || !feedRunsOnSchedule()) return
    await readFeed({ signal: AbortSignal.timeout(MAX_RUN_MS), until: Date.now() })
  },
})
