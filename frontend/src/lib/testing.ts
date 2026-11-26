import type { ActivityEntry, Item } from '../types'

/** Test helper: a minimal item. */
export function makeItem(id: string, type: Item['type'], overrides: Partial<Item> = {}): Item {
  return {
    id,
    type,
    title: id,
    status: 'draft',
    parent: null,
    body: '',
    satisfies: [],
    verifies: [],
    method: type === 'verification' ? 'automated' : null,
    result: null,
    evidence: '',
    run_ref: null,
    revision: 'r',
    ...overrides,
  }
}

/** Test helper: a minimal audit entry. */
export function makeEntry(action: string, overrides: Partial<ActivityEntry> = {}): ActivityEntry {
  return { ts: '2026-11-19T10:00:00+00:00', actor: 'agent', action, item_id: 'REQ-001', details: {}, attachments: [], ...overrides }
}
