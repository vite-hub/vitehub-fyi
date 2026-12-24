import { useChannel } from 'vite-hub/channels/server'
import { config } from './config.ts'
import { announcedProjects } from './extract.ts'
import { queueProject } from './submit.ts'

// Cloudflare bills a Daemon for each second it is awake, so there a Schedule reads the feed.
export const feedRunsOnSchedule = () => import.meta.preset?.startsWith('cloudflare') ?? false

const useBluesky = () => useChannel('bluesky')

/**
 * Reads new Bluesky posts until `signal` aborts, or until the posts reach the time `until`.
 * The Channel keeps the cursor of each batch after `onEvents` resolves, so the next call continues there.
 */
export async function readFeed({ signal, until = Infinity }: { signal: AbortSignal, until?: number }, bluesky: Pick<ReturnType<typeof useBluesky>, 'firehose'> = useBluesky(), queue = queueProject) {
  const caughtUp = new AbortController()
  const [error] = await bluesky.firehose({
    collections: ['app.bsky.feed.post'],
    batchSize: 1000,
    batchWait: `${config.firehoseFlushMs}ms`,
    signal: AbortSignal.any([signal, caughtUp.signal]),
    async onEvents(events) {
      for (const domain of announcedProjects(events)) {
        const result = await queue(domain, 'bluesky')
        if (result.status === 'busy') break
      }
      if (events.some(event => event.time_us / 1000 >= until)) caughtUp.abort()
    },
  })
  if (error) throw error
}
