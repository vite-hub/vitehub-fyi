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
  let lastOptions: Parameters<Bluesky['firehose']>[0] | undefined
  const firehose: Bluesky['firehose'] = async (options) => {
    lastOptions = options
    const { onEvents, signal } = options
    for (const batch of batches) {
      if (signal?.aborted) break
      read.push(batch)
      await onEvents(batch)
    }
    return [undefined, { channel: 'bluesky' }]
  }
  return { read, firehose, get options() { return lastOptions } }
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
  assert.equal(bluesky.options?.batchSize, 10_000)
  assert.equal(bluesky.options?.batchWait, '5000ms')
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
  assert.equal(bluesky.options?.batchSize, 5_000)
  assert.equal(bluesky.options?.batchWait, '5000ms')
})

test('once busy, readFeed skips queue calls for remaining batches in the same hour and resumes in the next hour', async () => {
  let clock = 1_700_000_000_000 // mid-hour
  const calls: string[] = []
  const bluesky = channel([
    [post(10, '#BuiltWithViteHub https://one.com'), post(11, '#BuiltWithViteHub https://two.com')],
    [post(20, '#BuiltWithViteHub https://three.com')],
    [post(30, '#BuiltWithViteHub https://four.com')],
  ])
  const { firehose } = bluesky
  let batchIndex = 0
  await readFeed(
    { signal: new AbortController().signal, until: 30_000 },
    {
      firehose: options => firehose({
        ...options,
        onEvents: async (events) => {
          // Advance into the next hour before the third batch to verify daemon recovery.
          if (batchIndex === 2) clock += 60 * 60 * 1000
          batchIndex++
          await options.onEvents(events)
        },
      }),
    },
    async (domain) => {
      calls.push(domain)
      return { domain, status: domain === 'one.com' ? 'busy' : 'queued', scannedAt: null }
    },
    () => clock,
  )

  assert.deepEqual(calls, ['one.com', 'four.com'])
  assert.equal(bluesky.read.length, 3)
})

test('a busy response crossing the hour leaves the new budget available', async () => {
  let clock = 3_599_999
  const calls: string[] = []
  const bluesky = channel([
    [post(10, '#BuiltWithViteHub https://one.com')],
    [post(20, '#BuiltWithViteHub https://two.com')],
  ])
  await readFeed({ signal: new AbortController().signal }, bluesky, async (domain) => {
    calls.push(domain)
    clock++
    return { domain, status: 'busy', scannedAt: null }
  }, () => clock)
  assert.deepEqual(calls, ['one.com', 'two.com'])
})
