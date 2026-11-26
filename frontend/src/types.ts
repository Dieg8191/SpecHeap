// Mirrors the JSON returned by the Python API (see specheap/core/schemas.py and web/app.py).

export type ItemType = 'epic' | 'feature' | 'req' | 'spec' | 'verification'
export type Status = 'draft' | 'proposed' | 'approved' | 'implemented' | 'verified' | 'stale'
export type VerificationResult = 'pass' | 'fail' | 'blocked' | 'skipped'
export type VerificationMethod = 'manual' | 'automated'

/** A stored evidence file; its content is served at `/api/attachments/{id}`. */
export interface Attachment {
  id: string
  item_id: string
  name: string
  media_type: string
  size: number
  sha256: string
  actor: string
  created_at: string
}
export type Relation = 'satisfies' | 'verifies'

export interface Item {
  id: string
  type: ItemType
  title: string
  status: Status
  parent: string | null
  body: string
  satisfies: string[]
  verifies: string[]
  /** Set on verifications only. */
  method: VerificationMethod | null
  result: VerificationResult | null
  evidence: string
  run_ref: string | null
  revision: string
}

export interface Overview {
  total_items: number
  by_type: Record<string, number>
  by_status: Record<string, number>
  coverage_percent: number
  gaps: number
  stale: number
}

export interface Gaps {
  reqs_without_spec: string[]
  reqs_without_verification: string[]
  specs_without_verification: string[]
  stale: string[]
  failed_verifications: string[]
}

export type Actor = 'human' | 'agent' | 'system'

export interface StaleReason {
  kind: 'upstream_change' | 'failed_verification' | 'unknown'
  /** The item whose change made this one stale (for `upstream_change`). */
  caused_by: string | null
  /** Who made that change. */
  changed_by: string | null
  /** What kind of change it was. */
  change: 'edit' | 'move' | null
  ts: string | null
}

export interface ActivityEntry {
  ts: string
  actor: Actor
  action: string
  item_id: string | null
  /** Everything else the audit entry recorded: statuses, causes, results... */
  details: Record<string, unknown>
  /** Evidence files submitted with (or cleared by) this entry. */
  attachments: Attachment[]
}

export interface ActivityPage {
  entries: ActivityEntry[]
  total: number
}

export interface Dashboard {
  /** Grows with every change; the UI polls `/api/changes` and reloads when it moves. */
  version: number
  overview: Overview
  gaps: Gaps
  items: Item[]
  stale_reasons: Record<string, StaleReason>
}

export interface NextWork {
  items: Item[]
}

export interface ActionView {
  slug: string
  label: string
  style: 'primary' | 'secondary'
  /** The UI must ask for a comment first and call a dedicated endpoint. */
  needs_input: boolean
}

/** What editing an item would set off, so a person can decide before saving. */
export interface EditImpact {
  item_id: string
  status_after_edit: Status
  /** The edit sends the item itself back to review. */
  returns_to_review: boolean
  /** Dependents that would be marked stale. */
  would_become_stale: string[]
  /** Verifications that would lose their result and need a new run. */
  clears_results: string[]
}

export interface LinkTargets {
  items: Item[]
}

export interface MoveTargets {
  items: Item[]
}

/** What moving an item would set off, so a person can decide before saving. */
export interface MoveImpact {
  item_id: string
  from_parent: string | null
  to_parent: string
  status_after_move: Status
  returns_to_review: boolean
  would_become_stale: string[]
  /** Links dropped because their target becomes the parent. */
  removed_links: { relation: Relation; to: string }[]
  /** Old and new parent whose derived status would change. */
  parent_changes: { id: string; from_status: Status; to_status: Status }[]
  clears_results: string[]
}

export interface ItemDetail {
  item: Item
  ancestors: Item[]
  children: Item[]
  downstream: Item[]
  targets: Item[]
  actions: ActionView[]
  stale_reason: StaleReason | null
  /** The most recent activity about this item and what it caused. */
  history: ActivityPage
  /** Every evidence file of this item, oldest first. */
  attachments: Attachment[]
}
