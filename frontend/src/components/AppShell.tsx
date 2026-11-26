import DarkMode from '@mui/icons-material/DarkMode'
import Hub from '@mui/icons-material/Hub'
import LightMode from '@mui/icons-material/LightMode'
import MenuIcon from '@mui/icons-material/Menu'
import Search from '@mui/icons-material/Search'
import Badge from '@mui/material/Badge'
import Box from '@mui/material/Box'
import ButtonBase from '@mui/material/ButtonBase'
import CircularProgress from '@mui/material/CircularProgress'
import Container from '@mui/material/Container'
import Drawer from '@mui/material/Drawer'
import IconButton from '@mui/material/IconButton'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemIcon from '@mui/material/ListItemIcon'
import ListItemText from '@mui/material/ListItemText'
import Stack from '@mui/material/Stack'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { alpha, useTheme } from '@mui/material/styles'
import useMediaQuery from '@mui/material/useMediaQuery'
import { useEffect, useState } from 'react'
import { Link as RouterLink, Outlet, useLocation } from 'react-router-dom'
import { useColorMode } from '../colorMode'
import { isTypingTarget } from '../hooks/useHotkeys'
import { relativeTime } from '../lib/activity'
import { NAV_ITEMS } from '../lib/nav'
import type { NavKey } from '../lib/nav'
import { isPending } from '../lib/testcases'
import { useWorkspace } from '../workspace'
import CommandPalette from './CommandPalette'
import ErrorAlert from './ErrorAlert'
import { NewEpicProvider } from './NewEpic'

const SIDEBAR_WIDTH = 232

function isActive(path: string, pathname: string): boolean {
  if (path === '/') return pathname === '/'
  return pathname === path || pathname.startsWith(`${path}/`)
}

function Sidebar({ counts, pathname }: { counts: Partial<Record<NavKey, number>>; pathname: string }) {
  return (
    <Box component="nav" aria-label="Main" sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Stack
        component={RouterLink}
        to="/"
        direction="row"
        spacing={1.25}
        sx={{ px: 2.5, py: 2, alignItems: 'center', color: 'inherit', textDecoration: 'none' }}
      >
        <Box sx={{ width: 30, height: 30, display: 'grid', placeItems: 'center', borderRadius: 1.5, bgcolor: 'primary.main', color: 'primary.contrastText' }}>
          <Hub sx={{ fontSize: 19 }} />
        </Box>
        <Typography sx={{ fontWeight: 700, fontSize: '1.05rem', letterSpacing: '-0.01em' }}>SpecHeap</Typography>
      </Stack>
      <List sx={{ px: 1.25 }}>
        {NAV_ITEMS.map((item) => {
          const active = isActive(item.path, pathname)
          const count = counts[item.key]
          return (
            <ListItemButton
              key={item.key}
              component={RouterLink}
              to={item.path}
              selected={active}
              aria-current={active ? 'page' : undefined}
              sx={{ borderRadius: 1.5, mb: 0.25, py: 0.9 }}
            >
              <ListItemIcon sx={{ minWidth: 38, color: active ? 'primary.main' : 'text.secondary' }}>
                <item.icon fontSize="small" />
              </ListItemIcon>
              <ListItemText primary={item.label} slotProps={{ primary: { sx: { fontWeight: active ? 650 : 500 } } }} />
              {count !== undefined && count > 0 && (
                <Badge
                  badgeContent={count}
                  max={999}
                  color={item.key === 'review' ? 'error' : 'default'}
                  sx={{ mr: 1.5, '& .MuiBadge-badge': { position: 'static', transform: 'none' } }}
                />
              )}
            </ListItemButton>
          )
        })}
      </List>
      <Box sx={{ flex: 1 }} />
      <Typography variant="caption" color="text.secondary" sx={{ px: 2.5, py: 2 }}>
        Press <b>/</b> to search
      </Typography>
    </Box>
  )
}

function SearchButton({ onClick }: { onClick: () => void }) {
  return (
    <ButtonBase
      onClick={onClick}
      aria-label="Search items and pages"
      sx={{
        flex: { xs: 'none', sm: 1 },
        maxWidth: 420,
        justifyContent: 'flex-start',
        gap: 1,
        px: 1.5,
        py: 0.9,
        border: 1,
        borderColor: 'divider',
        borderRadius: 2,
        color: 'text.secondary',
        bgcolor: 'background.default',
        '&:hover': { borderColor: 'text.disabled' },
      }}
    >
      <Search fontSize="small" />
      <Typography variant="body2" sx={{ flex: 1, textAlign: 'left', display: { xs: 'none', sm: 'block' } }}>
        Search items and pages
      </Typography>
      <Box component="kbd" sx={{ display: { xs: 'none', sm: 'block' }, fontFamily: 'inherit', fontSize: '0.72rem', px: 0.75, border: 1, borderColor: 'divider', borderRadius: 0.75 }}>
        Ctrl K
      </Box>
    </ButtonBase>
  )
}

function LiveIndicator() {
  const { live, updatedAt } = useWorkspace()
  const color = live ? 'success.main' : 'warning.main'
  const title = live
    ? `Live: checking for changes every few seconds${updatedAt ? ` · updated ${relativeTime(updatedAt.toISOString())}` : ''}`
    : 'Cannot reach the SpecHeap server. Retrying…'
  return (
    <Tooltip title={title}>
      <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', color: 'text.secondary' }} role="status" aria-label={live ? 'Live' : 'Offline'}>
        <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: color, boxShadow: (theme) => `0 0 0 3px ${alpha(theme.palette[live ? 'success' : 'warning'].main, 0.2)}` }} />
        <Typography variant="caption" sx={{ display: { xs: 'none', sm: 'block' } }}>
          {live ? 'Live' : 'Offline'}
        </Typography>
      </Stack>
    </Tooltip>
  )
}

/** Sidebar, top bar with search, the data gate every page sits behind and the shared dialogs. */
export default function AppShell() {
  const theme = useTheme()
  const desktop = useMediaQuery(theme.breakpoints.up('md'))
  const { pathname } = useLocation()
  const { data, error, loading, refresh } = useWorkspace()
  const { mode, toggle } = useColorMode()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)

  useEffect(() => {
    setDrawerOpen(false)
  }, [pathname])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const modified = event.ctrlKey || event.metaKey
      if (modified && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(true)
      } else if (event.key === '/' && !modified && !event.altKey && !isTypingTarget(event.target)) {
        event.preventDefault()
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const counts: Partial<Record<NavKey, number>> = data
    ? { review: (data.overview.by_status.proposed ?? 0) + (data.overview.by_status.stale ?? 0), gaps: data.overview.gaps, tests: data.items.filter(isPending).length }
    : {}
  const sidebar = <Sidebar counts={counts} pathname={pathname} />

  return (
    <NewEpicProvider>
      <Box sx={{ display: 'flex', minHeight: '100vh' }}>
        {desktop ? (
          <Drawer variant="permanent" sx={{ width: SIDEBAR_WIDTH, flexShrink: 0, '& .MuiDrawer-paper': { width: SIDEBAR_WIDTH, boxSizing: 'border-box', borderRight: 1, borderColor: 'divider', backgroundImage: 'none' } }}>
            {sidebar}
          </Drawer>
        ) : (
          <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} sx={{ '& .MuiDrawer-paper': { width: SIDEBAR_WIDTH, backgroundImage: 'none' } }}>
            {sidebar}
          </Drawer>
        )}

        <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <Stack
            component="header"
            direction="row"
            spacing={1.5}
            sx={(t) => ({
              position: 'sticky',
              top: 0,
              zIndex: t.zIndex.appBar,
              px: { xs: 1.5, sm: 3 },
              height: 56,
              alignItems: 'center',
              borderBottom: 1,
              borderColor: 'divider',
              backdropFilter: 'blur(8px)',
              bgcolor: alpha(t.palette.background.paper, 0.85),
            })}
          >
            {!desktop && (
              <IconButton aria-label="Open navigation" onClick={() => setDrawerOpen(true)} edge="start">
                <MenuIcon />
              </IconButton>
            )}
            <SearchButton onClick={() => setPaletteOpen(true)} />
            <Box sx={{ flex: 1 }} />
            <LiveIndicator />
            <Tooltip title={mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
              <IconButton aria-label="Toggle color mode" onClick={toggle}>
                {mode === 'dark' ? <LightMode /> : <DarkMode />}
              </IconButton>
            </Tooltip>
          </Stack>

          <Container maxWidth="xl" component="main" sx={{ py: 3.5, px: { xs: 2, sm: 3 } }}>
            {data ? (
              <Outlet />
            ) : error ? (
              <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
                <ErrorAlert error={error} />
                <ButtonBase onClick={() => void refresh()} sx={{ color: 'primary.main', fontWeight: 600 }}>
                  Try again
                </ButtonBase>
              </Stack>
            ) : (
              loading && <CircularProgress aria-label="Loading" />
            )}
          </Container>
        </Box>

        {paletteOpen && <CommandPalette items={data?.items ?? []} onClose={() => setPaletteOpen(false)} />}
      </Box>
    </NewEpicProvider>
  )
}
