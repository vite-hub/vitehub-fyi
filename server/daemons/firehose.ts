import { defineDaemon } from 'vite-hub/daemon'
import { config } from '../lib/config.ts'
import { feedRunsOnSchedule, readFeed } from '../lib/feed.ts'

export default defineDaemon({
  shutdownTimeout: '25s',
  memory: '1GB',
  disabled() {
    if (!config.firehoseEnabled) return 'FIREHOSE_ENABLED=0; not reading Jetstream.'
    if (feedRunsOnSchedule()) return 'The feed Schedule reads Jetstream on Cloudflare.'
  },
  // A batch that throws comes again on the next run, and the Daemon restarts with backoff.
  run: ({ signal }) => readFeed({ signal }),
})
