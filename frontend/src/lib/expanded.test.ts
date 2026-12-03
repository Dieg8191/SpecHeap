import { afterEach, describe, expect, it, vi } from 'vitest'
import { readExpanded, writeExpanded } from './expanded'

function stubStorage(initial?: string) {
  const values = new Map<string, string>()
  if (initial !== undefined) values.set('specheap-tree-expanded', initial)
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('expanded branches', () => {
  it('starts with every branch closed', () => {
    stubStorage()
    expect(readExpanded().size).toBe(0)
  })

  it('remembers what was left open, including closing everything', () => {
    stubStorage()
    writeExpanded(new Set(['EPIC-001', 'FEAT-001']))
    expect([...readExpanded()]).toEqual(['EPIC-001', 'FEAT-001'])
    writeExpanded(new Set())
    expect(readExpanded().size).toBe(0)
  })

  it('ignores unreadable stored values', () => {
    for (const value of ['not json', '{"a":1}', 'null']) {
      stubStorage(value)
      expect(readExpanded().size).toBe(0)
    }
    stubStorage('["REQ-001",5,null]')
    expect([...readExpanded()]).toEqual(['REQ-001'])
  })

  it('works when storage is unavailable', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(readExpanded().size).toBe(0)
    expect(() => writeExpanded(new Set(['EPIC-001']))).not.toThrow()
  })
})
