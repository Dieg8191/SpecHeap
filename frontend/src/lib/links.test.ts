import { describe, expect, it } from 'vitest'
import { relationOf, visibleTargets } from './links'
import { makeItem } from './testing'

const reqs = Array.from({ length: 40 }, (_, index) => {
  const number = index + 1
  return makeItem(`REQ-${String(number).padStart(3, '0')}`, 'req', {
    title: number === 9 ? 'Lock the account' : `Requirement ${number}`,
  })
})
const ids = (query: string, limit?: number) => visibleTargets(reqs, query, limit).shown.map((item) => item.id)

describe('relationOf', () => {
  it('gives links to specs and verifications only', () => {
    expect(relationOf('spec')).toBe('satisfies')
    expect(relationOf('verification')).toBe('verifies')
    for (const type of ['epic', 'feature', 'req'] as const) expect(relationOf(type)).toBeNull()
  })
})

describe('visibleTargets', () => {
  it('keeps the order given and caps at 30 when nothing is typed', () => {
    const visible = visibleTargets(reqs, '  ')
    expect(visible.shown).toEqual(reqs.slice(0, 30))
    expect(visible.hidden).toBe(10)
  })

  it('finds by id, short id and title words', () => {
    expect(ids('REQ-009')[0]).toBe('REQ-009')
    expect(ids('req9')).toEqual(['REQ-009'])
    expect(ids('account lock')).toEqual(['REQ-009'])
  })

  it('counts every hidden match, even beyond the search default', () => {
    expect(visibleTargets(reqs, 'requirement', 5).hidden).toBe(34)
    expect(visibleTargets(reqs, 'nothing like this')).toEqual({ shown: [], hidden: 0 })
  })
})
