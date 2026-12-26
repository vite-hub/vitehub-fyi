import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createQueueNitroConfig, hubQueue } from '@vite-hub/queue/vite'

test('the Cloudflare build tells both queues to deliver a lone submission at once', async (t) => {
  // The call also writes generated files, so keep them out of the app's own `.vitehub`.
  const root = await mkdtemp(join(tmpdir(), 'fyi-queues-'))
  t.after(() => rm(root, { recursive: true }))
  await cp('server', join(root, 'server'), { recursive: true })

  const config = await createQueueNitroConfig(hubQueue({ driver: 'cloudflare' }), { root, projectRoot: root, nitro: { preset: 'cloudflare-module' } })
  const consumer = (name: string) => ({ queue: `queue--${Buffer.from(name).toString('hex')}`, max_batch_timeout: 0 })
  assert.partialDeepStrictEqual(config, {
    cloudflare: { wrangler: { queues: { consumers: [consumer('preview'), consumer('review')] } } },
  })
})
