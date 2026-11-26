import AddIcon from '@mui/icons-material/Add'
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove'
import EditIcon from '@mui/icons-material/Edit'
import FactCheckIcon from '@mui/icons-material/FactCheck'
import Alert from '@mui/material/Alert'
import AlertTitle from '@mui/material/AlertTitle'
import Box from '@mui/material/Box'
import Breadcrumbs from '@mui/material/Breadcrumbs'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CircularProgress from '@mui/material/CircularProgress'
import Link from '@mui/material/Link'
import Stack from '@mui/material/Stack'
import Step from '@mui/material/Step'
import StepLabel from '@mui/material/StepLabel'
import Stepper from '@mui/material/Stepper'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { useEffect, useMemo, useState } from 'react'
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import type { ApiError } from '../api'
import ActionButtons from '../components/ActionButtons'
import ActivityList from '../components/ActivityList'
import AddChildDialog from '../components/dialogs/AddChildDialog'
import EditItemDialog from '../components/dialogs/EditItemDialog'
import MoveItemDialog from '../components/dialogs/MoveItemDialog'
import ReportResultDialog from '../components/dialogs/ReportResultDialog'
import RequestChangesDialog from '../components/dialogs/RequestChangesDialog'
import EmptyState from '../components/EmptyState'
import ErrorAlert from '../components/ErrorAlert'
import ItemRows from '../components/ItemRow'
import LinkList from '../components/LinkList'
import ResultChip from '../components/ResultChip'
import RichText from '../components/RichText'
import SectionCard from '../components/SectionCard'
import StaleReasonText from '../components/StaleReasonText'
import EvidenceList from '../components/EvidenceList'
import MethodChip from '../components/MethodChip'
import StatusChip from '../components/StatusChip'
import TypeIcon from '../components/TypeIcon'
import { useApi } from '../hooks/useApi'
import { CHILD_LABEL, CHILD_TYPES, METHOD_LABEL, latestReport, pendingFeedback } from '../lib/authoring'
import { relativeTime } from '../lib/activity'
import { TYPE_LABEL, lifecycleFor } from '../lib/meta'
import { runBlocker } from '../lib/testcases'
import { countsAsPass } from '../lib/tree'
import { MONO } from '../theme'
import type { Attachment, Item, ItemDetail, StaleReason } from '../types'
import { useWorkspace } from '../workspace'

const CHILD_TITLE: Record<Item['type'], string> = {
  epic: 'Features',
  feature: 'Requirements',
  req: 'Specs',
  spec: 'Children',
  verification: 'Children',
}

/** Where the item is in its lifecycle. Stale items get an explanation instead of a position. */
function Lifecycle({ item, reason }: { item: Item; reason: StaleReason | null }) {
  if (item.status === 'stale') {
    return (
      <Alert severity="warning">
        <AlertTitle>Needs review</AlertTitle>
        This item became stale because <StaleReasonText reason={reason} />. Check that it still holds, then approve it again.
      </Alert>
    )
  }
  const steps = lifecycleFor(item.type)
  const index = Math.max(steps.indexOf(item.status), 0)
  // The last step of the lifecycle is a destination, so it is shown as completed.
  const active = index === steps.length - 1 ? steps.length : index
  return (
    <Card sx={{ px: 2, py: 2.5 }}>
      <Stepper activeStep={active} alternativeLabel>
        {steps.map((step) => (
          <Step key={step}>
            <StepLabel sx={{ '& .MuiStepLabel-label': { textTransform: 'capitalize' } }}>{step}</StepLabel>
          </Step>
        ))}
      </Stepper>
    </Card>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary" component="div">
        {label}
      </Typography>
      <Box sx={{ mt: 0.25 }}>{children}</Box>
    </Box>
  )
}

interface DetailsProps {
  item: Item
  targets: Item[]
  onChange: (detail: ItemDetail) => void
  onError: (error: ApiError) => void
}

function Details({ item, targets, onChange, onError }: DetailsProps) {
  return (
    <SectionCard title="Details">
      <Stack spacing={2}>
        <Field label="Type">{TYPE_LABEL[item.type]}</Field>
        <Field label="Status">
          <StatusChip status={item.status} />
        </Field>
        {item.method && <Field label="Method">{METHOD_LABEL[item.method]}</Field>}
        <Field label="Parent">
          {item.parent ? (
            <Link component={RouterLink} to={`/items/${item.parent}`} sx={{ fontFamily: MONO }}>
              {item.parent}
            </Link>
          ) : (
            <Typography color="text.secondary">None</Typography>
          )}
        </Field>
        <LinkList item={item} targets={targets} onChange={onChange} onError={onError} />
        <Field label="Revision">
          <Typography sx={{ fontFamily: MONO, fontSize: '0.85rem' }}>{item.revision}</Typography>
        </Field>
      </Stack>
    </SectionCard>
  )
}

function VerificationOutcome({ item, files }: { item: Item; files: Attachment[] }) {
  return (
    <SectionCard title="Latest result" action={<ResultChip result={item.result} size="medium" />}>
      <Stack spacing={1.5}>
        {item.run_ref && (
          <Field label="Run">
            <Typography sx={{ fontFamily: MONO, fontSize: '0.9rem' }}>{item.run_ref}</Typography>
          </Field>
        )}
        {item.evidence ? (
          <Field label="Evidence">
            <RichText text={item.evidence} />
          </Field>
        ) : (
          <Typography color="text.secondary">{item.result ? 'No evidence text.' : 'This verification has no current result.'}</Typography>
        )}
        <EvidenceList attachments={files} />
      </Stack>
    </SectionCard>
  )
}

function ItemView({ detail, onChange }: { detail: ItemDetail; onChange: (detail: ItemDetail) => void }) {
  const { refresh } = useWorkspace()
  const navigate = useNavigate()
  const [actionError, setActionError] = useState<ApiError | null>(null)
  const [dialog, setDialog] = useState<'edit' | 'add' | 'result' | 'changes' | 'move' | null>(null)
  const { item, ancestors, children, downstream, targets, actions, stale_reason: staleReason, history } = detail

  // After a dialog succeeds the page shows the server's fresh view and the workspace reloads.
  function applied(next: ItemDetail) {
    setActionError(null)
    onChange(next)
    void refresh()
  }
  const feedback = pendingFeedback(item, history.entries)
  const childTypes = CHILD_TYPES[item.type]
  const blocker = item.type === 'verification' ? runBlocker(item) : null
  const resultFiles = latestReport(item, history.entries)?.attachments ?? []
  const needsInput = actions.filter((action) => action.needs_input)
  const simpleActions = actions.filter((action) => !action.needs_input)

  useEffect(() => {
    document.title = `${item.id} · SpecHeap`
    return () => {
      document.title = 'SpecHeap'
    }
  }, [item.id])

  const titles = useMemo(
    () => new Map([item, ...ancestors, ...children, ...downstream, ...targets].map((i): [string, string] => [i.id, i.title])),
    [item, ancestors, children, downstream, targets],
  )

  // Verifications can be children or linked from elsewhere; show each once.
  const verifications = [...children, ...downstream].filter(
    (candidate, index, all) => candidate.type === 'verification' && all.findIndex((o) => o.id === candidate.id) === index,
  )
  const structural = children.filter((child) => child.type !== 'verification')
  const otherDownstream = downstream.filter((d) => d.type !== 'verification')
  const showsVerifications = item.type === 'req' || item.type === 'spec'

  return (
    <Stack spacing={3}>
      <Breadcrumbs>
        <Link component={RouterLink} to="/" underline="hover" color="inherit">
          Overview
        </Link>
        {ancestors.map((ancestor) => (
          <Link key={ancestor.id} component={RouterLink} to={`/items/${ancestor.id}`} underline="hover" color="inherit">
            {ancestor.id}
          </Link>
        ))}
        <Typography color="text.primary">{item.id}</Typography>
      </Breadcrumbs>

      {actionError && <ErrorAlert error={actionError} onClose={() => setActionError(null)} />}

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'center', minWidth: 0 }}>
          <TypeIcon type={item.type} size={44} />
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="caption" color="text.secondary" sx={{ textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              {TYPE_LABEL[item.type]} ·{' '}
              <Box component="span" sx={{ fontFamily: MONO }}>
                {item.id}
              </Box>
            </Typography>
            <Typography variant="h1" component="h1">
              {item.title}
            </Typography>
            <MethodChip method={item.method} />
          </Box>
        </Stack>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
          {simpleActions.length > 0 && <ActionButtons itemId={item.id} actions={simpleActions} onDone={applied} onError={setActionError} />}
          {needsInput.map((action) => (
            <Button key={action.slug} variant="outlined" onClick={() => setDialog('changes')}>
              {action.label}
            </Button>
          ))}
          {item.type === 'verification' && (
            <Tooltip title={blocker ?? ''}>
              <span>
                <Button variant="outlined" startIcon={<FactCheckIcon />} disabled={blocker !== null} onClick={() => setDialog('result')}>
                  {item.result ? 'Update result' : 'Report result'}
                </Button>
              </span>
            </Tooltip>
          )}
          {childTypes.length > 0 && (
            <Button variant="outlined" startIcon={<AddIcon />} onClick={() => setDialog('add')}>
              Add {childTypes.map((type) => CHILD_LABEL[type]).join(' / ')}
            </Button>
          )}
          <Button variant="outlined" startIcon={<EditIcon />} onClick={() => setDialog('edit')}>
            Edit
          </Button>
          {item.type !== 'epic' && (
            <Button variant="outlined" startIcon={<DriveFileMoveIcon />} onClick={() => setDialog('move')}>
              Move
            </Button>
          )}
        </Stack>
      </Stack>

      {feedback && (
        <Alert severity="info">
          <AlertTitle>Changes requested</AlertTitle>
          <Box sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{feedback.comment}</Box>
          <Box sx={{ my: 1 }}>
            <EvidenceList attachments={feedback.attachments} />
          </Box>
          <Typography variant="caption" color="text.secondary">
            {feedback.actor === 'human' ? 'A reviewer' : feedback.actor} · {relativeTime(feedback.ts)}. Fix it and propose it again.
          </Typography>
        </Alert>
      )}

      <Lifecycle item={item} reason={staleReason} />

      <Box sx={{ display: 'grid', gap: 3, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) 300px' } }}>
        <Stack spacing={3}>
          <SectionCard title={item.type === 'verification' ? 'How to verify' : 'Description'}>
            {item.body ? <RichText text={item.body} ears={item.type === 'req'} /> : <Typography color="text.secondary">No description.</Typography>}
          </SectionCard>

          {item.type === 'verification' && blocker && (
            <Alert severity="info">A result cannot be reported yet. {blocker}</Alert>
          )}
          {item.type === 'verification' && <VerificationOutcome item={item} files={resultFiles} />}

          {showsVerifications && (
            <SectionCard
              title="Verifications"
              subtitle={verifications.length ? `${verifications.filter(countsAsPass).length} of ${verifications.length} pass` : undefined}
              flush
            >
              {verifications.length === 0 ? <EmptyState>No verifications yet. This is a traceability gap.</EmptyState> : <ItemRows items={verifications} showResult />}
            </SectionCard>
          )}

          {structural.length > 0 && (
            <SectionCard title={CHILD_TITLE[item.type]} subtitle={`${structural.length}`} flush>
              <ItemRows items={structural} />
            </SectionCard>
          )}

          {otherDownstream.length > 0 && (
            <SectionCard title="Downstream items" subtitle="Further down the chain" flush>
              <ItemRows items={otherDownstream} />
            </SectionCard>
          )}

          <SectionCard
            title="History"
            subtitle={history.total > 0 ? `${history.total} entr${history.total === 1 ? 'y' : 'ies'}, including what this item caused` : undefined}
            action={
              history.total > history.entries.length ? (
                <Button component={RouterLink} to={`/activity?item=${item.id}`} size="small">
                  View all
                </Button>
              ) : undefined
            }
            flush
          >
            {history.entries.length === 0 ? <EmptyState>No recorded activity.</EmptyState> : <ActivityList entries={history.entries} titles={titles} />}
          </SectionCard>
        </Stack>

        <Details item={item} targets={targets} onChange={applied} onError={setActionError} />
      </Box>

      {dialog === 'move' && <MoveItemDialog item={item} onClose={() => setDialog(null)} onMoved={applied} />}
      {dialog === 'edit' && <EditItemDialog item={item} onClose={() => setDialog(null)} onSaved={applied} />}
      {dialog === 'result' && <ReportResultDialog item={item} onClose={() => setDialog(null)} onSaved={applied} />}
      {dialog === 'changes' && <RequestChangesDialog item={item} onClose={() => setDialog(null)} onDone={applied} />}
      {dialog === 'add' && (
        <AddChildDialog
          parent={item}
          onClose={() => setDialog(null)}
          onCreated={(created) => {
            void refresh()
            navigate(`/items/${created.item.id}`)
          }}
        />
      )}
    </Stack>
  )
}

export default function ItemPage() {
  const { id = '' } = useParams()
  const { version } = useWorkspace()
  const { data, error, loading, setData } = useApi(() => api.item(id), [id, version])

  if (error) {
    return (
      <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
        <ErrorAlert error={error} />
        <Link component={RouterLink} to="/">
          Back to overview
        </Link>
      </Stack>
    )
  }
  // While moving between items, show a spinner rather than the previous item for a moment.
  if (!data || data.item.id !== id) return loading ? <CircularProgress aria-label="Loading" /> : null
  return <ItemView detail={data} onChange={setData} />
}
