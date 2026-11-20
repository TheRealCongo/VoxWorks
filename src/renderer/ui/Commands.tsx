/** Ctrl K: every command the window has, in one searchable list. Esc closes it (Popups.tsx). */
import { useMemo, useState } from 'react'
import { PAGES, PANES, type PageId } from '@shared/settings'
import { SELF_APP_ID, WORKS_APPS } from '@shared/works'
import { closePopup, go, mark, openFolder, openWorksApp, requestStart, showTour, showWhatsNew, togglePane } from '../actions'
import { set, useStore } from '../store'
import { Glyph } from './Glyph'

interface Command {
  id: string
  label: string
  /** The shortcut that already does this, when it has one. */
  keys?: string
  run: () => void
}

const PAGE_NAMES: Record<PageId, string> = { capture: 'Capture', library: 'Library', review: 'Review', share: 'Share', plugins: 'Plugins' }

function useCommands(): Command[] {
  const page = useStore((s) => s.page)
  const hidden = useStore((s) => s.settings.hiddenPanes[s.page])
  return useMemo(() => {
    const list: Command[] = PAGES.map((p) => ({ id: `go-${p}`, label: `Go to ${PAGE_NAMES[p]}`, run: () => go(p) }))
    for (const p of PANES[page]) {
      const shown = !(hidden ?? []).includes(p.id)
      list.push({ id: `pane-${p.id}`, label: `${shown ? 'Hide' : 'Show'} ${p.title.toLowerCase()} panel`, run: () => togglePane(page, p.id) })
    }
    list.push(
      { id: 'new', label: 'New recording', run: requestStart },
      { id: 'unlock', label: 'Unlock a shared file', run: () => go('share') },
      { id: 'folder', label: 'Open folder', run: () => void openFolder() },
      { id: 'mark', label: 'Mark this moment', keys: 'Ctrl M', run: () => void mark() },
      { id: 'settings', label: 'Settings', run: () => set({ popup: 'settings' }) },
      { id: 'tour', label: 'Welcome tour', run: showTour },
      { id: 'whats-new', label: "What's new", run: showWhatsNew }
    )
    for (const a of WORKS_APPS) if (a.id !== SELF_APP_ID) list.push({ id: `app-${a.id}`, label: `Open ${a.name}`, run: () => void openWorksApp(a.id) })
    return list
  }, [page, hidden])
}

export function Commands(): React.JSX.Element {
  const all = useCommands()
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = all.filter((c) => words.every((w) => c.label.toLowerCase().includes(w)))
  const run = (c: Command | undefined): void => {
    if (!c) return
    closePopup()
    c.run()
  }
  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (shown.length) setAt((at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(shown[Math.min(at, shown.length - 1)])
    }
  }
  return (
    <div className="popup cmdk" role="dialog" aria-modal="true" aria-label="Search commands" id="commands">
      <div className="cmdk-search">
        <Glyph name="search" />
        <input
          className="cmdk-input"
          id="cmd-input"
          autoFocus
          placeholder="Search commands"
          aria-label="Search commands"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setAt(0)
          }}
          onKeyDown={onKey}
        />
        <kbd>Esc</kbd>
      </div>
      <div className="cmdk-list" role="listbox" aria-label="Commands">
        {shown.length === 0 && <p className="small cmdk-none">No command matches.</p>}
        {shown.map((c, i) => (
          <button key={c.id} type="button" role="option" aria-selected={i === at} className={`cmdk-row${i === at ? ' sel' : ''}`} data-cmd={c.id} onMouseMove={() => setAt(i)} onClick={() => run(c)}>
            <span className="grow">{c.label}</span>
            {c.keys && <kbd>{c.keys}</kbd>}
          </button>
        ))}
      </div>
    </div>
  )
}
