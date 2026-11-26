import OpenInNew from '@mui/icons-material/OpenInNew'
import TaskAlt from '@mui/icons-material/TaskAlt'
import Alert from '@mui/material/Alert'
import AlertTitle from '@mui/material/AlertTitle'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import ButtonBase from '@mui/material/ButtonBase'
import Card from '@mui/material/Card'
import Checkbox from '@mui/material/Checkbox'
import CircularProgress from '@mui/material/CircularProgress'
import Stack from '@mui/material/Stack'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useEffect, useMemo, useState } from 'react'
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom'
import { api, toApiError } from '../api'
import type { ApiError } from '../api'
import ActivityList from '../components/ActivityList'
import EmptyState from '../components/EmptyState'
import RequestChangesDialog from '../components/dialogs/RequestChangesDialog'
import ErrorAlert from '../components/ErrorAlert'
import ItemRows from '../components/ItemRow'
import MethodChip from '../components/MethodChip'
import RichText from '../components/RichText'
import SectionCard from '../components/SectionCard'
import StaleReasonText from '../components/StaleReasonText'
import StatusChip from '../components/StatusChip'
import TypeIcon from '../components/TypeIcon'
import { useApi } from '../hooks/useApi'
import { useHotkeys } from '../hooks/useHotkeys'
import { TYPE_LABEL } from '../lib/meta'
import { countsAsPass } from '../lib/tree'
import { moveSelection, selectionAfterRemoval, staleSummary } from '../lib/review'
import { MONO } from '../theme'
import type { Item, ItemDetail } from '../types'
import { useWorkspace, useWorkspaceData } from '../workspace'
import PageHeader from '../components/PageHeader'

type Filter = 'all' | 'proposed' | 'stale'

interface Failure {
  id: string
  error: ApiError
}

const clamp2 = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' } as const

function Kbd({ children }: { children: string }) {
  return (
    <Box component="kbd" sx={{ fontFamily: 'inherit', fontSize: '0.72rem', px: 0.7, border: 1, borderColor: 'divider', borderRadius: 0.75, bgcolor: 'action.hover' }}>
      {children}
    </Box>
  )
}

function Detail({
  detail,
  busy,
  onApprove,
  onRequestChanges,
}: {
  detail: ItemDetail
  busy: boolean
  onApprove: () => void
  onRequestChanges: () => void
}) {
  const { item } = detail
  const titles = useMemo(
    () => new Map([[item.id, item.title], ...[...detail.children, ...detail.downstream].map((i): [string, string] => [i.id, i.title])]),
    [item, detail.children, detail.downstream],
  )
  const verifications = [...detail.children, ...detail.downstream].filter(
    (candidate, index, all) => candidate.type === 'verification' && all.findIndex((o) => o.id === candidate.id) === index,
  )
  const canApprove = detail.actions.some((action) => action.slug === 'approve')
  const canRequestChanges = detail.actions.some((action) => action.slug === 'request-changes')

  return (
    <Stack spacing={2.5}>
      <Card sx={{ p: 2.5 }}>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-start' }}>
          <TypeIcon type={item.type} size={40} />
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="caption" color="text.secondary" sx={{ textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              {TYPE_LABEL[item.type]} ·{' '}
              <Box component="span" sx={{ fontFamily: MONO }}>
                {item.id}
              </Box>
            </Typography>
            <Typography variant="h1" component="h2" sx={{ fontSize: '1.3rem' }}>
              {item.title}
            </Typography>
          </Box>
          <MethodChip method={item.method} />
          <StatusChip status={item.status} />
        </Stack>

        {item.status === 'stale' && (
          <Alert severity="warning" sx={{ mt: 2 }}>
            <AlertTitle>Why this is stale</AlertTitle>
            It became stale because <StaleReasonText reason={detail.stale_reason} />. Check that it still holds, then approve it again.
          </Alert>
        )}

        <Stack direction="row" spacing={1.5} sx={{ mt: 2, alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
          {canApprove && (
            <Button variant="contained" onClick={onApprove} disabled={busy}>
              Approve <Kbd>A</Kbd>
            </Button>
          )}
          {canRequestChanges && (
            <Button variant="outlined" onClick={onRequestChanges} disabled={busy}>
              Request changes <Kbd>R</Kbd>
            </Button>
          )}
          <Button component={RouterLink} to={`/items/${item.id}`} endIcon={<OpenInNew fontSize="small" />}>
            Open full page
          </Button>
        </Stack>
      </Card>

      <SectionCard title={item.type === 'verification' ? 'How to verify' : 'Description'}>
        {item.body ? <RichText text={item.body} ears={item.type === 'req'} /> : <Typography color="text.secondary">No description.</Typography>}
      </SectionCard>

      {(item.type === 'req' || item.type === 'spec') && (
        <SectionCard
          title="Verifications"
          subtitle={verifications.length ? `${verifications.filter(countsAsPass).length} of ${verifications.length} pass` : undefined}
          flush
        >
          {verifications.length === 0 ? <EmptyState>No verifications yet. This is a traceability gap.</EmptyState> : <ItemRows items={verifications} showResult />}
        </SectionCard>
      )}

      {detail.history.entries.length > 0 && (
        <SectionCard title="Recent activity" flush>
          <ActivityList entries={detail.history.entries.slice(0, 4)} titles={titles} />
        </SectionCard>
      )}
    </Stack>
  )
}

export default function Review() {
  const { items, stale_reasons: reasons } = useWorkspaceData()
  const { version, refresh } = useWorkspace()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [filter, setFilter] = useState<Filter>('all')
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [failures, setFailures] = useState<Failure[]>([])
  const [changesFor, setChangesFor] = useState<Item | null>(null)

  const queue = useMemo(() => items.filter((i) => i.status === 'proposed' || i.status === 'stale'), [items])
  const counts = useMemo(
    () => ({ all: queue.length, proposed: queue.filter((i) => i.status === 'proposed').length, stale: queue.filter((i) => i.status === 'stale').length }),
    [queue],
  )
  const visible = useMemo(() => (filter === 'all' ? queue : queue.filter((i) => i.status === filter)), [queue, filter])

  // The selection lives in state (initialised from the URL) so that rapid key presses, which can
  // arrive before React re-renders, are applied one after another through functional updates.
  const [selection, setSelection] = useState<string | null>(() => params.get('item'))
  const firstId = visible[0]?.id ?? null
  const selectedId = visible.some((i) => i.id === selection) ? selection : firstId
  // Selections for items that already left the queue (approved elsewhere) disappear on their own.
  const checkedIds = useMemo(() => new Set([...checked].filter((id) => queue.some((i) => i.id === id))), [checked, queue])
  const busy = progress !== null

  const detail = useApi<ItemDetail | null>(async () => (selectedId ? api.item(selectedId) : null), [selectedId, version])

  // Keep the URL in step with the selection so the view can be shared and reloaded.
  useEffect(() => {
    if (!selectedId) return
    setParams((current) => (current.get('item') === selectedId ? current : { item: selectedId }), { replace: true })
  }, [selectedId, setParams])

  function select(id: string | null) {
    setSelection(id)
  }

  function moveBy(delta: number) {
    setSelection((current) => moveSelection(visible, visible.some((i) => i.id === current) ? current : firstId, delta))
  }

  async function approve(ids: string[]) {
    if (ids.length === 0 || busy) return
    const removed = new Set(ids)
    const nextId = selectionAfterRemoval(visible, selectedId, removed)
    const failed: Failure[] = []
    setFailures([])
    setProgress({ done: 0, total: ids.length })
    for (const [index, id] of ids.entries()) {
      try {
        await api.runAction(id, 'approve')
      } catch (caught) {
        failed.push({ id, error: toApiError(caught) })
      }
      setProgress({ done: index + 1, total: ids.length })
    }
    setProgress(null)
    setFailures(failed)
    setChecked(new Set(failed.map((f) => f.id)))
    await refresh()
    select(failed.length > 0 ? (failed[0]?.id ?? nextId) : nextId)
  }

  /** Only proposals can be sent back; stale items are approved again or edited by their author. */
  function startRequestChanges() {
    const item = visible.find((i) => i.id === selectedId)
    if (item && item.status === 'proposed' && !busy) setChangesFor(item)
  }

  async function changesSent(item: Item) {
    const nextId = selectionAfterRemoval(visible, selectedId, new Set([item.id]))
    await refresh()
    select(nextId)
  }

  function toggle(id: string) {
    const next = new Set(checkedIds)
    if (!next.delete(id)) next.add(id)
    setChecked(next)
  }

  useHotkeys({
    j: () => moveBy(1),
    ArrowDown: (event) => {
      event.preventDefault()
      moveBy(1)
    },
    k: () => moveBy(-1),
    ArrowUp: (event) => {
      event.preventDefault()
      moveBy(-1)
    },
    a: () => selectedId && void approve([selectedId]),
    r: startRequestChanges,
    x: () => selectedId && toggle(selectedId),
    o: () => selectedId && navigate(`/items/${selectedId}`),
    // Shortcuts must not act on the queue behind an open dialog.
  }, changesFor === null)

  const allChecked = visible.length > 0 && visible.every((i) => checkedIds.has(i.id))
  const someChecked = visible.some((i) => checkedIds.has(i.id))

  return (
    <>
      <PageHeader
        title="Review"
        subtitle={queue.length === 0 ? 'Nothing is waiting for a decision.' : `${queue.length} item${queue.length === 1 ? '' : 's'} waiting for a decision.`}
        actions={
          <ToggleButtonGroup size="small" exclusive value={filter} onChange={(_, value: Filter | null) => value && setFilter(value)} aria-label="Filter the review queue">
            <ToggleButton value="all">All {counts.all}</ToggleButton>
            <ToggleButton value="proposed">Proposed {counts.proposed}</ToggleButton>
            <ToggleButton value="stale">Stale {counts.stale}</ToggleButton>
          </ToggleButtonGroup>
        }
      />

      {failures.length > 0 && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setFailures([])}>
          <AlertTitle>{failures.length === 1 ? 'One item could not be approved' : `${failures.length} items could not be approved`}</AlertTitle>
          {failures.map((failure) => (
            <div key={failure.id}>
              <b>{failure.id}</b>: {failure.error.code} — {failure.error.message}
            </div>
          ))}
        </Alert>
      )}

      {queue.length === 0 ? (
        <SectionCard title="Review queue">
          <EmptyState icon={<TaskAlt color="success" />}>
            All caught up. Items that agents propose, and items that became stale, appear here.
          </EmptyState>
        </SectionCard>
      ) : (
        <Box sx={{ display: 'grid', gap: 3, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(360px, 440px) minmax(0, 1fr)' } }}>
          <SectionCard
            title="Queue"
            subtitle={`${visible.length} shown`}
            action={
              <Checkbox
                size="small"
                checked={allChecked}
                indeterminate={someChecked && !allChecked}
                onChange={() => setChecked(allChecked ? new Set() : new Set(visible.map((i) => i.id)))}
                slotProps={{ input: { 'aria-label': 'Select all shown items' } }}
              />
            }
            flush
          >
            {checkedIds.size > 0 && (
              <Stack direction="row" spacing={1.5} sx={{ px: 2, py: 1, alignItems: 'center', bgcolor: 'action.selected', borderBottom: 1, borderColor: 'divider' }}>
                <Typography variant="body2" sx={{ flex: 1, fontWeight: 600 }}>
                  {checkedIds.size} selected
                </Typography>
                <Button size="small" onClick={() => setChecked(new Set())} disabled={busy}>
                  Clear
                </Button>
                <Button size="small" variant="contained" onClick={() => void approve([...checkedIds])} disabled={busy}>
                  {progress ? `Approving ${progress.done}/${progress.total}…` : `Approve ${checkedIds.size}`}
                </Button>
              </Stack>
            )}

            {visible.length === 0 ? (
              <EmptyState>Nothing matches this filter.</EmptyState>
            ) : (
              <Box component="ul" aria-label="Review queue" sx={{ m: 0, p: 0, listStyle: 'none' }}>
                {visible.map((item: Item) => {
                  const selected = item.id === selectedId
                  return (
                    <Box
                      component="li"
                      key={item.id}
                      sx={{ display: 'flex', alignItems: 'flex-start', borderTop: 1, borderColor: 'divider', bgcolor: selected ? 'action.selected' : 'transparent', '&:first-of-type': { borderTop: 0 } }}
                    >
                      <Checkbox size="small" checked={checkedIds.has(item.id)} onChange={() => toggle(item.id)} slotProps={{ input: { 'aria-label': `Select ${item.id}` } }} sx={{ mt: 0.75, ml: 1 }} />
                      <ButtonBase
                        onClick={() => select(item.id)}
                        aria-current={selected ? 'true' : undefined}
                        sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'flex-start', justifyContent: 'flex-start', gap: 1.25, py: 1.25, pr: 2, textAlign: 'left' }}
                      >
                        <TypeIcon type={item.type} size={24} />
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Typography sx={{ ...clamp2, overflowWrap: 'anywhere' }}>
                            <Box component="span" sx={{ fontFamily: MONO, fontWeight: 700, fontSize: '0.85em', color: 'text.secondary', mr: 1 }}>
                              {item.id}
                            </Box>
                            {item.title}
                          </Typography>
                          {item.status === 'stale' && (
                            <Typography variant="caption" sx={{ color: 'warning.main' }}>
                              {staleSummary(reasons[item.id])}
                            </Typography>
                          )}
                        </Box>
                        <StatusChip status={item.status} />
                      </ButtonBase>
                    </Box>
                  )
                })}
              </Box>
            )}

            <Stack direction="row" useFlexGap sx={{ px: 2, py: 1.25, borderTop: 1, borderColor: 'divider', gap: 1.5, flexWrap: 'wrap', color: 'text.secondary', alignItems: 'center' }}>
              <Typography variant="caption">
                <Kbd>j</Kbd> <Kbd>k</Kbd> move
              </Typography>
              <Typography variant="caption">
                <Kbd>a</Kbd> approve
              </Typography>
              <Typography variant="caption">
                <Kbd>r</Kbd> request changes
              </Typography>
              <Typography variant="caption">
                <Kbd>x</Kbd> select
              </Typography>
              <Typography variant="caption">
                <Kbd>o</Kbd> open
              </Typography>
            </Stack>
          </SectionCard>

          <Box sx={{ position: { lg: 'sticky' }, top: { lg: 80 }, minWidth: 0 }}>
            {detail.error ? (
              <ErrorAlert error={detail.error} />
            ) : detail.data && detail.data.item.id === selectedId ? (
              <Detail
                detail={detail.data}
                busy={busy}
                onApprove={() => selectedId && void approve([selectedId])}
                onRequestChanges={startRequestChanges}
              />
            ) : (
              <CircularProgress aria-label="Loading item" />
            )}
          </Box>
        </Box>
      )}

      {changesFor && (
        <RequestChangesDialog item={changesFor} onClose={() => setChangesFor(null)} onDone={() => void changesSent(changesFor)} />
      )}
    </>
  )
}
