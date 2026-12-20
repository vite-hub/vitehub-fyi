import assert from 'node:assert/strict'
import { test } from 'node:test'
import { composePageText, MAX_PAGE_TEXT_LENGTH } from './page-text.ts'

const EMPTY = { title: '', description: '', ogTitle: '', ogDescription: '', body: '' }

test('composePageText labels each field and drops duplicates', () => {
  const text = composePageText({
    title: 'Adult video hub',
    description: 'Watch free HD videos.',
    ogTitle: 'Adult video hub',
    ogDescription: 'Full scenes and live cam shows.',
    body: 'Are you 18 or   older?\nEnter Leave',
  })
  assert.equal(text, [
    'Title: Adult video hub',
    'Description: Watch free HD videos.',
    'og:description: Full scenes and live cam shows.',
    'Body text: Are you 18 or older? Enter Leave',
  ].join('\n'))
  assert.equal(composePageText({ ...EMPTY, ogTitle: 'Only an og:title' }), 'og:title: Only an og:title')
})

test('composePageText returns an empty string when nothing was read', () => {
  assert.equal(composePageText(EMPTY), '')
})

test('composePageText caps the result at the page text limit', () => {
  const text = composePageText({ ...EMPTY, body: 'word '.repeat(2000) })
  assert.equal(text.length, MAX_PAGE_TEXT_LENGTH)
  assert.equal(text.startsWith('Body text: word word'), true)
})

test('composePageText counts the label before clipping an emoji at the limit', () => {
  const body = 'a'.repeat(MAX_PAGE_TEXT_LENGTH - 'Body text: '.length - 1)
  assert.equal(composePageText({ ...EMPTY, body: body + '🌍' }), `Body text: ${body}`)
})

test('composePageText keeps the metadata when the body text is long', () => {
  const text = composePageText({
    ...EMPTY,
    title: 'Sexual health basics',
    description: 'Contraception, testing and consent.',
    body: 'word '.repeat(2000),
  })
  assert.equal(text.startsWith('Title: Sexual health basics\nDescription: Contraception, testing and consent.\nBody text:'), true)
})
