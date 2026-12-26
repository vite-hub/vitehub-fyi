import { DEFAULT_BLOB_SERVE_ROUTE } from '@vite-hub/blob/served'

/** Widths offered in `HitImage` `srcset`, all members of `@vite-hub/blob`'s `defaultImageSizes`. */
export const HIT_IMAGE_WIDTHS = [384, 640, 750, 828, 1080] as const

/** Fallback `src` width for browsers or crawlers that ignore `srcset`. */
export const HIT_IMAGE_FALLBACK_WIDTH = 750

/** Matches the gallery grid breakpoints in `app/pages/index.vue` (1 col <= 40rem, 2 col <= 58rem, 3 col max 380px). */
export const HIT_IMAGE_SIZES = '(max-width: 40rem) 92vw, (max-width: 58rem) 46vw, 380px'

export type HitImageFormat = 'avif' | 'jpeg' | 'png' | 'webp'

const SAFE_BLOB_KEY = /^\/?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/
const SCHEME_PREFIX = /^[a-z][a-z\d+.-]*:\/\//i

function encodeSegment(segment: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(segment))
  } catch {
    return encodeURIComponent(segment)
  }
}

/** Resolves a Blob key to its served route path, matching `@vite-hub/blob/nuxt-image` encoding. */
export function resolveHitImageBaseUrl(src: string, baseURL: string = DEFAULT_BLOB_SERVE_ROUTE): string {
  const base = baseURL.replace(/\/+$/, '')
  if (SCHEME_PREFIX.test(src) || src.startsWith(`${base}/`)) return src
  if (SAFE_BLOB_KEY.test(src)) return `${base}/${src.charCodeAt(0) === 47 ? src.slice(1) : src}`
  return `${base}/${src.replace(/^\/+/, '').split('/').map(encodeSegment).join('/')}`
}

export interface HitImageAttributes {
  src: string
  srcset: string
  sizes: string
}

/** Builds exact `src`, deduplicated `srcset`, and `sizes` attributes for a ViteHub Blob preview image. */
export function buildHitImage(
  src: string,
  options?: { format?: HitImageFormat, baseURL?: string },
): HitImageAttributes {
  const base = resolveHitImageBaseUrl(src, options?.baseURL)
  const sep = base.includes('?') ? '&' : '?'
  const fmt = options?.format ? `&fmt=${options.format}` : ''
  return {
    src: `${base}${sep}w=${HIT_IMAGE_FALLBACK_WIDTH}${fmt}`,
    srcset: HIT_IMAGE_WIDTHS.map(w => `${base}${sep}w=${w}${fmt} ${w}w`).join(', '),
    sizes: HIT_IMAGE_SIZES,
  }
}
