import { useMemo } from 'react'
import EmptyState from '../components/EmptyState'
import PageHeader from '../components/PageHeader'
import SectionCard from '../components/SectionCard'
import Tree from '../components/Tree'
import { buildTree, gapLabels, verificationStats } from '../lib/tree'
import { useWorkspaceData } from '../workspace'

export default function Explorer() {
  const { items, gaps, overview } = useWorkspaceData()
  const tree = useMemo(() => buildTree(items, gapLabels(gaps), verificationStats(items)), [items, gaps])

  return (
    <>
      <PageHeader title="Explorer" subtitle="Epic → Feature → Requirement → Spec → Verification" />
      <SectionCard title="Traceability tree" subtitle="Filter by text or status; open a branch to see what proves it" flush>
        {tree.length === 0 ? (
          <EmptyState>
            No items yet. Run <code>specheap mcp</code> and let an agent create the first epic.
          </EmptyState>
        ) : (
          <Tree nodes={tree} counts={overview.by_status} />
        )}
      </SectionCard>
    </>
  )
}
