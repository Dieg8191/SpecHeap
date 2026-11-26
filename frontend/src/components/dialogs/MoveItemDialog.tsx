import Alert from '@mui/material/Alert'
import AlertTitle from '@mui/material/AlertTitle'
import Box from '@mui/material/Box'
import CircularProgress from '@mui/material/CircularProgress'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useMemo, useState } from 'react'
import { api, toApiError } from '../../api'
import { useApi } from '../../hooks/useApi'
import { previewOf } from '../../lib/move'
import { MONO } from '../../theme'
import type { Item, ItemDetail, MoveImpact } from '../../types'
import { useWorkspace, useWorkspaceData } from '../../workspace'
import ErrorAlert from '../ErrorAlert'
import ItemPicker from '../ItemPicker'
import FormDialog from './FormDialog'

interface Props {
  item: Item
  onClose: () => void
  onMoved: (detail: ItemDetail) => void
}

function Preview({ impact }: { impact: MoveImpact }) {
  const { items } = useWorkspaceData()
  const titles = useMemo(() => new Map(items.map((i) => [i.id, i.title])), [items])
  const preview = previewOf(impact)
  const warns = preview.review !== null || preview.stale.length > 0 || preview.notes.length > 0

  return (
    <Alert severity={warns ? 'warning' : 'info'}>
      <AlertTitle>{preview.headline}</AlertTitle>
      {preview.review && <div>{preview.review}</div>}
      {preview.stale.length > 0 && (
        <>
          <div>
            Marks {impact.would_become_stale.length} dependent{impact.would_become_stale.length === 1 ? '' : 's'} as stale:
          </div>
          <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
            {preview.stale.map((id) => (
              <li key={id}>
                <Box component="span" sx={{ fontFamily: MONO, fontWeight: 700 }}>
                  {id}
                </Box>{' '}
                {titles.get(id)}
              </li>
            ))}
            {preview.moreStale > 0 && <li>and {preview.moreStale} more</li>}
          </Box>
        </>
      )}
      {preview.notes.map((note) => (
        <div key={note}>{note}</div>
      ))}
    </Alert>
  )
}

/**
 * Give an item another parent. It says what the move would set off before saving, and if the item
 * changed meanwhile it shows how and asks again.
 */
export default function MoveItemDialog({ item, onClose, onMoved }: Props) {
  const { version } = useWorkspace()
  const [revision, setRevision] = useState(item.revision)
  const [theirs, setTheirs] = useState<Item | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const targets = useApi(() => api.moveTargets(item.id), [item.id, item.revision, version])
  const items = targets.data?.items ?? []
  const parent = item.parent
  const alreadyThere = selected !== null && selected === parent
  const impact = useApi(
    () => (selected === null || selected === parent ? Promise.resolve(null) : api.moveImpact(item.id, selected)),
    [item.id, item.revision, parent, selected, version],
  )
  // Only a preview of the parent currently selected allows saving.
  const ready = impact.data !== null && impact.data.to_parent === selected && !alreadyThere ? impact.data : null

  async function move() {
    if (selected === null) return
    try {
      onMoved(await api.moveItem(item.id, selected, revision))
      onClose()
    } catch (caught) {
      const error = toApiError(caught)
      if (error.code !== 'REVISION_CONFLICT') throw error
      // Show what the item looks like now; moving it takes another explicit submit.
      const latest = await api.item(item.id)
      setRevision(latest.item.revision)
      setTheirs(latest.item)
      onMoved(latest)
    }
  }

  return (
    <FormDialog
      title={`Move ${item.id}`}
      submitLabel="Move item"
      submitDisabled={ready === null}
      onClose={onClose}
      onSubmit={move}
      maxWidth="md"
    >
      <Stack spacing={2}>
        {theirs && (
          <Alert severity="error">
            <AlertTitle>This item changed meanwhile, so nothing was moved</AlertTitle>
            It is now “{theirs.title}”, {theirs.status}, under {theirs.parent}. Check the preview and move it again if you still
            want to.
          </Alert>
        )}
        {targets.error && <ErrorAlert error={targets.error} />}
        {!targets.data && targets.loading && <CircularProgress aria-label="Loading" />}
        {targets.data &&
          (items.length === 0 ? (
            <Typography color="text.secondary">No other valid parent exists.</Typography>
          ) : (
            <ItemPicker label="New parent" items={items} selected={selected} onSelect={setSelected} />
          ))}
        {alreadyThere && <Alert severity="info">{item.id} is already under {selected}.</Alert>}
        {impact.error && <ErrorAlert error={impact.error} />}
        {ready && <Preview impact={ready} />}
      </Stack>
    </FormDialog>
  )
}
