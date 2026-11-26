import Add from '@mui/icons-material/Add'
import LinkOff from '@mui/icons-material/LinkOff'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import IconButton from '@mui/material/IconButton'
import Stack from '@mui/material/Stack'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { api, toApiError } from '../api'
import type { ApiError } from '../api'
import { RELATION_FIELD, relationOf } from '../lib/links'
import type { Item, ItemDetail } from '../types'
import AddLinkDialog from './dialogs/AddLinkDialog'
import FormDialog from './dialogs/FormDialog'
import { ItemLink } from './ItemRow'

interface Props {
  item: Item
  targets: Item[]
  onChange: (detail: ItemDetail) => void
  onError: (error: ApiError) => void
}

/** The links a spec or verification owns, with the means to add and remove them. */
export default function LinkList({ item, targets, onChange, onError }: Props) {
  const relation = relationOf(item.type)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const [alreadyGone, setAlreadyGone] = useState(false)
  if (relation === null) return null

  async function remove(targetId: string) {
    try {
      onChange(await api.removeLink(item.id, relation!, targetId))
      setRemoving(null)
    } catch (caught) {
      if (toApiError(caught).code === 'NOT_FOUND') setAlreadyGone(true)
      throw caught
    }
  }

  function closeConfirmation() {
    setRemoving(null)
    if (!alreadyGone) return
    // Someone else removed it: reload so the row goes away.
    setAlreadyGone(false)
    api.item(item.id).then(onChange, (caught: unknown) => onError(toApiError(caught)))
  }

  return (
    <Box>
      <Typography variant="caption" color="text.secondary" component="div">
        {RELATION_FIELD[relation]}
      </Typography>
      <Stack spacing={0.5} sx={{ mt: 0.25, alignItems: 'stretch' }}>
        {targets.length === 0 && <Typography color="text.secondary">None</Typography>}
        {targets.map((target) => (
          <Stack key={target.id} direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
            <Typography noWrap component="div" sx={{ flex: 1, minWidth: 0 }}>
              <ItemLink item={target} />
            </Typography>
            <Tooltip title={`Remove link to ${target.id}`}>
              <IconButton size="small" aria-label={`Remove link to ${target.id}`} onClick={() => setRemoving(target.id)}>
                <LinkOff fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
        ))}
        <Button size="small" startIcon={<Add />} onClick={() => setAdding(true)} sx={{ alignSelf: 'flex-start' }}>
          Add link
        </Button>
      </Stack>

      {adding && <AddLinkDialog item={item} relation={relation} onClose={() => setAdding(false)} onLinked={onChange} />}
      {removing !== null && (
        <FormDialog title="Remove link" submitLabel="Remove link" submitDisabled={alreadyGone} onClose={closeConfirmation} onSubmit={() => remove(removing)}>
          <Typography>
            <b>{item.id}</b> will no longer {relation === 'satisfies' ? 'satisfy' : 'verify'} <b>{removing}</b>.
          </Typography>
          <Typography color="text.secondary" sx={{ mt: 1 }}>
            Statuses derived from verifications may change.
          </Typography>
        </FormDialog>
      )}
    </Box>
  )
}
