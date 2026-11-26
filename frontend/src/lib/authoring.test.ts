import { describe, expect, it } from 'vitest'
import { CHILD_LABEL, CHILD_TYPES, MAX_COMMENT, MAX_TITLE, commentProblem, hasNoEpics, latestReport, methodProblem, pendingFeedback, resultProblem, titleProblem } from './authoring'
import { makeEntry } from './testing'

describe('CHILD_TYPES', () => {
  it('follows the hierarchy', () => {
    expect(CHILD_TYPES.epic).toEqual(['feature'])
    expect(CHILD_TYPES.feature).toEqual(['req'])
    expect(CHILD_TYPES.req).toEqual(['spec', 'verification'])
    expect(CHILD_TYPES.spec).toEqual(['verification'])
    expect(CHILD_TYPES.verification).toEqual([])
  })

  it('lets every type except the epic be created from somewhere, and names them all', () => {
    const creatable = new Set(Object.values(CHILD_TYPES).flat())
    expect([...creatable].sort()).toEqual(['feature', 'req', 'spec', 'verification'])
    for (const type of Object.keys(CHILD_TYPES)) expect(CHILD_LABEL[type as keyof typeof CHILD_LABEL]).toBeTruthy()
  })
})

describe('resultProblem', () => {
  it('needs a result, and an explanation to reject', () => {
    expect(resultProblem(null, 'x')).toMatch(/Choose/)
    for (const result of ['fail', 'blocked'] as const) {
      expect(resultProblem(result, '  ')).toMatch(/Explain/)
      expect(resultProblem(result, 'it broke')).toBeNull()
    }
    for (const result of ['pass', 'skipped'] as const) expect(resultProblem(result, '')).toBeNull()
    expect(resultProblem('pass', 'x'.repeat(20_001))).toMatch(/under 20000/)
  })
})

describe('methodProblem', () => {
  it('requires a choice for verifications only', () => {
    expect(methodProblem('verification', null)).toMatch(/Choose/)
    expect(methodProblem('verification', 'manual')).toBeNull()
    expect(methodProblem('spec', null)).toBeNull()
  })
})

describe('latestReport', () => {
  it('finds the report behind the current result', () => {
    const report = makeEntry('report_verification', { item_id: 'VER-001' })
    expect(latestReport({ id: 'VER-001', result: 'pass' }, [makeEntry('clear_result'), report])).toBe(report)
    expect(latestReport({ id: 'VER-001', result: null }, [report])).toBeNull()
  })
})

describe('hasNoEpics', () => {
  it('is true only while there is no epic', () => {
    expect(hasNoEpics({ by_type: {} })).toBe(true)
    expect(hasNoEpics({ by_type: { epic: 0 } })).toBe(true)
    expect(hasNoEpics({ by_type: { epic: 1 } })).toBe(false)
  })
})

describe('titleProblem', () => {
  it('requires a title that is not only whitespace', () => {
    expect(titleProblem('')).toMatch(/required/)
    expect(titleProblem('   ')).toMatch(/required/)
    expect(titleProblem('Lock account')).toBeNull()
  })

  it('enforces the length limit on the trimmed title', () => {
    expect(titleProblem('x'.repeat(MAX_TITLE))).toBeNull()
    expect(titleProblem(`  ${'x'.repeat(MAX_TITLE)}  `)).toBeNull()
    expect(titleProblem('x'.repeat(MAX_TITLE + 1))).toMatch(/under 200/)
  })
})

describe('commentProblem', () => {
  it('requires a real comment within the limit', () => {
    expect(commentProblem('  \n ')).toMatch(/what should change/i)
    expect(commentProblem('Add a timeout.')).toBeNull()
    expect(commentProblem('x'.repeat(MAX_COMMENT))).toBeNull()
    expect(commentProblem('x'.repeat(MAX_COMMENT + 1))).toMatch(/under 2000/)
  })
})

describe('pendingFeedback', () => {
  const draft = { status: 'draft' } as const
  const requested = (comment: unknown, ts = '2026-11-19T10:00:00Z') =>
    makeEntry('request_changes', { actor: 'human', ts, details: { comment } })

  it('returns the reviewer comment while the item is still a draft', () => {
    const feedback = pendingFeedback(draft, [requested('Add a timeout.'), makeEntry('propose_item')])
    expect(feedback).toEqual({ comment: 'Add a timeout.', ts: '2026-11-19T10:00:00Z', actor: 'human', attachments: [] })
  })

  it('ignores edits made in response and keeps showing the comment', () => {
    const history = [makeEntry('update_item'), makeEntry('link_items'), requested('Split it.'), makeEntry('propose_item')]
    expect(pendingFeedback(draft, history)?.comment).toBe('Split it.')
  })

  it('stops once the item was proposed again', () => {
    const history = [makeEntry('propose_item'), requested('Old comment.')]
    expect(pendingFeedback(draft, history)).toBeNull()
  })

  it('only applies to drafts and needs an actual comment', () => {
    expect(pendingFeedback({ status: 'proposed' }, [requested('x')])).toBeNull()
    expect(pendingFeedback(draft, [requested('')])).toBeNull()
    expect(pendingFeedback(draft, [requested(undefined)])).toBeNull()
    expect(pendingFeedback(draft, [])).toBeNull()
  })

  it('uses the latest request when there are several', () => {
    const history = [requested('Second round.', '2026-11-19T12:00:00Z'), makeEntry('propose_item'), requested('First round.')]
    expect(pendingFeedback(draft, history)?.comment).toBe('Second round.')
  })
})
