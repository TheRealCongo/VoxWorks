import { useEffect, useState } from 'react'
import { noteBlocks, notesSince, parseChangelog, parseWelcome, type NoteBlock } from '@shared/changelog'
import { MODEL_SIZES, SYSTEM_OUTPUT, type ModelSize } from '@shared/protocol'
import { CHUNK_MAX, CHUNK_MIN, clampChunk } from '@shared/settings'
import { captionsOf } from '@shared/suite'
import { andList } from '@shared/format'
import type { SuiteAiApps } from '@shared/api'
import {
  ACCENT_SWATCHES, BUILTIN_THEMES, THEME_TOKENS, TOKEN_LABELS, accentRgb, findTheme, isBuiltin, type Accent, type ThemeDef
} from '@shared/theme'
import {
  begin, chooseFolder, closePopup, copyAgentSetup, deleteCustomTheme, duplicateCurrentTheme, endTour, exportTheme, finishSetup,
  importAutoScriptTokens, importTheme, openFolder, openSuiteAiApps, patchSettings, sendReview, setAgents, setTheme, showWhatsNew, updateCustomTheme
} from '../actions'
import { set, useStore } from '../store'
import { AppIcon } from '../ui/AppIcon'
import { Toggle } from '../ui/bits'
import { Commands } from '../ui/Commands'
import { Glyph } from '../ui/Glyph'
import changelogText from '../../../CHANGELOG.md?raw'
import welcomeText from '../../../WELCOME.md?raw'

const CHANGELOG = parseChangelog(changelogText)
const TOUR = parseWelcome(welcomeText)

export function Popups(): React.JSX.Element | null {
  const popup = useStore((s) => s.popup)
  useEffect(() => {
    if (!popup) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closePopup()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [popup])
  if (!popup) return null
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && closePopup()}>
      {popup === 'consent' ? (
        <Consent />
      ) : popup === 'isolation' ? (
        <Isolation />
      ) : popup === 'setup' ? (
        <Setup />
      ) : popup === 'tour' ? (
        <Tour />
      ) : popup === 'welcome' ? (
        <Welcome />
      ) : popup === 'send' ? (
        <Send />
      ) : popup === 'commands' ? (
        <Commands />
      ) : (
        <Settings />
      )}
    </div>
  )
}

/** AutoScript's "Before you record", word for word, plus a line when recording everything you hear. */
function Consent(): React.JSX.Element {
  const target = useStore((s) => s.settings.target)
  return (
    <div className="popup" role="dialog" aria-modal="true" aria-labelledby="consent-title">
      <header className="pane-head">
        <span className="title" id="consent-title">
          Before you record
        </span>
      </header>
      <div className="body">
        <p>Device capture may transcribe people other than you. Tell every participant that transcription is about to begin before continuing.</p>
        {target === SYSTEM_OUTPUT && <p className="warn-text">This records everything you hear on this PC, not just one program. Anything else playing sound will be in the transcript.</p>}
        <p className="fine">Starting records your confirmation in this transcript. It does not replace consent requirements or platform rules.</p>
      </div>
      <footer className="acts">
        <button type="button" className="btn outline" onClick={closePopup}>
          Cancel
        </button>
        <button type="button" className="btn primary" id="consent-go" autoFocus onClick={() => void begin(new Date().toISOString())}>
          I've told everyone · start
        </button>
      </footer>
    </div>
  )
}

/** The program couldn't be recorded on its own: AutoScript's "Capture Everything Instead" question. */
function Isolation(): React.JSX.Element {
  const reason = useStore((s) => s.isolation)
  const consentAt = useStore((s) => s.rec.consentAt)
  return (
    <div className="popup" role="dialog" aria-modal="true" aria-labelledby="isolation-title">
      <header className="pane-head">
        <span className="title" id="isolation-title">
          Record everything you hear?
        </span>
      </header>
      <div className="body">
        <p>{reason}</p>
        <p className="warn-text">Recording everything you hear also picks up any other program playing sound, such as music or videos.</p>
      </div>
      <footer className="acts">
        <button type="button" className="btn outline" onClick={closePopup}>
          Cancel
        </button>
        <button type="button" className="btn primary" id="isolation-go" autoFocus onClick={() => void begin(consentAt, true)}>
          Record everything
        </button>
      </footer>
    </div>
  )
}

/**
 * First start: where transcripts are saved (AutoScript asks the same once), and AutoScript's tokens. When BaseWorks
 * installed VoxWorks, the launcher has chosen the folder, and only the tokens are left.
 */
function Setup(): React.JSX.Element {
  const documents = useStore((s) => s.settings.folder) ?? ''
  const suite = useStore((s) => s.launcherSetup)
  const [as, setAs] = useState<{ folder: string | null; tokens: number }>({ folder: null, tokens: 0 })
  const [choice, setChoice] = useState<'documents' | 'autoscript' | 'other'>('documents')
  const [other, setOther] = useState<string | null>(null)
  const [copy, setCopy] = useState(true)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!suite) void window.scribe.app.autoscriptInfo().then(setAs)
  }, [suite])
  const tokens = suite ? suite.tokens : as.tokens
  const folder = suite ? suite.folder : choice === 'autoscript' ? as.folder : choice === 'other' ? other : documents
  const browse = async (): Promise<void> => {
    const f = await window.scribe.app.pickFolder(other ?? documents)
    if (f) {
      setOther(f)
      setChoice('other')
    }
  }
  const option = (id: typeof choice, label: string, path: string | null, note?: string): React.JSX.Element => (
    <button
      type="button"
      role="radio"
      aria-checked={choice === id}
      className={`choice${choice === id ? ' sel' : ''}`}
      data-choice={id}
      onClick={() => (id === 'other' && !other ? void browse() : setChoice(id))}
    >
      <span className="lbl">{label}</span>
      {path && <span className="mono path">{path}</span>}
      {note && <span className="note">{note}</span>}
    </button>
  )
  return (
    <div className="popup" role="dialog" aria-modal="true" aria-labelledby="setup-title" id="setup">
      <header className="pane-head">
        <AppIcon size={20} />
        <span className="title" id="setup-title">
          {suite ? "Copy AutoScript's tokens?" : 'Where should transcripts be saved?'}
        </span>
      </header>
      <div className="body">
        {suite ? (
          <>
            <p>BaseWorks installed VoxWorks, so transcripts are saved in your Works folder. Settings can change it later.</p>
            <div className="folder-row">
              <span className="field mono path" id="setup-suite-folder" title={suite.folder}>
                {suite.folder}
              </span>
            </div>
          </>
        ) : (
          <>
            <p>Transcripts are saved in a folder on this PC. This is asked once; Settings can change it later.</p>
            <div className="choices" role="radiogroup" aria-label="Transcripts folder">
              {option('documents', 'Documents', documents)}
              {as.folder && option('autoscript', "AutoScript's folder", as.folder, 'Both apps list the same transcripts, and each opens the other\'s.')}
              {option('other', 'Another folder…', other)}
            </div>
          </>
        )}
        {tokens > 0 && (
          <>
            <Toggle label={`Copy AutoScript's ${tokens} saved token${tokens === 1 ? '' : 's'}`} on={copy} onChange={setCopy} id="setup-tokens" />
            <p className="fine">So transcripts AutoScript recorded on this PC open here too. AutoScript keeps its own.</p>
          </>
        )}
      </div>
      <footer className="acts">
        <button
          type="button"
          className="btn primary"
          id="setup-go"
          disabled={!folder || busy}
          onClick={() => {
            if (!folder) return
            setBusy(true)
            void finishSetup(folder, copy && tokens > 0).finally(() => setBusy(false))
          }}
        >
          Continue
        </button>
      </footer>
    </div>
  )
}

/** "Send to RoadWorks" or "Send to ClipWorks": what goes where, asked before anything leaves VoxWorks. */
function Send(): React.JSX.Element {
  const to = useStore((s) => s.sendTo) ?? 'planner'
  const review = useStore((s) => s.review)
  const [marks, setMarks] = useState(true)
  const [at, setAt] = useState<'start' | 'playhead'>('start')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const planner = to === 'planner'
  const lines = review?.lines.filter((l) => l.speaker !== 'system').length ?? 0
  const captions = review ? captionsOf(review.lines).length : 0
  const app = planner ? 'RoadWorks' : 'ClipWorks'
  return (
    <div className="popup" role="dialog" aria-modal="true" aria-labelledby="send-title" id="send">
      <header className="pane-head">
        <span className="title" id="send-title">
          Send to {app}
        </span>
        <span className="grow" />
        <button type="button" className="iconbtn" aria-label="Close" onClick={closePopup}>
          <Glyph name="close" />
        </button>
      </header>
      <div className="body">
        {planner ? (
          <p>
            Adds “{review?.meta.name}” to the board open in RoadWorks: a note card with its {lines} line{lines === 1 ? '' : 's'}
            {review?.marks.length ? `, and its ${review.marks.length} mark${review.marks.length === 1 ? '' : 's'} as a checklist` : ''}.
          </p>
        ) : (
          <p>
            Adds “{review?.meta.name}” to the timeline open in ClipWorks as {captions} subtitle{captions === 1 ? '' : 's'}, each at its time in the recording.
          </p>
        )}
        {planner && !!review?.marks.length && <Toggle label="Marks as a checklist" on={marks} onChange={setMarks} id="send-marks" />}
        {!planner && (
          <div className="choices" role="radiogroup" aria-label="Where the subtitles start">
            {(
              [
                ['start', 'From the start of the timeline', 'The recording begins at frame 0.'],
                ['playhead', 'From the playhead', "The recording begins where ClipWorks' playhead is."]
              ] as const
            ).map(([id, label, note]) => (
              <button key={id} type="button" role="radio" aria-checked={at === id} className={`choice${at === id ? ' sel' : ''}`} data-at={id} onClick={() => setAt(id)}>
                <span className="lbl">{label}</span>
                <span className="note">{note}</span>
              </button>
            ))}
          </div>
        )}
        <p className="fine">
          {planner ? 'RoadWorks has to be open, with agent editing on (Settings › Agents). ' : 'ClipWorks has to be open with a project. '}
          {review?.meta.format === 'asenc' ? 'The text leaves this encrypted transcript: the other app saves it as plain text.' : ''}
        </p>
        {error && (
          <p className="warn-text" id="send-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="acts">
        <button type="button" className="btn outline" onClick={closePopup}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          id="send-go"
          autoFocus
          disabled={busy || (!planner && captions === 0)}
          onClick={() => {
            setBusy(true)
            setError(null)
            void sendReview({ marks, at }).then((err) => {
              setBusy(false)
              setError(err)
            })
          }}
        >
          {busy ? 'Sending…' : 'Send'}
        </button>
      </footer>
    </div>
  )
}

function inline(text: string): React.ReactNode[] {
  return text.split(/(`[^`]+`)/).map((part, i) => (part.startsWith('`') && part.endsWith('`') && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code> : part))
}

function Notes({ blocks }: { blocks: NoteBlock[] }): React.JSX.Element {
  return (
    <>
      {blocks.map((b, i) =>
        b.kind === 'ul' ? (
          <ul key={i}>
            {b.items.map((it, j) => (
              <li key={j}>{inline(it)}</li>
            ))}
          </ul>
        ) : b.kind === 'h' ? (
          <span key={i} className="lbl">
            {b.text}
          </span>
        ) : (
          <p key={i}>{inline(b.text)}</p>
        )
      )}
    </>
  )
}

/** The welcome tour, the first time VoxWorks opens: WELCOME.md, a page per feature. Esc skips it, as SKIP TOUR does. */
function Tour(): React.JSX.Element {
  const [step, setStep] = useState(0)
  const page = TOUR[step]
  const last = step === TOUR.length - 1
  return (
    <div className="popup wide" role="dialog" aria-modal="true" aria-labelledby="tour-title" id="tour">
      <header className="pane-head">
        <AppIcon size={20} />
        <span className="title" id="tour-title">
          Welcome to VoxWorks
        </span>
        <span className="grow" />
        <span className="badge" id="tour-step">
          {step + 1} of {TOUR.length}
        </span>
      </header>
      <div className="body notes tour-page" data-step={step + 1}>
        <div className="section-head flush">
          <span id="tour-heading">{page.heading}</span>
        </div>
        <Notes blocks={noteBlocks(page.body)} />
      </div>
      <footer className="acts">
        <button type="button" className="btn" id="tour-skip" onClick={endTour}>
          Skip tour
        </button>
        <span className="grow" />
        {step > 0 && (
          <button type="button" className="btn outline" id="tour-back" onClick={() => setStep(step - 1)}>
            Back
          </button>
        )}
        <button type="button" className="btn primary" id="tour-next" autoFocus onClick={() => (last ? endTour() : setStep(step + 1))}>
          {last ? 'Get started' : 'Next'}
        </button>
      </footer>
    </div>
  )
}

/** What's new: after an update (only the versions since the last one seen, usually one, with a single button), or from Settings. */
function Welcome(): React.JSX.Element {
  const welcome = useStore((s) => s.welcome) ?? { kind: 'notes' as const, since: null }
  const version = useStore((s) => s.version)
  const entries = notesSince(CHANGELOG, welcome.since, version)
  const update = welcome.kind === 'update'
  const title = update ? `What's new in VoxWorks ${version}` : "What's new"
  return (
    <div className="popup wide" role="dialog" aria-modal="true" aria-labelledby="welcome-title" id="welcome">
      <header className="pane-head">
        <AppIcon size={20} />
        <span className="title" id="welcome-title">
          {title}
        </span>
        <span className="grow" />
        {!update && (
          <button type="button" className="iconbtn" aria-label="Close" onClick={closePopup}>
            <Glyph name="close" />
          </button>
        )}
      </header>
      <div className="body scroll notes">
        {entries.map((e) => (
          <div key={e.version} className="stack" data-version={e.version}>
            {/* After an update to the next version, the title already names it. */}
            {!(update && entries.length === 1) && (
              <div className="section-head flush">
                <span>{e.version}</span>
              </div>
            )}
            <Notes blocks={noteBlocks(e.body)} />
          </div>
        ))}
      </div>
      <footer className="acts">
        <button type="button" className="btn primary" id="welcome-go" autoFocus onClick={closePopup}>
          Continue
        </button>
      </footer>
    </div>
  )
}

function Settings(): React.JSX.Element {
  const tab = useStore((s) => s.settingsTab)
  return (
    <div className="popup wide" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <header className="pane-head">
        <span className="title" id="settings-title">
          Settings
        </span>
        <nav className="ptabs" aria-label="Settings sections">
          {(['general', 'appearance'] as const).map((t) => (
            <button key={t} type="button" className={`tab${tab === t ? ' lit' : ''}`} aria-pressed={tab === t} onClick={() => set({ settingsTab: t })}>
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </nav>
        <span className="grow" />
        <button type="button" className="iconbtn" aria-label="Close" onClick={closePopup}>
          <Glyph name="close" />
        </button>
      </header>
      <div className="body scroll">{tab === 'general' ? <General /> : <Appearance />}</div>
    </div>
  )
}

function General(): React.JSX.Element {
  const s = useStore((st) => st.settings)
  const busy = useStore((st) => st.rec.state !== 'idle')
  const version = useStore((st) => st.version)
  const agentUrl = useStore((st) => st.agentUrl)
  const [chunk, setChunk] = useState(String(s.chunkSeconds))
  useEffect(() => setChunk(String(s.chunkSeconds)), [s.chunkSeconds])
  return (
    <>
      <label className="setrow">
        <span>Model</span>
        <select className="field" id="set-model" value={s.model} disabled={busy} onChange={(e) => void patchSettings({ model: e.target.value as ModelSize })}>
          {MODEL_SIZES.map((m) => (
            <option key={m} value={m}>
              {m[0].toUpperCase() + m.slice(1)}
            </option>
          ))}
        </select>
      </label>
      <label className="setrow">
        <span>Segment length (s)</span>
        <input
          className="field mono"
          id="set-chunk"
          type="number"
          min={CHUNK_MIN}
          max={CHUNK_MAX}
          value={chunk}
          disabled={busy}
          onChange={(e) => setChunk(e.target.value)}
          onBlur={() => {
            const v = clampChunk(chunk)
            setChunk(String(v))
            void patchSettings({ chunkSeconds: v })
          }}
        />
      </label>
      <p className="fine">How often new text appears. Shorter shows text sooner but splits sentences more often.</p>
      <div className="setrow">
        <span>Transcripts folder</span>
        <div className="folder-row">
          <span className="field mono path" id="set-folder" title={s.folder ?? ''}>
            {s.folder}
          </span>
          <button type="button" className="btn sm outline" onClick={() => void chooseFolder()} disabled={busy}>
            Change
          </button>
          <button type="button" className="iconbtn" aria-label="Open folder" title="Open folder" onClick={() => void openFolder()}>
            <Glyph name="folder" />
          </button>
        </div>
      </div>
      <Toggle label="Include microphone (as You)" on={s.mic} disabled={busy} onChange={(v) => void patchSettings({ mic: v })} />
      <Toggle label="Keep audio chunks" on={s.keepAudio} disabled={busy} onChange={(v) => void patchSettings({ keepAudio: v })} />
      <p className="fine">Models download once, then everything runs on this PC. CUDA is used when its libraries are found, otherwise the CPU.</p>
      <div className="section-head flush">
        <span>AutoScript</span>
      </div>
      <div className="setrow">
        <span>Saved tokens</span>
        <div>
          <button type="button" className="btn sm outline" id="import-tokens" onClick={() => void importAutoScriptTokens()}>
            <Glyph name="key" />
            Copy from AutoScript
          </button>
        </div>
      </div>
      <p className="fine">Opens transcripts AutoScript recorded on this PC. Its tokens are copied; AutoScript keeps its own.</p>
      <div className="section-head flush">
        <span>AI agents</span>
      </div>
      <Toggle label="Let AI agents use VoxWorks" id="set-agents" on={s.agents} onChange={(v) => void setAgents({ agents: v })} />
      <Toggle label="Agents can edit" id="set-agents-edit" on={s.agentsEdit} disabled={!s.agents} onChange={(v) => void setAgents({ agentsEdit: v })} />
      {s.agents && (
        <div className="setrow">
          <span>Address</span>
          <div className="folder-row">
            <span className="field mono path" id="agents-url">
              {agentUrl ?? "Couldn't start. The log on the Plugins page says why."}
            </span>
          </div>
        </div>
      )}
      <AgentApps on={s.agents} />
      <p className="fine">
        Agents such as Claude, on this PC only, can find, read and search your transcripts and follow a recording; encrypted ones only while VoxWorks can open
        them. With editing on they can also rename, pin, mark, export, and send to RoadWorks or ClipWorks. They can't start or stop recordings. A connected AI app
        starts VoxWorks when it isn't open. Turning this off and on again makes a new key.
      </p>
      <div className="section-head flush">
        <span>About</span>
      </div>
      <div className="setrow">
        <span>Version</span>
        <div className="folder-row">
          <span className="mono">{version}</span>
          <button type="button" className="btn sm outline" id="whats-new" onClick={showWhatsNew}>
            What's new
          </button>
        </div>
      </div>
    </>
  )
}

/**
 * Settings › AI agents: the AI apps BaseWorks connected to VoxWorks, and the setup for any other (greyed out while
 * agents are off). BaseWorks rewrites its file while VoxWorks runs, so it is read each time Settings opens.
 */
function AgentApps({ on }: { on: boolean }): React.JSX.Element {
  const [suite, setSuite] = useState<SuiteAiApps | null>(null)
  const [setup, setSetup] = useState<{ json: string; toml: string } | null>(null)
  const [kind, setKind] = useState<'json' | 'toml'>('json')
  useEffect(() => {
    void window.scribe.agents.suite().then(setSuite)
    void window.scribe.agents.snippets().then(setSetup)
  }, [])
  return (
    <>
      {suite && (
        <p className="fine" id="agents-suite-hint">
          {suite.suitePath
            ? 'AI apps reach VoxWorks through BaseWorks, which connects them to all your Works apps at once.'
            : suite.managed
              ? 'Update BaseWorks to connect AI apps from its AI apps page.'
              : 'Install VoxWorks through BaseWorks to connect AI apps in one click, or copy the setup below into your AI app.'}
        </p>
      )}
      {suite?.suitePath && (
        <div className="setrow">
          <span>AI apps</span>
          <div className="folder-row">
            <div className="grow">
              <div id="agents-suite-status">{suite.connected.length ? `Connected to ${andList(suite.connected)}.` : 'Not connected to an AI app yet.'}</div>
              <div className="fine">As BaseWorks last saw it.</div>
            </div>
            <button type="button" className="btn sm outline" id="agents-suite-open" onClick={() => void openSuiteAiApps()}>
              Connect in BaseWorks
            </button>
          </div>
        </div>
      )}
      <div className={`stack agent-apps${on ? '' : ' off'}`} id="agent-apps">
        <div className="setrow">
          <span>Other AI apps</span>
          <div className="folder-row">
            <span className="chip-pair">
              {(['json', 'toml'] as const).map((k) => (
                <button key={k} type="button" className={`chip${kind === k ? ' lit' : ''}`} aria-pressed={kind === k} disabled={!on} onClick={() => setKind(k)}>
                  {k === 'json' ? 'JSON' : 'TOML (Codex)'}
                </button>
              ))}
            </span>
            <span className="grow" />
            <button type="button" className="btn sm outline" id="agents-copy" disabled={!on || !setup} onClick={() => void copyAgentSetup(kind)}>
              <Glyph name="copy" />
              Copy
            </button>
          </div>
        </div>
        {setup && (
          <pre className="manifest" id="agents-setup">
            {setup[kind]}
          </pre>
        )}
      </div>
    </>
  )
}

function swatchColor(theme: ThemeDef, a: Accent): string {
  return `rgb(${accentRgb(theme, a).join(', ')})`
}

function Appearance(): React.JSX.Element {
  const { themeId, accent, customThemes } = useStore((s) => s.settings)
  const theme = findTheme(themeId, customThemes)
  const editable = !isBuiltin(theme.id) && customThemes.some((t) => t.id === theme.id)
  const hue = typeof accent === 'number' ? accent : theme.hue
  return (
    <>
      <div className="section-head flush">
        <span>Theme</span>
      </div>
      <div className="themes" role="radiogroup" aria-label="Theme">
        {[...BUILTIN_THEMES, ...customThemes].map((t) => (
          <button key={t.id} type="button" role="radio" aria-checked={t.id === theme.id} className={`theme-btn${t.id === theme.id ? ' sel' : ''}`} data-theme-id={t.id} onClick={() => setTheme(t.id)}>
            <span className="prev">
              <i style={{ background: t.tokens.bg }} />
              <i style={{ background: t.tokens.surface }} />
              <i style={{ background: swatchColor(t, 'theme') }} />
            </span>
            <span>{t.name}</span>
          </button>
        ))}
      </div>
      <div className="btnrow">
        <button type="button" className="btn sm outline" id="theme-duplicate" onClick={duplicateCurrentTheme}>
          <Glyph name="copy" />
          Duplicate
        </button>
        <button type="button" className="btn sm outline" onClick={() => void importTheme()}>
          <Glyph name="down" />
          Import
        </button>
        <button type="button" className="btn sm outline" onClick={() => void exportTheme(theme)}>
          <Glyph name="up" />
          Export
        </button>
      </div>
      {editable ? <ThemeEditor theme={theme} /> : <p className="fine">Built-in themes can't be changed. Duplicate one to make your own.</p>}
      <div className="section-head flush">
        <span>App colour</span>
      </div>
      <div className="swatches" role="radiogroup" aria-label="App colour">
        <button type="button" role="radio" aria-checked={accent === 'theme'} className={`auto${accent === 'theme' ? ' sel' : ''}`} onClick={() => void patchSettings({ accent: 'theme' })}>
          VoxWorks colour
        </button>
        {ACCENT_SWATCHES.map((a) => (
          <button
            key={String(a)}
            type="button"
            role="radio"
            aria-checked={accent === a}
            aria-label={typeof a === 'number' ? `Hue ${a}` : a === 'white' ? 'White' : 'Grey'}
            data-accent={String(a)}
            className={accent === a ? 'sel' : ''}
            style={{ background: swatchColor(theme, a) }}
            onClick={() => void patchSettings({ accent: a })}
          />
        ))}
      </div>
      <label className="hue">
        <span>Hue</span>
        <input type="range" id="hue" min={0} max={359} value={hue} onChange={(e) => void patchSettings({ accent: Number(e.target.value) })} />
        <span className="mono">{hue}</span>
      </label>
      <p className="fine">The app colour paints the spine, primary buttons and the current tab. The app icon always keeps its own colors.</p>
    </>
  )
}

function ThemeEditor({ theme }: { theme: ThemeDef }): React.JSX.Element {
  const [name, setName] = useState(theme.name)
  useEffect(() => setName(theme.name), [theme.id, theme.name])
  return (
    <div className="stack theme-edit">
      <label className="setrow">
        <span>Name</span>
        <input
          className="field"
          id="theme-name"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name.trim() !== theme.name && updateCustomTheme({ ...theme, name: name.trim() })}
        />
      </label>
      <div className="tok-grid">
        {THEME_TOKENS.map((k) => (
          <label className="tok" key={k}>
            <span>{TOKEN_LABELS[k]}</span>
            <input type="color" data-token={k} value={theme.tokens[k]} onChange={(e) => updateCustomTheme({ ...theme, tokens: { ...theme.tokens, [k]: e.target.value } })} />
          </label>
        ))}
      </div>
      <div className="tok">
        <span>Light theme</span>
        <input type="checkbox" checked={!theme.dark} onChange={(e) => updateCustomTheme({ ...theme, dark: !e.target.checked })} aria-label="Light theme" />
      </div>
      <div>
        <button type="button" className="btn sm danger" onClick={() => deleteCustomTheme(theme.id)}>
          <Glyph name="trash" />
          Delete theme
        </button>
      </div>
    </div>
  )
}
