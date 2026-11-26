import Box from '@mui/material/Box'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useEffect, useId, useRef, useState } from 'react'
import { visibleTargets } from '../lib/links'
import { MONO } from '../theme'
import type { Item } from '../types'
import StatusChip from './StatusChip'
import TypeIcon from './TypeIcon'

interface Props {
  /** Label of the search field. */
  label: string
  items: Item[]
  selected: string | null
  onSelect: (id: string) => void
}

/**
 * Pick one item by typing: arrows move through the matches, Enter selects the highlighted one, and
 * Enter again submits the surrounding form.
 */
export default function ItemPicker({ label, items, selected, onSelect }: Props) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const { shown, hidden } = visibleTargets(items, query)
  const current = Math.min(active, Math.max(shown.length - 1, 0))
  const optionId = (index: number) => `${listId}-option-${index}`

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current, query])

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((current + step + shown.length) % Math.max(shown.length, 1))
    } else if (event.key === 'Enter') {
      const item = shown[current]
      // Submitting is only left to the form once the highlighted item is already the selection.
      if (item && item.id === selected) return
      event.preventDefault()
      if (item) onSelect(item.id)
    }
  }

  return (
    <Stack spacing={1}>
      <TextField
        label={label}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
        }}
        onKeyDown={onKeyDown}
        autoFocus
        fullWidth
        autoComplete="off"
        helperText="Search by id or title · ↑↓ to move · Enter to select"
        slotProps={{
          htmlInput: {
            role: 'combobox',
            'aria-expanded': true,
            'aria-controls': listId,
            'aria-activedescendant': shown.length ? optionId(current) : undefined,
          },
        }}
      />
      <Box ref={listRef} id={listId} role="listbox" aria-label={label} sx={{ maxHeight: 280, overflowY: 'auto', border: 1, borderColor: 'divider', borderRadius: 1.5 }}>
        {shown.length === 0 && (
          <Typography color="text.secondary" sx={{ p: 2, textAlign: 'center' }}>
            Nothing matches “{query.trim()}”.
          </Typography>
        )}
        {shown.map((item, index) => (
          <Stack
            key={item.id}
            id={optionId(index)}
            role="option"
            aria-selected={item.id === selected}
            data-active={index === current}
            direction="row"
            spacing={1.5}
            onClick={() => {
              setActive(index)
              onSelect(item.id)
            }}
            sx={{
              px: 1.5,
              py: 0.9,
              alignItems: 'center',
              cursor: 'pointer',
              borderLeft: 3,
              borderColor: item.id === selected ? 'primary.main' : 'transparent',
              bgcolor: item.id === selected ? 'action.selected' : index === current ? 'action.hover' : 'transparent',
              '&:hover': { bgcolor: item.id === selected ? 'action.selected' : 'action.hover' },
            }}
          >
            <TypeIcon type={item.type} size={24} />
            <Typography noWrap sx={{ flex: 1, minWidth: 0 }}>
              <Box component="span" sx={{ fontFamily: MONO, fontWeight: 700, fontSize: '0.85em', color: 'text.secondary', mr: 1 }}>
                {item.id}
              </Box>
              {item.title}
            </Typography>
            <StatusChip status={item.status} />
          </Stack>
        ))}
      </Box>
      {hidden > 0 && (
        <Typography variant="caption" color="text.secondary">
          {hidden} more match. Type to narrow the list.
        </Typography>
      )}
    </Stack>
  )
}
