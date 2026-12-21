import { test } from 'node:test'
import assert from 'node:assert/strict'
import { domainsFromUrls, normaliseUrl, shouldSkipDomain } from './domains.ts'

test('normalises a basic https URL', () => {
  const r = normaliseUrl('https://www.nuxt.com/docs')
  assert.equal(r?.hostname, 'www.nuxt.com')
  assert.equal(r?.registrable, 'nuxt.com')
})

test('rejects non-http(s) schemes', () => {
  assert.equal(normaliseUrl('mailto:foo@bar.com'), null)
  assert.equal(normaliseUrl('ftp://example.com'), null)
})

test('rejects garbage', () => {
  assert.equal(normaliseUrl(''), null)
  assert.equal(normaliseUrl('   '), null)
  assert.equal(normaliseUrl('not a url'), null)
})

test('rejects bare IPs / private TLDs', () => {
  assert.equal(normaliseUrl('http://192.168.1.1'), null)
  assert.equal(normaliseUrl('http://something.local'), null)
})

test('a project may only announce its own hostname', () => {
  assert.deepEqual([...domainsFromUrls(['https://www.example.com/foo', 'https://docs.example.com'])], ['www.example.com', 'docs.example.com'])
  assert.equal(normaliseUrl('https://user@example.com/'), null)
  assert.equal(normaliseUrl('https://example.com:3030'), null)
})

test('skip list catches obvious junk', () => {
  assert.equal(shouldSkipDomain('youtube.com'), true)
  assert.equal(shouldSkipDomain('www.youtube.com'), true)
  assert.equal(shouldSkipDomain('m.youtube.com'), true)
  assert.equal(shouldSkipDomain('deep.sub.youtube.com'), true)
  assert.equal(shouldSkipDomain('notyoutube.com'), false)
  assert.equal(shouldSkipDomain('nuxt.com'), false)
})
