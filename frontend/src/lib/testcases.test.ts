import { describe, expect, it } from 'vitest'
import type { Item, ItemType, Status, VerificationMethod, VerificationResult } from '../types'
import { NAV_ITEMS } from './nav'
import { filterCases, groupByFeature, isPending, nextPending, runBlocker, viewCounts } from './testcases'
import type { CaseFilter, View } from './testcases'
import { makeItem } from './testing'

const STATUSES: Status[] = ['draft', 'proposed', 'approved', 'implemented', 'verified', 'stale']
const RESULTS: (VerificationResult | null)[] = [null, 'pass', 'fail', 'blocked', 'skipped']
const METHODS: VerificationMethod[] = ['manual', 'automated']

const ver = (number: number, parent: string, overrides: Partial<Item> = {}) =>
  makeItem(`VER-${String(number).padStart(3, '0')}`, 'verification', {
    parent,
    method: 'manual',
    status: 'approved',
    ...overrides,
  })

const items: Item[] = [
  makeItem('EPIC-001', 'epic'),
  makeItem('EPIC-002', 'epic'),
  makeItem('FEAT-001', 'feature', { parent: 'EPIC-001' }),
  makeItem('FEAT-002', 'feature', { parent: 'EPIC-002' }),
  makeItem('REQ-001', 'req', { parent: 'FEAT-001' }),
  makeItem('REQ-002', 'req', { parent: 'FEAT-002' }),
  makeItem('SPEC-001', 'spec', { parent: 'REQ-001' }),
  ver(9, 'REQ-001', { title: 'Lock the account' }),
  ver(2, 'REQ-002', { result: 'blocked' }),
  ver(3, 'SPEC-001', { result: 'fail', method: 'automated' }),
  ver(4, 'REQ-002', { result: 'pass' }),
  ver(5, 'REQ-001', { result: 'skipped' }),
  ver(6, 'REQ-001', { status: 'proposed' }),
]

const filter = (overrides: Partial<CaseFilter> = {}): CaseFilter => ({
  view: 'all',
  method: null,
  epicId: null,
  featureId: null,
  query: '',
  ...overrides,
})
const ids = (overrides: Partial<CaseFilter> = {}) => filterCases(items, filter(overrides)).map((item) => item.id)

describe('isPending', () => {
  it('is true only for approved manual verifications without result or blocked', () => {
    for (const type of ['req', 'verification'] as ItemType[])
      for (const method of METHODS)
        for (const status of STATUSES)
          for (const result of RESULTS) {
            const item = makeItem(type === 'req' ? 'REQ-001' : 'VER-001', type, { method, status, result })
            const expected =
              type === 'verification' && method === 'manual' && status === 'approved' && (result === null || result === 'blocked')
            expect(isPending(item)).toBe(expected)
          }
  })

  it('is reachable from the navigation by label and keywords', () => {
    const page = NAV_ITEMS.find((item) => item.key === 'tests')
    expect(page?.label).toBe('Test cases')
    for (const word of ['testing', 'manual', 'run', 'pending']) expect(page?.keywords).toContain(word)
    const keys = NAV_ITEMS.map((item) => item.key)
    expect(keys.indexOf('tests')).toBe(keys.indexOf('review') + 1)
  })
})

describe('runBlocker', () => {
  it('lets only approved cases run and says why for the others', () => {
    expect(runBlocker({ status: 'approved' })).toBeNull()
    expect(runBlocker({ status: 'proposed' })).toMatch(/review/)
    expect(runBlocker({ status: 'stale' })).toMatch(/changed/)
    expect(runBlocker({ status: 'draft' })).toMatch(/draft/)
  })
})

describe('filterCases', () => {
  it('selects each view', () => {
    const expected: Record<View, string[]> = {
      pending: ['VER-002', 'VER-009'],
      failed: ['VER-003'],
      skipped: ['VER-005'],
      passed: ['VER-004'],
      approval: ['VER-006'],
      all: ['VER-002', 'VER-003', 'VER-004', 'VER-005', 'VER-006', 'VER-009'],
    }
    for (const [view, wanted] of Object.entries(expected)) expect(ids({ view: view as View })).toEqual(wanted)
  })

  it('filters by method, epic and feature', () => {
    expect(ids({ method: 'automated' })).toEqual(['VER-003'])
    expect(ids({ epicId: 'EPIC-002' })).toEqual(['VER-002', 'VER-004'])
    expect(ids({ featureId: 'FEAT-001' })).toEqual(['VER-003', 'VER-005', 'VER-006', 'VER-009'])
  })

  it('searches by id, short id and title', () => {
    expect(ids({ query: 'VER-009' })).toEqual(['VER-009'])
    expect(ids({ query: 'ver9' })).toEqual(['VER-009'])
    expect(ids({ query: 'account lock' })).toEqual(['VER-009'])
  })
})

describe('groupByFeature and counts', () => {
  it('groups cases under requirements and specs by feature, in order', () => {
    const groups = groupByFeature(items, filterCases(items, filter()))
    expect(groups.map((group) => [group.feature?.id, group.cases.map((item) => item.id)])).toEqual([
      ['FEAT-001', ['VER-003', 'VER-005', 'VER-006', 'VER-009']],
      ['FEAT-002', ['VER-002', 'VER-004']],
    ])
  })

  it('counts every view with the other filters applied', () => {
    expect(viewCounts(items, filter({ featureId: 'FEAT-002' }))).toEqual({
      pending: 1,
      failed: 0,
      skipped: 0,
      passed: 1,
      approval: 0,
      all: 2,
    })
  })
})

describe('nextPending', () => {
  const shown = [ver(1, 'REQ-001'), ver(2, 'REQ-001', { result: 'pass' }), ver(3, 'REQ-001'), ver(4, 'REQ-001')]

  it('moves to the next pending case, skipping the others', () => {
    expect(nextPending(shown, 'VER-001')).toBe('VER-003')
  })

  it('falls back to the previous one at the end, and to nothing when none is left', () => {
    expect(nextPending(shown, 'VER-004')).toBe('VER-003')
    expect(nextPending([ver(1, 'REQ-001')], 'VER-001')).toBeNull()
    expect(nextPending([], 'VER-001')).toBeNull()
  })
})
