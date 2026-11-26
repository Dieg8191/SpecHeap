import Link from '@mui/material/Link'
import { Link as RouterLink } from 'react-router-dom'
import { relativeTime } from '../lib/activity'
import { MONO } from '../theme'
import type { StaleReason } from '../types'

function who(changedBy: string | null): string {
  if (changedBy === 'agent') return ' by an agent'
  if (changedBy === 'human') return ' by a person'
  return ''
}

/** A sentence explaining why an item is stale, linking to the item that caused it. */
export default function StaleReasonText({ reason }: { reason: StaleReason | null | undefined }) {
  if (!reason || reason.kind === 'unknown') return <>something upstream changed</>
  const when = reason.ts ? ` ${relativeTime(reason.ts)}` : ''
  if (reason.kind === 'failed_verification') return <>a verification failed{when}</>
  if (!reason.caused_by) return <>something upstream changed{when}</>
  return (
    <>
      <Link component={RouterLink} to={`/items/${reason.caused_by}`} sx={{ fontFamily: MONO, fontWeight: 700 }}>
        {reason.caused_by}
      </Link>{' '}
      was {reason.change === 'move' ? 'moved' : 'edited'}
      {who(reason.changed_by)}
      {when}
    </>
  )
}
