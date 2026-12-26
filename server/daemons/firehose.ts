import { defineDaemon } from 'vite-hub/daemon'
import { config, feedRunsOnSchedule } from '../lib/config.ts'

export default defineDaemon({
  shutdownTimeout: '25s',
  memory: '1GB',
  disabled() {
    if (!config.firehoseEnabled) return 'FIREHOSE_ENABLED=0; not reading Jetstream.'
    if (feedRunsOnSchedule()) return 'The feed Schedule reads Jetstream on Cloudflare.'
  },
  // A batch that throws comes again on the next run, and the Daemon restarts with backoff.
  // Lazy-import `feed.ts` so `channels`, `extract`, and `tldts` stay off the cold-start path.
  run: async ({ signal }) => {
    const { readFeed } = await import('../lib/feed.ts')
    return readFeed({ signal })
  },
})
