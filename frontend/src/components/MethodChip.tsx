import PanTool from '@mui/icons-material/PanTool'
import PrecisionManufacturing from '@mui/icons-material/PrecisionManufacturing'
import Chip from '@mui/material/Chip'
import { METHOD_LABEL } from '../lib/authoring'
import type { VerificationMethod } from '../types'

export default function MethodChip({ method }: { method: VerificationMethod | null }) {
  if (!method) return null
  const Icon = method === 'manual' ? PanTool : PrecisionManufacturing
  return <Chip size="small" variant="outlined" icon={<Icon />} label={METHOD_LABEL[method].toLowerCase()} />
}
