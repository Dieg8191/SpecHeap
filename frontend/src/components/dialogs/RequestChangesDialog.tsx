import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { api } from '../../api'
import { MAX_COMMENT, commentProblem } from '../../lib/authoring'
import type { Item, ItemDetail } from '../../types'
import FormDialog from './FormDialog'

interface Props {
  item: Item
  onClose: () => void
  onDone: (detail: ItemDetail) => void
}

/** Send a proposal back to its author with a comment explaining what to change. */
export default function RequestChangesDialog({ item, onClose, onDone }: Props) {
  const [comment, setComment] = useState('')
  const [touched, setTouched] = useState(false)
  const problem = commentProblem(comment)

  async function send() {
    const detail = await api.requestChanges(item.id, comment.trim())
    onDone(detail)
    onClose()
  }

  return (
    <FormDialog title={`Request changes to ${item.id}`} submitLabel="Send back" submitDisabled={problem !== null} onClose={onClose} onSubmit={send}>
      <Stack spacing={2.5}>
        <Typography color="text.secondary">
          <b>{item.title}</b> goes back to <b>draft</b>. The author, human or AI agent, reads your comment in its history and proposes it
          again when it is fixed.
        </Typography>
        <TextField
          label="What should change?"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          onBlur={() => setTouched(true)}
          error={touched && problem !== null}
          helperText={touched && problem !== null ? problem : `${comment.trim().length}/${MAX_COMMENT}`}
          multiline
          minRows={4}
          maxRows={12}
          fullWidth
          autoFocus
          required
        />
      </Stack>
    </FormDialog>
  )
}
