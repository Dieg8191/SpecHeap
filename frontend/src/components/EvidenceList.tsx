import InsertDriveFile from '@mui/icons-material/InsertDriveFile'
import Box from '@mui/material/Box'
import Link from '@mui/material/Link'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { attachmentUrl } from '../api'
import { relativeTime } from '../lib/activity'
import { formatSize } from '../lib/evidence'
import type { Attachment } from '../types'

/** Stored evidence files: images as thumbnails, everything as a link, with who and when. */
export default function EvidenceList({ attachments }: { attachments: Attachment[] }) {
  if (attachments.length === 0) return null
  return (
    <Stack component="ul" direction="row" useFlexGap sx={{ m: 0, p: 0, listStyle: 'none', gap: 1.5, flexWrap: 'wrap' }} aria-label="Evidence files">
      {attachments.map((attachment) => (
        <Stack component="li" key={attachment.id} direction="row" spacing={1} sx={{ alignItems: 'center', border: 1, borderColor: 'divider', borderRadius: 1.5, p: 0.75, maxWidth: 320 }}>
          {attachment.media_type.startsWith('image/') ? (
            <a href={attachmentUrl(attachment.id)} target="_blank" rel="noreferrer">
              <Box component="img" src={attachmentUrl(attachment.id)} alt={attachment.name} sx={{ display: 'block', width: 56, height: 56, objectFit: 'cover', borderRadius: 1 }} />
            </a>
          ) : (
            <InsertDriveFile color="action" />
          )}
          <Box sx={{ minWidth: 0 }}>
            <Link href={attachmentUrl(attachment.id)} target="_blank" rel="noreferrer" variant="body2" noWrap sx={{ display: 'block' }}>
              {attachment.name}
            </Link>
            <Typography variant="caption" color="text.secondary" component="div">
              {formatSize(attachment.size)} · {attachment.actor === 'human' ? 'a person' : attachment.actor} · {relativeTime(attachment.created_at)}
            </Typography>
          </Box>
        </Stack>
      ))}
    </Stack>
  )
}
