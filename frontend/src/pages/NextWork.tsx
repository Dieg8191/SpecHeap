import Bolt from '@mui/icons-material/Bolt'
import CircularProgress from '@mui/material/CircularProgress'
import { api } from '../api'
import EmptyState from '../components/EmptyState'
import ErrorAlert from '../components/ErrorAlert'
import ItemRows from '../components/ItemRow'
import PageHeader from '../components/PageHeader'
import SectionCard from '../components/SectionCard'
import { useApi } from '../hooks/useApi'
import { useWorkspace } from '../workspace'

export default function NextWork() {
  const { version } = useWorkspace()
  const { data, error } = useApi(() => api.nextWork(100), [version])

  return (
    <>
      <PageHeader
        title="Next work"
        subtitle="Approved requirements and specs that are ready to implement. A spec is ready once its requirement is approved."
      />
      {error && <ErrorAlert error={error} />}
      {!data && !error && <CircularProgress aria-label="Loading" />}
      {data && (
        <SectionCard title="Ready to implement" subtitle={`${data.items.length} item${data.items.length === 1 ? '' : 's'}`} flush>
          {data.items.length === 0 ? (
            <EmptyState icon={<Bolt color="disabled" />}>Nothing approved is waiting. Approve proposals in Review.</EmptyState>
          ) : (
            <ItemRows items={data.items} />
          )}
        </SectionCard>
      )}
    </>
  )
}
