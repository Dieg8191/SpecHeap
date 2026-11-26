import CircularProgress from '@mui/material/CircularProgress'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { api } from '../../api'
import { useApi } from '../../hooks/useApi'
import type { Item, ItemDetail, Relation } from '../../types'
import { useWorkspace } from '../../workspace'
import ErrorAlert from '../ErrorAlert'
import ItemPicker from '../ItemPicker'
import FormDialog from './FormDialog'

interface Props {
  item: Item
  relation: Relation
  onClose: () => void
  onLinked: (detail: ItemDetail) => void
}

/** Link a spec or verification to one more item it satisfies or verifies. */
export default function AddLinkDialog({ item, relation, onClose, onLinked }: Props) {
  const { version } = useWorkspace()
  // Reloaded when anything changes, so items an agent creates meanwhile can be picked.
  const targets = useApi(() => api.linkTargets(item.id, relation), [item.id, item.revision, version])
  const [selected, setSelected] = useState<string | null>(null)
  const items = targets.data?.items ?? []
  // A selection that is no longer a valid target counts as no selection.
  const chosen = items.some((candidate) => candidate.id === selected) ? selected : null

  async function link() {
    if (chosen === null) return
    onLinked(await api.addLink(item.id, relation, chosen))
    onClose()
  }

  return (
    <FormDialog
      title={`${item.id} also ${relation}…`}
      submitLabel="Add link"
      submitDisabled={chosen === null}
      onClose={onClose}
      onSubmit={link}
      maxWidth="md"
    >
      <Stack spacing={2}>
        {targets.error && <ErrorAlert error={targets.error} />}
        {!targets.data && targets.loading && <CircularProgress aria-label="Loading" />}
        {targets.data &&
          (items.length === 0 ? (
            <Typography color="text.secondary">No valid targets.</Typography>
          ) : (
            <ItemPicker label="Find an item" items={items} selected={chosen} onSelect={setSelected} />
          ))}
      </Stack>
    </FormDialog>
  )
}
