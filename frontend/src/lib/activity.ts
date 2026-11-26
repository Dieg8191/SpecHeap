import type { ActivityEntry } from '../types'

export interface DescribedEntry {
  /** What happened, as a verb phrase: "approved", "marked stale"... */
  text: string
  /** Extra context: a status change, a cause, a result reference. */
  detail?: string
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function transition(details: Record<string, unknown>): string | undefined {
  const from = asString(details.from_status)
  const to = asString(details.to_status)
  return from && to ? `${from} → ${to}` : undefined
}

const CLEAR_CAUSES: Record<string, string> = {
  edit: 'an edit',
  move: 'a move',
  relink: 'a link change',
  stale: 'an upstream change',
}

function shorten(text: string | undefined): string | undefined {
  if (!text) return undefined
  return text.length > 140 ? `${text.slice(0, 137)}…` : text
}

/** A human-readable description of an audit entry. */
export function describeEntry(entry: ActivityEntry): DescribedEntry {
  const d = entry.details
  switch (entry.action) {
    case 'create_item': {
      const parent = asString(d.parent)
      return { text: 'created', detail: parent ? `under ${parent}` : undefined }
    }
    case 'update_item': {
      const fields = Array.isArray(d.fields) ? d.fields.filter((f): f is string => typeof f === 'string') : []
      return { text: 'edited', detail: fields.length ? `changed ${fields.join(' and ')}` : undefined }
    }
    case 'move_item': {
      const from = asString(d.from_parent)
      const to = asString(d.to_parent)
      return { text: 'moved', detail: from && to ? `from ${from} to ${to}` : undefined }
    }
    case 'propose_item':
      return { text: 'proposed for review', detail: transition(d) }
    case 'approve_item':
      return { text: 'approved', detail: transition(d) }
    case 'request_changes':
      return { text: 'requested changes', detail: shorten(asString(d.comment)) }
    case 'mark_implemented':
      return { text: 'marked as implemented', detail: asString(d.evidence) ?? transition(d) }
    case 'link_items':
      return { text: 'linked', detail: `${asString(d.relation) ?? 'link'} ${asString(d.to) ?? ''}`.trim() }
    case 'unlink_items':
      return { text: 'unlinked', detail: `${asString(d.relation) ?? 'link'} ${asString(d.to) ?? ''}`.trim() }
    case 'report_verification': {
      const result = asString(d.result) ?? 'a result'
      const parts = [asString(d.run_ref), shorten(asString(d.evidence))].filter(Boolean)
      return { text: `reported ${result}`, detail: parts.length ? parts.join(' · ') : undefined }
    }
    case 'clear_result': {
      const previous = asString(d.previous_result) ?? 'a result'
      const cause = CLEAR_CAUSES[asString(d.cause) ?? ''] ?? 'a change'
      const evidence = shorten(asString(d.previous_evidence))
      return { text: 'result cleared', detail: `was ${previous}, because of ${cause}${evidence ? ` · ${evidence}` : ''}` }
    }
    case 'mark_stale': {
      const cause = asString(d.caused_by)
      return { text: 'marked stale', detail: cause ? `because ${cause} changed` : undefined }
    }
    case 'derive_status':
      return { text: `became ${asString(d.to_status) ?? 'a new status'} automatically`, detail: transition(d) }
    default:
      return { text: entry.action.replaceAll('_', ' ') }
  }
}

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** "just now", "5 min ago", "2 h ago", "yesterday", "3 days ago". */
export function relativeTime(ts: string, now: Date = new Date()): string {
  const then = new Date(ts)
  if (Number.isNaN(then.getTime())) return ''
  const seconds = Math.max(0, Math.round((now.getTime() - then.getTime()) / 1000))
  if (seconds < 45) return 'just now'
  if (seconds < 90) return '1 min ago'
  if (seconds < HOUR) return `${Math.round(seconds / MINUTE)} min ago`
  if (seconds < 1.5 * HOUR) return '1 h ago'
  if (seconds < DAY) return `${Math.round(seconds / HOUR)} h ago`
  if (seconds < 2 * DAY) return 'yesterday'
  return `${Math.round(seconds / DAY)} days ago`
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** "Today", "Yesterday" or a short date, in the viewer's time zone. */
export function dayLabel(ts: string, now: Date = new Date()): string {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return 'Unknown date'
  if (sameDay(date, now)) return 'Today'
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameDay(date, yesterday)) return 'Yesterday'
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}

export function timeOfDay(ts: string): string {
  const date = new Date(ts)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function fullTimestamp(ts: string): string {
  const date = new Date(ts)
  return Number.isNaN(date.getTime()) ? ts : date.toLocaleString()
}

export interface DayGroup {
  label: string
  entries: ActivityEntry[]
}

/** Group entries (already newest first) under day headings, keeping their order. */
export function groupByDay(entries: ActivityEntry[], now: Date = new Date()): DayGroup[] {
  const groups: DayGroup[] = []
  for (const entry of entries) {
    const label = dayLabel(entry.ts, now)
    const last = groups[groups.length - 1]
    if (last && last.label === label) last.entries.push(entry)
    else groups.push({ label, entries: [entry] })
  }
  return groups
}
