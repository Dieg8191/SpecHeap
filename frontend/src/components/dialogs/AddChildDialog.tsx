import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { api } from '../../api'
import { CHILD_LABEL, CHILD_TYPES, MAX_TITLE, titleProblem } from '../../lib/authoring'
import { MONO } from '../../theme'
import type { Item, ItemDetail, ItemType } from '../../types'
import FormDialog from './FormDialog'

interface Props {
  parent: Item
  onClose: () => void
  onCreated: (detail: ItemDetail) => void
}

/** Create a draft item one level below `parent`. */
export default function AddChildDialog({ parent, onClose, onCreated }: Props) {
  const options = CHILD_TYPES[parent.type]
  const [type, setType] = useState<ItemType>(options[0])
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [touched, setTouched] = useState(false)
  const problem = titleProblem(title)

  async function create() {
    const detail = await api.createItem({ type, parent_id: parent.id, title: title.trim(), body })
    onCreated(detail)
    onClose()
  }

  return (
    <FormDialog
      title={`Add to ${parent.id}`}
      submitLabel={`Create ${CHILD_LABEL[type]}`}
      submitDisabled={problem !== null}
      onClose={onClose}
      onSubmit={create}
      maxWidth="md"
    >
      <Stack spacing={2.5}>
        <Typography color="text.secondary">
          It is created as a <b>draft</b> under {parent.id}. Propose it when it is ready for review.
        </Typography>

        {options.length > 1 && (
          <ToggleButtonGroup exclusive size="small" value={type} onChange={(_, value: ItemType | null) => value && setType(value)} aria-label="What to add">
            {options.map((option) => (
              <ToggleButton key={option} value={option} sx={{ textTransform: 'capitalize' }}>
                {CHILD_LABEL[option]}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        )}

        <TextField
          label="Title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={() => setTouched(true)}
          error={touched && problem !== null}
          helperText={touched && problem !== null ? problem : `${title.trim().length}/${MAX_TITLE}`}
          autoFocus
          fullWidth
          required
        />
        <TextField
          label="Description"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          multiline
          minRows={6}
          maxRows={16}
          fullWidth
          helperText={type === 'req' ? 'Requirements read best as EARS: WHEN <trigger>, THE SYSTEM SHALL <response>.' : undefined}
          slotProps={{ htmlInput: { style: { fontFamily: MONO, fontSize: '0.9rem' } } }}
        />
      </Stack>
    </FormDialog>
  )
}
