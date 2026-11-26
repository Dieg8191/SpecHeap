import AttachFile from '@mui/icons-material/AttachFile'
import Close from '@mui/icons-material/Close'
import InsertDriveFile from '@mui/icons-material/InsertDriveFile'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import IconButton from '@mui/material/IconButton'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useEffect, useRef, useState } from 'react'
import { ACCEPTED, evidenceProblems, fileProblem, formatSize, pastedName } from '../lib/evidence'

interface Props {
  files: File[]
  onChange: (files: File[]) => void
}

/**
 * A preview of an image about to be attached. It is read into a data URL because the content
 * security policy only lets images come from the app itself and from data URLs.
 */
function Thumbnail({ file }: { file: File }) {
  const [source, setSource] = useState<string | null>(null)
  useEffect(() => {
    if (!file.type.startsWith('image/')) return
    const reader = new FileReader()
    reader.onload = () => setSource(typeof reader.result === 'string' ? reader.result : null)
    reader.readAsDataURL(file)
    return () => reader.abort()
  }, [file])
  if (!source) return <InsertDriveFile color="action" />
  return <Box component="img" src={source} alt="" sx={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 1 }} />
}

/** Choose, drop or paste the files that show what happened. */
export default function EvidenceInput({ files, onChange }: Props) {
  const chooser = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const latest = useRef({ files, onChange })
  useEffect(() => {
    latest.current = { files, onChange }
  })

  // Pasting a screenshot anywhere while this is shown attaches it; pasted text is left alone.
  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      const images = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith('image/'))
      if (images.length === 0) return
      event.preventDefault()
      const { files: current, onChange: change } = latest.current
      change([
        ...current,
        ...images.map((file, index) => new File([file], pastedName(current.length + index + 1, file.type), { type: file.type })),
      ])
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  const add = (added: FileList | null) => added && added.length > 0 && onChange([...files, ...added])
  const countProblem = evidenceProblems(files).find((problem) => problem.startsWith('Attach'))

  return (
    <Box
      onDragOver={(event: React.DragEvent) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event: React.DragEvent) => {
        event.preventDefault()
        setDragging(false)
        add(event.dataTransfer.files)
      }}
      data-testid="evidence-drop"
      sx={{ border: 1, borderStyle: 'dashed', borderColor: dragging ? 'primary.main' : 'divider', borderRadius: 1.5, p: 1.5, bgcolor: dragging ? 'action.hover' : 'transparent' }}
    >
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
        <Button size="small" variant="outlined" startIcon={<AttachFile />} onClick={() => chooser.current?.click()}>
          Choose files
        </Button>
        <Typography variant="caption" color="text.secondary">
          Or drop them here, or paste a screenshot. Images, PDF or text, up to 5 files of 5 MB.
        </Typography>
        <input
          ref={chooser}
          type="file"
          multiple
          hidden
          accept={ACCEPTED}
          onChange={(event) => {
            add(event.target.files)
            event.target.value = ''
          }}
        />
      </Stack>
      {files.length > 0 && (
        <Stack component="ul" spacing={0.75} sx={{ m: 0, mt: 1, p: 0, listStyle: 'none' }} aria-label="Attached files">
          {files.map((file, index) => {
            const problem = fileProblem(file)
            return (
              <Stack component="li" key={`${file.name}-${index}`} direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
                <Thumbnail file={file} />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="body2" noWrap>
                    {file.name}{' '}
                    <Typography component="span" variant="caption" color="text.secondary">
                      {formatSize(file.size)}
                    </Typography>
                  </Typography>
                  {problem && (
                    <Typography variant="caption" color="error">
                      {problem}
                    </Typography>
                  )}
                </Box>
                <IconButton size="small" aria-label={`Remove ${file.name}`} onClick={() => onChange(files.filter((_, i) => i !== index))}>
                  <Close fontSize="small" />
                </IconButton>
              </Stack>
            )
          })}
        </Stack>
      )}
      {countProblem && (
        <Typography variant="caption" color="error" component="div">
          {countProblem}
        </Typography>
      )}
    </Box>
  )
}
