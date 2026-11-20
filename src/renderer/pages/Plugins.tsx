import { useEffect, useRef, useState } from 'react'
import type { PluginInfo } from '@shared/protocol'
import { configurePlugin, openPluginsFolder, refreshPlugins, setPluginEnabled } from '../actions'
import { set, useStore } from '../store'
import { Empty, Pane, Tag, Toggle } from '../ui/bits'
import { Glyph } from '../ui/Glyph'

export function Plugins(): React.JSX.Element {
  const sel = useStore((s) => s.plugins.find((p) => p.id === s.pluginSel) ?? null)
  return (
    <div className="page">
      <Pane
        page="plugins"
        id="installed"
        title="Installed"
        width={290}
        head={
          <>
            <span className="grow" />
            <button type="button" className="iconbtn" id="plugins-refresh" aria-label="Look for plugins again" title="Look for plugins again" onClick={() => void refreshPlugins()}>
              <Glyph name="restart" />
            </button>
            <button type="button" className="iconbtn" id="plugins-folder" aria-label="Open the plugins folder" title="Open the plugins folder" onClick={() => void openPluginsFolder()}>
              <Glyph name="folder" />
            </button>
          </>
        }
      >
        <Installed />
      </Pane>
      <Pane
        page="plugins"
        id="plugin"
        title={sel ? sel.name : 'Plugin'}
        head={
          sel && (
            <>
              <span className="badge">
                {sel.id} · {sel.version}
              </span>
              <span className="grow" />
              <button
                type="button"
                className="btn sm outline"
                id="plugin-configure"
                onClick={() => void configurePlugin(sel.id)}
                disabled={!sel.enabled || sel.configurable === false}
                title={!sel.enabled ? 'Turn the plugin on to configure it.' : sel.configurable === false ? 'This plugin has no settings window.' : 'Open the plugin\'s settings window'}
              >
                <Glyph name="gear" />
                Configure
              </button>
            </>
          )
        }
      >
        <Detail />
      </Pane>
      <Pane page="plugins" id="log" title="Log" width={360}>
        <Log />
      </Pane>
    </div>
  )
}

function Installed(): React.JSX.Element {
  const plugins = useStore((s) => s.plugins)
  const sel = useStore((s) => s.pluginSel)
  const [dir, setDir] = useState('')
  useEffect(() => {
    void window.scribe.app.pluginsDir().then(setDir)
  }, [])
  return (
    <div className="pane-body pad stack">
      {plugins.length === 0 && <p className="small">No plugins yet. Put a plugin's folder in the plugins folder, then look again.</p>}
      <div className="rows">
        {plugins.map((p) => (
          <button key={p.id} type="button" className={`rowbtn${p.id === sel ? ' lit' : ''}${p.compatible ? '' : ' dimmed'}`} onClick={() => set({ pluginSel: p.id })}>
            <Glyph name="plug" />
            <span className="grow">{p.name}</span>
            {!p.compatible ? <Tag kind="warn">{blockedTag(p)}</Tag> : p.status === 'Error' ? <Tag kind="warn">Error</Tag> : p.enabled ? <Tag kind="ok">On</Tag> : <Tag kind="off">Off</Tag>}
          </button>
        ))}
      </div>
      <div className="plug-dir">
        <span className="mono path" id="plugins-dir" title={dir}>
          {dir}
        </span>
      </div>
      <p className="small">
        Plugins are folders in <span className="mono">plugins\</span> beside the app. AutoScript's plugins work here too. Each runs with VoxWorks' permissions, so
        install only ones you trust.
      </p>
    </div>
  )
}

function Detail(): React.JSX.Element {
  const p = useStore((s) => s.plugins.find((x) => x.id === s.pluginSel) ?? null)
  if (!p) return <Empty>No plugins installed.</Empty>
  return (
    <div className="pane-body pad stack">
      <p className="lede">{p.description}</p>
      <Status p={p} />
      <div className="narrow-col">
        <Toggle label="Enabled" on={p.enabled} disabled={!p.compatible} onChange={(v) => void setPluginEnabled(p.id, v)} id="plugin-enabled" />
      </div>
      {!p.compatible && blockedTag(p).startsWith('API') && <p className="small">It stays listed, but can't be turned on until VoxWorks has plugin API {p.api_version}.</p>}
      <span className="lbl">Manifest</span>
      <pre className="manifest">{JSON.stringify(p.manifest, null, 2)}</pre>
    </div>
  )
}

/** Why a listed plugin can't be turned on: a second copy of one in use, a manifest that can't be read, or a newer plugin API. */
function blockedTag(p: PluginInfo): string {
  return p.status === 'Duplicate ID' ? 'Duplicate' : p.status === 'Invalid manifest' ? 'Invalid' : `API ${p.api_version}`
}

/** The engine's status words for the plugin (Enabled, Ready, Disabled, Error, Incompatible...) and why. */
function Status({ p }: { p: PluginInfo }): React.JSX.Element {
  const status = p.status || (p.enabled ? 'Enabled' : p.compatible ? 'Ready' : 'Incompatible')
  const kind = status === 'Enabled' ? 'ok' : status === 'Error' || !p.compatible ? 'warn' : 'off'
  return (
    <div className="plug-status" id="plugin-status">
      <Tag kind={kind}>{status}</Tag>
      {p.detail && <span>{p.detail}</span>}
    </div>
  )
}

function Log(): React.JSX.Element {
  const logs = useStore((s) => s.logs)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight
  }, [logs.length])
  return (
    <div className="pane-body" ref={ref}>
      <div className="log">
        {logs.map((l, i) => (
          <div key={i}>
            <span className="t">{new Date(l.time).toTimeString().slice(0, 8)}</span> <span className="s">[{l.source}]</span> {l.text}
          </div>
        ))}
      </div>
    </div>
  )
}
