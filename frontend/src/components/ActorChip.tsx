import Person from '@mui/icons-material/Person'
import Settings from '@mui/icons-material/Settings'
import SmartToy from '@mui/icons-material/SmartToy'
import Chip from '@mui/material/Chip'
import type { Actor } from '../types'

const STYLE = {
  human: { label: 'Human', color: 'primary', icon: <Person /> },
  agent: { label: 'Agent', color: 'secondary', icon: <SmartToy /> },
  system: { label: 'System', color: 'default', icon: <Settings /> },
} as const

/** Who did something: a person, an AI agent, or the system deriving a status. */
export default function ActorChip({ actor }: { actor: Actor | string }) {
  const style = STYLE[actor as Actor] ?? { label: actor, color: 'default', icon: undefined }
  return <Chip size="small" variant="outlined" color={style.color} icon={style.icon} label={style.label} />
}
