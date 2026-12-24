import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFeed } from './feed.ts'

type Bluesky = NonNullable<Parameters<typeof readFeed>[1]>
type Batch = Parameters<Parameters<Bluesky['firehose']>[0]['onEvents']>[0]

const post = (seconds: number, text = 'hello'): Batch[number] => ({
  did: 'did:plc:test',
  time_us: seconds * 1e6,
  kind: 'commit',
  commit: { rev: '1', operation: 'create', collection: 'app.bsky.feed.post', rkey: String(seconds), record: { text } },
})

// Like the Channel: it gives batches in order and stops at the first one after `signal` aborts.
function channel(batches: Batch[]) {
  const read: Batch[] = []
  const firehose: Bluesky['firehose'] = async ({ onEvents, signal }) => {
    for (const batch of batches) {
      if (signal?.aborted) break
      read.push(batch)
      await onEvents(batch)
    }
    return [undefined, { channel: 'bluesky' }]
  }
  return { read, firehose }
}

test('a feed run queues the missed announcements and stops at the time it started', async () => {
  const queued: string[] = []
  const bluesky = channel([[post(10, '#BuiltWithViteHub https://one.com')], [post(20), post(30, '#BuiltWithViteHub https://two.com')], [post(40)]])
  await readFeed({ signal: new AbortController().signal, until: 30_000 }, bluesky, async (domain) => {
    queued.push(domain)
    return { domain, status: 'queued', scannedAt: null }
  })
  assert.deepEqual(queued, ['one.com', 'two.com'])
  assert.equal(bluesky.read.length, 2)
})

test('without an end time the feed reads until its signal aborts', async () => {
  const stop = new AbortController()
  const bluesky = channel([[post(10)], [post(20)], [post(30)]])
  const { firehose } = bluesky
  await readFeed({ signal: stop.signal }, { firehose: options => firehose({ ...options, onEvents: async (events) => {
    await options.onEvents(events)
    if (bluesky.read.length === 2) stop.abort()
  } }) })
  assert.equal(bluesky.read.length, 2)
})
