import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultImageSizes, parseImageVariant } from '@vite-hub/blob/media'
import { DEFAULT_BLOB_SERVE_ROUTE } from '@vite-hub/blob/served'
import {
  buildHitImage,
  HIT_IMAGE_FALLBACK_WIDTH,
  HIT_IMAGE_SIZES,
  HIT_IMAGE_WIDTHS,
  resolveHitImageBaseUrl,
} from '../../shared/utils/hit-image.ts'

test('every HitImage width belongs to @vite-hub/blob defaultImageSizes with no duplicates', () => {
  const allowed = new Set(defaultImageSizes)
  const seen = new Set<number>()
  for (const width of HIT_IMAGE_WIDTHS) {
    assert.equal(allowed.has(width), true, `width ${width} is not in defaultImageSizes`)
    assert.equal(seen.has(width), false, `duplicate width ${width}`)
    seen.add(width)
  }
  assert.equal(allowed.has(HIT_IMAGE_FALLBACK_WIDTH), true)
  assert.equal(seen.has(HIT_IMAGE_FALLBACK_WIDTH), true)
})

test('buildHitImage produces exact deduplicated srcset and fallback src without format', () => {
  const img = buildHitImage('screenshots/example.com/abc-123.jpg')
  assert.equal(img.src, `${DEFAULT_BLOB_SERVE_ROUTE}/screenshots/example.com/abc-123.jpg?w=750`)
  assert.equal(img.sizes, HIT_IMAGE_SIZES)
  assert.equal(
    img.srcset,
    [
      '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=384 384w',
      '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=640 640w',
      '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=750 750w',
      '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=828 828w',
      '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=1080 1080w',
    ].join(', '),
  )

  for (const entry of img.srcset.split(', ')) {
    const [url, descriptor] = entry.split(' ')
    const width = Number(descriptor!.slice(0, -1))
    const parsed = parseImageVariant(new URL(url!, 'https://vitehub.fyi').searchParams)
    assert.deepEqual(parsed, { width })
  }
})

test('buildHitImage appends fmt=jpeg on Cloudflare and parses as a valid blob variant', () => {
  const img = buildHitImage('screenshots/example.com/abc-123.jpg', { format: 'jpeg' })
  assert.equal(img.src, '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=750&fmt=jpeg')
  assert.equal(
    img.srcset,
    [
      '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=384&fmt=jpeg 384w',
      '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=640&fmt=jpeg 640w',
      '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=750&fmt=jpeg 750w',
      '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=828&fmt=jpeg 828w',
      '/_vitehub/blob/screenshots/example.com/abc-123.jpg?w=1080&fmt=jpeg 1080w',
    ].join(', '),
  )

  for (const entry of img.srcset.split(', ')) {
    const [url, descriptor] = entry.split(' ')
    const width = Number(descriptor!.slice(0, -1))
    const parsed = parseImageVariant(new URL(url!, 'https://vitehub.fyi').searchParams)
    assert.deepEqual(parsed, { width, format: 'jpeg' })
  }
})

test('resolveHitImageBaseUrl encodes unusual segments without double-encoding or mangling full URLs', () => {
  assert.equal(
    resolveHitImageBaseUrl('/screenshots/my site/a%20b#1.jpg'),
    '/_vitehub/blob/screenshots/my%20site/a%20b%231.jpg',
  )
  assert.equal(
    resolveHitImageBaseUrl('screenshots/bad%ZZ/shot.jpg'),
    '/_vitehub/blob/screenshots/bad%25ZZ/shot.jpg',
  )
  assert.equal(
    resolveHitImageBaseUrl('/_vitehub/blob/screenshots/already.jpg'),
    '/_vitehub/blob/screenshots/already.jpg',
  )
  assert.equal(
    resolveHitImageBaseUrl('https://cdn.example.com/shot.jpg'),
    'https://cdn.example.com/shot.jpg',
  )
  assert.equal(
    buildHitImage('https://cdn.example.com/shot.jpg?v=1', { format: 'jpeg' }).src,
    'https://cdn.example.com/shot.jpg?v=1&w=750&fmt=jpeg',
  )
})
