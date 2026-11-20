/** The entry AI apps run to reach VoxWorks, and the setup Settings › AI agents gives to copy (src/main/connect.ts). */
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { agentEntry, connectorEntry, serverEntry, snippets, tomlBlock } from '../../src/main/connect'
import { readConnectorPath } from '../../src/main/launcher'

const ENTRY = serverEntry(
  'C:\\Works AppData\\VoxWorks\\VoxWorks.exe',
  'C:\\Works AppData\\VoxWorks\\resources\\mcp\\voxworks-mcp.cjs',
  'C:\\Users\\M\\AppData\\Roaming\\VoxWorks\\agent.json',
  ['C:\\Works AppData\\VoxWorks\\VoxWorks.exe']
)

describe('connect', () => {
  it('runs the connector with VoxWorks’ own program, as Node, never cmd or npx', () => {
    expect(ENTRY).toEqual({
      command: 'C:\\Works AppData\\VoxWorks\\VoxWorks.exe',
      args: ['C:\\Works AppData\\VoxWorks\\resources\\mcp\\voxworks-mcp.cjs'],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        WORKS_SCRIBE_AGENT_FILE: 'C:\\Users\\M\\AppData\\Roaming\\VoxWorks\\agent.json',
        WORKS_SCRIBE_LAUNCH: '["C:\\\\Works AppData\\\\VoxWorks\\\\VoxWorks.exe"]'
      }
    })
  })

  it('gives the setup for other AI apps, with no key in it', () => {
    const s = snippets(ENTRY)
    expect(JSON.parse(s.json)).toEqual({ mcpServers: { 'voxworks': ENTRY } })
    // Codex's tables: paths escaped as TOML strings, its timeouts, and the environment in a table of its own.
    expect(s.toml).toBe(
      [
        '[mcp_servers.voxworks]',
        'command = "C:\\\\Works AppData\\\\VoxWorks\\\\VoxWorks.exe"',
        'args = ["C:\\\\Works AppData\\\\VoxWorks\\\\resources\\\\mcp\\\\voxworks-mcp.cjs"]',
        'startup_timeout_sec = 30',
        'tool_timeout_sec = 180',
        '',
        '[mcp_servers.voxworks.env]',
        'ELECTRON_RUN_AS_NODE = "1"',
        'WORKS_SCRIBE_AGENT_FILE = "C:\\\\Users\\\\M\\\\AppData\\\\Roaming\\\\VoxWorks\\\\agent.json"',
        'WORKS_SCRIBE_LAUNCH = "[\\"C:\\\\\\\\Works AppData\\\\\\\\VoxWorks\\\\\\\\VoxWorks.exe\\"]"'
      ].join('\n')
    )
    expect(s.toml).toBe(tomlBlock(ENTRY).join('\n'))
    expect(s.json + s.toml).not.toMatch(/token|Bearer/i)
  })
})

const SUITE = 'C:\\Works AppData\\VoxWorks'
const CONNECTOR = connectorEntry(
  'C:\\Works AppData\\Works Connector\\WorksConnector.exe',
  'C:\\Users\\M\\AppData\\Roaming\\VoxWorks\\agent.json',
  `${SUITE}\\resources\\mcp\\agent-tools.default.json`,
  [`${SUITE}\\VoxWorks.exe`]
)
const bare = { command: CONNECTOR.command, args: CONNECTOR.args }

describe('Works Connector', () => {
  it('is what AI apps run when BaseWorks names it, with what it needs to answer for VoxWorks and start it', () => {
    const o = { exe: `${SUITE}\\VoxWorks.exe`, mcpDir: `${SUITE}\\resources\\mcp`, agentFile: 'C:\\Users\\M\\AppData\\Roaming\\VoxWorks\\agent.json', launch: [`${SUITE}\\VoxWorks.exe`] }
    expect(agentEntry('C:\\Works AppData\\Works Connector\\WorksConnector.exe', o)).toEqual({
      command: 'C:\\Works AppData\\Works Connector\\WorksConnector.exe',
      args: [
        '--app', 'voxworks',
        '--agent-file', 'C:\\Users\\M\\AppData\\Roaming\\VoxWorks\\agent.json',
        '--default-tools', 'C:\\Works AppData\\VoxWorks\\resources\\mcp\\agent-tools.default.json',
        '--needs-ai-switch',
        '--launch', 'C:\\Works AppData\\VoxWorks\\VoxWorks.exe'
      ]
    })
    expect(agentEntry('C:\\Works AppData\\Works Connector\\WorksConnector.exe', o)).toEqual(CONNECTOR)
    // Without Works Connector (VoxWorks on its own, or run from source): the connector on VoxWorks' own program.
    expect(agentEntry(null, o)).toEqual(ENTRY)
  })

  it("reads ConnectorPath from BaseWorks' file only when it is a full path to a file that is there", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scribe-launcher-'))
    const exe = join(dir, 'WorksConnector.exe')
    writeFileSync(exe, '')
    const file = (name: string, text: string): string => {
      writeFileSync(join(dir, name), text)
      return join(dir, name)
    }
    const good = file('good.json', '\uFEFF' + JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: dir, ConnectorPath: exe }))
    expect(await readConnectorPath([good])).toBe(exe)
    expect(await readConnectorPath([join(dir, 'none.json'), file('bad.json', '{'), file('old.json', JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: dir })), good])).toBe(exe)
    expect(await readConnectorPath([file('missing.json', JSON.stringify({ ConnectorPath: join(dir, 'gone.exe') }))])).toBeNull()
    expect(await readConnectorPath([file('relative.json', JSON.stringify({ ConnectorPath: 'WorksConnector.exe' }))])).toBeNull()
    expect(await readConnectorPath([file('folder.json', JSON.stringify({ ConnectorPath: dir }))])).toBeNull()
    expect(await readConnectorPath([])).toBeNull()
  })

  it("gives the connector's setup with no environment, keeping Codex's timeouts", () => {
    const s = snippets(CONNECTOR)
    expect(JSON.parse(s.json)).toEqual({ mcpServers: { 'voxworks': bare } })
    expect(s.toml).toBe(
      [
        '[mcp_servers.voxworks]',
        'command = "C:\\\\Works AppData\\\\Works Connector\\\\WorksConnector.exe"',
        'args = ["--app", "voxworks", "--agent-file", "C:\\\\Users\\\\M\\\\AppData\\\\Roaming\\\\VoxWorks\\\\agent.json", "--default-tools", "C:\\\\Works AppData\\\\VoxWorks\\\\resources\\\\mcp\\\\agent-tools.default.json", "--needs-ai-switch", "--launch", "C:\\\\Works AppData\\\\VoxWorks\\\\VoxWorks.exe"]',
        'startup_timeout_sec = 30',
        'tool_timeout_sec = 180'
      ].join('\n')
    )
  })
})
