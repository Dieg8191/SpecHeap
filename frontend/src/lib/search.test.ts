import { describe, expect, it } from 'vitest'
import { normalizeId, searchItems } from './search'
import { makeItem } from './testing'

const items = [
  makeItem('EPIC-001', 'epic', { title: 'Traceable specification workspace' }),
  makeItem('FEAT-001', 'feature', { title: 'Lifecycle and review workflow' }),
  makeItem('REQ-001', 'req', { title: 'Enforce the five-level hierarchy' }),
  makeItem('REQ-009', 'req', { title: 'Derive verified from verification results' }),
  makeItem('REQ-010', 'req', { title: 'Reject conflicting concurrent edits' }),
  makeItem('SPEC-009', 'spec', { title: 'Derived status' }),
  makeItem('VER-019', 'verification', { title: 'All passing verifies the item' }),
]

describe('normalizeId', () => {
  it('turns short forms into canonical ids', () => {
    expect(normalizeId('req9')).toBe('REQ-009')
    expect(normalizeId('req-9')).toBe('REQ-009')
    expect(normalizeId('REQ 009')).toBe('REQ-009')
    expect(normalizeId('feat1')).toBe('FEAT-001')
    expect(normalizeId('feature 1')).toBe('FEAT-001')
    expect(normalizeId('ver 19')).toBe('VER-019')
  })

  it('leaves anything else alone', () => {
    expect(normalizeId('  hierarchy ')).toBe('hierarchy')
    expect(normalizeId('req')).toBe('req')
  })

  it('does not rewrite what looks like the start of a longer id', () => {
    expect(normalizeId('req-0')).toBe('req-0')
    expect(normalizeId('req-00')).toBe('req-00')
    expect(normalizeId('req-01')).toBe('req-01')
    expect(normalizeId('req-009')).toBe('REQ-009')
  })
})

describe('searchItems', () => {
  const ids = (query: string) => searchItems(items, query).map((i) => i.id)

  it('finds an exact id first, even from a short form', () => {
    expect(ids('req9')[0]).toBe('REQ-009')
    expect(ids('REQ-009')[0]).toBe('REQ-009')
    expect(ids('req 9')[0]).toBe('REQ-009')
  })

  it('keeps matching while an id is still being typed', () => {
    // "req-0" and "req-00" must not be rewritten into the nonexistent REQ-000.
    expect(ids('req-0')).toEqual(['REQ-001', 'REQ-009', 'REQ-010'])
    expect(ids('req-00')).toEqual(['REQ-001', 'REQ-009'])
    expect(ids('req-01')).toEqual(['REQ-010'])
  })

  it('matches words in titles, case-insensitively', () => {
    expect(ids('HIERARCHY')).toEqual(['REQ-001'])
    expect(ids('review')).toEqual(['FEAT-001'])
  })

  it('requires every word to match', () => {
    expect(ids('derive verified')).toEqual(['REQ-009'])
    expect(ids('derive banana')).toEqual([])
  })

  it('ranks id prefixes above loose title matches and keeps hierarchy order on ties', () => {
    expect(ids('req-0')).toEqual(['REQ-001', 'REQ-009', 'REQ-010'])
    // "derive" starts the title of REQ-009 and a word in SPEC-009 ("Derived").
    expect(ids('deriv')).toEqual(['REQ-009', 'SPEC-009'])
  })

  it('returns nothing for an empty query and honors the limit', () => {
    expect(ids('   ')).toEqual([])
    expect(searchItems(items, 'e', 2)).toHaveLength(2)
  })
})
