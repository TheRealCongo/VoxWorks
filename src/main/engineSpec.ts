/**
 * Which engine to run:
 * - the installed app runs resources/engine/voxworks-engine.exe (engine/build.py makes it);
 * - SCRIBE_ENGINE=python runs engine/service.py from the project with SCRIBE_PYTHON (default py on Windows, python3
 *   elsewhere), for working on the engine;
 * - SCRIBE_ENGINE=<path> runs that engine program;
 * - otherwise, or with SCRIBE_ENGINE=demo, the demo engine (scripted data, nothing recorded).
 */
import { app } from 'electron'
import { existsSync } from 'fs'
import { dirname, join } from 'path'
import { version } from '../../package.json'
import type { EngineSpec } from './engine'

/** Plugins sit beside VoxWorks.exe, as they sat beside AutoScript.exe. From source: in the settings folder. */
export function pluginsDir(): string {
  return app.isPackaged ? join(dirname(app.getPath('exe')), 'plugins') : join(app.getPath('userData'), 'plugins')
}

/** AutoScript's settings folder. VoxWorks reads its token vault (AutoScript's plugins save their tokens there) and never writes to it. */
export function autoscriptDir(): string {
  return process.env.SCRIBE_AUTOSCRIPT_DIR || join(app.getPath('appData'), 'AutoScript')
}

function engineArgs(): string[] {
  return ['--data-dir', app.getPath('userData'), '--plugins-dir', pluginsDir(), '--app-version', version, '--autoscript-dir', autoscriptDir()]
}

export function resolveEngineSpec(): EngineSpec {
  const want = process.env.SCRIBE_ENGINE
  if (want === 'python') {
    const dir = join(__dirname, '../../engine')
    const python = process.env.SCRIBE_PYTHON || (process.platform === 'win32' ? 'py' : 'python3')
    return { kind: 'python', command: python, args: [join(dir, 'service.py'), ...engineArgs()], cwd: dir }
  }
  if (want && want !== 'demo') return { kind: 'exe', command: want, args: engineArgs(), cwd: dirname(want) }
  const bundled = join(process.resourcesPath ?? '', 'engine', process.platform === 'win32' ? 'voxworks-engine.exe' : 'voxworks-engine')
  if (!want && app.isPackaged && existsSync(bundled)) return { kind: 'exe', command: bundled, args: engineArgs(), cwd: dirname(bundled) }
  return demoSpec()
}

function demoSpec(): EngineSpec {
  // Packaged: resources/demo-engine.cjs beside app.asar. From source: resources/ in the project (npm run build makes it).
  const script = app.isPackaged ? join(process.resourcesPath, 'demo-engine.cjs') : join(__dirname, '../../resources/demo-engine.cjs')
  return { kind: 'demo', command: process.execPath, args: [script], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
}
