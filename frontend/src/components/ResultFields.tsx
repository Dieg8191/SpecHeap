import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import type { Ref } from 'react'
import { needsExplanation } from '../lib/authoring'
import type { VerificationResult } from '../types'
import EvidenceInput from './EvidenceInput'

interface Props {
  result: VerificationResult | null
  onResult: (result: VerificationResult) => void
  evidence: string
  onEvidence: (text: string) => void
  files: File[]
  onFiles: (files: File[]) => void
  explanationRef?: Ref<HTMLTextAreaElement>
}

/** The outcome of running a verification: the result, what happened and the files that show it. */
export default function ResultFields({ result, onResult, evidence, onEvidence, files, onFiles, explanationRef }: Props) {
  const required = needsExplanation(result)
  return (
    <Stack spacing={2}>
      <div>
        <ToggleButtonGroup exclusive size="small" value={result} onChange={(_, value: VerificationResult | null) => value && onResult(value)} aria-label="Result">
          <ToggleButton value="pass" color="success">
            Pass
          </ToggleButton>
          <ToggleButton value="fail" color="error">
            Fail
          </ToggleButton>
          <ToggleButton value="blocked" color="warning">
            Blocked
          </ToggleButton>
          <ToggleButton value="skipped">Skipped</ToggleButton>
        </ToggleButtonGroup>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
          <b>Blocked</b>: it could not be run. <b>Skipped</b>: you decided not to run it.
        </Typography>
      </div>
      <TextField
        label={required ? 'Explanation' : 'Evidence'}
        value={evidence}
        onChange={(event) => onEvidence(event.target.value)}
        required={required}
        multiline
        minRows={3}
        maxRows={12}
        fullWidth
        inputRef={explanationRef}
        helperText={required ? 'Required: say what happened so it can be acted on.' : 'What you checked and what you saw.'}
      />
      <EvidenceInput files={files} onChange={onFiles} />
    </Stack>
  )
}
