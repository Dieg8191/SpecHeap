import type { SvgIconComponent } from '@mui/icons-material'
import AccountTree from '@mui/icons-material/AccountTree'
import Checklist from '@mui/icons-material/Checklist'
import Bolt from '@mui/icons-material/Bolt'
import Dashboard from '@mui/icons-material/Dashboard'
import History from '@mui/icons-material/History'
import RateReview from '@mui/icons-material/RateReview'
import ReportProblem from '@mui/icons-material/ReportProblem'

export type NavKey = 'overview' | 'review' | 'tests' | 'explorer' | 'gaps' | 'activity' | 'next'

export interface NavItem {
  key: NavKey
  label: string
  path: string
  icon: SvgIconComponent
  /** Extra words the command palette matches on. */
  keywords: string
}

/** The pages of the app: one source for the sidebar and the command palette. */
export const NAV_ITEMS: NavItem[] = [
  { key: 'overview', label: 'Overview', path: '/', icon: Dashboard, keywords: 'home dashboard summary' },
  { key: 'review', label: 'Review', path: '/review', icon: RateReview, keywords: 'approve queue proposed stale inbox' },
  { key: 'tests', label: 'Test cases', path: '/tests', icon: Checklist, keywords: 'testing manual run pending verification' },
  { key: 'explorer', label: 'Explorer', path: '/explorer', icon: AccountTree, keywords: 'tree traceability browse hierarchy' },
  { key: 'gaps', label: 'Gaps', path: '/gaps', icon: ReportProblem, keywords: 'missing coverage problems' },
  { key: 'activity', label: 'Activity', path: '/activity', icon: History, keywords: 'audit log history timeline' },
  { key: 'next', label: 'Next work', path: '/next', icon: Bolt, keywords: 'ready implement todo backlog' },
]
