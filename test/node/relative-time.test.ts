import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_RELATIVE_THRESHOLD_MS, NOW_WINDOW_MS, formatRelativeTime } from '../../shared/utils/relative-time.ts'

const NOW = Date.UTC(2026, 9, 15, 12, 0, 0) // 2026-10-15T12:00:00Z
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

test('formatRelativeTime returns undefined for invalid timestamps or now', () => {
  assert.equal(formatRelativeTime(Number.NaN, { now: NOW }), undefined)
  assert.equal(formatRelativeTime(Number.POSITIVE_INFINITY, { now: NOW }), undefined)
  assert.equal(formatRelativeTime('not-a-date', { now: NOW }), undefined)
  assert.equal(formatRelativeTime(new Date('invalid'), { now: NOW }), undefined)
  assert.equal(formatRelativeTime(NOW, { now: Number.NaN }), undefined)
})

test('formatRelativeTime collapses instants within NOW_WINDOW_MS to "now"', () => {
  const justPast = formatRelativeTime(NOW - (NOW_WINDOW_MS - 1_000), { now: NOW, timeZone: 'UTC' })
  assert.deepEqual(justPast, {
    datetime: '2026-10-15T11:59:01Z',
    mode: 'relative',
    label: 'now',
  })

  const justFuture = formatRelativeTime(NOW + 30_000, { now: NOW, timeZone: 'UTC' })
  assert.equal(justFuture?.label, 'now')
  assert.equal(justFuture?.mode, 'relative')
})

test('formatRelativeTime formats short relative durations across units', () => {
  assert.equal(formatRelativeTime(NOW - 5 * MINUTE, { now: NOW, timeZone: 'UTC' })?.label, '5 min. ago')
  assert.equal(formatRelativeTime(NOW - 2 * HOUR, { now: NOW, timeZone: 'UTC' })?.label, '2 hr. ago')
  assert.equal(formatRelativeTime(NOW - DAY, { now: NOW, timeZone: 'UTC' })?.label, 'yesterday')
  assert.equal(formatRelativeTime(NOW - 3 * DAY, { now: NOW, timeZone: 'UTC' })?.label, '3 days ago')
  assert.equal(formatRelativeTime(NOW - 7 * DAY, { now: NOW, timeZone: 'UTC' })?.label, 'last wk.')
  assert.equal(formatRelativeTime(NOW - 14 * DAY, { now: NOW, timeZone: 'UTC' })?.label, '2 wk. ago')
  assert.equal(formatRelativeTime(NOW + 2 * DAY, { now: NOW, timeZone: 'UTC' })?.label, 'in 2 days')
})

test('formatRelativeTime switches to short calendar dates at the 3-week threshold', () => {
  const justBelow = formatRelativeTime(NOW - (DEFAULT_RELATIVE_THRESHOLD_MS - 1_000), { now: NOW, timeZone: 'UTC' })
  assert.equal(justBelow?.mode, 'relative')
  assert.equal(justBelow?.label, '2 wk. ago')

  const atThreshold = formatRelativeTime(NOW - DEFAULT_RELATIVE_THRESHOLD_MS, { now: NOW, timeZone: 'UTC' })
  assert.deepEqual(atThreshold, {
    datetime: '2026-09-24T12:00:00Z',
    mode: 'absolute',
    label: 'Sep 24',
  })

  const priorYear = formatRelativeTime(Date.UTC(2025, 9, 12, 8, 30, 0), { now: NOW, timeZone: 'UTC' })
  assert.deepEqual(priorYear, {
    datetime: '2025-10-12T08:30:00Z',
    mode: 'absolute',
    label: 'Oct 12, 2025',
  })
})

test('formatRelativeTime is deterministic across year boundaries in UTC and explicit zones', () => {
  const jan1Utc = Date.UTC(2026, 0, 1, 2, 0, 0) // 2026-01-01T02:00:00Z (still Dec 31, 2025 in America/New_York)
  const dec1Utc = Date.UTC(2025, 11, 1, 12, 0, 0)

  // In UTC, dec1Utc (2025) and jan1Utc (2026) are in different years -> includes year
  assert.equal(formatRelativeTime(dec1Utc, { now: jan1Utc, timeZone: 'UTC' })?.label, 'Dec 1, 2025')
  // In America/New_York, both instants fall in 2025 -> omits year
  assert.equal(formatRelativeTime(dec1Utc, { now: jan1Utc, timeZone: 'America/New_York' })?.label, 'Dec 1')
})

test('formatRelativeTime accepts ISO strings and Date objects and preserves sub-second ISO precision', () => {
  const fromIso = formatRelativeTime('2026-10-15T09:59:00.250Z', { now: NOW, timeZone: 'UTC' })
  assert.deepEqual(fromIso, {
    datetime: '2026-10-15T09:59:00.250Z',
    mode: 'relative',
    label: '2 hr. ago',
  })

  const fromDate = formatRelativeTime(new Date(NOW - 3 * HOUR), { now: NOW, timeZone: 'UTC' })
  assert.deepEqual(fromDate, {
    datetime: '2026-10-15T09:00:00Z',
    mode: 'relative',
    label: '3 hr. ago',
  })
})
