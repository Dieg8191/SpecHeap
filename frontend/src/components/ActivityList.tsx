import Box from '@mui/material/Box'
import Link from '@mui/material/Link'
import Stack from '@mui/material/Stack'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { Link as RouterLink } from 'react-router-dom'
import { describeEntry, fullTimestamp, groupByDay, relativeTime, timeOfDay } from '../lib/activity'
import { MONO } from '../theme'
import type { ActivityEntry } from '../types'
import ActorChip from './ActorChip'
import EvidenceList from './EvidenceList'

interface Props {
  entries: ActivityEntry[]
  /** Item titles by id, shown next to the id when known. */
  titles?: ReadonlyMap<string, string>
  /** Group entries under "Today", "Yesterday"... headings. */
  grouped?: boolean
  /** Hide the item column (for a single item's history). */
  hideItem?: boolean
}

function Entry({ entry, titles, hideItem }: { entry: ActivityEntry; titles?: ReadonlyMap<string, string>; hideItem: boolean }) {
  const { text, detail } = describeEntry(entry)
  const title = entry.item_id ? titles?.get(entry.item_id) : undefined
  return (
    <Stack
      component="li"
      direction="row"
      spacing={1.5}
      sx={{ px: 2.5, py: 1.1, alignItems: 'baseline', borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}
    >
      <Tooltip title={fullTimestamp(entry.ts)}>
        <Typography variant="caption" color="text.secondary" sx={{ width: 64, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
          {timeOfDay(entry.ts)}
        </Typography>
      </Tooltip>
      <Box sx={{ flexShrink: 0, alignSelf: 'center' }}>
        <ActorChip actor={entry.actor} />
      </Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
      <Typography sx={{ overflowWrap: 'anywhere' }}>
        {!hideItem && entry.item_id && (
          <>
            <Link component={RouterLink} to={`/items/${entry.item_id}`} sx={{ fontFamily: MONO, fontWeight: 700, fontSize: '0.88em' }}>
              {entry.item_id}
            </Link>
            {title && (
              <Typography component="span" color="text.secondary">
                {' '}
                “{title}”
              </Typography>
            )}{' '}
          </>
        )}
        {text}
        {detail && (
          <Typography component="span" color="text.secondary">
            {' '}
            · {detail}
          </Typography>
        )}
      </Typography>
        {entry.attachments.length > 0 && (
          <Box sx={{ mt: 0.75 }}>
            <EvidenceList attachments={entry.attachments} />
          </Box>
        )}
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0, display: { xs: 'none', sm: 'block' } }}>
        {relativeTime(entry.ts)}
      </Typography>
    </Stack>
  )
}

/** Audit entries as a readable feed. */
export default function ActivityList({ entries, titles, grouped = false, hideItem = false }: Props) {
  if (!grouped) {
    return (
      <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {entries.map((entry, index) => (
          <Entry key={`${entry.ts}-${index}`} entry={entry} titles={titles} hideItem={hideItem} />
        ))}
      </Box>
    )
  }
  return (
    <Box>
      {groupByDay(entries).map((group) => (
        <Box key={group.label}>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ display: 'block', px: 2.5, py: 0.75, bgcolor: 'action.hover', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600 }}
          >
            {group.label}
          </Typography>
          <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
            {group.entries.map((entry, index) => (
              <Entry key={`${entry.ts}-${index}`} entry={entry} titles={titles} hideItem={hideItem} />
            ))}
          </Box>
        </Box>
      ))}
    </Box>
  )
}
