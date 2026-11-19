import type { Actor, ActivityPage, Dashboard, ItemDetail, NextWork } from './types'

/** An error returned by the API, using the same codes as the Python core. */
export class ApiError extends Error {
  readonly code: string
  readonly hint?: string
  readonly status: number

  constructor(code: string, message: string, status: number, hint?: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.hint = hint
  }
}

/** Normalize anything thrown while talking to the API into an `ApiError`. */
export function toApiError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError('UNKNOWN', String(error), 0)
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, init)
  } catch {
    throw new ApiError('NETWORK_ERROR', 'Could not reach the SpecHeap server.', 0, 'Is `specheap serve` running?')
  }
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string; hint?: string } } | null)?.error
    throw new ApiError(
      error?.code ?? 'HTTP_ERROR',
      error?.message ?? (response.statusText || `Request failed (${response.status})`),
      response.status,
      error?.hint,
    )
  }
  return body as T
}

let csrfToken: Promise<string> | null = null

function getCsrfToken(refresh = false): Promise<string> {
  if (refresh || csrfToken === null) {
    csrfToken = request<{ csrf_token: string }>('/api/session').then((s) => s.csrf_token)
  }
  return csrfToken
}

async function post<T>(path: string): Promise<T> {
  const send = async (refresh: boolean) =>
    request<T>(path, { method: 'POST', headers: { 'X-CSRF-Token': await getCsrfToken(refresh) } })
  try {
    return await send(false)
  } catch (error) {
    // The server may have restarted and issued a new token: retry once with a fresh one.
    if (error instanceof ApiError && error.code === 'CSRF_INVALID') return send(true)
    throw error
  }
}

export interface ActivityQuery {
  itemId?: string
  actor?: Actor
  limit?: number
  offset?: number
}

function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

export const api = {
  dashboard: () => request<Dashboard>('/api/dashboard'),
  /** A cheap number that grows with every change in the workspace. */
  changes: () => request<{ version: number }>('/api/changes'),
  activity: (query: ActivityQuery = {}) =>
    request<ActivityPage>(
      `/api/activity${queryString({ item_id: query.itemId, actor: query.actor, limit: query.limit, offset: query.offset })}`,
    ),
  nextWork: (limit = 50) => request<NextWork>(`/api/next-work${queryString({ limit })}`),
  item: (id: string) => request<ItemDetail>(`/api/items/${encodeURIComponent(id)}`),
  runAction: (id: string, action: string) =>
    post<ItemDetail>(`/api/items/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}`),
}
