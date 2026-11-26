import { createContext, useContext, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useWorkspace } from '../workspace'
import NewEpicDialog from './dialogs/NewEpicDialog'

interface NewEpicValue {
  /** Open the dialog that creates an epic. */
  open: () => void
}

const NewEpicContext = createContext<NewEpicValue | null>(null)

/** Holds the one "New epic" dialog that every entry point opens, and shows the epic it creates. */
export function NewEpicProvider({ children }: { children: ReactNode }) {
  const { refresh } = useWorkspace()
  const navigate = useNavigate()
  const [isOpen, setIsOpen] = useState(false)
  const value = useMemo<NewEpicValue>(() => ({ open: () => setIsOpen(true) }), [])

  return (
    <NewEpicContext.Provider value={value}>
      {children}
      {isOpen && (
        <NewEpicDialog
          onClose={() => setIsOpen(false)}
          onCreated={(created) => {
            void refresh()
            navigate(`/items/${created.item.id}`)
          }}
        />
      )}
    </NewEpicContext.Provider>
  )
}

export function useNewEpic(): NewEpicValue {
  const value = useContext(NewEpicContext)
  if (value === null) throw new Error('useNewEpic must be used inside <NewEpicProvider>.')
  return value
}
