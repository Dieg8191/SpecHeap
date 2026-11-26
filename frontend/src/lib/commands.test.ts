import { describe, expect, it } from 'vitest'
import { asksForCommand, matchCommands } from './commands'

const keys = (query: string) => matchCommands(query).map((command) => command.key)

describe('matchCommands', () => {
  it('finds "New epic" by any of its words', () => {
    for (const query of ['new', 'create', 'epic', 'new epic', 'Create Epic', '  cre  ep ']) {
      expect(keys(query)).toEqual(['new-epic'])
    }
  })

  it('offers every command when nothing is typed', () => {
    expect(keys('')).toEqual(['new-epic'])
    expect(keys('   ')).toEqual(['new-epic'])
  })

  it('requires every word of the query to match', () => {
    expect(keys('new feature')).toEqual([])
    expect(keys('EPIC-001')).toEqual([])
    expect(keys('login')).toEqual([])
  })
})

describe('asksForCommand', () => {
  it('is true only when the query starts with a creation verb', () => {
    expect(asksForCommand('new epic')).toBe(true)
    expect(asksForCommand(' Create ')).toBe(true)
    expect(asksForCommand('epic')).toBe(false)
    expect(asksForCommand('epic new')).toBe(false)
    expect(asksForCommand('')).toBe(false)
  })
})
