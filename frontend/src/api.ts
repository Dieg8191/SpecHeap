import type {
  Actor,
  ActivityPage,
  Dashboard,
  EditImpact,
  ItemDetail,
  ItemType,
  LinkTargets,
  MoveImpact,
  MoveTargets,
  NextWork,
  Relation,
  VerificationMethod,
  VerificationResult,
} from './types'
import type { Upload } from './lib/evidence'

/** An error returned by the API, using the same codes as the Python core. */
export class ApiError extends Error {
  readonly code: string
  readonly hint?: string
  readonly status: number
  /** Extra data the server attached, such as `current_revision` on a revision conflict. */
  readonly details?: Record<string, unknown>

  constructor(code: string, message: string, status: number, hint?: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.hint = hint
    this.details = details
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
    const error = (body as { error?: { code?: string; message?: string; hint?: string; details?: Record<string, unknown> } } | null)?.error
    throw new ApiError(
      error?.code ?? 'HTTP_ERROR',
      error?.message ?? (response.statusText || `Request failed (${response.status})`),
      response.status,
      error?.hint,
      error?.details,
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

/** A state-changing request: carries the CSRF token and an optional JSON body. */
async function send<T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const attempt = async (refresh: boolean) =>
    request<T>(path, {
      method,
      headers: {
        'X-CSRF-Token': await getCsrfToken(refresh),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  try {
    return await attempt(false)
  } catch (error) {
    // The server may have restarted and issued a new token: retry once with a fresh one.
    if (error instanceof ApiError && error.code === 'CSRF_INVALID') return attempt(true)
    throw error
  }
}

export interface NewItem {
  type: ItemType
  parent_id?: string
  title: string
  body?: string
  /** Required for verifications. */
  method?: VerificationMethod
}

export interface ItemEdit {
  /** The revision the edit is based on; the server rejects it if the item has changed since. */
  expected_revision: string
  title?: string
  body?: string
  method?: VerificationMethod
}

export interface VerificationReport {
  result: VerificationResult
  evidence?: string
  run_ref?: string
  attachments?: Upload[]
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

const itemPath = (id: string, rest: string) => `/api/items/${encodeURIComponent(id)}/${rest}`

export const attachmentUrl = (id: string) => `/api/attachments/${encodeURIComponent(id)}`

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
    send<ItemDetail>('POST', `/api/items/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}`),
  /** What editing this item would send back to review and mark stale. Changes nothing. */
  impact: (id: string) => request<EditImpact>(`/api/items/${encodeURIComponent(id)}/impact`),
  createItem: (input: NewItem) => send<ItemDetail>('POST', '/api/items', input),
  updateItem: (id: string, edit: ItemEdit) => send<ItemDetail>('PATCH', `/api/items/${encodeURIComponent(id)}`, edit),
  reportResult: (id: string, report: VerificationReport) =>
    send<ItemDetail>('POST', `/api/items/${encodeURIComponent(id)}/result`, report),
  requestChanges: (id: string, comment: string, attachments: Upload[] = []) =>
    send<ItemDetail>('POST', `/api/items/${encodeURIComponent(id)}/request-changes`, { comment, attachments }),
  linkTargets: (id: string, relation: Relation) =>
    request<LinkTargets>(itemPath(id, `link-targets${queryString({ relation })}`)),
  addLink: (id: string, relation: Relation, targetId: string) =>
    send<ItemDetail>('POST', itemPath(id, 'links'), { relation, target_id: targetId }),
  removeLink: (id: string, relation: Relation, targetId: string) =>
    send<ItemDetail>('DELETE', itemPath(id, `links/${encodeURIComponent(relation)}/${encodeURIComponent(targetId)}`)),
  moveTargets: (id: string) => request<MoveTargets>(itemPath(id, 'move-targets')),
  moveImpact: (id: string, parentId: string) =>
    request<MoveImpact>(itemPath(id, `move-impact${queryString({ parent_id: parentId })}`)),
  moveItem: (id: string, parentId: string, expectedRevision: string) =>
    send<ItemDetail>('POST', itemPath(id, 'move'), { parent_id: parentId, expected_revision: expectedRevision }),
}
