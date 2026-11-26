import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import Link from '@mui/material/Link'
import { Link as RouterLink, Route, Routes } from 'react-router-dom'
import AppShell from './components/AppShell'
import Activity from './pages/Activity'
import Explorer from './pages/Explorer'
import Gaps from './pages/Gaps'
import ItemPage from './pages/ItemPage'
import NextWork from './pages/NextWork'
import Overview from './pages/Overview'
import Review from './pages/Review'
import TestCases from './pages/TestCases'
import { WorkspaceProvider } from './workspace'

function NotFound() {
  return (
    <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
      <Typography variant="h1" component="h1">
        Page not found
      </Typography>
      <Link component={RouterLink} to="/">
        Back to overview
      </Link>
    </Stack>
  )
}

export default function App() {
  return (
    <WorkspaceProvider>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Overview />} />
          <Route path="review" element={<Review />} />
          <Route path="tests" element={<TestCases />} />
          <Route path="explorer" element={<Explorer />} />
          <Route path="gaps" element={<Gaps />} />
          <Route path="activity" element={<Activity />} />
          <Route path="next" element={<NextWork />} />
          <Route path="items/:id" element={<ItemPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </WorkspaceProvider>
  )
}
