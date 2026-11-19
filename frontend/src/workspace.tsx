import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, api, toApiError } from './api'
import type { Dashboard } from './types'

/** How often the browser asks the server whether anything changed. */
export const POLL_INTERVAL_MS = 3000

interface WorkspaceValue {
  /** The whole workspace, shared by every page; `null` until the first load. */
  data: Dashboard | null
  error: ApiError | null
  loading: boolean
  /** Grows with every change; pages that fetch their own data reload when it moves. */
  version: number
  /** Whether the last check reached the server. */
  live: boolean
  updatedAt: Date | null
  refresh: () => Promise<void>
}

const WorkspaceContext = createContext<WorkspaceValue | null>(null)

/**
 * Loads the workspace once and keeps it fresh: it polls a tiny `/api/changes` endpoint and only
 * reloads the full data when the version moved, so changes made by an agent show up on their own.
 * Polling pauses while the tab is hidden and resumes (with an immediate check) when it returns.
 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Dashboard | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [loading, setLoading] = useState(true)
  const [live, setLive] = useState(true)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const knownVersion = useRef<number | null>(null)
  const inFlight = useRef(false)

  const load = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    try {
      const next = await api.dashboard()
      knownVersion.current = next.version
      setData(next)
      setError(null)
      setLive(true)
      setUpdatedAt(new Date())
    } catch (caught) {
      setError(toApiError(caught))
      setLive(false)
    } finally {
      setLoading(false)
      inFlight.current = false
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    async function check() {
      if (document.visibilityState !== 'visible') return
      try {
        const { version } = await api.changes()
        setLive(true)
        if (knownVersion.current === null || version !== knownVersion.current) await load()
      } catch {
        setLive(false)
      }
    }
    const timer = window.setInterval(() => void check(), POLL_INTERVAL_MS)
    const onVisible = () => void check()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load])

  const value = useMemo<WorkspaceValue>(
    () => ({ data, error, loading, version: data?.version ?? 0, live, updatedAt, refresh: load }),
    [data, error, loading, live, updatedAt, load],
  )
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
}

/** The loaded workspace. Only call it below `AppShell`, which renders pages once data exists. */
export function useWorkspaceData(): Dashboard {
  const { data } = useWorkspace()
  if (data === null) throw new Error('The workspace has not loaded yet.')
  return data
}

export function useWorkspace(): WorkspaceValue {
  const value = useContext(WorkspaceContext)
  if (value === null) throw new Error('useWorkspace must be used inside <WorkspaceProvider>.')
  return value
}
