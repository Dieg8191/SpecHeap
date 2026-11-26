import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { api } from '../../api'
import { MAX_COMMENT, commentProblem } from '../../lib/authoring'
import { evidenceProblems, toUpload } from '../../lib/evidence'
import type { Item, ItemDetail } from '../../types'
import EvidenceInput from '../EvidenceInput'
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
  const [files, setFiles] = useState<File[]>([])
  const problem = commentProblem(comment)

  async function send() {
    const detail = await api.requestChanges(item.id, comment.trim(), await Promise.all(files.map(toUpload)))
    onDone(detail)
    onClose()
  }

  return (
    <FormDialog title={`Request changes to ${item.id}`} submitLabel="Send back" submitDisabled={problem !== null || evidenceProblems(files).length > 0} onClose={onClose} onSubmit={send}>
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
        {item.type === 'verification' && <EvidenceInput files={files} onChange={setFiles} />}
      </Stack>
    </FormDialog>
  )
}
