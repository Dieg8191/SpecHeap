import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { api } from '../../api'
import { titleProblem } from '../../lib/authoring'
import type { ItemDetail } from '../../types'
import FormDialog from './FormDialog'
import ItemFields from './ItemFields'

interface Props {
  onClose: () => void
  onCreated: (detail: ItemDetail) => void
}

/** Create a draft epic: the top level of the hierarchy, so it has no parent. */
export default function NewEpicDialog({ onClose, onCreated }: Props) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')

  async function create() {
    const detail = await api.createItem({ type: 'epic', title: title.trim(), body })
    onCreated(detail)
    onClose()
  }

  return (
    <FormDialog
      title="New epic"
      submitLabel="Create epic"
      submitDisabled={titleProblem(title) !== null}
      onClose={onClose}
      onSubmit={create}
      maxWidth="md"
    >
      <Stack spacing={2.5}>
        <Typography color="text.secondary">
          It is created as a <b>draft</b>. Propose it when it is ready for review.
        </Typography>
        <ItemFields title={title} body={body} onTitle={setTitle} onBody={setBody} />
      </Stack>
    </FormDialog>
  )
}
