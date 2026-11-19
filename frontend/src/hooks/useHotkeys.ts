import { useEffect, useRef } from 'react'

type Handler = (event: KeyboardEvent) => void

/** True when the keystroke is meant for a text field and must not trigger shortcuts. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

/**
 * Single-key shortcuts (`j`, `k`, `ArrowDown`...). They are ignored while typing in a field and
 * when Ctrl, Meta or Alt are held, so they never fight browser or text-editing shortcuts.
 */
export function useHotkeys(handlers: Record<string, Handler>, enabled = true): void {
  const latest = useRef(handlers)
  useEffect(() => {
    latest.current = handlers
  })

  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return
      if (isTypingTarget(event.target)) return
      const handler = latest.current[event.key]
      if (handler) handler(event)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enabled])
}
