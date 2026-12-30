import assert from 'node:assert/strict'
import { test } from 'node:test'
import { announcedProjects } from './extract.ts'

const post = (record: unknown, operation = 'create') => ({ commit: { operation, record } })

test('Jetstream keeps only explicit announcements, once per site per batch', () => {
  const declaration = {
    text: 'Just shipped https://example.com #BuiltWithViteHub',
    facets: [{ features: [
      { $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com/' },
      { $type: 'app.bsky.richtext.facet#tag', tag: 'BuiltWithViteHub' },
    ] }],
  }
  assert.deepEqual([...announcedProjects([
    post(declaration),
    post({ text: '#builtwithvitehub https://example.com/docs' }),
    post({ text: 'https://ordinary.com' }),
    post({ text: '#BuiltWithViteHub2 https://other.com' }),
    post({ text: 'https://fragment.com/#BuiltWithViteHub' }),
    post({ text: '#BuiltWithViteHub https://old.com' }, 'delete'),
    post({ text: '#BuiltWithViteHub https://github.com/project' }),
    post({ text: '#BuiltWithViteHub https://one.com https://two.com' }),
    post({ text: 'Our new site #BuiltWithViteHub', embed: { external: { uri: 'https://docs.example.com/' } } }),
    post(null),
  ])], ['example.com', 'docs.example.com'])
})

test('affirmative Bluesky posts can declare a project without a hashtag', () => {
  const phrases = [
    'I built this with ViteHub',
    'Built with VITEHUB!',
    'Made with ViteHub.',
    'We made this with ViteHub',
    'Just shipped my site, built with ViteHub',
  ]
  for (const phrase of phrases) {
    const projects = announcedProjects([post({ text: phrase + ' https://example.com' })])
    assert.deepEqual([...projects], ['example.com'], phrase)
  }
})

test('mentions, questions and negative claims do not announce projects', () => {
  for (const phrase of [
    'Try ViteHub',
    'Built with ViteHubPlus',
    'Not built with ViteHub',
    'It was NOT made with ViteHub.',
    'This isn’t built with ViteHub',
    'This was never built with ViteHub',
    'Is this built with ViteHub?',
    'Was this built with ViteHub or something else?',
  ]) {
    assert.equal(announcedProjects([post({ text: phrase + ' https://example.com' })]).size, 0, phrase)
  }
})

test('a second domain in plain text disqualifies a post with a facet or embed', () => {
  const uri = 'https://one.com'
  const text = '#BuiltWithViteHub https://two.com'
  assert.equal(announcedProjects([
    post({ text, facets: [{ features: [{ $type: 'app.bsky.richtext.facet#link', uri }] }] }),
    post({ text, embed: { external: { uri } } }),
  ]).size, 0)
})

test('repeated single links are parsed once per batch without hiding roundups', (t) => {
  const calls = t.mock.method(URL.prototype, 'toString')
  const announce = (urls: string) => post({ text: `#BuiltWithViteHub ${urls}` })
  const one = announce('https://one.com')
  const two = announce('https://two.com')
  const roundup = announce('https://one.com https://three.com')
  assert.deepEqual([...announcedProjects([one, two, one, two])], ['one.com', 'two.com'])
  assert.equal(calls.mock.callCount(), 2)
  assert.deepEqual([...announcedProjects([one, roundup])], ['one.com'])
  assert.deepEqual([...announcedProjects([roundup, one])], ['one.com'])
})
