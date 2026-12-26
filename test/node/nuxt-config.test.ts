import assert from 'node:assert/strict'
import { test } from 'node:test'

const HOST_VARS = [
  'VITEHUB_HOST',
  'NITRO_PRESET',
  'SERVER_PRESET',
  'WORKERS_CI',
  'NETLIFY',
  'NOW_BUILDER',
  'VERCEL',
  'VERCEL_ENV',
  'DENO_DEPLOY',
  'DENO_DEPLOYMENT_ID',
] as const

async function loadConfig(vars: Record<string, string | undefined>, tag: string) {
  const saved = Object.fromEntries(HOST_VARS.map(name => [name, process.env[name]]))
  for (const name of HOST_VARS) delete process.env[name]
  for (const [name, value] of Object.entries(vars)) {
    if (value !== undefined) process.env[name] = value
  }
  Object.assign(globalThis, { defineNuxtConfig: <T>(config: T) => config })
  try {
    const { default: config } = await import(`../../nuxt.config.ts?host=${tag}`)
    return config
  } finally {
    for (const name of HOST_VARS) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  }
}

test('nuxt.config delegates host detection to vite-hub detectHost', async () => {
  const node = await loadConfig({}, 'node')
  assert.equal(node.vitehub.database.migrateOnDeploy, false)
  assert.equal(node.vitehub.kv, true)
  assert.equal('cloudflare' in node.vitehub, false)
  assert.equal('images' in node.vitehub.blob, false)
  assert.deepEqual(node.image, { provider: 'vitehub' })

  const workersCi = await loadConfig({ WORKERS_CI: '1' }, 'workers-ci')
  assert.equal(workersCi.vitehub.database.migrateOnDeploy, true)
  assert.deepEqual(workersCi.vitehub.blob.images, { transformer: 'photon' })
  assert.deepEqual(workersCi.vitehub.cloudflare, { vars: true })
  assert.equal(workersCi.image.provider, 'vitehub')
  assert.equal(workersCi.image.providers.vitehub.options.modifiers.format, 'jpeg')

  const emptyHost = await loadConfig({ VITEHUB_HOST: '', NITRO_PRESET: 'cloudflare_module' }, 'empty-host')
  assert.equal(emptyHost.vitehub.database.migrateOnDeploy, true)
  assert.deepEqual(emptyHost.vitehub.blob.images, { transformer: 'photon' })

  const serverPreset = await loadConfig({ SERVER_PRESET: 'cloudflare_module' }, 'server-preset')
  assert.deepEqual(serverPreset.vitehub.cloudflare, { vars: true })

  const vercelEnv = await loadConfig({ VERCEL_ENV: 'production' }, 'vercel-env')
  assert.equal(vercelEnv.vitehub.database.migrateOnDeploy, true)
  assert.deepEqual(vercelEnv.vitehub.kv, { driver: 'database' })
  assert.equal(vercelEnv.vitehub.blob.driver, 'vercel')
  assert.equal(vercelEnv.vitehub.blob.access, 'private')
  assert.deepEqual(vercelEnv.image, { provider: 'vitehub' })
  assert.deepEqual(vercelEnv.vitehub.schedule, { cron: { feed: '0 1 * * *', outbox: '0 1 * * *' } })
})

test('nuxt.config lets browsers keep a screenshot but shared caches always ask', async () => {
  for (const [tag, vars] of [['node', {}], ['cloudflare', { WORKERS_CI: '1' }], ['vercel', { VERCEL_ENV: 'production' }]] as const) {
    const config = await loadConfig(vars, `cache-${tag}`)
    assert.deepEqual(config.vitehub.blob.serve, {
      access: 'public',
      headers: { 'Cache-Control': 'public, max-age=31536000, s-maxage=0, immutable' },
    })
  }
})
