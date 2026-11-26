import Box from '@mui/material/Box'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { METHOD_LABEL } from '../lib/authoring'
import type { VerificationMethod } from '../types'

interface Props {
  value: VerificationMethod | null
  onChange: (method: VerificationMethod) => void
}

/** Who performs a verification. Nothing is preselected: it has to be a decision. */
export default function MethodToggle({ value, onChange }: Props) {
  return (
    <Box>
      <ToggleButtonGroup exclusive size="small" value={value} onChange={(_, next: VerificationMethod | null) => next && onChange(next)} aria-label="Method">
        <ToggleButton value="manual">{METHOD_LABEL.manual}</ToggleButton>
        <ToggleButton value="automated">{METHOD_LABEL.automated}</ToggleButton>
      </ToggleButtonGroup>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        {value === 'manual'
          ? 'A person has to run it; agents cannot report its result.'
          : value === 'automated'
            ? 'A command, a test suite or an agent can run it.'
            : 'Choose how it is performed (required).'}
      </Typography>
    </Box>
  )
}
