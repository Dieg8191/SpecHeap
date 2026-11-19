import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, toApiError } from '../api'
import type { ApiError } from '../api'
import ActivityList from '../components/ActivityList'
import EmptyState from '../components/EmptyState'
import ErrorAlert from '../components/ErrorAlert'
import PageHeader from '../components/PageHeader'
import SectionCard from '../components/SectionCard'
import { useApi } from '../hooks/useApi'
import { normalizeId } from '../lib/search'
import type { Actor, ActivityEntry } from '../types'
import { useWorkspace, useWorkspaceData } from '../workspace'

const PAGE_SIZE = 50
const ACTORS: Actor[] = ['human', 'agent', 'system']

function parseActor(value: string | null): Actor | undefined {
  return ACTORS.find((actor) => actor === value)
}

export default function Activity() {
  const { items } = useWorkspaceData()
  const { version } = useWorkspace()
  const [params, setParams] = useSearchParams()
  const actor = parseActor(params.get('actor'))
  const itemFilter = params.get('item') ?? ''
  const [itemText, setItemText] = useState(itemFilter)
  const [extra, setExtra] = useState<ActivityEntry[]>([])
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState<ApiError | null>(null)

  const titles = useMemo(() => new Map(items.map((item) => [item.id, item.title])), [items])
  const itemId = itemFilter ? normalizeId(itemFilter).toUpperCase() : undefined
  const first = useApi(() => api.activity({ actor, itemId, limit: PAGE_SIZE }), [actor, itemId, version])

  // New filters or new changes start the list over, so "load more" never mixes two states.
  useEffect(() => {
    setExtra([])
    setMoreError(null)
  }, [actor, itemId, version])

  const entries = [...(first.data?.entries ?? []), ...extra]
  const total = first.data?.total ?? 0

  function update(next: { actor?: Actor | null; item?: string }) {
    const params = new URLSearchParams()
    const nextActor = next.actor === undefined ? actor : (next.actor ?? undefined)
    const nextItem = next.item === undefined ? itemFilter : next.item
    if (nextActor) params.set('actor', nextActor)
    if (nextItem) params.set('item', nextItem)
    setParams(params, { replace: true })
  }

  async function loadMore() {
    setLoadingMore(true)
    setMoreError(null)
    try {
      const page = await api.activity({ actor, itemId, limit: PAGE_SIZE, offset: entries.length })
      setExtra((previous) => [...previous, ...page.entries])
    } catch (caught) {
      setMoreError(toApiError(caught))
    } finally {
      setLoadingMore(false)
    }
  }

  return (
    <>
      <PageHeader title="Activity" subtitle="Everything that changed, who did it, and what it set off." />
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mb: 2, alignItems: { sm: 'center' } }}>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={actor ?? 'all'}
          onChange={(_, value: string | null) => value && update({ actor: value === 'all' ? null : (value as Actor) })}
          aria-label="Filter by actor"
        >
          <ToggleButton value="all">All</ToggleButton>
          <ToggleButton value="human">Humans</ToggleButton>
          <ToggleButton value="agent">Agents</ToggleButton>
          <ToggleButton value="system">System</ToggleButton>
        </ToggleButtonGroup>
        <TextField
          size="small"
          placeholder="Filter by item, e.g. REQ-008"
          value={itemText}
          onChange={(event) => setItemText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') update({ item: itemText.trim() })
          }}
          onBlur={() => update({ item: itemText.trim() })}
          slotProps={{ htmlInput: { 'aria-label': 'Filter by item id' } }}
          sx={{ minWidth: { sm: 280 } }}
        />
      </Stack>

      {first.error && <ErrorAlert error={first.error} />}
      {!first.data && !first.error && <CircularProgress aria-label="Loading" />}
      {first.data && (
        <SectionCard title="Timeline" subtitle={`${total} entr${total === 1 ? 'y' : 'ies'}`} flush>
          {entries.length === 0 ? (
            <EmptyState>No activity matches these filters.</EmptyState>
          ) : (
            <>
              <ActivityList entries={entries} titles={titles} grouped />
              {moreError && (
                <Box sx={{ p: 2 }}>
                  <ErrorAlert error={moreError} />
                </Box>
              )}
              {entries.length < total && (
                <Box sx={{ p: 2, textAlign: 'center', borderTop: 1, borderColor: 'divider' }}>
                  <Button onClick={() => void loadMore()} disabled={loadingMore}>
                    {loadingMore ? 'Loading…' : `Load more (${total - entries.length} older)`}
                  </Button>
                </Box>
              )}
            </>
          )}
        </SectionCard>
      )}
    </>
  )
}
