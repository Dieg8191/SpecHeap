import Add from '@mui/icons-material/Add'
import Button from '@mui/material/Button'
import { useMemo } from 'react'
import FirstEpicPrompt from '../components/FirstEpicPrompt'
import { useNewEpic } from '../components/NewEpic'
import PageHeader from '../components/PageHeader'
import SectionCard from '../components/SectionCard'
import Tree from '../components/Tree'
import { hasNoEpics } from '../lib/authoring'
import { buildTree, gapLabels, verificationStats } from '../lib/tree'
import { useWorkspaceData } from '../workspace'

export default function Explorer() {
  const { items, gaps, overview } = useWorkspaceData()
  const newEpic = useNewEpic()
  const tree = useMemo(() => buildTree(items, gapLabels(gaps), verificationStats(items)), [items, gaps])

  return (
    <>
      <PageHeader
        title="Explorer"
        subtitle="Epic → Feature → Requirement → Spec → Verification"
        actions={
          <Button variant="contained" startIcon={<Add />} onClick={newEpic.open} sx={{ alignSelf: { xs: 'flex-start', sm: 'center' }, flexShrink: 0 }}>
            New epic
          </Button>
        }
      />
      <SectionCard title="Traceability tree" subtitle="Filter by text or status; open a branch to see what proves it" flush>
        {hasNoEpics(overview) ? <FirstEpicPrompt /> : <Tree nodes={tree} counts={overview.by_status} />}
      </SectionCard>
    </>
  )
}
