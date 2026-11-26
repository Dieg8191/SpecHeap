import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { api } from '../../api'
import { resultProblem } from '../../lib/authoring'
import { evidenceProblems, toUpload } from '../../lib/evidence'
import type { Item, ItemDetail, VerificationResult } from '../../types'
import ResultFields from '../ResultFields'
import FormDialog from './FormDialog'

interface Props {
  item: Item
  onClose: () => void
  onSaved: (detail: ItemDetail) => void
}

/** Record the outcome of running a verification, for example a manual check. */
export default function ReportResultDialog({ item, onClose, onSaved }: Props) {
  const [result, setResult] = useState<VerificationResult | null>(null)
  const [evidence, setEvidence] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [runRef, setRunRef] = useState('')
  const invalid = resultProblem(result, evidence) !== null || evidenceProblems(files).length > 0

  async function save() {
    if (result === null) return
    const detail = await api.reportResult(item.id, {
      result,
      evidence: evidence.trim() || undefined,
      run_ref: runRef.trim() || undefined,
      attachments: await Promise.all(files.map(toUpload)),
    })
    onSaved(detail)
    onClose()
  }

  return (
    <FormDialog title={`Report a result for ${item.id}`} submitLabel="Save result" submitDisabled={invalid} onClose={onClose} onSubmit={save} maxWidth="md">
      <Stack spacing={2.5}>
        <Typography color="text.secondary">
          When every verification of an implemented requirement or spec passes, it becomes <b>verified</b> automatically; a failure
          sends a verified item back to review.
        </Typography>
        <ResultFields result={result} onResult={setResult} evidence={evidence} onEvidence={setEvidence} files={files} onFiles={setFiles} />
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
