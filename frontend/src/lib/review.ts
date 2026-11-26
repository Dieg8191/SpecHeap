import type { Item, StaleReason } from '../types'
import { relativeTime } from './activity'

/** The id to select after moving `delta` steps from `currentId`, clamped to the list. */
export function moveSelection(visible: Item[], currentId: string | null, delta: number): string | null {
  if (visible.length === 0) return null
  const index = visible.findIndex((item) => item.id === currentId)
  const next = index === -1 ? (delta >= 0 ? 0 : visible.length - 1) : Math.min(Math.max(index + delta, 0), visible.length - 1)
  return visible[next].id
}

/**
 * Which item to select once `removed` ids leave the list (they were just approved): the next
 * remaining item after the current one, otherwise the last one before it, otherwise nothing.
 */
export function selectionAfterRemoval(visible: Item[], currentId: string | null, removed: ReadonlySet<string>): string | null {
  const remaining = visible.filter((item) => !removed.has(item.id))
  if (remaining.length === 0) return null
  const currentIndex = visible.findIndex((item) => item.id === currentId)
  const after = remaining.find((item) => visible.indexOf(item) > currentIndex)
  return (after ?? remaining[remaining.length - 1]).id
}

/** Plain-text reason for a stale item, for places where a link cannot be nested. */
export function staleSummary(reason: StaleReason | null | undefined, now: Date = new Date()): string {
  if (!reason || reason.kind === 'unknown') return 'Something upstream changed'
  const when = reason.ts ? ` ${relativeTime(reason.ts, now)}` : ''
  if (reason.kind === 'failed_verification') return `A verification failed${when}`
  if (!reason.caused_by) return `Something upstream changed${when}`
  const who = reason.changed_by === 'agent' ? ' by an agent' : reason.changed_by === 'human' ? ' by a person' : ''
  const change = reason.change === 'move' ? 'moved' : 'edited'
  return `${reason.caused_by} was ${change}${who}${when}`
}
