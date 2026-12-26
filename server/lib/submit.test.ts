import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as v from 'valibot'
import { sanitizeSearchTerm } from '#shared/utils/search-term'
import { SubmitSchema } from './submit.ts'

test('SubmitSchema normalizes trimmed URLs and bare hostnames', async () => {
  assert.deepEqual(await v.parseAsync(SubmitSchema, { url: '  https://WWW.Example.com/docs?ref=1  ' }), {
    url: 'www.example.com',
  })
  assert.deepEqual(await v.parseAsync(SubmitSchema, { url: '  app.example.org/path  ' }), {
    url: 'app.example.org',
  })
})

test('SubmitSchema rejects empty, oversized, invalid, and skip-listed inputs with clear messages', async () => {
  const cases: Array<[string, string]> = [
    ['   ', 'enter a domain or url first'],
    [`https://example.com/${'a'.repeat(500)}`, 'url too long'],
    ['http://192.168.1.1', 'invalid url'],
    ['ftp://example.com', 'invalid url'],
    ['https://example.com:8080', 'invalid url'],
    ['https://youtube.com/watch?v=1', 'domain is on the global skip list'],
    ['https://m.youtube.com/watch?v=1', 'domain is on the global skip list'],
  ]

  for (const [input, message] of cases) {
    const parsed = await v.safeParseAsync(SubmitSchema, { url: input })
    assert.equal(parsed.success, false, `expected failure for ${input}`)
    assert.equal(parsed.issues[0]?.message, message, `unexpected message for ${input}`)
  }
})

test('sanitizeSearchTerm clamps length, strips ASCII control characters, and rejects non-strings', () => {
  assert.equal(sanitizeSearchTerm(null), '')
  assert.equal(sanitizeSearchTerm(undefined), '')
  assert.equal(sanitizeSearchTerm(42), '')
  assert.equal(sanitizeSearchTerm(['nuxt']), '')
  assert.equal(sanitizeSearchTerm('  \u0000nu\txt\r\n\u001f\u007f  '), 'nuxt')
  assert.equal(sanitizeSearchTerm('a'.repeat(120)).length, 100)
  assert.equal(sanitizeSearchTerm(`${'x'.repeat(98)}  tail`), 'x'.repeat(98))
})
