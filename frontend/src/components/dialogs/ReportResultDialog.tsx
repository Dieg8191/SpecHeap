import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { api } from '../../api'
import type { Item, ItemDetail, VerificationResult } from '../../types'
import FormDialog from './FormDialog'

interface Props {
  item: Item
  onClose: () => void
  onSaved: (detail: ItemDetail) => void
}

/** Record the outcome of running a verification, for example a manual check. */
export default function ReportResultDialog({ item, onClose, onSaved }: Props) {
  const [result, setResult] = useState<VerificationResult>(item.result ?? 'pass')
  const [evidence, setEvidence] = useState('')
  const [runRef, setRunRef] = useState('')

  async function save() {
    const detail = await api.reportResult(item.id, {
      result,
      evidence: evidence.trim() || undefined,
      run_ref: runRef.trim() || undefined,
    })
    onSaved(detail)
    onClose()
  }

  return (
    <FormDialog title={`Report a result for ${item.id}`} submitLabel="Save result" onClose={onClose} onSubmit={save}>
      <Stack spacing={2.5}>
        <Typography color="text.secondary">
          When every verification of an implemented requirement or spec passes, it becomes <b>verified</b> automatically; a failure
          sends a verified item back to review.
        </Typography>
        <ToggleButtonGroup exclusive size="small" value={result} onChange={(_, value: VerificationResult | null) => value && setResult(value)} aria-label="Result">
          <ToggleButton value="pass" color="success">
            Pass
          </ToggleButton>
          <ToggleButton value="fail" color="error">
            Fail
          </ToggleButton>
          <ToggleButton value="skipped">Skipped</ToggleButton>
        </ToggleButtonGroup>
        <TextField
          label="Evidence"
          value={evidence}
          onChange={(event) => setEvidence(event.target.value)}
          multiline
          minRows={4}
          maxRows={12}
          fullWidth
          autoFocus
          helperText="What you checked and what you saw. Shown on the verification page."
        />
        <TextField
          label="Run reference"
          value={runRef}
          onChange={(event) => setRunRef(event.target.value)}
          fullWidth
          helperText="Optional: a CI run, commit or ticket, e.g. run-42."
        />
      </Stack>
    </FormDialog>
  )
}
