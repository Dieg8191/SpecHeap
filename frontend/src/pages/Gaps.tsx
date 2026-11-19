import TaskAlt from '@mui/icons-material/TaskAlt'
import Stack from '@mui/material/Stack'
import { useMemo } from 'react'
import EmptyState from '../components/EmptyState'
import ItemRows from '../components/ItemRow'
import PageHeader from '../components/PageHeader'
import SectionCard from '../components/SectionCard'
import { GAP_GROUPS } from '../lib/meta'
import type { Item } from '../types'
import { useWorkspaceData } from '../workspace'

const EXPLANATION: Record<string, string> = {
  reqs_without_spec: 'Nobody has described how these will be built.',
  reqs_without_verification: 'Nothing proves these requirements hold.',
  specs_without_verification: 'These designs have no test or check attached.',
  failed_verifications: 'The latest run of these verifications failed.',
  stale: 'Something upstream changed after these were approved.',
}

export default function Gaps() {
  const { items, gaps, overview } = useWorkspaceData()
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])
  const groups = GAP_GROUPS.filter(([key]) => gaps[key].length > 0)

  return (
    <>
      <PageHeader
        title="Gaps"
        subtitle={overview.gaps === 0 ? 'Every requirement has a spec and a verification.' : 'Where traceability is incomplete.'}
      />
      {groups.length === 0 ? (
        <SectionCard title="No gaps">
          <EmptyState icon={<TaskAlt color="success" />}>No traceability gaps.</EmptyState>
        </SectionCard>
      ) : (
        <Stack spacing={3}>
          {groups.map(([key, title]) => (
            <SectionCard key={key} title={title} subtitle={`${gaps[key].length} · ${EXPLANATION[key]}`} flush>
              <ItemRows items={gaps[key].map((id) => byId.get(id)).filter((item): item is Item => item !== undefined)} showResult />
            </SectionCard>
          ))}
        </Stack>
      )}
    </>
  )
}
