import { useEffect, useMemo, useState } from 'react'
import { consentStamp, count, libraryLength, shortDateTime } from '@shared/format'
import type { TranscriptMeta } from '@shared/protocol'
import { copyToken, fileName, go, openReview, pin, remove, rename, select, setCollection, setUnlockPath } from '../actions'
import { set, useStore, type Collection } from '../store'
import { Empty, Pane, SectionHead, Tag } from '../ui/bits'
import { Glyph, type GlyphName } from '../ui/Glyph'

const COLLECTIONS: { id: Collection; label: string; glyph: GlyphName; test: (m: TranscriptMeta) => boolean }[] = [
  { id: 'all', label: 'All transcripts', glyph: 'list', test: () => true },
  { id: 'pinned', label: 'Pinned', glyph: 'pin', test: (m) => m.pinned },
  { id: 'calls', label: 'Calls', glyph: 'monitor', test: (m) => m.kind === 'call' && !m.shared },
  { id: 'notes', label: 'Voice notes', glyph: 'mic', test: (m) => m.kind === 'note' && !m.shared },
  { id: 'shared', label: 'Shared with me', glyph: 'key', test: (m) => m.shared }
]
const FROM_PLUGINS = { id: 'plugins' as const, label: 'From plugins', glyph: 'plug' as const, test: (m: TranscriptMeta) => !!m.plugin }

function matches(m: TranscriptMeta, collection: Collection, q: string): boolean {
  const c = collection === 'plugins' ? FROM_PLUGINS : COLLECTIONS.find((x) => x.id === collection)!
  if (!c.test(m)) return false
  if (!q) return true
  const s = q.toLowerCase()
  return m.name.toLowerCase().includes(s) || m.source.toLowerCase().includes(s) || fileName(m.path).toLowerCase().includes(s)
}

export function Library(): React.JSX.Element {
  return (
    <div className="page">
      <Pane page="library" id="collections" title="Collections" width={230}>
        <Collections />
      </Pane>
      <Pane page="library" id="transcripts" title="Transcripts" head={<SearchHead />}>
        <Table />
      </Pane>
      <Pane page="library" id="details" title="Details" width={320}>
        <Details />
      </Pane>
    </div>
  )
}

function Collections(): React.JSX.Element {
  const library = useStore((s) => s.library)
  const collection = useStore((s) => s.collection)
  const row = (c: { id: Collection; label: string; glyph: GlyphName; test: (m: TranscriptMeta) => boolean }): React.JSX.Element => (
    <button key={c.id} type="button" className={`rowbtn${collection === c.id ? ' lit' : ''}`} aria-pressed={collection === c.id} onClick={() => setCollection(c.id)}>
      <Glyph name={c.glyph} />
      <span className="grow">{c.label}</span>
      <span className="n mono">{library.filter(c.test).length}</span>
    </button>
  )
  return (
    <div className="pane-body pad">
      <div className="rows">{COLLECTIONS.map(row)}</div>
      <SectionHead>From plugins</SectionHead>
      <div className="rows">{row(FROM_PLUGINS)}</div>
    </div>
  )
}

function SearchHead(): React.JSX.Element {
  const query = useStore((s) => s.query)
  return (
    <>
      <label className="searchbox">
        <Glyph name="search" />
        <input className="field" type="search" placeholder="Search transcripts" aria-label="Search transcripts" value={query} onChange={(e) => set({ query: e.target.value })} />
      </label>
      <span className="grow" />
      <button type="button" className="btn sm outline" onClick={() => go('share')}>
        <Glyph name="unlock" />
        Unlock shared
      </button>
    </>
  )
}

function Table(): React.JSX.Element {
  const library = useStore((s) => s.library)
  const collection = useStore((s) => s.collection)
  const query = useStore((s) => s.query.trim())
  const selected = useStore((s) => s.selected)
  const recPath = useStore((s) => (s.rec.state !== 'idle' ? s.rec.path : null))
  const rows = useMemo(() => library.filter((m) => matches(m, collection, query)), [library, collection, query])
  if (library.length === 0) return <Empty>No transcripts in this folder yet. Recordings appear here when you stop them.</Empty>
  return (
    <div className="pane-body">
      <table className="grid" aria-label="Transcripts">
        <thead>
          <tr>
            <th aria-label="Pinned" />
            <th>Name</th>
            <th>Kind</th>
            <th>Source</th>
            <th>Recorded</th>
            <th>Length</th>
            <th>Format</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.path} className={m.path === selected ? 'sel' : ''} aria-selected={m.path === selected} onClick={() => select(m.path)} onDoubleClick={() => void openReview(m.path)}>
              <td className="pin">{m.pinned && <Glyph name="pin" />}</td>
              <td className="name">{m.name}</td>
              <td>
                <Tag kind={m.kind === 'call' ? 'acc' : undefined}>{m.kind === 'call' ? 'Call' : 'Note'}</Tag>
              </td>
              <td>{m.source}</td>
              <td className="mono">{shortDateTime(m.recorded)}</td>
              <LengthCell meta={m} recording={recPath} />
              <td>{m.locked ? <Tag kind="off">Locked</Tag> : m.format === 'asenc' ? <Tag kind="ok">ASENC</Tag> : <Tag kind="warn">MD</Tag>}</td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={7}>
                <Empty>{query ? `Nothing matches “${query}”.` : 'Nothing in this collection yet.'}</Empty>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

/** LIVE only for the transcript being recorded; a dash when the length isn't known (a locked transcript). */
function LengthCell({ meta, recording }: { meta: TranscriptMeta; recording: string | null }): React.JSX.Element {
  const length = libraryLength(meta, recording)
  return <td className="mono">{length === 'live' ? <Tag kind="rec">Live</Tag> : length}</td>
}

function Details(): React.JSX.Element {
  const meta = useStore((s) => s.library.find((m) => m.path === s.selected) ?? null)
  const recPath = useStore((s) => (s.rec.state !== 'idle' ? s.rec.path : null))
  const [renaming, setRenaming] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  useEffect(() => {
    setRenaming(null)
    setConfirmDelete(false)
  }, [meta?.path])
  useEffect(() => {
    if (!confirmDelete) return
    const t = setTimeout(() => setConfirmDelete(false), 4000)
    return () => clearTimeout(t)
  }, [confirmDelete])
  if (!meta) return <Empty>Select a transcript to see its details.</Empty>
  const length = libraryLength(meta, recPath)
  const rows: [string, React.ReactNode][] = [
    ['File', <span className="mono small-mono clip" title={meta.path}>{fileName(meta.path)}</span>],
    ['Source', meta.source],
    ['Recorded', <span className="mono">{shortDateTime(meta.recorded)}</span>],
    ['Length', <span className="mono">{length === 'live' ? 'Recording' : meta.locked ? 'Unknown until unlocked' : length}</span>],
    ['Words', meta.locked ? 'Unknown until unlocked' : <span className="mono">{count(meta.words)}</span>],
    ...(meta.model ? ([['Model', `faster-whisper ${meta.model}`]] as [string, React.ReactNode][]) : []),
    ['Format', meta.format === 'asenc' ? 'Encrypted (AES-256-GCM)' : 'Plain Markdown'],
    ['Token', meta.format !== 'asenc' ? 'None' : meta.locked ? 'Not on this PC' : meta.shared ? 'Unlocked with a token from someone else' : "In this PC's vault"],
    ['Everyone told', meta.consent_at ? <span className="mono">{consentStamp(meta.consent_at)}</span> : meta.kind === 'note' ? 'Not needed (voice note)' : meta.locked ? 'Unknown until unlocked' : 'Not recorded']
  ]
  return (
    <div className="pane-body pad stack">
      <div className="details-name">
        {renaming !== null ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void rename(meta.path, renaming).then((ok) => ok && setRenaming(null))
            }}
          >
            <input className="field" id="rename-input" autoFocus value={renaming} aria-label="New name" onChange={(e) => setRenaming(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)} />
          </form>
        ) : (
          <b>{meta.name}</b>
        )}
        <Tag kind={meta.kind === 'call' ? 'acc' : undefined}>{meta.kind === 'call' ? 'Call' : 'Note'}</Tag>
      </div>
      <dl className="meta">
        {rows.map(([k, v]) => (
          <div className="meta-row" key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <SectionHead>Actions</SectionHead>
      {meta.locked && <p className="small">This transcript was recorded on another PC, or AutoScript has its token. Unlock it with the token you were sent, or copy AutoScript's tokens in Settings.</p>}
      <div className="btnrow">
        {meta.locked ? (
          <button
            type="button"
            className="btn sm primary"
            onClick={() => {
              setUnlockPath(meta.path)
              go('share')
            }}
          >
            <Glyph name="unlock" />
            Unlock
          </button>
        ) : (
          <button type="button" className="btn sm primary" onClick={() => void openReview(meta.path)}>
            <Glyph name="doc" />
            Open in review
          </button>
        )}
        {meta.format === 'asenc' && !meta.shared && !meta.locked && (
          <button type="button" className="btn sm outline" onClick={() => void copyToken(meta.record_id)}>
            <Glyph name="copy" />
            Copy token
          </button>
        )}
        <button type="button" className="btn sm outline" onClick={() => setRenaming(meta.name)}>
          <Glyph name="edit" />
          Rename
        </button>
        <button type="button" className="btn sm outline" onClick={() => void pin(meta)}>
          <Glyph name="pin" />
          {meta.pinned ? 'Unpin' : 'Pin'}
        </button>
        <button type="button" className="btn sm danger" onClick={() => (confirmDelete ? void remove(meta) : setConfirmDelete(true))}>
          <Glyph name="trash" />
          {confirmDelete ? 'Click again to delete' : 'Delete'}
        </button>
      </div>
      {confirmDelete && <p className="small">Deleting removes the file and its token. It can't be undone.</p>}
    </div>
  )
}
