import * as v from 'valibot'
import { readBody } from 'vite-hub/runtime/body'
import { publicFetch } from 'vite-hub/runtime/fetch'
import { config } from '../config.ts'
import { decodeEntities } from './entities.ts'
import { isEgressBlocked } from './egress.ts'

/** Only the project's own HTTPS homepage may declare its attribution. */
export async function readDeclaration(domain: string): Promise<{ title: string | null, githubRepo: string | null } | null> {
  try {
    const response = await publicFetch(`https://${domain}/`, {
      redirect: 'manual',
      headers: { accept: 'text/html', 'user-agent': `vitehub.fyi (+${config.publicUrl})` },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok || response.headers.get('built-with') !== 'ViteHub'
      || !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel()
      return null
    }
    const html = await readBody(response, { maxBytes: 128 * 1024, truncate: true })
    const title = extractTitle(html)?.trim()
    return { title: title ? decodeEntities(title) : null, githubRepo: await publicRepository(html, domain) }
  }
  catch (error) {
    if (isEgressBlocked(error)) return null
    throw error
  }
}

function isAsciiWordChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
}

function isRepoOwnerChar(code: number): boolean {
  return isAsciiWordChar(code) || code === 45
}

function isRepoNameChar(code: number): boolean {
  return isRepoOwnerChar(code) || code === 46
}

function isWhitespaceAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  if (code === 32 || (code >= 9 && code <= 13)) return true
  return code >= 0xA0 && /\s/.test(text.charAt(index))
}

function matchesAsciiIgnoreCase(text: string, offset: number, lower: string): boolean {
  if (offset + lower.length > text.length) return false
  for (let i = 0; i < lower.length; i++) {
    let code = text.charCodeAt(offset + i)
    if (code >= 65 && code <= 90) code += 32
    if (code !== lower.charCodeAt(i)) return false
  }
  return true
}

/** Linear-time equivalent of `/<title\b[^>]*>([^<]{1,300})<\/title>/i`. */
function extractTitle(html: string): string | null {
  let pos = 0
  while (pos < html.length) {
    const start = html.indexOf('<', pos)
    if (start === -1) return null
    const afterTag = start + 6
    if (afterTag >= html.length || !matchesAsciiIgnoreCase(html, start + 1, 'title') || isAsciiWordChar(html.charCodeAt(afterTag))) {
      pos = start + 1
      continue
    }
    const openEnd = html.indexOf('>', afterTag)
    if (openEnd === -1) return null
    const textStart = openEnd + 1
    const closeStart = html.indexOf('<', textStart)
    if (closeStart === -1) return null
    const textLen = closeStart - textStart
    if (textLen >= 1 && textLen <= 300 && matchesAsciiIgnoreCase(html, closeStart, '</title>')) {
      return html.slice(textStart, closeStart)
    }
    pos = closeStart
  }
  return null
}

function matchGithubHrefAt(html: string, eq: number, limit: number): string | null {
  if (!isWhitespaceAt(html, eq - 5) || !matchesAsciiIgnoreCase(html, eq - 4, 'href')) return null
  const openQuote = html.charCodeAt(eq + 1)
  if (openQuote !== 34 && openQuote !== 39) return null
  if (!matchesAsciiIgnoreCase(html, eq + 2, 'https://github.com/')) return null

  const repoStart = eq + 21
  let p = repoStart
  while (p < limit && isRepoOwnerChar(html.charCodeAt(p))) p++
  if (p === repoStart || p >= limit || html.charCodeAt(p) !== 47) return null

  const nameStart = ++p
  while (p < limit && isRepoNameChar(html.charCodeAt(p))) p++
  if (p === nameStart) return null

  const repoEnd = p
  if (p < limit && html.charCodeAt(p) === 47) p++
  if (p >= limit) return null
  const closeQuote = html.charCodeAt(p)
  if (closeQuote !== 34 && closeQuote !== 39) return null
  return html.slice(repoStart, repoEnd)
}

/** Linear-time equivalent of `/<a\b[^>]*?\shref=["']https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/?["']/i`. */
function extractGithubRepo(html: string): string | null {
  let nextEq = html.indexOf('=')
  if (nextEq === -1) return null

  let pos = 0
  while (pos < html.length) {
    const start = html.indexOf('<', pos)
    if (start === -1) return null
    const afterTag = start + 2
    if (afterTag >= html.length || !matchesAsciiIgnoreCase(html, start + 1, 'a') || isAsciiWordChar(html.charCodeAt(afterTag))) {
      pos = start + 1
      continue
    }
    const tagEnd = html.indexOf('>', afterTag)
    const limit = tagEnd === -1 ? html.length : tagEnd

    if (nextEq < afterTag + 5) {
      nextEq = html.indexOf('=', afterTag + 5)
      if (nextEq === -1) return null
    }
    while (nextEq !== -1 && nextEq < limit) {
      const repo = matchGithubHrefAt(html, nextEq, limit)
      if (repo !== null) return repo
      nextEq = html.indexOf('=', nextEq + 1)
    }
    if (nextEq === -1 || tagEnd === -1) return null
    pos = tagEnd + 1
  }
  return null
}

const repository = v.object({ private: v.literal(false), homepage: v.string() })

async function publicRepository(html: string, domain: string) {
  const repo = extractGithubRepo(html)
  if (!repo) return null
  try {
    const response = await publicFetch(`https://api.github.com/repos/${repo}`, {
      headers: { 'user-agent': 'vitehub.fyi' },
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    const result = v.safeParse(repository, await response.json())
    if (result.success && new URL(result.output.homepage).origin === `https://${domain}`) return repo
  }
  catch {
    // A GitHub outage must not delay publication.
  }
  return null
}
