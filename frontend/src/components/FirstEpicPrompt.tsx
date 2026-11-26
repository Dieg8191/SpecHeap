import Add from '@mui/icons-material/Add'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import EmptyState from './EmptyState'
import { useNewEpic } from './NewEpic'

/** What a workspace without epics shows: the first thing a person can do here. */
export default function FirstEpicPrompt() {
  const newEpic = useNewEpic()

  return (
    <EmptyState>
      <Stack spacing={1.5} sx={{ alignItems: 'center' }}>
        <Typography variant="h2" component="h3" color="text.primary">
          Create your first epic
        </Typography>
        <Typography variant="body2" sx={{ maxWidth: 480 }}>
          An epic is the top level of Epic → Feature → Requirement → Spec → Verification: everything else hangs from one.
        </Typography>
        <Button variant="contained" startIcon={<Add />} onClick={newEpic.open}>
          Create epic
        </Button>
        <Typography variant="caption">
          An agent connected over MCP (<code>specheap mcp</code>) can also create it.
        </Typography>
      </Stack>
    </EmptyState>
  )
}
