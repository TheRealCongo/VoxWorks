/**
 * The entry AI apps run to reach VoxWorks, and the setup Settings › AI agents gives to copy into one. BaseWorks
 * connects AI apps (Claude Code, Codex, Claude Desktop, Cursor, Hermes) to every Works app from its AI APPS
 * page and writes their configs itself; VoxWorks never changes them. The entry, voxworks, runs Works
 * Connector when BaseWorks installed it (connectorEntry), else the connector on VoxWorks' own program
 * (src/agent-shim/voxworks-mcp.ts), never cmd or npx.
 * No Electron imports, so it is tested with plain Node (tests/unit/connect.test.ts).
 */
import { join, win32 } from 'path'
import { DEFAULT_TOOLS_FILE, SERVER_NAME } from '../shared/mcp'

export { SERVER_NAME }

/**
 * A file in a folder, joined in the folder's own style. These strings go into AI apps' configs on a Windows PC, so a
 * Windows folder (C:\… or \\server\…) stays a Windows path where this code runs on another system (the Linux CI runner,
 * where join would put a "/" in it). Any other folder (VoxWorks run from source on that system) takes that system's rules.
 */
const inFolder = (folder: string, name: string): string => (/^(?:[A-Za-z]:|\\\\)/.test(folder) ? win32.join(folder, name) : join(folder, name))

/** How an AI app starts the connector. */
export interface ServerEntry {
  command: string
  args: string[]
  env?: Record<string, string>
}

/** The entry without Works Connector: VoxWorks' program runs the connector as Node, which finds VoxWorks by agent.json. */
export function serverEntry(exe: string, shim: string, agentFile: string, launch: string[]): ServerEntry {
  return { command: exe, args: [shim], env: { ELECTRON_RUN_AS_NODE: '1', WORKS_SCRIBE_AGENT_FILE: agentFile, WORKS_SCRIBE_LAUNCH: JSON.stringify(launch) } }
}

/**
 * The entry for Works Connector (BaseWorks' ConnectorPath, src/main/launcher.ts). It answers an AI app's session
 * from agent-tools.json, or the shipped defaultTools, and starts VoxWorks (launch: the program, then its arguments) only
 * when the AI uses it; with no agent.json, AI access is off in VoxWorks and it says so.
 */
export function connectorEntry(connector: string, agentFile: string, defaultTools: string, launch: string[]): ServerEntry {
  return { command: connector, args: ['--app', 'voxworks', '--agent-file', agentFile, '--default-tools', defaultTools, '--needs-ai-switch', '--launch', ...launch] }
}

/**
 * The entry AI apps get: Works Connector when BaseWorks installed it (connector: its path), so nothing of VoxWorks'
 * runs until an AI uses it; else (VoxWorks on its own, or run from source) the connector on VoxWorks' own program.
 */
export function agentEntry(connector: string | null, o: { exe: string; mcpDir: string; agentFile: string; launch: string[] }): ServerEntry {
  return connector
    ? connectorEntry(connector, o.agentFile, inFolder(o.mcpDir, DEFAULT_TOOLS_FILE), o.launch)
    : serverEntry(o.exe, inFolder(o.mcpDir, 'voxworks-mcp.cjs'), o.agentFile, o.launch)
}

/** A TOML basic string: backslashes and quotes escaped, so Windows paths survive. */
const tomlString = (s: string): string => JSON.stringify(s)

/** VoxWorks' tables in Codex's config.toml. */
export function tomlBlock(entry: ServerEntry): string[] {
  const env = Object.entries(entry.env ?? {})
  return [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${tomlString(entry.command)}`,
    `args = [${entry.args.map(tomlString).join(', ')}]`,
    // Codex's wait for the connector's first answer: initialize from a busy VoxWorks can take about 10 s. The other apps'
    // configs have no such setting.
    'startup_timeout_sec = 30',
    'tool_timeout_sec = 180',
    ...(env.length ? ['', `[mcp_servers.${SERVER_NAME}.env]`, ...env.map(([k, v]) => `${k} = ${tomlString(v)}`)] : [])
  ]
}

/** The setup for any other AI app: JSON (most apps) and TOML (Codex). It holds no key; the connector reads it on this PC. */
export function snippets(entry: ServerEntry): { json: string; toml: string } {
  return { json: JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }, null, 2), toml: tomlBlock(entry).join('\n') }
}
