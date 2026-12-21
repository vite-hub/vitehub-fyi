import { parse } from 'tldts'

const SKIP_DOMAINS = new Set([
  'bsky.app',
  'bsky.social',
  'go.bsky.app',
  'staging.bsky.app',
  'twitter.com',
  'x.com',
  't.co',
  'youtube.com',
  'youtu.be',
  'm.youtube.com',
  'google.com',
  'www.google.com',
  'facebook.com',
  'm.facebook.com',
  'instagram.com',
  'tiktok.com',
  'reddit.com',
  'old.reddit.com',
  'github.com',
  'gist.github.com',
  'medium.com',
  'linkedin.com',
  'wikipedia.org',
  'en.wikipedia.org',
  'amazon.com',
  'amzn.to',
  'spotify.com',
  'open.spotify.com',
  'apple.com',
  'imdb.com',
  'discord.com',
  'discord.gg',
  'mastodon.social',
  'threads.net',
  'tumblr.com',
  'pinterest.com',
  'twitch.tv',
  'paypal.com',
  'patreon.com',
  'substack.com',
  'tinyurl.com',
  'bit.ly',
  'buff.ly',
  'ow.ly',
  'is.gd',
  'goo.gl',
  'lnkd.in',
  'dlvr.it',
  'ift.tt',
  'trib.al',
  'apple.news',
  'meli.la',
  'shar.es',
  'flip.it',
  'threads.com',
  // GIF / media pickers embedded by the Bluesky composer.
  'klipy.com',
  'tenor.com',
  'giphy.com',
  // Large user-content platforms; the link target isn't a site we'd attribute to a framework.
  'soundcloud.com',
  'vimeo.com',
  'imgur.com',
  'flickr.com',
  'i.redd.it',
  'v.redd.it',
])

export interface NormalisedUrl {
  href: string
  hostname: string
  registrable: string
}

export function normaliseUrl(raw: string): NormalisedUrl | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  // Only prefix when there's no scheme at all so we don't coerce mailto: / ftp: into https.
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
  const candidate = hasScheme ? trimmed : `https://${trimmed}`
  let u: URL
  try {
    u = new URL(candidate)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null

  if (u.username || u.password || u.port) return null
  const hostname = u.hostname.toLowerCase().replace(/\.$/, '')
  const parsed = parse(hostname)
  if (!parsed.domain || !parsed.isIcann) return null

  return {
    href: u.toString(),
    hostname,
    registrable: parsed.domain,
  }
}

export function shouldSkipDomain(domain: string): boolean {
  if (SKIP_DOMAINS.has(domain)) return true
  let dot = domain.indexOf('.')
  while (dot !== -1) {
    if (SKIP_DOMAINS.has(domain.slice(dot + 1))) return true
    dot = domain.indexOf('.', dot + 1)
  }
  return false
}

/** Keep the declared hostname intact, including a leading www. */
export function domainsFromUrls(urls: string[]): Set<string> {
  const out = new Set<string>()
  for (const raw of urls) {
    const normalised = normaliseUrl(raw)
    if (!normalised) continue
    if (shouldSkipDomain(normalised.hostname) || shouldSkipDomain(normalised.registrable)) continue
    out.add(normalised.hostname)
  }
  return out
}
