import type { MoveImpact } from '../types'
import { RELATION_FIELD } from './links'

/** How many stale dependents the preview names before summarising the rest. */
export const SHOWN_DEPENDENTS = 6

export interface MovePreview {
  headline: string
  /** Set when the item itself goes back to review. */
  review: string | null
  /** The first stale dependents; `moreStale` counts the others. */
  stale: string[]
  moreStale: number
  /** One sentence per link that will be removed or parent whose status will change. */
  notes: string[]
}

/** What the move dialog says before anything is saved. */
export function previewOf(impact: MoveImpact): MovePreview {
  return {
    headline: `${impact.item_id} moves from ${impact.from_parent ?? 'no parent'} to ${impact.to_parent}.`,
    review: impact.returns_to_review
      ? `It goes back to ${impact.status_after_move} and needs approval again.`
      : null,
    stale: impact.would_become_stale.slice(0, SHOWN_DEPENDENTS),
    moreStale: Math.max(impact.would_become_stale.length - SHOWN_DEPENDENTS, 0),
    notes: [
      ...impact.removed_links.map(
        (link) => `The “${RELATION_FIELD[link.relation]}” link to ${link.to} is removed: it becomes the parent.`,
      ),
      ...impact.parent_changes.map((change) => `${change.id} changes from ${change.from_status} to ${change.to_status}.`),
      ...impact.clears_results.map((id) => `${id} loses its result and needs a new run.`),
    ],
  }
}
