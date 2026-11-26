import Add from '@mui/icons-material/Add'
import KeyboardReturn from '@mui/icons-material/KeyboardReturn'
import Search from '@mui/icons-material/Search'
import Box from '@mui/material/Box'
import Dialog from '@mui/material/Dialog'
import InputBase from '@mui/material/InputBase'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { asksForCommand, matchCommands } from '../lib/commands'
import type { Command } from '../lib/commands'
import { NAV_ITEMS } from '../lib/nav'
import type { NavItem } from '../lib/nav'
import { searchItems } from '../lib/search'
import { MONO } from '../theme'
import type { Item } from '../types'
import { useNewEpic } from './NewEpic'
import StatusChip from './StatusChip'
import TypeIcon from './TypeIcon'

type Row = { kind: 'page'; page: NavItem } | { kind: 'command'; command: Command } | { kind: 'item'; item: Item }

function rowKey(row: Row): string {
  if (row.kind === 'page') return `p-${row.page.key}`
  return row.kind === 'command' ? `c-${row.command.key}` : `i-${row.item.id}`
}

function headingOf(row: Row, query: string): string {
  if (row.kind === 'page') return 'Pages'
  if (row.kind === 'command') return 'Actions'
  return query.trim() === '' ? 'Needs review' : 'Items'
}

interface Props {
  items: Item[]
  onClose: () => void
}

function matchPages(query: string): NavItem[] {
  const q = query.trim().toLowerCase()
  if (q === '') return NAV_ITEMS
  return NAV_ITEMS.filter((page) => page.label.toLowerCase().includes(q) || page.keywords.includes(q))
}

/** Jump to any page or item, or run an action, by typing: `Ctrl+K` anywhere, or `/` when not in a text field. */
export default function CommandPalette({ items, onClose }: Props) {
  const navigate = useNavigate()
  const newEpic = useNewEpic()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const rows = useMemo<Row[]>(() => {
    const pages = matchPages(query).map((page): Row => ({ kind: 'page', page }))
    // With nothing typed, offer what most likely needs attention instead of an empty list.
    const found =
      query.trim() === ''
        ? items.filter((i) => i.status === 'proposed' || i.status === 'stale').slice(0, 5)
        : searchItems(items, query)
    const itemRows = found.map((item): Row => ({ kind: 'item', item }))
    const commands = matchCommands(query).map((command): Row => ({ kind: 'command', command }))
    if (query.trim() === '') return [...pages, ...commands, ...itemRows]
    // A query such as "new epic" asks for an action; anything else is a search, items first.
    return asksForCommand(query) ? [...commands, ...itemRows, ...pages] : [...itemRows, ...pages, ...commands]
  }, [items, query])

  const current = Math.min(active, Math.max(rows.length - 1, 0))

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current, rows])

  function choose(row: Row | undefined) {
    if (!row) return
    onClose()
    if (row.kind === 'command') newEpic.open()
    else navigate(row.kind === 'page' ? row.page.path : `/items/${row.item.id}`)
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((current + 1) % Math.max(rows.length, 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((current - 1 + rows.length) % Math.max(rows.length, 1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(rows[current])
    }
  }

  const optionId = (index: number) => `palette-option-${index}`

  return (
    <Dialog
      open
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      slotProps={{ paper: { sx: { position: 'fixed', top: { xs: 16, sm: 88 }, m: 0, width: 'min(640px, calc(100% - 32px))' } } }}
      aria-label="Command palette"
    >
      <Stack direction="row" spacing={1.5} sx={{ px: 2, py: 1.5, alignItems: 'center', borderBottom: 1, borderColor: 'divider' }}>
        <Search color="action" />
        <InputBase
          autoFocus
          fullWidth
          placeholder="Search items and pages…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-expanded
          aria-controls="palette-listbox"
          aria-activedescendant={rows.length ? optionId(current) : undefined}
          inputProps={{ 'aria-label': 'Search items and pages' }}
        />
      </Stack>

      <Box ref={listRef} id="palette-listbox" role="listbox" sx={{ maxHeight: 400, overflowY: 'auto', py: 0.5 }}>
        {rows.length === 0 && (
          <Typography color="text.secondary" sx={{ p: 3, textAlign: 'center' }}>
            Nothing matches “{query.trim()}”.
          </Typography>
        )}
        {rows.map((row, index) => {
          const selected = index === current
          const showHeader = index === 0 || rows[index - 1].kind !== row.kind
          return (
            <Box key={rowKey(row)}>
              {showHeader && (
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 2, pt: 1, pb: 0.5, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  {headingOf(row, query)}
                </Typography>
              )}
              <Stack
                id={optionId(index)}
                role="option"
                aria-selected={selected}
                direction="row"
                spacing={1.5}
                onMouseMove={() => setActive(index)}
                onClick={() => choose(row)}
                sx={{ px: 2, py: 0.9, alignItems: 'center', cursor: 'pointer', bgcolor: selected ? 'action.selected' : 'transparent' }}
              >
                {row.kind === 'page' ? (
                  <>
                    <row.page.icon fontSize="small" color="action" />
                    <Typography sx={{ flex: 1 }}>{row.page.label}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      Go to page
                    </Typography>
                  </>
                ) : row.kind === 'command' ? (
                  <>
                    <Add fontSize="small" color="action" />
                    <Typography sx={{ flex: 1 }}>{row.command.label}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      Action
                    </Typography>
                  </>
                ) : (
                  <>
                    <TypeIcon type={row.item.type} size={24} />
                    <Typography noWrap sx={{ flex: 1, minWidth: 0 }}>
                      <Box component="span" sx={{ fontFamily: MONO, fontWeight: 700, fontSize: '0.85em', color: 'text.secondary', mr: 1 }}>
                        {row.item.id}
                      </Box>
                      {row.item.title}
                    </Typography>
                    <StatusChip status={row.item.status} />
                  </>
                )}
                {selected && <KeyboardReturn fontSize="small" color="disabled" />}
              </Stack>
            </Box>
          )
        })}
      </Box>

      <Stack direction="row" spacing={2} sx={{ px: 2, py: 1, borderTop: 1, borderColor: 'divider', color: 'text.secondary' }}>
        <Typography variant="caption">↑↓ to move</Typography>
        <Typography variant="caption">Enter to select</Typography>
        <Typography variant="caption">Esc to close</Typography>
        <Typography variant="caption" sx={{ ml: 'auto' }}>
          Tip: type <code>req9</code> to jump to REQ-009
        </Typography>
      </Stack>
    </Dialog>
  )
}
