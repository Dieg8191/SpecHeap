import Alert from '@mui/material/Alert'
import AlertTitle from '@mui/material/AlertTitle'
import Box from '@mui/material/Box'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMemo, useState } from 'react'
import { api, toApiError } from '../../api'
import type { ItemEdit } from '../../api'
import { useApi } from '../../hooks/useApi'
import { MAX_TITLE, titleProblem } from '../../lib/authoring'
import { MONO } from '../../theme'
import type { Item, ItemDetail } from '../../types'
import { useWorkspaceData } from '../../workspace'
import MethodToggle from '../MethodToggle'
import FormDialog from './FormDialog'

const SHOWN_DEPENDENTS = 6

interface Props {
  item: Item
  onClose: () => void
  onSaved: (detail: ItemDetail) => void
}

/**
 * Edit an item's title and body. Before anything is saved it says what the edit would set off,
 * and if someone else changed the item meanwhile it shows their version and asks before
 * overwriting it.
 */
export default function EditItemDialog({ item, onClose, onSaved }: Props) {
  const { items } = useWorkspaceData()
  const [title, setTitle] = useState(item.title)
  const [body, setBody] = useState(item.body)
  const [method, setMethod] = useState(item.method)
  const [revision, setRevision] = useState(item.revision)
  const [theirs, setTheirs] = useState<Item | null>(null)
  // The item (and so its impact) can change while the dialog is open, for example when an agent
  // edits it; recompute so the warning always describes the current state.
  const impact = useApi(() => api.impact(item.id), [item.id, item.revision, item.status])

  const titles = useMemo(() => new Map(items.map((i) => [i.id, i.title])), [items])
  const problem = titleProblem(title)
  const changed = title.trim() !== item.title || body !== item.body || method !== item.method
  const cleared = impact.data?.clears_results ?? []
  const dependents = impact.data?.would_become_stale ?? []

  async function save() {
    const edit: ItemEdit = { expected_revision: revision }
    if (title.trim() !== item.title) edit.title = title.trim()
    if (body !== item.body) edit.body = body
    if (method && method !== item.method) edit.method = method
    try {
      const detail = await api.updateItem(item.id, edit)
      onSaved(detail)
      onClose()
    } catch (caught) {
      const error = toApiError(caught)
      if (error.code !== 'REVISION_CONFLICT') throw error
      // Show what the item looks like now; saving again is then an explicit overwrite.
      const latest = await api.item(item.id)
      setTheirs(latest.item)
      setRevision(latest.item.revision)
    }
  }

  return (
    <FormDialog
      title={`Edit ${item.id}`}
      submitLabel={theirs ? 'Overwrite and save' : 'Save'}
      submitDisabled={!changed || problem !== null}
      onClose={onClose}
      onSubmit={save}
      maxWidth="md"
    >
      <Stack spacing={2.5}>
        {theirs && (
          <Alert severity="error">
            <AlertTitle>This item changed while you were editing</AlertTitle>
            Someone else saved a newer version. Your text is still here; saving now replaces their version with yours.
            <Box component="details" sx={{ mt: 1 }}>
              <summary>Show their version</summary>
              <Typography sx={{ mt: 1, fontWeight: 600 }}>{theirs.title}</Typography>
              <Box component="pre" sx={{ m: 0, mt: 0.5, whiteSpace: 'pre-wrap', fontFamily: MONO, fontSize: '0.85rem' }}>
                {theirs.body || '(no description)'}
              </Box>
            </Box>
          </Alert>
        )}

        {impact.data?.returns_to_review && (
          <Alert severity="warning">
            <AlertTitle>Saving sends this back to review</AlertTitle>
            {item.status === 'stale'
              ? 'This item is stale; saving puts it back in the review queue as proposed.'
              : `This ${item.status} item becomes proposed and needs approval again.`}
            {dependents.length > 0 && (
              <>
                {' '}
                It also marks {dependents.length} dependent{dependents.length === 1 ? '' : 's'} as stale:
                <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
                  {dependents.slice(0, SHOWN_DEPENDENTS).map((id) => (
                    <li key={id}>
                      <Box component="span" sx={{ fontFamily: MONO, fontWeight: 700 }}>
                        {id}
                      </Box>{' '}
                      {titles.get(id)}
                    </li>
                  ))}
                  {dependents.length > SHOWN_DEPENDENTS && <li>and {dependents.length - SHOWN_DEPENDENTS} more</li>}
                </Box>
              </>
            )}
          </Alert>
        )}

        {cleared.length > 0 && (
          <Alert severity="warning">
            <AlertTitle>
              {cleared.length === 1 ? 'A test case will need a new run' : `${cleared.length} test cases will need a new run`}
            </AlertTitle>
            Saving clears the result of {cleared.slice(0, SHOWN_DEPENDENTS).join(', ')}
            {cleared.length > SHOWN_DEPENDENTS && ` and ${cleared.length - SHOWN_DEPENDENTS} more`}. The history keeps it.
          </Alert>
        )}

        {item.type === 'verification' && <MethodToggle value={method} onChange={setMethod} />}

        <TextField
          label="Title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          error={title !== item.title && problem !== null}
          helperText={title !== item.title && problem !== null ? problem : `${title.trim().length}/${MAX_TITLE}`}
          autoFocus
          fullWidth
        />
        <TextField
          label="Description"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          multiline
          minRows={8}
          maxRows={18}
          fullWidth
          helperText={item.type === 'req' ? 'Requirements read best as EARS: WHEN <trigger>, THE SYSTEM SHALL <response>.' : undefined}
          slotProps={{ htmlInput: { style: { fontFamily: MONO, fontSize: '0.9rem' } } }}
        />
      </Stack>
    </FormDialog>
  )
}
