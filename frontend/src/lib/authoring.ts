import type {
  ActivityEntry,
  Attachment,
  Item,
  ItemType,
  Overview,
  VerificationMethod,
  VerificationResult,
} from '../types'

export const MAX_TITLE = 200
export const MAX_COMMENT = 2000
export const MAX_EVIDENCE = 20_000

export const METHOD_LABEL: Record<VerificationMethod, string> = { manual: 'Manual', automated: 'Automated' }

/** Results that reject what was checked, and so must say why. */
export function needsExplanation(result: VerificationResult | null): boolean {
  return result === 'fail' || result === 'blocked'
}

/** What is wrong with a result about to be reported, or `null` when it is fine. */
export function resultProblem(result: VerificationResult | null, evidence: string): string | null {
  if (result === null) return 'Choose a result.'
  const length = evidence.trim().length
  if (needsExplanation(result) && length === 0) return `Explain why it is ${result}.`
  if (length > MAX_EVIDENCE) return `Keep the evidence under ${MAX_EVIDENCE} characters (now ${length}).`
  return null
}

/** What is missing to create an item of this type, or `null`. */
export function methodProblem(type: ItemType, method: VerificationMethod | null): string | null {
  return type === 'verification' && method === null ? 'Choose how it is performed.' : null
}

/** The history entry behind an item's current result. History is newest first. */
export function latestReport(item: Pick<Item, 'id' | 'result'>, history: ActivityEntry[]): ActivityEntry | null {
  if (item.result === null) return null
  return history.find((entry) => entry.action === 'report_verification' && entry.item_id === item.id) ?? null
}

/** The kinds of item that can be created under a parent of the given type. */
export const CHILD_TYPES: Record<ItemType, ItemType[]> = {
  epic: ['feature'],
  feature: ['req'],
  req: ['spec', 'verification'],
  spec: ['verification'],
  verification: [],
}

export const CHILD_LABEL: Record<ItemType, string> = {
  epic: 'epic',
  feature: 'feature',
  req: 'requirement',
  spec: 'spec',
  verification: 'verification',
}

/**
 * Whether the workspace has no epics yet. Every other item needs an epic above it, so this is also
 * the empty workspace.
 */
export function hasNoEpics(overview: Pick<Overview, 'by_type'>): boolean {
  return (overview.by_type.epic ?? 0) === 0
}

/** A message describing what is wrong with a title, or `null` when it is fine. */
export function titleProblem(title: string): string | null {
  const trimmed = title.trim()
  if (trimmed === '') return 'A title is required.'
  if (trimmed.length > MAX_TITLE) return `Keep the title under ${MAX_TITLE} characters (now ${trimmed.length}).`
  return null
}

/** A message describing what is wrong with a review comment, or `null` when it is fine. */
export function commentProblem(comment: string): string | null {
  const trimmed = comment.trim()
  if (trimmed === '') return 'Say what should change so the author can act on it.'
  if (trimmed.length > MAX_COMMENT) return `Keep the comment under ${MAX_COMMENT} characters (now ${trimmed.length}).`
  return null
}

export interface Feedback {
  comment: string
  ts: string
  actor: string
  attachments: Attachment[]
}

/**
 * The reviewer's comment an item is waiting on: the latest "request changes" since the item was
 * last proposed. History is newest first. Returns `null` once the item is proposed again.
 */
export function pendingFeedback(item: Pick<Item, 'status'>, history: ActivityEntry[]): Feedback | null {
  if (item.status !== 'draft') return null
  for (const entry of history) {
    if (entry.action === 'propose_item') return null
    if (entry.action === 'request_changes') {
      const comment = entry.details.comment
      return typeof comment === 'string' && comment !== '' ? { comment, ts: entry.ts, actor: entry.actor, attachments: entry.attachments } : null
    }
  }
  return null
}
