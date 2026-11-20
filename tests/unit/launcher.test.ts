import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { openSuite, readLauncherSettings, readLauncherText, readSuiteAiApps } from '../../src/main/launcher'

// A full path on whichever system runs the tests (CI runs them on Linux too).
const FOLDER = resolve(tmpdir(), 'Works', 'VoxWorks')
const dir = mkdtempSync(join(tmpdir(), 'scribe-launcher-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('launcher', () => {
  it("reads BaseWorks' DataFolder, whoever the file says manages the app", () => {
    expect(readLauncherText(JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: FOLDER }))).toEqual({ managedBy: 'BaseWorks', dataFolder: FOLDER })
    expect(readLauncherText(JSON.stringify({ ManagedBy: 'Something else', DataFolder: FOLDER }))).toEqual({ managedBy: 'Something else', dataFolder: FOLDER })
    expect(readLauncherText(JSON.stringify({ DataFolder: `  ${FOLDER}  ` }))).toEqual({ managedBy: '', dataFolder: FOLDER })
  })

  it('ignores fields it has no use for, such as a server address or a key', () => {
    expect(readLauncherText(JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: FOLDER, Server: 'https://example.org', Key: 'k' }))).toEqual({
      managedBy: 'BaseWorks',
      dataFolder: FOLDER
    })
    expect(readLauncherText(JSON.stringify({ Server: 'https://example.org', Key: 'k', User: 'Alex' }))).toBeNull()
  })

  it('takes the file with a byte order mark, as Windows tools write it', () => {
    expect(readLauncherText(`\uFEFF${JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: FOLDER })}`)).toEqual({ managedBy: 'BaseWorks', dataFolder: FOLDER })
  })

  it('rejects a DataFolder that is relative, empty or not text', () => {
    expect(readLauncherText(JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: 'BaseWorks\\VoxWorks' }))).toBeNull()
    expect(readLauncherText(JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: './VoxWorks' }))).toBeNull()
    expect(readLauncherText(JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: '   ' }))).toBeNull()
    expect(readLauncherText(JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: 7 }))).toBeNull()
    expect(readLauncherText(JSON.stringify({ ManagedBy: 'BaseWorks' }))).toBeNull()
    expect(readLauncherText('not json')).toBeNull()
    expect(readLauncherText('null')).toBeNull()
  })

  it('uses the first file with a DataFolder, and nothing when the file is missing', async () => {
    const missing = join(dir, 'missing.json')
    const broken = join(dir, 'broken.json')
    const good = join(dir, 'good.json')
    writeFileSync(broken, JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: 'relative' }))
    writeFileSync(good, `\uFEFF${JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: FOLDER })}`)
    expect(await readLauncherSettings([missing])).toBeNull()
    expect(await readLauncherSettings([])).toBeNull()
    expect(await readLauncherSettings([missing, broken])).toBeNull()
    expect(await readLauncherSettings([missing, broken, good])).toEqual({ managedBy: 'BaseWorks', dataFolder: FOLDER })
  })
})

describe("BaseWorks' AI apps", () => {
  // Stand-ins for Works Connector and BaseWorks: only their paths are read, they never run.
  const connector = join(dir, 'WorksConnector.exe')
  const suite = join(dir, 'BaseWorks.exe')
  writeFileSync(connector, '')
  writeFileSync(suite, '')
  let n = 0
  const file = (fields: unknown): string => {
    const path = join(dir, `suite-${++n}.json`)
    writeFileSync(path, typeof fields === 'string' ? fields : `\uFEFF${JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: FOLDER, ...(fields as object) })}`)
    return path
  }
  const NONE = { suitePath: null, connected: [], managed: false }

  it('reads SuitePath and AiApps that BaseWorks writes beside ConnectorPath', async () => {
    expect(await readSuiteAiApps([file({ ConnectorPath: connector, SuitePath: suite, AiApps: ['Claude Code', 'Hermes'] })])).toEqual({
      suitePath: suite,
      connected: ['Claude Code', 'Hermes'],
      managed: true
    })
    expect(await readSuiteAiApps([file({ ConnectorPath: connector, SuitePath: suite, AiApps: [] })])).toEqual({ suitePath: suite, connected: [], managed: true })
  })

  it('has no SuitePath from an older BaseWorks, or when that program is not there', async () => {
    expect(await readSuiteAiApps([file({ ConnectorPath: connector })])).toEqual({ suitePath: null, connected: [], managed: true })
    expect(await readSuiteAiApps([file({ ConnectorPath: connector, SuitePath: join(dir, 'gone.exe'), AiApps: ['Codex'] })])).toEqual({
      suitePath: null,
      connected: ['Codex'],
      managed: true
    })
    expect(await readSuiteAiApps([file({ ConnectorPath: connector, SuitePath: 'BaseWorks.exe' })])).toMatchObject({ suitePath: null, managed: true })
    expect(await readSuiteAiApps([file({ ConnectorPath: connector, SuitePath: dir })])).toMatchObject({ suitePath: null, managed: true })
    // BaseWorks there but Works Connector gone: not managed, BaseWorks still opens.
    expect(await readSuiteAiApps([file({ ConnectorPath: join(dir, 'gone.exe'), SuitePath: suite, AiApps: ['Cursor'] })])).toEqual({
      suitePath: suite,
      connected: ['Cursor'],
      managed: false
    })
  })

  it('counts a missing or garbled AiApps as none, and keeps only the names in a list', async () => {
    for (const AiApps of [undefined, null, 'Claude Code', 3, { 0: 'Codex' }])
      expect((await readSuiteAiApps([file({ ConnectorPath: connector, SuitePath: suite, AiApps })])).connected).toEqual([])
    expect((await readSuiteAiApps([file({ ConnectorPath: connector, SuitePath: suite, AiApps: ['Codex', 7, null, '', ' Hermes ', ['x']] })])).connected).toEqual(['Codex', 'Hermes'])
  })

  it("is nothing without BaseWorks' file (VoxWorks on its own, or run from source), and skips files that name neither program", async () => {
    expect(await readSuiteAiApps([])).toEqual(NONE)
    expect(await readSuiteAiApps([join(dir, 'missing.json')])).toEqual(NONE)
    expect(await readSuiteAiApps([file('{'), file('[1]'), file({})])).toEqual(NONE)
    const good = file({ ConnectorPath: connector, SuitePath: suite, AiApps: ['Claude Desktop'] })
    expect(await readSuiteAiApps([join(dir, 'missing.json'), file('{'), file({ AiApps: ['Codex'] }), good])).toEqual({ suitePath: suite, connected: ['Claude Desktop'], managed: true })
  })

  it("says why BaseWorks couldn't open", async () => {
    expect(await openSuite(join(dir, 'gone.exe'))).toMatch(/ENOENT/)
  })
})
