import Stack from '@mui/material/Stack'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { api } from '../../api'
import { CHILD_LABEL, CHILD_TYPES, methodProblem, titleProblem } from '../../lib/authoring'
import type { Item, ItemDetail, ItemType, VerificationMethod } from '../../types'
import MethodToggle from '../MethodToggle'
import FormDialog from './FormDialog'
import ItemFields from './ItemFields'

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
  const [method, setMethod] = useState<VerificationMethod | null>(null)
  const problem = titleProblem(title) ?? methodProblem(type, method)

  async function create() {
    const detail = await api.createItem({
      type,
      parent_id: parent.id,
      title: title.trim(),
      body,
      method: type === 'verification' ? (method ?? undefined) : undefined,
    })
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

        {type === 'verification' && <MethodToggle value={method} onChange={setMethod} />}

        <ItemFields
          title={title}
          body={body}
          onTitle={setTitle}
          onBody={setBody}
          bodyHelp={type === 'req' ? 'Requirements read best as EARS: WHEN <trigger>, THE SYSTEM SHALL <response>.' : undefined}
        />
      </Stack>
    </FormDialog>
  )
}
