const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY
const MONTH = 30 * DAY
const YEAR = 365 * DAY

/** Cutoff after which relative labels switch to short calendar dates ("Oct 12"). */
export const DEFAULT_RELATIVE_THRESHOLD_MS = 3 * WEEK

/** Instants within 60 seconds of `now` render as "now" so SSR and client agree cleanly. */
export const NOW_WINDOW_MS = MINUTE

export interface RelativeTimeParts {
  datetime: string
  label: string
  mode: 'relative' | 'absolute'
}

export interface RelativeTimeOptions {
  now?: number
  locale?: string
  style?: Intl.RelativeTimeFormatStyle
  thresholdMs?: number
  timeZone?: string
}

const relativeFormatters = new Map<string, Intl.RelativeTimeFormat>()
const dateFormatters = new Map<string, Intl.DateTimeFormat>()
const yearFormatters = new Map<string, Intl.DateTimeFormat>()

function getRelativeFormatter(locale: string, style: Intl.RelativeTimeFormatStyle): Intl.RelativeTimeFormat {
  const key = `${locale}|${style}`
  let formatter = relativeFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style })
    relativeFormatters.set(key, formatter)
  }
  return formatter
}

function getDateFormatter(locale: string, timeZone: string | undefined, withYear: boolean): Intl.DateTimeFormat {
  const key = `${locale}|${timeZone ?? ''}|${withYear ? 'y' : 'n'}`
  let formatter = dateFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      ...(withYear ? { year: 'numeric' } : {}),
      ...(timeZone ? { timeZone } : {}),
    })
    dateFormatters.set(key, formatter)
  }
  return formatter
}

function yearInZone(instant: number, timeZone: string | undefined): number {
  if (timeZone === 'UTC') return new Date(instant).getUTCFullYear()
  if (!timeZone) return new Date(instant).getFullYear()
  let formatter = yearFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric' })
    yearFormatters.set(timeZone, formatter)
  }
  return Number(formatter.format(instant))
}

function toEpochMs(at: number | string | Date): number {
  if (typeof at === 'number') return at
  if (at instanceof Date) return at.getTime()
  return Date.parse(at.trim())
}

function pickRelativeUnit(size: number): [Intl.RelativeTimeFormatUnit, number] {
  if (size < MINUTE) return ['second', SECOND]
  if (size < HOUR) return ['minute', MINUTE]
  if (size < DAY) return ['hour', HOUR]
  if (size < WEEK) return ['day', DAY]
  if (size < MONTH) return ['week', WEEK]
  if (size < YEAR) return ['month', MONTH]
  return ['year', YEAR]
}

/**
 * Formats an instant as a short relative label ("3 hr. ago", "yesterday") below `thresholdMs`
 * and as a short calendar date ("Oct 12" or "Oct 12, 2025") at or above it.
 *
 * Uses cached `Intl` formatters and a UTC/local fast-path for calendar year checks to avoid
 * per-render `Intl` allocations during SSR.
 */
export function formatRelativeTime(
  at: number | string | Date,
  options: RelativeTimeOptions = {},
): RelativeTimeParts | undefined {
  const instant = toEpochMs(at)
  if (!Number.isFinite(instant)) return undefined

  const now = options.now ?? Date.now()
  if (!Number.isFinite(now)) return undefined

  const locale = options.locale ?? 'en'
  const style = options.style ?? 'short'
  const thresholdMs = options.thresholdMs ?? DEFAULT_RELATIVE_THRESHOLD_MS
  const timeZone = options.timeZone

  const distance = instant - now
  const size = Math.abs(distance)
  const datetime = new Date(instant).toISOString().replace(/\.000Z$/, 'Z')

  if (size >= thresholdMs) {
    const sameYear = yearInZone(instant, timeZone) === yearInZone(now, timeZone)
    return {
      datetime,
      mode: 'absolute',
      label: getDateFormatter(locale, timeZone, !sameYear).format(instant),
    }
  }

  const formatter = getRelativeFormatter(locale, style)
  if (size < NOW_WINDOW_MS) {
    return {
      datetime,
      mode: 'relative',
      label: formatter.format(0, 'second'),
    }
  }

  const [unit, per] = pickRelativeUnit(size)
  return {
    datetime,
    mode: 'relative',
    label: formatter.format(Math.trunc(distance / per) || 0, unit),
  }
}
