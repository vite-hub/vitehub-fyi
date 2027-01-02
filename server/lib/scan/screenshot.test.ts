import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { customProvider, type FinishReason } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { blob } from 'vite-hub/blob'
import { setupViteHubTest } from 'vite-hub/test'
import { setVisionVerdict } from '../../../test/vision-model.ts'
import { config } from '../config.ts'
import { db } from '../db/vitehub.ts'

// A screenshot is taken only when a vision model can moderate it.
process.env.AI_GATEWAY_API_KEY = 'test'

const hub = setupViteHubTest()

const { captureScreenshot } = await import('./screenshot.ts')

const SHOT = { image: new Uint8Array([0xFF, 0xD8, 0xFF]), pageText: 'Docs' }
const VERDICT = { safety: 'safe', capture: 'ok', category: 'docs', altText: 'Docs page' }

function setRawVisionResponse(text: string, finishReason: FinishReason = 'stop'): void {
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  }
  const model = new MockLanguageModelV4({
    modelId: config.visionModel,
    doGenerate: async () => ({
      content: text ? [{ type: 'text' as const, text }] : [],
      finishReason: { unified: finishReason, raw: undefined },
      usage,
      warnings: [],
    }),
  })
  globalThis.AI_SDK_DEFAULT_PROVIDER = customProvider({ languageModels: { [config.visionModel]: model } })
}

// Keep one PGlite instance for this file. Recreating it on every reset can crash
// Node 24 while V8 frees compiled WebAssembly code.
let previousRuns = 0
beforeEach(async () => {
  previousRuns = hub.browserRuns.length
  const [error, listed] = await blob.list()
  if (error) throw error
  for (const item of listed.items) {
    const [deleteError] = await blob.delete(item.pathname)
    if (deleteError) throw deleteError
  }
  await db.query('DELETE FROM budgets')
  hub.setBrowser('capture', () => SHOT)
  setVisionVerdict(VERDICT)
})

test('a capture without a verdict throws and stores nothing', async () => {
  setVisionVerdict(null)
  await assert.rejects(captureScreenshot('https://example.com/', 'example.com'), /no verdict/)
  const [, listed] = await blob.list()
  assert.deepEqual(listed?.items, [])
})

test('a capture with a verdict stores the screenshot in Blob', async () => {
  const shot = await captureScreenshot('https://example.com/', 'example.com')
  assert.match(shot?.imageKey ?? '', /^screenshots\/example\.com\/[a-f0-9-]+\.jpg$/)
  const [, file] = await blob.get(shot!.imageKey)
  assert.deepEqual(new Uint8Array(await file!.arrayBuffer()), SHOT.image)
})

test('a capture that failed before the vision model read it throws and gives its vision slot back', async () => {
  hub.setBrowser('capture', () => { throw new Error('timeout') })
  process.env.MAX_VISION_PER_DAY = '1'
  process.env.MAX_SUBMIT_VISION_PER_DAY = '1'
  try {
    await assert.rejects(captureScreenshot('https://a.example/', 'a.example'), /timeout/)
    await assert.rejects(captureScreenshot('https://b.example/', 'b.example', { submitted: true }), /timeout/)
    await assert.rejects(captureScreenshot('https://c.example/', 'c.example', { submitted: true }), /timeout/)
    assert.equal(hub.browserRuns.length - previousRuns, 3)
  }
  finally {
    delete process.env.MAX_VISION_PER_DAY
    delete process.env.MAX_SUBMIT_VISION_PER_DAY
  }
})

test('no screenshot is taken when no vision model can moderate it', async () => {
  process.env.AI_GATEWAY_API_KEY = ''
  try {
    assert.equal(await captureScreenshot('https://example.com/', 'example.com'), null)
    assert.equal(hub.browserRuns.length - previousRuns, 0)
  }
  finally {
    process.env.AI_GATEWAY_API_KEY = 'test'
  }
})

test('submitted scans use only their share of the vision budget, and a spent budget throws', async () => {
  process.env.MAX_SUBMIT_VISION_PER_DAY = '1'
  try {
    await captureScreenshot('https://a.example/', 'a.example', { submitted: true })
    await assert.rejects(captureScreenshot('https://b.example/', 'b.example', { submitted: true }), /budget is spent/)
    await captureScreenshot('https://c.example/', 'c.example')
    assert.equal(hub.browserRuns.length - previousRuns, 2)
  }
  finally {
    delete process.env.MAX_SUBMIT_VISION_PER_DAY
  }
})

test('a failed vision budget write leaves the submitted scan slot available', async (t) => {
  process.env.MAX_SUBMIT_VISION_PER_DAY = '1'
  t.after(() => { delete process.env.MAX_SUBMIT_VISION_PER_DAY })
  const capture = () => captureScreenshot('https://a.example/', 'a.example', { submitted: true })

  await db.exec("ALTER TABLE budgets ADD CONSTRAINT block_vision CHECK (name <> 'vision')")
  try {
    await assert.rejects(capture(), /block_vision/)
    assert.equal(hub.browserRuns.length - previousRuns, 0)
  }
  finally {
    await db.exec('ALTER TABLE budgets DROP CONSTRAINT block_vision')
  }

  await capture()
  assert.equal(hub.browserRuns.length - previousRuns, 1)
})

test('transient vision failures release the vision budget so retries do not exhaust it', async (t) => {
  process.env.MAX_VISION_PER_DAY = '1'
  process.env.MAX_SUBMIT_VISION_PER_DAY = '1'
  t.after(() => {
    delete process.env.MAX_VISION_PER_DAY
    delete process.env.MAX_SUBMIT_VISION_PER_DAY
  })

  setVisionVerdict(null)
  for (let i = 0; i < 10; i++) {
    await assert.rejects(captureScreenshot('https://flaky.example/', 'flaky.example', { submitted: true }), /no verdict/)
  }

  setVisionVerdict(VERDICT)
  const shot = await captureScreenshot('https://ok.example/', 'ok.example', { submitted: true })
  assert.ok(shot?.imageKey)
  assert.equal(hub.browserRuns.length - previousRuns, 11)
})

test('completed vision responses keep the budget spent even when unusable or rejected', async (t) => {
  process.env.MAX_VISION_PER_DAY = '3'
  process.env.MAX_SUBMIT_VISION_PER_DAY = '3'
  t.after(() => {
    delete process.env.MAX_VISION_PER_DAY
    delete process.env.MAX_SUBMIT_VISION_PER_DAY
  })

  setVisionVerdict({ ...VERDICT, safety: 'nsfw' })
  assert.equal(await captureScreenshot('https://nsfw.example/', 'nsfw.example', { submitted: true }), null)

  setVisionVerdict({ ...VERDICT, capture: 'cookie-wall' })
  assert.equal(await captureScreenshot('https://wall.example/', 'wall.example', { submitted: true }), null)

  setRawVisionResponse(JSON.stringify(VERDICT), 'length')
  await assert.rejects(captureScreenshot('https://cut.example/', 'cut.example', { submitted: true }), /no verdict/)

  setVisionVerdict(VERDICT)
  await assert.rejects(captureScreenshot('https://fourth.example/', 'fourth.example', { submitted: true }), /budget is spent/)
  assert.equal(hub.browserRuns.length - previousRuns, 3)
})

test('vision-submit vs vision exhaustion reports the exact error message and does not leak vision-submit when vision is full', async (t) => {
  process.env.MAX_VISION_PER_DAY = '1'
  process.env.MAX_SUBMIT_VISION_PER_DAY = '1'
  t.after(() => {
    delete process.env.MAX_VISION_PER_DAY
    delete process.env.MAX_SUBMIT_VISION_PER_DAY
  })

  // Spend the total daily vision budget with a non-submitted scan; vision-submit still has room.
  await captureScreenshot('https://firehose.example/', 'firehose.example')
  await assert.rejects(
    captureScreenshot('https://submit-blocked.example/', 'submit-blocked.example', { submitted: true }),
    /vision: today's budget is spent/,
  )
  assert.equal(hub.browserRuns.length, 1)

  // Verify vision-submit was never incremented when vision was full.
  const submitBudget = await db.one<{ used: number }>(`SELECT used FROM budgets WHERE name = 'vision-submit'`)
  assert.equal(submitBudget?.used ?? 0, 0)

  // Raise total vision budget; the preserved vision-submit slot must still succeed once, then report submit share spent.
  process.env.MAX_VISION_PER_DAY = '3'
  await captureScreenshot('https://submit-ok.example/', 'submit-ok.example', { submitted: true })
  assert.equal(hub.browserRuns.length, 2)
  await assert.rejects(
    captureScreenshot('https://submit-second.example/', 'submit-second.example', { submitted: true }),
    /vision: the submit share of today's budget is spent/,
  )
  assert.equal(hub.browserRuns.length, 2)
})

test('submitted claimVision uses one transaction and release needs none', async (t) => {
  hub.setBrowser('capture', () => { throw new Error('timeout') })
  const txSpy = t.mock.method(db, 'transaction')

  await assert.rejects(captureScreenshot('https://a.example/', 'a.example', { submitted: true }), /timeout/)
  assert.equal(txSpy.mock.callCount(), 1)
})
