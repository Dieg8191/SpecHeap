import type { Item, ItemType } from '../types'

const TYPE_ORDER: ItemType[] = ['epic', 'feature', 'req', 'spec', 'verification']
const PREFIX_TO_TYPE: Record<string, string> = { epic: 'EPIC', feat: 'FEAT', feature: 'FEAT', req: 'REQ', spec: 'SPEC', ver: 'VER' }

/**
 * Turn "req9", "req-9" or "REQ 009" into the canonical id "REQ-009"; anything else is returned
 * unchanged. Typing a short id in the palette therefore jumps straight to the item.
 */
export function normalizeId(query: string): string {
  const trimmed = query.trim()
  const match = /^(epic|feature|feat|req|spec|ver)[\s-]*(\d{1,6})$/i.exec(trimmed)
  if (!match) return trimmed
  const digits = match[2]
  // "req-0" or "req-01" are most likely a prefix of a longer id the user is still typing, so
  // only numbers without short leading zeros ("req9", "req-009") count as a complete id.
  if (digits.length < 3 && digits.startsWith('0')) return trimmed
  return `${PREFIX_TO_TYPE[match[1].toLowerCase()]}-${String(Number(digits)).padStart(3, '0')}`
}

function numberOf(item: Item): number {
  return Number(item.id.split('-')[1] ?? 0)
}

function score(item: Item, query: string, tokens: string[]): number {
  const id = item.id.toLowerCase()
  const title = item.title.toLowerCase()
  const words = title.split(/[^a-z0-9]+/)
  const haystack = `${id} ${title}`
  if (!tokens.every((token) => haystack.includes(token))) return 0

  if (id === query) return 100
  if (id.startsWith(query)) return 80
  if (id.includes(query)) return 60
  if (title.startsWith(query)) return 50
  if (tokens.every((token) => words.some((word) => word.startsWith(token)))) return 40
  return 20
}

/**
 * Items matching every word of the query in their id or title, best matches first. Exact and
 * prefix id matches rank highest, then title matches; ties keep hierarchy order.
 */
export function searchItems(items: Item[], rawQuery: string, limit = 30): Item[] {
  const query = rawQuery.trim().toLowerCase()
  if (query === '') return []
  const tokens = query.split(/\s+/).filter(Boolean)
  // A short id ("req9") only boosts the exact item; the raw text still drives normal matching,
  // so partial ids such as "req-0" keep matching while the user is typing.
  const canonical = normalizeId(rawQuery).toLowerCase()
  return items
    .map((item) => ({ item, score: item.id.toLowerCase() === canonical ? 110 : score(item, query, tokens) }))
    .filter((result) => result.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        TYPE_ORDER.indexOf(a.item.type) - TYPE_ORDER.indexOf(b.item.type) ||
        numberOf(a.item) - numberOf(b.item),
    )
    .slice(0, limit)
    .map((result) => result.item)
}
