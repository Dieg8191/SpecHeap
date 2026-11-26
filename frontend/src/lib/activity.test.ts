import { describe, expect, it } from 'vitest'
import { dayLabel, describeEntry, groupByDay, relativeTime } from './activity'
import { makeEntry } from './testing'

describe('describeEntry', () => {
  it('describes creation with its parent', () => {
    expect(describeEntry(makeEntry('create_item', { details: { parent: 'FEAT-001' } }))).toEqual({
      text: 'created',
      detail: 'under FEAT-001',
    })
    expect(describeEntry(makeEntry('create_item', { details: { parent: null } })).detail).toBeUndefined()
  })

  it('describes edits and the fields that changed', () => {
    expect(describeEntry(makeEntry('update_item', { details: { fields: ['title', 'body'] } }))).toEqual({
      text: 'edited',
      detail: 'changed title and body',
    })
  })

  it('says which result was cleared and why', () => {
    const entry = makeEntry('clear_result', {
      actor: 'system',
      details: { previous_result: 'pass', cause: 'stale', previous_evidence: 'seen on staging' },
    })
    expect(describeEntry(entry)).toEqual({
      text: 'result cleared',
      detail: 'was pass, because of an upstream change · seen on staging',
    })
  })

  it('includes the explanation of a blocked report', () => {
    const entry = makeEntry('report_verification', { details: { result: 'blocked', evidence: 'No environment' } })
    expect(describeEntry(entry)).toEqual({ text: 'reported blocked', detail: 'No environment' })
  })

  it('describes moves from one parent to another', () => {
    const entry = makeEntry('move_item', { details: { from_parent: 'REQ-001', to_parent: 'REQ-003' } })
    expect(describeEntry(entry)).toEqual({ text: 'moved', detail: 'from REQ-001 to REQ-003' })
  })

  it('shows lifecycle transitions', () => {
    const entry = makeEntry('approve_item', { details: { from_status: 'proposed', to_status: 'approved' } })
    expect(describeEntry(entry)).toEqual({ text: 'approved', detail: 'proposed → approved' })
    expect(describeEntry(makeEntry('propose_item')).text).toBe('proposed for review')
  })

  it('explains stale changes by their cause', () => {
    const entry = makeEntry('mark_stale', { actor: 'system', details: { caused_by: 'REQ-008' } })
    expect(describeEntry(entry)).toEqual({ text: 'marked stale', detail: 'because REQ-008 changed' })
  })

  it('describes derived statuses and verification results', () => {
    const derived = makeEntry('derive_status', { actor: 'system', details: { from_status: 'implemented', to_status: 'verified' } })
    expect(describeEntry(derived)).toEqual({ text: 'became verified automatically', detail: 'implemented → verified' })
    expect(describeEntry(makeEntry('report_verification', { details: { result: 'fail', run_ref: 'run-7' } }))).toEqual({
      text: 'reported fail',
      detail: 'run-7',
    })
  })

  it('shows the reviewer comment when changes are requested, shortened if long', () => {
    const short = makeEntry('request_changes', { actor: 'human', details: { comment: 'Add a timeout.' } })
    expect(describeEntry(short)).toEqual({ text: 'requested changes', detail: 'Add a timeout.' })
    const long = describeEntry(makeEntry('request_changes', { details: { comment: 'x'.repeat(300) } }))
    expect(long.detail).toHaveLength(138)
    expect(long.detail?.endsWith('…')).toBe(true)
    expect(describeEntry(makeEntry('request_changes')).detail).toBeUndefined()
  })

  it('describes links and falls back to a readable action name', () => {
    expect(describeEntry(makeEntry('link_items', { details: { relation: 'verifies', to: 'SPEC-001' } })).detail).toBe('verifies SPEC-001')
    expect(describeEntry(makeEntry('something_new')).text).toBe('something new')
  })
})

describe('relativeTime', () => {
  const now = new Date('2026-11-19T12:00:00Z')
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString()

  it('rounds into friendly units', () => {
    expect(relativeTime(ago(10), now)).toBe('just now')
    expect(relativeTime(ago(60), now)).toBe('1 min ago')
    expect(relativeTime(ago(5 * 60), now)).toBe('5 min ago')
    expect(relativeTime(ago(3600), now)).toBe('1 h ago')
    expect(relativeTime(ago(3 * 3600), now)).toBe('3 h ago')
    expect(relativeTime(ago(30 * 3600), now)).toBe('yesterday')
    expect(relativeTime(ago(4 * 86400), now)).toBe('4 days ago')
  })

  it('never reports the future and tolerates garbage', () => {
    expect(relativeTime(new Date(now.getTime() + 60_000).toISOString(), now)).toBe('just now')
    expect(relativeTime('not a date', now)).toBe('')
  })
})

describe('day grouping', () => {
  const now = new Date(2026, 10, 19, 15, 0)
  const at = (day: number, hour: number) => new Date(2026, 10, day, hour, 0).toISOString()

  it('labels today, yesterday and older days', () => {
    expect(dayLabel(at(19, 9), now)).toBe('Today')
    expect(dayLabel(at(18, 23), now)).toBe('Yesterday')
    expect(dayLabel(at(10, 9), now)).not.toMatch(/Today|Yesterday/)
    expect(dayLabel('garbage', now)).toBe('Unknown date')
  })

  it('keeps entries in order and starts a group whenever the day changes', () => {
    const entries = [
      makeEntry('a', { ts: at(19, 14) }),
      makeEntry('b', { ts: at(19, 9) }),
      makeEntry('c', { ts: at(18, 20) }),
    ]
    const groups = groupByDay(entries, now)
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Yesterday'])
    expect(groups[0].entries.map((e) => e.action)).toEqual(['a', 'b'])
  })
})
