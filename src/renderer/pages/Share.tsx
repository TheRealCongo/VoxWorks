import { useState } from 'react'
import { copyToken, fileName, setEncrypted, setUnlockPath, unlock } from '../actions'
import { useStore } from '../store'
import { Empty, Pane, SectionHead, Tag, Toggle } from '../ui/bits'
import { Glyph } from '../ui/Glyph'

export function Share(): React.JSX.Element {
  return (
    <div className="page">
      <Pane page="share" id="how" title="How sharing works" width={290}>
        <How />
      </Pane>
      <Pane page="share" id="vault" title="Token vault" head={<VaultHead />}>
        <Vault />
      </Pane>
      <Pane page="share" id="unlock" title="Unlock a shared file" width={320}>
        <Unlock />
      </Pane>
    </div>
  )
}

function How(): React.JSX.Element {
  const encrypted = useStore((s) => s.settings.encrypted)
  return (
    <div className="pane-body pad">
      <ol className="steps">
        <li>
          <b>Send the .asenc file</b>
          <span>Any route: Discord, email, a shared drive. It's encrypted with AES-256-GCM.</span>
        </li>
        <li>
          <b>Send its token another way</b>
          <span>Each transcript has its own token. It goes on your clipboard when recording starts, and Copy Token gets it again.</span>
        </li>
        <li>
          <b>They unlock it once</b>
          <span>Their vault remembers it. The text is decrypted in memory and never saved as plain text.</span>
        </li>
      </ol>
      <SectionHead>New recordings</SectionHead>
      <Toggle label="Encrypt (.asenc)" on={encrypted} onChange={setEncrypted} id="enc-toggle" />
      <p className="small">Off saves plain Markdown (.md) instead.</p>
    </div>
  )
}

function VaultHead(): React.JSX.Element {
  return (
    <>
      <span className="badge">Windows DPAPI</span>
      <span className="grow" />
      <span className="small">Tokens stay on this PC unless you copy one.</span>
    </>
  )
}

function Vault(): React.JSX.Element {
  const vault = useStore((s) => s.vault)
  if (vault.length === 0) return <Empty>No tokens yet. Each encrypted recording adds one.</Empty>
  return (
    <div className="pane-body">
      <table className="grid static" aria-label="Token vault">
        <thead>
          <tr>
            <th>Transcript</th>
            <th>Record ID</th>
            <th>Origin</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {vault.map((v) => (
            <tr key={v.record_id}>
              <td className="name">{v.name}</td>
              <td className="mono">{v.record_id}</td>
              <td>{v.origin === 'shared' ? <Tag>From someone else</Tag> : <Tag kind="acc">Mine</Tag>}</td>
              <td className="right">
                {v.origin === 'mine' && (
                  <button type="button" className="btn sm outline" onClick={() => void copyToken(v.record_id)}>
                    <Glyph name="copy" />
                    Copy
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Unlock(): React.JSX.Element {
  const { path, error, busy } = useStore((s) => s.unlock)
  const [token, setToken] = useState('')
  const [over, setOver] = useState(false)
  return (
    <div className="pane-body pad stack">
      <div
        className={`drop${over ? ' over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          const f = e.dataTransfer.files[0]
          if (f) setUnlockPath(window.scribe.app.pathForFile(f) || null)
        }}
      >
        <Glyph name="lock" size={22} />
        {path ? <b className="mono">{fileName(path)}</b> : <b>Drop an .asenc file here</b>}
        <span className="small">or</span>
        <button type="button" className="btn sm outline" onClick={() => void window.scribe.app.pickTranscript().then((p) => p && setUnlockPath(p))}>
          Choose file
        </button>
      </div>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void unlock(token).then((ok) => ok && setToken(''))
        }}
      >
        <label className="lbl" htmlFor="token-input">
          Token
        </label>
        <input id="token-input" className="field mono" type="password" autoComplete="off" spellCheck={false} placeholder="Paste the token you were sent" value={token} onChange={(e) => setToken(e.target.value)} />
        <button type="submit" className="btn primary center" disabled={busy}>
          <Glyph name="unlock" />
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="small">A wrong token changes nothing. The Discord bot's token is never used for transcripts.</p>
    </div>
  )
}
