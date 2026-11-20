/**
 * The entry AI apps run, built where the path module is POSIX (the Linux CI runner, a Mac). The strings go into AI-app
 * configs on a Windows PC, so a Windows folder gives Windows paths whatever runs the code; VoxWorks run from source on
 * this system keeps this system's paths (src/main/connect.ts). The Windows case is tests/unit/connect.test.ts, with
 * `path` as POSIX on every host here.
 */
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { agentEntry } from '../../src/main/connect'

vi.mock('path', async (original) => {
  const actual = await original<typeof import('path')>()
  return { ...actual.posix, default: actual.posix, posix: actual.posix, win32: actual.win32 }
})

const SUITE = 'C:\\Works AppData\\VoxWorks'
const CONNECTOR = 'C:\\Works AppData\\Works Connector\\WorksConnector.exe'
const o = {
  exe: `${SUITE}\\VoxWorks.exe`,
  mcpDir: `${SUITE}\\resources\\mcp`,
  agentFile: 'C:\\Users\\M\\AppData\\Roaming\\VoxWorks\\agent.json',
  launch: [`${SUITE}\\VoxWorks.exe`]
}
const toolsArg = (args: string[]): string => args[args.indexOf('--default-tools') + 1]

describe('the entry AI apps run, on a system whose path module is POSIX', () => {
  it('really is POSIX here (so these cases mean something)', () => {
    expect(join('a', 'b')).toBe('a/b')
  })

  it('names Works Connector with the default tools as a Windows path', () => {
    expect(agentEntry(CONNECTOR, o).args).toEqual([
      '--app', 'voxworks',
      '--agent-file', o.agentFile,
      '--default-tools', `${SUITE}\\resources\\mcp\\agent-tools.default.json`,
      '--needs-ai-switch',
      '--launch', `${SUITE}\\VoxWorks.exe`
    ])
  })

  it('without Works Connector, runs the connector on VoxWorks’ program by a Windows path', () => {
    expect(agentEntry(null, o)).toEqual({
      command: `${SUITE}\\VoxWorks.exe`,
      args: [`${SUITE}\\resources\\mcp\\voxworks-mcp.cjs`],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        WORKS_SCRIBE_AGENT_FILE: o.agentFile,
        WORKS_SCRIBE_LAUNCH: JSON.stringify(o.launch)
      }
    })
  })

  it('keeps a Windows folder Windows however it is written: forward slashes, a trailing slash, a network share', () => {
    const tools = (mcpDir: string): string => toolsArg(agentEntry(CONNECTOR, { ...o, mcpDir }).args)
    expect(tools('C:/Works AppData/VoxWorks/resources/mcp')).toBe(`${SUITE}\\resources\\mcp\\agent-tools.default.json`)
    expect(tools(`${SUITE}\\resources\\mcp\\`)).toBe(`${SUITE}\\resources\\mcp\\agent-tools.default.json`)
    expect(tools('\\\\suite-pc\\share\\resources\\mcp')).toBe('\\\\suite-pc\\share\\resources\\mcp\\agent-tools.default.json')
  })

  it('keeps the folder’s own style when VoxWorks runs from source on this system', () => {
    const mcpDir = '/home/runner/work/VoxWorks/VoxWorks/resources/mcp'
    expect(toolsArg(agentEntry(CONNECTOR, { ...o, mcpDir }).args)).toBe(`${mcpDir}/agent-tools.default.json`)
    expect(agentEntry(null, { ...o, mcpDir }).args).toEqual([`${mcpDir}/voxworks-mcp.cjs`])
  })
})
