import { describe, expect, it } from 'vitest'
import { moveSelection, selectionAfterRemoval, staleSummary } from './review'
import { makeItem } from './testing'

const queue = ['REQ-001', 'REQ-002', 'REQ-003', 'REQ-004'].map((id) => makeItem(id, 'req', { status: 'proposed' }))

describe('moveSelection', () => {
  it('moves and clamps at both ends', () => {
    expect(moveSelection(queue, 'REQ-002', 1)).toBe('REQ-003')
    expect(moveSelection(queue, 'REQ-002', -1)).toBe('REQ-001')
    expect(moveSelection(queue, 'REQ-004', 1)).toBe('REQ-004')
    expect(moveSelection(queue, 'REQ-001', -1)).toBe('REQ-001')
  })

  it('starts from the right end when nothing is selected', () => {
    expect(moveSelection(queue, null, 1)).toBe('REQ-001')
    expect(moveSelection(queue, null, -1)).toBe('REQ-004')
    expect(moveSelection(queue, 'REQ-404', 1)).toBe('REQ-001')
  })

  it('has nothing to select in an empty list', () => {
    expect(moveSelection([], 'REQ-001', 1)).toBeNull()
  })
})

describe('selectionAfterRemoval', () => {
  const removed = (...ids: string[]) => new Set(ids)

  it('picks the next remaining item after the current one', () => {
    expect(selectionAfterRemoval(queue, 'REQ-002', removed('REQ-002'))).toBe('REQ-003')
    expect(selectionAfterRemoval(queue, 'REQ-001', removed('REQ-001', 'REQ-002'))).toBe('REQ-003')
  })

  it('falls back to the last remaining item when the current one was at the end', () => {
    expect(selectionAfterRemoval(queue, 'REQ-004', removed('REQ-004'))).toBe('REQ-003')
    expect(selectionAfterRemoval(queue, 'REQ-003', removed('REQ-003', 'REQ-004'))).toBe('REQ-002')
  })

  it('selects nothing when the queue empties', () => {
    expect(selectionAfterRemoval(queue, 'REQ-001', removed('REQ-001', 'REQ-002', 'REQ-003', 'REQ-004'))).toBeNull()
  })
})

describe('staleSummary', () => {
  const now = new Date('2026-11-19T12:00:00Z')
  const ts = '2026-11-19T10:00:00Z'

  it('names the item that changed and who changed it', () => {
    expect(staleSummary({ kind: 'upstream_change', caused_by: 'REQ-008', changed_by: 'agent', change: 'edit', ts }, now)).toBe(
      'REQ-008 was edited by an agent 2 h ago',
    )
    expect(staleSummary({ kind: 'upstream_change', caused_by: 'REQ-008', changed_by: 'human', change: 'edit', ts: null }, now)).toBe('REQ-008 was edited by a person')
  })

  it('says when the cause was moved rather than edited', () => {
    const moved = { kind: 'upstream_change', caused_by: 'SPEC-002', changed_by: 'human', change: 'move', ts: null } as const
    expect(staleSummary(moved, now)).toBe('SPEC-002 was moved by a person')
  })

  it('handles failed verifications and unknown causes', () => {
    expect(staleSummary({ kind: 'failed_verification', caused_by: null, changed_by: null, change: null, ts }, now)).toBe('A verification failed 2 h ago')
    expect(staleSummary({ kind: 'unknown', caused_by: null, changed_by: null, change: null, ts: null }, now)).toBe('Something upstream changed')
    expect(staleSummary(null, now)).toBe('Something upstream changed')
  })
})
