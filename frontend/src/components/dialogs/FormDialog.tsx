import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { toApiError } from '../../api'
import type { ApiError } from '../../api'
import ErrorAlert from '../ErrorAlert'

interface Props {
  title: string
  submitLabel: string
  /** Disable the submit button, for example while the form is incomplete. */
  submitDisabled?: boolean
  onClose: () => void
  /** Runs on submit. Throw to show the error in the dialog; return normally to finish. */
  onSubmit: () => Promise<void>
  maxWidth?: 'xs' | 'sm' | 'md'
  children: ReactNode
}

/** A modal form: Enter submits, errors from the server appear inside it, and it cannot be closed mid-save. */
export default function FormDialog({ title, submitLabel, submitDisabled = false, onClose, onSubmit, maxWidth = 'sm', children }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || submitDisabled) return
    setBusy(true)
    setError(null)
    try {
      await onSubmit()
    } catch (caught) {
      setError(toApiError(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      fullWidth
      maxWidth={maxWidth}
      slotProps={{ paper: { component: 'form', onSubmit: submit } }}
    >
      <DialogTitle>{title}</DialogTitle>
      <DialogContent dividers>
        {error && <ErrorAlert error={error} onClose={() => setError(null)} />}
        {children}
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 1.5 }}>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="contained" disabled={busy || submitDisabled}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
