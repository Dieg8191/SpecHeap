import type { SvgIconComponent } from '@mui/icons-material'
import Box from '@mui/material/Box'
import Card from '@mui/material/Card'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { alpha } from '@mui/material/styles'
import type { ReactNode } from 'react'

type Tone = 'primary' | 'success' | 'warning' | 'error'

interface Props {
  icon: SvgIconComponent
  label: string
  value: string | number
  hint?: string
  tone?: Tone
  /** Extra content under the value, for example a progress bar. */
  children?: ReactNode
}

export default function StatCard({ icon: Icon, label, value, hint, tone = 'primary', children }: Props) {
  return (
    <Card sx={{ p: 2.5 }}>
      <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-start' }}>
        <Box
          sx={(theme) => ({
            width: 40,
            height: 40,
            flexShrink: 0,
            display: 'grid',
            placeItems: 'center',
            borderRadius: 2,
            color: `${tone}.main`,
            bgcolor: alpha(theme.palette[tone].main, theme.palette.mode === 'dark' ? 0.16 : 0.1),
          })}
        >
          <Icon />
        </Box>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography variant="body2" color="text.secondary">
            {label}
          </Typography>
          <Typography sx={{ fontSize: '1.9rem', fontWeight: 700, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>
            {value}
          </Typography>
          {children}
          {hint && (
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
              {hint}
            </Typography>
          )}
        </Box>
      </Stack>
    </Card>
  )
}
