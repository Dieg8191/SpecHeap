import OpenInNew from '@mui/icons-material/OpenInNew'
import TaskAlt from '@mui/icons-material/TaskAlt'
import Alert from '@mui/material/Alert'
import AlertTitle from '@mui/material/AlertTitle'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import ButtonBase from '@mui/material/ButtonBase'
import Card from '@mui/material/Card'
import CircularProgress from '@mui/material/CircularProgress'
import Link from '@mui/material/Link'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom'
import { api, toApiError } from '../api'
import type { ApiError } from '../api'
import EmptyState from '../components/EmptyState'
import ErrorAlert from '../components/ErrorAlert'
import EvidenceList from '../components/EvidenceList'
import MethodChip from '../components/MethodChip'
import PageHeader from '../components/PageHeader'
import ResultChip from '../components/ResultChip'
import ResultFields from '../components/ResultFields'
import RichText from '../components/RichText'
import SectionCard from '../components/SectionCard'
import StatusChip from '../components/StatusChip'
import { useApi } from '../hooks/useApi'
import { useHotkeys } from '../hooks/useHotkeys'
import { latestReport, resultProblem } from '../lib/authoring'
import { evidenceProblems, toUpload } from '../lib/evidence'
import { moveSelection } from '../lib/review'
import { VIEWS, filterCases, groupByFeature, nextPending, runBlocker, viewCounts } from '../lib/testcases'
import type { CaseFilter, View } from '../lib/testcases'
import { MONO } from '../theme'
import type { Item, ItemDetail, VerificationMethod, VerificationResult } from '../types'
import { useWorkspace, useWorkspaceData } from '../workspace'

const KEYS: Record<string, VerificationResult> = { p: 'pass', f: 'fail', b: 'blocked', s: 'skipped' }

interface PanelProps {
  detail: ItemDetail
  /** Tell the list that there is unsaved work, so the selection is not taken away. */
  onDirty: (dirty: boolean) => void
  onSaved: () => void
}

/**
 * The selected test case and the form to report how it went. It is remounted for every case, so
 * what was typed for one can never be sent for another.
 */
function RunPanel({ detail, onDirty, onSaved }: PanelProps) {
  const { refresh } = useWorkspace()
  const { item } = detail
  const [result, setResult] = useState<VerificationResult | null>(null)
  const [evidence, setEvidence] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [updating, setUpdating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  /** The revision the person is answering; `null` until they start. */
  const [seen, setSeen] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const explanation = useRef<HTMLTextAreaElement>(null)

  const dirty = result !== null || evidence !== '' || files.length > 0
  const blocker = runBlocker(item)
  const readOnly = item.method === 'automated' && !updating
  const showForm = dirty || (blocker === null && !readOnly)
  const changed = conflict || (seen !== null && seen !== item.revision)
  const problem = resultProblem(result, evidence) ?? evidenceProblems(files)[0] ?? null
  const canSave = blocker === null && problem === null && !busy

  useEffect(() => onDirty(dirty), [dirty, onDirty])
  useEffect(() => {
    if (!dirty) setSeen(null)
    else setSeen((current) => current ?? item.revision)
  }, [dirty, item.revision])

  function choose(next: VerificationResult) {
    if (blocker !== null || readOnly) return
    setResult(next)
    if (next === 'fail' || next === 'blocked') window.setTimeout(() => explanation.current?.focus(), 0)
  }

  async function save() {
    if (!canSave || result === null) return
    setBusy(true)
    setError(null)
    try {
      const latest = await api.item(item.id)
      if (seen !== null && latest.item.revision !== seen) {
        // Someone changed it meanwhile: show it and ask for another explicit save.
        setSeen(latest.item.revision)
        setConflict(true)
        await refresh()
        return
      }
      await api.reportResult(item.id, {
        result,
        evidence: evidence.trim() || undefined,
        attachments: await Promise.all(files.map(toUpload)),
      })
      setResult(null)
      setEvidence('')
      setFiles([])
      setConflict(false)
      setUpdating(false)
      onDirty(false)
      onSaved()
      await refresh()
    } catch (caught) {
      setError(toApiError(caught))
    } finally {
      setBusy(false)
    }
  }

  useHotkeys(Object.fromEntries(Object.entries(KEYS).map(([key, value]) => [key, () => choose(value)])))
  const saveRef = useRef(save)
  useEffect(() => {
    saveRef.current = save
  })
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        void saveRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const report = latestReport(item, detail.history.entries)
  const targets = [item.parent, ...item.verifies].filter((id): id is string => id !== null)

  return (
    <Stack spacing={2.5}>
      <Card sx={{ p: 2.5 }}>
        <Typography variant="caption" color="text.secondary" sx={{ fontFamily: MONO, fontWeight: 700 }}>
          {item.id}
        </Typography>
        <Typography variant="h1" component="h2" sx={{ fontSize: '1.3rem' }}>
          {item.title}
        </Typography>
        <Stack direction="row" useFlexGap sx={{ mt: 1.5, gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
          <MethodChip method={item.method} />
          <StatusChip status={item.status} />
          <ResultChip result={item.result} />
          <Typography variant="body2" color="text.secondary">
            Verifies{' '}
            {targets.map((id, index) => (
              <span key={id}>
                {index > 0 && ', '}
                <Link component={RouterLink} to={`/items/${id}`} sx={{ fontFamily: MONO }}>
                  {id}
                </Link>
              </span>
            ))}
          </Typography>
          <Box sx={{ flex: 1 }} />
          <Button component={RouterLink} to={`/items/${item.id}`} size="small" endIcon={<OpenInNew fontSize="small" />}>
            Open
          </Button>
        </Stack>
      </Card>

      <SectionCard title="Steps">
        {item.body ? <RichText text={item.body} /> : <Typography color="text.secondary">No steps written.</Typography>}
      </SectionCard>

      {item.result && (
        <SectionCard title="Latest result" action={<ResultChip result={item.result} />}>
          <Stack spacing={1.5}>
            {item.evidence ? <RichText text={item.evidence} /> : <Typography color="text.secondary">No evidence text.</Typography>}
            <EvidenceList attachments={report?.attachments ?? []} />
          </Stack>
        </SectionCard>
      )}

      <SectionCard title="Report a result">
        <Stack spacing={2}>
          {error && <ErrorAlert error={error} onClose={() => setError(null)} />}
          {changed && (
            <Alert severity="error">
              <AlertTitle>This test case changed while you were working on it</AlertTitle>
              Read it again. What you typed is still here; nothing is saved until you press save again.
            </Alert>
          )}
          {blocker && (
            <Alert
              severity="info"
              action={
                <Button color="inherit" size="small" component={RouterLink} to={item.status === 'draft' ? `/items/${item.id}` : `/review?item=${item.id}`}>
                  {item.status === 'draft' ? 'Open item' : 'Review it'}
                </Button>
              }
            >
              <AlertTitle>It cannot be run yet</AlertTitle>
              {blocker}
            </Alert>
          )}
          {!blocker && readOnly && !dirty && (
            <Alert severity="info" action={<Button color="inherit" size="small" onClick={() => setUpdating(true)}>Update result</Button>}>
              This test case is automated; its result normally comes from whatever runs it.
            </Alert>
          )}
          {showForm && (
            <>
              <ResultFields result={result} onResult={choose} evidence={evidence} onEvidence={setEvidence} files={files} onFiles={setFiles} explanationRef={explanation} />
              <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
                <Button
                  variant="contained"
                  disabled={!canSave}
                  onClick={() => {
                    setConflict(false)
                    void save()
                  }}
                >
                  {busy ? 'Saving…' : 'Save result'}
                </Button>
                <Typography variant="caption" color="text.secondary">
                  {blocker === null && problem ? problem : 'Ctrl+Enter saves'}
                </Typography>
              </Stack>
            </>
          )}
        </Stack>
      </SectionCard>
    </Stack>
  )
}

function Selector({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: { value: string; label: string }[] }) {
  return (
    <TextField select size="small" label={label} value={value} onChange={(event) => onChange(event.target.value)} sx={{ minWidth: 150, maxWidth: 260 }}>
      <MenuItem value="all">All</MenuItem>
      {options.map((option) => (
        <MenuItem key={option.value} value={option.value}>
          {option.label}
        </MenuItem>
      ))}
    </TextField>
  )
}

export default function TestCases() {
  const { items } = useWorkspaceData()
  const { version } = useWorkspace()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()

  const filter: CaseFilter = {
    view: VIEWS.find((view) => view.key === params.get('view'))?.key ?? 'pending',
    method: (['manual', 'automated'] as VerificationMethod[]).find((method) => method === params.get('method')) ?? null,
    epicId: params.get('epic'),
    featureId: params.get('feature'),
    query: params.get('q') ?? '',
  }
  const cases = filterCases(items, filter)
  const groups = groupByFeature(items, cases)
  // The order on screen, which keys and "next pending" follow.
  const shown = groups.flatMap((group) => group.cases)
  const counts = viewCounts(items, filter)

  /** Unsaved work keeps its case selected even when it leaves the current view. */
  const [dirtyId, setDirtyId] = useState<string | null>(null)
  const wanted = params.get('item')
  const keep = wanted !== null && (shown.some((item) => item.id === wanted) || wanted === dirtyId)
  const selectedId = keep ? wanted : (shown[0]?.id ?? null)
  const detail = useApi<ItemDetail | null>(async () => (selectedId ? api.item(selectedId) : null), [selectedId, version])

  function update(changes: Record<string, string | null>) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const [key, value] of Object.entries(changes)) {
          if (value === null || value === '' || value === 'all' && key !== 'view') next.delete(key)
          else next.set(key, value)
        }
        return next
      },
      { replace: true },
    )
  }

  // Keep the address in step with what is shown, so it can be reloaded and shared.
  useEffect(() => {
    if (selectedId && selectedId !== wanted) update({ item: selectedId })
  })

  const onDirty = useMemo(() => (id: string) => (dirty: boolean) => setDirtyId((current) => (dirty ? id : current === id ? null : current)), [])
  const dirtyHandler = useMemo(() => onDirty(selectedId ?? ''), [onDirty, selectedId])

  function moveBy(delta: number) {
    update({ item: moveSelection(shown, selectedId, delta) })
  }

  useHotkeys({
    j: () => moveBy(1),
    k: () => moveBy(-1),
    ArrowDown: (event) => {
      event.preventDefault()
      moveBy(1)
    },
    ArrowUp: (event) => {
      event.preventDefault()
      moveBy(-1)
    },
    o: () => selectedId && navigate(`/items/${selectedId}`),
  })

  const options = (type: Item['type'], parent?: string | null) =>
    items.filter((item) => item.type === type && (!parent || item.parent === parent)).map((item) => ({ value: item.id, label: `${item.id} ${item.title}` }))

  return (
    <>
      <PageHeader title="Test cases" subtitle="Find the checks that need a person and report how they went." />

      <Stack direction="row" useFlexGap sx={{ gap: 1.5, flexWrap: 'wrap', alignItems: 'center', mb: 2 }}>
        <ToggleButtonGroup size="small" exclusive value={filter.view} onChange={(_, value: View | null) => value && update({ view: value, item: null })} aria-label="View" sx={{ flexWrap: 'wrap' }}>
          {VIEWS.map((view) => (
            <ToggleButton key={view.key} value={view.key}>
              {view.label} {counts[view.key]}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Stack>
      <Stack direction="row" useFlexGap sx={{ gap: 1.5, flexWrap: 'wrap', alignItems: 'center', mb: 3 }}>
        <Selector label="Method" value={filter.method ?? 'all'} onChange={(value) => update({ method: value })} options={[{ value: 'manual', label: 'Manual' }, { value: 'automated', label: 'Automated' }]} />
        <Selector label="Epic" value={filter.epicId ?? 'all'} onChange={(value) => update({ epic: value, feature: null })} options={options('epic')} />
        <Selector label="Feature" value={filter.featureId ?? 'all'} onChange={(value) => update({ feature: value })} options={options('feature', filter.epicId)} />
        <TextField size="small" label="Search id or title" value={filter.query} onChange={(event) => update({ q: event.target.value })} sx={{ flex: 1, minWidth: 200 }} />
      </Stack>

      <Box sx={{ display: 'grid', gap: 3, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(340px, 440px) minmax(0, 1fr)' } }}>
        <SectionCard title="Cases" subtitle={`${shown.length} shown`} flush>
          {shown.length === 0 ? (
            <EmptyState icon={<TaskAlt color="success" />}>{VIEWS.find((view) => view.key === filter.view)?.empty}</EmptyState>
          ) : (
            groups.map((group) => (
              <Box key={group.feature?.id ?? 'none'}>
                <Typography variant="caption" color="text.secondary" component="h3" sx={{ m: 0, px: 2, py: 0.75, bgcolor: 'action.hover', fontWeight: 600 }}>
                  {group.feature ? `${group.feature.id} ${group.feature.title}` : 'No feature'}
                </Typography>
                <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
                  {group.cases.map((item) => {
                    const selected = item.id === selectedId
                    return (
                      <Box component="li" key={item.id} sx={{ borderTop: 1, borderColor: 'divider', bgcolor: selected ? 'action.selected' : 'transparent' }}>
                        <ButtonBase onClick={() => update({ item: item.id })} aria-current={selected ? 'true' : undefined} sx={{ width: '100%', display: 'block', textAlign: 'left', px: 2, py: 1.25 }}>
                          <Typography sx={{ overflowWrap: 'anywhere' }}>
                            <Box component="span" sx={{ fontFamily: MONO, fontWeight: 700, fontSize: '0.85em', color: 'text.secondary', mr: 1 }}>
                              {item.id}
                            </Box>
                            {item.title}
                          </Typography>
                          <Stack direction="row" useFlexGap sx={{ mt: 0.75, gap: 0.75, flexWrap: 'wrap', alignItems: 'center' }}>
                            <MethodChip method={item.method} />
                            <StatusChip status={item.status} />
                            <ResultChip result={item.result} />
                            <Typography variant="caption" color="text.secondary" sx={{ fontFamily: MONO }}>
                              {[item.parent, ...item.verifies].join(' ')}
                            </Typography>
                          </Stack>
                        </ButtonBase>
                      </Box>
                    )
                  })}
                </Box>
              </Box>
            ))
          )}
          <Typography variant="caption" color="text.secondary" component="div" sx={{ px: 2, py: 1.25, borderTop: 1, borderColor: 'divider' }}>
            j / k move · p pass · f fail · b blocked · s skipped · Ctrl+Enter save · o open
          </Typography>
        </SectionCard>

        <Box sx={{ minWidth: 0 }}>
          {detail.error ? (
            <ErrorAlert error={detail.error} />
          ) : selectedId === null ? (
            <EmptyState>Select a test case to run it.</EmptyState>
          ) : detail.data && detail.data.item.id === selectedId ? (
            <RunPanel
              key={selectedId}
              detail={detail.data}
              onDirty={dirtyHandler}
              onSaved={() => update({ item: nextPending(shown, selectedId) ?? selectedId })}
            />
          ) : (
            <CircularProgress aria-label="Loading test case" />
          )}
        </Box>
      </Box>
    </>
  )
}
