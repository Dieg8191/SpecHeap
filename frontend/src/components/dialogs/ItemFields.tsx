import TextField from '@mui/material/TextField'
import { useState } from 'react'
import { MAX_TITLE, titleProblem } from '../../lib/authoring'
import { MONO } from '../../theme'

interface Props {
  title: string
  body: string
  onTitle: (title: string) => void
  onBody: (body: string) => void
  /** Guidance shown under the description. */
  bodyHelp?: string
}

/** The title and description inputs shared by the dialogs that create items. */
export default function ItemFields({ title, body, onTitle, onBody, bodyHelp }: Props) {
  // An empty title is only reported once the person has left the field.
  const [touched, setTouched] = useState(false)
  const problem = titleProblem(title)
  const shown = touched ? problem : null

  return (
    <>
      <TextField
        label="Title"
        value={title}
        onChange={(event) => onTitle(event.target.value)}
        onBlur={() => setTouched(true)}
        error={shown !== null}
        helperText={shown ?? `${title.trim().length}/${MAX_TITLE}`}
        autoFocus
        fullWidth
        required
      />
      <TextField
        label="Description"
        value={body}
        onChange={(event) => onBody(event.target.value)}
        multiline
        minRows={6}
        maxRows={16}
        fullWidth
        helperText={bodyHelp}
        slotProps={{ htmlInput: { style: { fontFamily: MONO, fontSize: '0.9rem' } } }}
      />
    </>
  )
}
