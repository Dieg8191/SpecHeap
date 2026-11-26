import type { Item, ItemType, Relation } from '../types'
import { searchItems } from './search'

/** How many candidates a picker renders at once. */
export const PICKER_LIMIT = 30

/** The relation items of this type can add links with, or `null` when they have none. */
export function relationOf(type: ItemType): Relation | null {
  if (type === 'spec') return 'satisfies'
  return type === 'verification' ? 'verifies' : null
}

export const RELATION_FIELD: Record<Relation, string> = {
  satisfies: 'Also satisfies',
  verifies: 'Also verifies',
}

export interface Visible {
  shown: Item[]
  /** How many more matched but are not shown. */
  hidden: number
}

/**
 * The candidates a picker shows for a query: everything, in the order given, when nothing is
 * typed; otherwise the matches, best first. At most `limit` of them.
 */
export function visibleTargets(targets: Item[], query: string, limit = PICKER_LIMIT): Visible {
  const matched = query.trim() === '' ? targets : searchItems(targets, query, targets.length)
  return { shown: matched.slice(0, limit), hidden: Math.max(matched.length - limit, 0) }
}
