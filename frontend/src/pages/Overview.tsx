import Inventory2 from '@mui/icons-material/Inventory2'
import PendingActions from '@mui/icons-material/PendingActions'
import ReportProblem from '@mui/icons-material/ReportProblem'
import TaskAlt from '@mui/icons-material/TaskAlt'
import Verified from '@mui/icons-material/Verified'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import LinearProgress from '@mui/material/LinearProgress'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useMemo, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { api } from '../api'
import type { ApiError } from '../api'
import ActionButtons from '../components/ActionButtons'
import ActivityList from '../components/ActivityList'
import EmptyState from '../components/EmptyState'
import ErrorAlert from '../components/ErrorAlert'
import FirstEpicPrompt from '../components/FirstEpicPrompt'
import ItemRows, { ItemRow } from '../components/ItemRow'
import PageHeader from '../components/PageHeader'
import SectionCard from '../components/SectionCard'
import StatCard from '../components/StatCard'
import StatusBar from '../components/StatusBar'
import { useApi } from '../hooks/useApi'
import { hasNoEpics } from '../lib/authoring'
import { GAP_GROUPS } from '../lib/meta'
import type { ActionView } from '../types'
import { useWorkspace, useWorkspaceData } from '../workspace'

// Items awaiting review can only be approved; the server enforces the lifecycle rules.
const APPROVE: ActionView = { slug: 'approve', label: 'Approve', style: 'primary', needs_input: false }
const PREVIEW = 5

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

export default function Overview() {
  const { overview, gaps, items } = useWorkspaceData()
  const { version, refresh } = useWorkspace()
  const [actionError, setActionError] = useState<ApiError | null>(null)
  const recent = useApi(() => api.activity({ limit: 6 }), [version])
  const next = useApi(() => api.nextWork(PREVIEW), [version])

  const titles = useMemo(() => new Map(items.map((item) => [item.id, item.title])), [items])
  const review = items.filter((i) => i.status === 'proposed' || i.status === 'stale')
  const gapGroups = GAP_GROUPS.filter(([key]) => gaps[key].length > 0)

  const reqs = overview.by_type.req ?? 0
  const covered = Math.round((overview.coverage_percent / 100) * reqs)
  const proposed = overview.by_status.proposed ?? 0
  const stale = overview.by_status.stale ?? 0
  const typeSummary = [
    plural(overview.by_type.epic ?? 0, 'epic'),
    plural(overview.by_type.feature ?? 0, 'feature'),
    plural(reqs, 'req'),
    plural(overview.by_type.spec ?? 0, 'spec'),
    plural(overview.by_type.verification ?? 0, 'verification'),
  ].join(' · ')

  const header = <PageHeader title="Overview" subtitle="Where the specification stands and what needs a decision." />

  // With nothing to measure, the statistics would only mislead (an empty workspace is "100% covered").
  if (hasNoEpics(overview)) {
    return (
      <Stack spacing={3}>
        {header}
        <SectionCard title="Get started" flush>
          <FirstEpicPrompt />
        </SectionCard>
      </Stack>
    )
  }

  return (
    <Stack spacing={3}>
      {header}

      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', lg: 'repeat(4, 1fr)' } }}>
        <StatCard icon={Inventory2} label="Items" value={overview.total_items} hint={typeSummary} />
        <StatCard
          icon={Verified}
          label="Requirement coverage"
          value={`${overview.coverage_percent}%`}
          tone="success"
          hint={`${covered} of ${plural(reqs, 'requirement')} with a spec and a verification`}
        >
          <LinearProgress
            variant="determinate"
            value={overview.coverage_percent}
            color="success"
            aria-label="Requirement coverage"
            sx={{ mt: 1, height: 6, borderRadius: 3 }}
          />
        </StatCard>
        <StatCard
          icon={ReportProblem}
          label="Open gaps"
          value={overview.gaps}
          tone={overview.gaps > 0 ? 'warning' : 'success'}
          hint={overview.gaps > 0 ? 'Missing specs, verifications or stale items' : 'Everything is traced'}
        />
        <StatCard
          icon={PendingActions}
          label="Needs review"
          value={proposed + stale}
          tone={proposed + stale > 0 ? 'error' : 'success'}
          hint={`${proposed} proposed · ${stale} stale`}
        />
      </Box>

      <SectionCard title="Status distribution" subtitle="Every item, by lifecycle status">
        <StatusBar counts={overview.by_status} />
      </SectionCard>

      <Box
        sx={{
          display: 'grid',
          gap: 3,
          alignItems: 'start',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1.5fr) minmax(0, 1fr)' },
        }}
      >
        <Stack spacing={3}>
          <SectionCard
            title="Awaiting your review"
            subtitle={review.length === 0 ? 'Nothing pending' : plural(review.length, 'item')}
            action={
              review.length > 0 ? (
                <Button component={RouterLink} to="/review" size="small">
                  Open review
                </Button>
              ) : undefined
            }
            flush
          >
            {actionError && (
              <Box sx={{ p: 2, pb: 0 }}>
                <ErrorAlert error={actionError} onClose={() => setActionError(null)} />
              </Box>
            )}
            {review.length === 0 ? (
              <EmptyState icon={<TaskAlt color="success" />}>All caught up. Items proposed by agents appear here.</EmptyState>
            ) : (
              <>
                {review.slice(0, PREVIEW).map((item) => (
                  <ItemRow
                    key={item.id}
                    item={item}
                    action={
                      <ActionButtons
                        itemId={item.id}
                        actions={[APPROVE]}
                        size="small"
                        onDone={() => {
                          setActionError(null)
                          void refresh()
                        }}
                        onError={setActionError}
                      />
                    }
                  />
                ))}
                {review.length > PREVIEW && (
                  <Typography variant="body2" color="text.secondary" sx={{ px: 2.5, py: 1.5, borderTop: 1, borderColor: 'divider' }}>
                    and {review.length - PREVIEW} more in the review queue.
                  </Typography>
                )}
              </>
            )}
          </SectionCard>

          <SectionCard
            title="Recent activity"
            action={
              <Button component={RouterLink} to="/activity" size="small">
                View all
              </Button>
            }
            flush
          >
            {recent.data && recent.data.entries.length > 0 ? (
              <ActivityList entries={recent.data.entries} titles={titles} />
            ) : (
              <EmptyState>No activity yet.</EmptyState>
            )}
          </SectionCard>
        </Stack>

        <Stack spacing={3}>
          <SectionCard
            title="Gaps"
            subtitle={overview.gaps === 0 ? 'No gaps' : plural(overview.gaps, 'gap')}
            action={
              overview.gaps > 0 ? (
                <Button component={RouterLink} to="/gaps" size="small">
                  View all
                </Button>
              ) : undefined
            }
          >
            {gapGroups.length === 0 ? (
              <EmptyState icon={<TaskAlt color="success" />}>No traceability gaps.</EmptyState>
            ) : (
              <Stack spacing={2}>
                {gapGroups.map(([key, title]) => (
                  <Box key={key}>
                    <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.75 }}>
                      {title}{' '}
                      <Typography component="span" variant="body2" color="text.secondary">
                        ({gaps[key].length})
                      </Typography>
                    </Typography>
                    <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 0.75 }}>
                      {gaps[key].slice(0, 8).map((id) => (
                        <Chip key={id} size="small" variant="outlined" label={id} component={RouterLink} to={`/items/${id}`} clickable />
                      ))}
                      {gaps[key].length > 8 && <Chip size="small" label={`+${gaps[key].length - 8}`} />}
                    </Stack>
                  </Box>
                ))}
              </Stack>
            )}
          </SectionCard>

          <SectionCard
            title="Next work"
            subtitle="Approved and ready to implement"
            action={
              <Button component={RouterLink} to="/next" size="small">
                View all
              </Button>
            }
            flush
          >
            {next.data && next.data.items.length > 0 ? (
              <ItemRows items={next.data.items} />
            ) : (
              <EmptyState>Nothing approved is waiting to be built.</EmptyState>
            )}
          </SectionCard>
        </Stack>
      </Box>
    </Stack>
  )
}
