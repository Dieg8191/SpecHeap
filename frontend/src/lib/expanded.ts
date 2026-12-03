const STORAGE_KEY = 'specheap-tree-expanded'

/** The branches the person left open. Every branch starts closed. */
export function readExpanded(): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set() // Storage can be unavailable or hold something unreadable.
  }
}

export function writeExpanded(ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...ids]))
  } catch {
    // Not persisting is fine; the choice still applies while the page is open.
  }
}
