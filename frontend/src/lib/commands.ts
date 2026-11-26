/** Things the command palette can do, as opposed to places it can go. */
export type CommandKey = 'new-epic'

export interface Command {
  key: CommandKey
  label: string
  /** The words a query is matched against. */
  words: string[]
}

export const COMMANDS: Command[] = [{ key: 'new-epic', label: 'New epic', words: ['new', 'create', 'epic'] }]

const VERBS = ['new', 'create']

function tokensOf(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean)
}

/** Commands whose words start with every word of the query; all of them when nothing is typed. */
export function matchCommands(query: string): Command[] {
  const tokens = tokensOf(query)
  return COMMANDS.filter((command) => tokens.every((token) => command.words.some((word) => word.startsWith(token))))
}

/**
 * Whether the query asks to make something ("new epic", "create"), so commands should be listed
 * before matching items. A query such as "epic" is more likely a search, so items stay first.
 */
export function asksForCommand(query: string): boolean {
  const first = tokensOf(query)[0]
  return first !== undefined && VERBS.includes(first)
}
