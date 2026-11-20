/**
 * The Spine frame around every page: the spine (app name, app switcher, utilities) on the left, then the top bar (page
 * tabs, readouts, Ctrl K), the toolbar (file actions, page tools, panel toggles) and the status bar. App.tsx lays them
 * out; nothing here knows what a page shows.
 */
import { useEffect, useRef, useState } from 'react'
import { timecode } from '@shared/format'
import { SYSTEM_OUTPUT } from '@shared/protocol'
import { PAGES, PANES, type PageId } from '@shared/settings'
import { onColour } from '@shared/theme'
import { SELF_APP_ID, WORKS_APPS, type AppsAvailable } from '@shared/works'
import { go, openCommands, openFolder, openWorksApp, requestStart, setEncrypted, setMode, showTour, showWhatsNew, togglePane } from '../actions'
import { set, useStore } from '../store'
import { AppIcon } from './AppIcon'
import { useElapsed } from './Bars'
import { Glyph } from './Glyph'

const PAGE_LABELS: Record<PageId, string> = { capture: 'Capture', library: 'Library', review: 'Review', share: 'Share', plugins: 'Plugins' }
const NONE: string[] = []

/** The left column: the app's name, the switcher between Works apps, and the utilities (Settings, Help, Open folder). */
export function Spine(): React.JSX.Element {
  const [avail, setAvail] = useState<AppsAvailable>({})
  useEffect(() => {
    void window.scribe.works.apps().then(setAvail)
  }, [])
  return (
    <aside className="spine" aria-label="VoxWorks">
      <div className="brand">
        <AppIcon size={30} />
      </div>
      <div className="brand-name">VoxWorks</div>
      <nav className="switcher" aria-label="Works apps">
        {WORKS_APPS.map((a) => {
          const current = a.id === SELF_APP_ID
          return (
            <button
              key={a.id}
              type="button"
              className={`sw${current ? ' current' : ''}${!current && avail[a.id] === false ? ' dim' : ''}`}
              style={{ background: a.colour, color: onColour(a.colour) }}
              title={a.name}
              aria-label={a.name}
              aria-current={current ? 'true' : undefined}
              data-app={a.id}
              onClick={() => !current && void openWorksApp(a.id)}
            >
              {a.code}
            </button>
          )
        })}
      </nav>
      <div className="utils">
        <button type="button" className="ub" title="Settings" aria-label="Settings" onClick={() => set({ popup: 'settings' })}>
          <Glyph name="gear" />
        </button>
        <HelpMenu />
        <button type="button" className="ub" title="Open folder" aria-label="Open the transcripts folder" id="spine-folder" onClick={() => void openFolder()}>
          <Glyph name="folder" />
        </button>
      </div>
    </aside>
  )
}

/** Help: the Welcome tour and What's new. */
function HelpMenu(): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc)
    }
  }, [open])
  const pick = (fn: () => void) => (): void => {
    setOpen(false)
    fn()
  }
  return (
    <div className="help" ref={box}>
      <button type="button" className="ub" title="Help" aria-label="Help" aria-expanded={open} aria-haspopup="menu" id="help-btn" onClick={() => setOpen(!open)}>
        <Glyph name="help" />
      </button>
      {open && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" id="help-tour" onClick={pick(showTour)}>
            Welcome tour
          </button>
          <button type="button" role="menuitem" id="help-whats-new" onClick={pick(showWhatsNew)}>
            What's new
          </button>
        </div>
      )}
    </div>
  )
}

/** Page tabs, the four readouts and the Ctrl K button. */
export function TopBar(): React.JSX.Element {
  const page = useStore((s) => s.page)
  const { mode, target, model } = useStore((s) => s.settings)
  const hello = useStore((s) => s.engine.hello)
  const device = useStore((s) => s.rec.device)
  const recording = useStore((s) => s.rec.state === 'recording')
  const elapsed = useElapsed()
  const runsOn = hello?.demo ? 'Demo' : device ? device.toUpperCase() : hello?.cuda ? 'CUDA' : 'CPU'
  return (
    <header className="topbar">
      <nav className="pagetabs" aria-label="Pages">
        {PAGES.map((p) => (
          <button key={p} type="button" className={`tab${page === p ? ' lit' : ''}`} aria-current={page === p ? 'page' : undefined} data-page-tab={p} onClick={() => go(p)}>
            {PAGE_LABELS[p]}
          </button>
        ))}
      </nav>
      <div className="spacer" />
      <Readout cap="Source" val={mode === 'device' ? 'Device' : 'Notes'} />
      <Readout cap="Target" val={mode === 'notes' ? 'Microphone' : target === SYSTEM_OUTPUT ? 'Everything' : (target ?? 'None')} />
      <Readout cap="Model" val={`${model[0].toUpperCase()}${model.slice(1)} · ${runsOn}`} />
      <Readout cap="Elapsed" val={timecode(elapsed)} mono live={recording} id="ro-elapsed" />
      <button type="button" className="search-cmd" id="cmd-btn" onClick={openCommands} title="Search commands (Ctrl K)">
        <Glyph name="search" />
        <span className="grow">Search commands</span>
        <kbd>Ctrl K</kbd>
      </button>
    </header>
  )
}

function Readout({ cap, val, mono, live, id }: { cap: string; val: string; mono?: boolean; live?: boolean; id?: string }): React.JSX.Element {
  return (
    <div className="readout">
      <span className="cap">{cap}</span>
      <span className={`val${mono ? ' mono' : ''}${live ? ' live' : ''}`} id={id}>
        {val}
      </span>
    </div>
  )
}

/** File actions on the left, the current page's own tools in the middle (none of the pages has one in the bar), the panel toggles on the right. */
export function Toolbar(): React.JSX.Element {
  const page = useStore((s) => s.page)
  const hidden = useStore((s) => s.settings.hiddenPanes[s.page]) ?? NONE
  const idle = useStore((s) => s.rec.state === 'idle')
  return (
    <div className="toolbar" role="toolbar" aria-label="Actions">
      <div className="tb-group">
        <button type="button" className="tbtn" onClick={requestStart} disabled={!idle}>
          <Glyph name="plus" />
          New recording
        </button>
        <button type="button" className="tbtn" onClick={() => go('share')}>
          <Glyph name="unlock" />
          Unlock
        </button>
        <button type="button" className="tbtn" onClick={() => void openFolder()}>
          <Glyph name="folder" />
          Open folder
        </button>
      </div>
      <div className="tb-group tb-page" />
      <div className="tb-group panels" role="group" aria-label="Panels">
        <span className="tb-label">Panels</span>
        {PANES[page].map((p) => (
          <button key={p.id} type="button" className={`tab${hidden.includes(p.id) ? '' : ' lit'}`} aria-pressed={!hidden.includes(p.id)} onClick={() => togglePane(page, p.id)}>
            {p.title}
          </button>
        ))}
      </div>
    </div>
  )
}

const RECORDING_TEXT = { idle: 'Not recording', starting: 'Starting', recording: 'Recording', stopping: 'Saving' } as const

/** Engine and recording state, the Device/Notes and Encrypted chips, and the version. */
export function StatusBar(): React.JSX.Element {
  const { mode, encrypted } = useStore((s) => s.settings)
  const version = useStore((s) => s.version)
  const engine = useStore((s) => s.engine)
  const demo = useStore((s) => s.engine.hello?.demo === true)
  const rec = useStore((s) => s.rec.state)
  const engineText = engine.state === 'ready' ? (demo ? 'Demo engine ready' : 'Engine ready') : engine.state === 'starting' ? 'Engine starting' : engine.state === 'restarting' ? 'Engine restarting' : 'Engine stopped'
  return (
    <footer className="statusbar">
      <span className={`st-state ${engine.state}`} id="st-engine">
        <i className="st-dot" />
        {engineText}
      </span>
      <span className={`st-state rec-${rec}`} id="st-rec">
        {rec === 'recording' && <span className="dot" />}
        {RECORDING_TEXT[rec]}
      </span>
      <span className="chip-pair" role="group" aria-label="Recording source">
        <button type="button" className={`chip${mode === 'device' ? ' lit' : ''}`} aria-pressed={mode === 'device'} onClick={() => setMode('device')}>
          <Glyph name="monitor" />
          Device
        </button>
        <button type="button" className={`chip${mode === 'notes' ? ' lit' : ''}`} aria-pressed={mode === 'notes'} onClick={() => setMode('notes')}>
          <Glyph name="mic" />
          Notes
        </button>
      </span>
      <button type="button" className={`chip${encrypted ? ' lit' : ''}`} aria-pressed={encrypted} id="enc-chip" onClick={() => setEncrypted(!encrypted)}>
        <Glyph name={encrypted ? 'lock' : 'unlock'} />
        {encrypted ? 'Encrypted' : 'Plain'}
      </button>
      <span className="spacer" />
      <span className="ver mono">{version}</span>
    </footer>
  )
}
