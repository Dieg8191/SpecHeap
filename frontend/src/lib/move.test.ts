import { describe, expect, it } from 'vitest'
import type { MoveImpact } from '../types'
import { previewOf } from './move'

const impact = (overrides: Partial<MoveImpact> = {}): MoveImpact => ({
  item_id: 'SPEC-001',
  from_parent: 'REQ-001',
  to_parent: 'REQ-002',
  status_after_move: 'draft',
  returns_to_review: false,
  would_become_stale: [],
  removed_links: [],
  parent_changes: [],
  clears_results: [],
  ...overrides,
})

describe('previewOf', () => {
  it('only names the move when nothing else happens', () => {
    expect(previewOf(impact())).toEqual({
      headline: 'SPEC-001 moves from REQ-001 to REQ-002.',
      review: null,
      stale: [],
      moreStale: 0,
      notes: [],
    })
  })

  it('warns when the item returns to review', () => {
    const preview = previewOf(impact({ returns_to_review: true, status_after_move: 'proposed' }))
    expect(preview.review).toBe('It goes back to proposed and needs approval again.')
  })

  it('names six stale dependents and counts the rest', () => {
    const many = Array.from({ length: 9 }, (_, index) => `VER-00${index + 1}`)
    const preview = previewOf(impact({ would_become_stale: many }))
    expect(preview.stale).toEqual(many.slice(0, 6))
    expect(preview.moreStale).toBe(3)
  })

  it('lists the results that will need a new run', () => {
    expect(previewOf(impact({ clears_results: ['VER-001'] })).notes).toEqual(['VER-001 loses its result and needs a new run.'])
  })

  it('explains removed links and parent status changes', () => {
    const preview = previewOf(
      impact({
        removed_links: [{ relation: 'satisfies', to: 'REQ-002' }],
        parent_changes: [{ id: 'REQ-001', from_status: 'verified', to_status: 'implemented' }],
      }),
    )
    expect(preview.notes).toEqual([
      'The “Also satisfies” link to REQ-002 is removed: it becomes the parent.',
      'REQ-001 changes from verified to implemented.',
    ])
  })
})
