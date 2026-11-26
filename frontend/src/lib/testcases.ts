import type { Item, VerificationMethod } from '../types'
import { selectionAfterRemoval } from './review'
import { searchItems } from './search'

export type View = 'pending' | 'failed' | 'skipped' | 'passed' | 'approval' | 'all'

export const VIEWS: { key: View; label: string; empty: string }[] = [
  { key: 'pending', label: 'Pending', empty: 'Nothing to run.' },
  { key: 'failed', label: 'Failed', empty: 'No failed test cases.' },
  { key: 'skipped', label: 'Skipped', empty: 'No skipped test cases.' },
  { key: 'passed', label: 'Passed', empty: 'No passed test cases yet.' },
  { key: 'approval', label: 'Needs approval', empty: 'Every test case is approved.' },
  { key: 'all', label: 'All', empty: 'No test cases match.' },
]

export interface CaseFilter {
  view: View
  method: VerificationMethod | null
  epicId: string | null
  featureId: string | null
  query: string
}

/** A manual test a person has to run: approved, and never run or blocked. */
export function isPending(item: Item): boolean {
  return (
    item.type === 'verification' &&
    item.method === 'manual' &&
    item.status === 'approved' &&
    (item.result === null || item.result === 'blocked')
  )
}

/** Why a result cannot be reported on a verification, or `null` when it can. */
export function runBlocker(item: Pick<Item, 'status'>): string | null {
  if (item.status === 'approved') return null
  if (item.status === 'proposed') return 'It is waiting for review. Approve it to run it.'
  if (item.status === 'stale') return 'Something it depends on changed. Review it and approve it again to run it.'
  return 'It is a draft. It has to be proposed and approved before it can be run.'
}

function inView(item: Item, view: View): boolean {
  if (view === 'all') return true
  if (view === 'pending') return isPending(item)
  if (view === 'approval') return item.status !== 'approved'
  const result = view === 'failed' ? 'fail' : view === 'passed' ? 'pass' : 'skipped'
  return item.status === 'approved' && item.result === result
}

function ancestors(byId: ReadonlyMap<string, Item>, item: Item): Item[] {
  const chain: Item[] = []
  let current = item.parent ? byId.get(item.parent) : undefined
  while (current && !chain.includes(current)) {
    chain.push(current)
    current = current.parent ? byId.get(current.parent) : undefined
  }
  return chain
}

const numberOf = (id: string) => Number(id.split('-')[1] ?? 0)

/** The verifications the filters keep, in id order (or best matches first when searching). */
export function filterCases(items: Item[], filter: CaseFilter): Item[] {
  const byId = new Map(items.map((item) => [item.id, item]))
  const kept = items.filter((item) => {
    if (item.type !== 'verification' || !inView(item, filter.view)) return false
    if (filter.method && item.method !== filter.method) return false
    const above = ancestors(byId, item).map((ancestor) => ancestor.id)
    if (filter.epicId && !above.includes(filter.epicId)) return false
    return !filter.featureId || above.includes(filter.featureId)
  })
  if (filter.query.trim() === '') return kept.sort((a, b) => numberOf(a.id) - numberOf(b.id))
  return searchItems(kept, filter.query, kept.length)
}

export interface CaseGroup {
  feature: Item | null
  cases: Item[]
}

/** Cases under the feature that owns their requirement, in feature and number order. */
export function groupByFeature(items: Item[], cases: Item[]): CaseGroup[] {
  const byId = new Map(items.map((item) => [item.id, item]))
  const groups = new Map<string, CaseGroup>()
  for (const item of [...cases].sort((a, b) => numberOf(a.id) - numberOf(b.id))) {
    const feature = ancestors(byId, item).find((ancestor) => ancestor.type === 'feature') ?? null
    const key = feature?.id ?? ''
    const group = groups.get(key) ?? { feature, cases: [] }
    group.cases.push(item)
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => numberOf(a.feature?.id ?? '') - numberOf(b.feature?.id ?? ''))
}

/** How many cases each view would show with the other filters as they are. */
export function viewCounts(items: Item[], filter: CaseFilter): Record<View, number> {
  return Object.fromEntries(VIEWS.map(({ key }) => [key, filterCases(items, { ...filter, view: key }).length])) as Record<View, number>
}

/** The case to move to after saving one: the next pending case in the order shown. */
export function nextPending(shown: Item[], savedId: string): string | null {
  const candidates = shown.filter((item) => item.id === savedId || isPending(item))
  if (!candidates.some((item) => item.id === savedId)) return candidates[0]?.id ?? null
  return selectionAfterRemoval(candidates, savedId, new Set([savedId]))
}
