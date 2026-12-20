/** Longest page text handed to the vision model, in characters. */
export const MAX_PAGE_TEXT_LENGTH = 2000

export interface PageTextFields {
  title: string
  description: string
  ogTitle: string
  ogDescription: string
  body: string
}

/**
 * Joins the extracted fields into labelled lines, dropping empty and duplicate values, and
 * caps the result at `MAX_PAGE_TEXT_LENGTH`. Body text comes last so a long page cannot
 * displace the metadata.
 */
export function composePageText(fields: PageTextFields): string {
  const lines: string[] = []
  const seen = new Set<string>()
  const add = (label: string, value: string): void => {
    const text = collapse(value)
    if (!text || seen.has(text)) return
    seen.add(text)
    lines.push(`${label}: ${text}`)
  }
  add('Title', fields.title)
  add('Description', fields.description)
  add('og:title', fields.ogTitle)
  add('og:description', fields.ogDescription)
  const body = collapse(fields.body).slice(0, MAX_PAGE_TEXT_LENGTH)
  if (body) lines.push(`Body text: ${body}`)
  return clipText(lines.join('\n'), MAX_PAGE_TEXT_LENGTH)
}

export function clipText(value: string, limit: number): string {
  return value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trim()
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}
