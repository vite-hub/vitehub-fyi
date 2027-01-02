import { useChannel } from 'vite-hub/channels/server'
import { config, feedRunsOnSchedule } from './config.ts'
import { announcedProjects } from './extract.ts'
import { budgetWindowStart } from './store.ts'
import { queueProject } from './submit.ts'

export { feedRunsOnSchedule }

const useBluesky = () => useChannel('bluesky')

const SCHEDULED_BATCH_SIZE = 10_000
const DAEMON_BATCH_SIZE = 5_000
const MIN_BATCH_WAIT_MS = 5_000
const HOUR_MS = 60 * 60 * 1000

/**
 * Reads new Bluesky posts until `signal` aborts, or until the posts reach the time `until`.
 * The Channel saves its cursor when the feed stops and at most every 30 seconds before that, so after a crash
 * `onEvents` can get the same posts again. `queueProject` ignores a domain that it queued recently.
 */
export async function readFeed(
  { signal, until = Infinity }: { signal: AbortSignal, until?: number },
  bluesky: Pick<ReturnType<typeof useBluesky>, 'firehose'> = useBluesky(),
  queue = queueProject,
  now: () => number = Date.now,
) {
  const caughtUp = new AbortController()
  const scheduled = Number.isFinite(until)
  const untilUs = until * 1000
  let busyUntil = 0
  const [error] = await bluesky.firehose({
    collections: ['app.bsky.feed.post'],
    batchSize: scheduled ? SCHEDULED_BATCH_SIZE : DAEMON_BATCH_SIZE,
    batchWait: `${Math.max(config.firehoseFlushMs, MIN_BATCH_WAIT_MS)}ms`,
    signal: AbortSignal.any([signal, caughtUp.signal]),
    async onEvents(events) {
      if (now() >= busyUntil) {
        for (const domain of announcedProjects(events)) {
          const queuedAt = now()
          const result = await queue(domain, 'bluesky')
          if (result.status === 'busy') {
            busyUntil = budgetWindowStart(HOUR_MS, queuedAt) + HOUR_MS
            break
          }
        }
      }
      // The Bluesky adapter discards out-of-order `time_us < at` commits, so `events` is monotonic.
      const last = events.at(-1)
      if (last && last.time_us >= untilUs) caughtUp.abort()
    },
  })
  if (error) throw error
}
