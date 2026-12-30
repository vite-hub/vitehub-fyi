import * as v from 'valibot'
import { domainsFromUrls } from './domains.ts'

const PostRecordSchema = v.object({
  text: v.optional(v.string()),
  facets: v.optional(v.array(v.object({
    features: v.optional(v.array(v.object({
      $type: v.optional(v.string()),
      uri: v.optional(v.string()),
    }))),
  }))),
  embed: v.optional(v.object({
    external: v.optional(v.object({ uri: v.optional(v.string()) })),
  })),
})

type PostRecord = v.InferOutput<typeof PostRecordSchema>

const URL_RE = /\bhttps?:\/\/[^\s<>"'`)]+/gi

export function extractUrls(record: PostRecord | undefined): string[] {
  if (!record) return []
  const urls = new Set<string>()

  if (record.facets) {
    for (const facet of record.facets) {
      if (!facet.features) continue
      for (const feature of facet.features) {
        if (feature.$type === 'app.bsky.richtext.facet#link' && feature.uri) {
          urls.add(feature.uri)
        }
      }
    }
  }

  const externalUri = record.embed?.external?.uri
  if (externalUri) urls.add(externalUri)

  for (const url of record.text?.match(URL_RE) ?? []) urls.add(url)

  return [...urls]
}

const MENTION = /vitehub/iu
const TAG = /(?:^|\s)#BuiltWithViteHub(?=$|[\s.,!])/iu
// Only accept affirmative clauses, so questions and "not built with" are ignored.
const DECLARATION = /(?:^|[.,!:;\n–—])\s*(?:(?:i|we)\s+)?(?:built|made)(?:\s+this)?\s+with\s+vitehub(?=$|[\s.,!:])/iu

function rawRecordText(record: unknown): string | undefined {
  if (typeof record !== 'object' || record === null || !('text' in record)) return undefined
  return typeof record.text === 'string' ? record.text : undefined
}

/** One shared project per announcement. Ignore link roundups and unrelated traffic. */
export function announcedProjects(events: readonly { commit: { operation: string, record?: unknown } }[]): Set<string> {
  const projects = new Set<string>()
  const singleLinks = new Set<string>()
  for (const { commit } of events) {
    if (commit.operation !== 'create') continue
    const rawText = rawRecordText(commit.record)
    if (!rawText || !MENTION.test(rawText)) continue
    const post = v.safeParse(PostRecordSchema, commit.record)
    if (!post.success || !post.output.text) continue
    const text = post.output.text.replace(URL_RE, ' ').trim()
    if (!TAG.test(text) && !DECLARATION.test(text)) continue
    const urls = extractUrls(post.output)
    // A roundup still needs every link, even when one already appeared on its own.
    const url = urls.length === 1 ? urls[0] : undefined
    if (url) {
      if (singleLinks.has(url)) continue
      singleLinks.add(url)
    }
    const domains = domainsFromUrls(urls)
    if (domains.size === 1) for (const domain of domains) projects.add(domain)
  }
  return projects
}
