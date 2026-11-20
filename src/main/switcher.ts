/**
 * The spine's app switcher: opens another Works app, or brings its open window forward (an app's single-instance guard
 * does that). Never through a shell, so no console window.
 *   1. The app's exe beside this app's program folder (BaseWorks installs every app under one folder):
 *      <dirname(dirname(exe))>\<App>\<App>.exe.
 *   2. Else BaseWorks (SuitePath in VoxWorks.settings.json) with --open <id>: it opens the app, or shows its page.
 *   3. Else nothing can be started (run from source, or BaseWorks isn't installed): the window says so in a toast.
 */
import { spawn } from 'child_process'
import { existsSync } from 'fs'
import { dirname, join } from 'path'
import type { IpcMain } from 'electron'
import { NO_SWITCH_TEXT, SELF_APP_ID, WORKS_APPS, type AppsAvailable } from '../shared/works'

export interface SwitchEnv {
  /** This app's program (process.execPath). */
  execPath: string
  /** BaseWorks.exe when VoxWorks.settings.json names one that is there, else null. */
  suitePath: string | null
  exists: (path: string) => boolean
}

export interface SwitchPlan {
  exe: string
  args: string[]
}

/** What starting the app would run, or null when there is no way from here (and for this app itself). */
export function planOpen(id: string, env: SwitchEnv): SwitchPlan | null {
  const target = WORKS_APPS.find((a) => a.id === id)
  if (!target || id === SELF_APP_ID) return null
  const sibling = join(dirname(dirname(env.execPath)), target.name, `${target.name}.exe`)
  if (env.exists(sibling)) return { exe: sibling, args: [] }
  if (env.suitePath) return { exe: env.suitePath, args: id === 'baseworks' ? [] : ['--open', id] }
  return null
}

export function availability(env: SwitchEnv): AppsAvailable {
  return Object.fromEntries(WORKS_APPS.map((a) => [a.id, planOpen(a.id, env) !== null]))
}

/** Starts a program on its own, so closing this app leaves it open. Answers why it couldn't, or null. */
function launch(plan: SwitchPlan): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const child = spawn(plan.exe, plan.args, { detached: true, stdio: 'ignore' })
      child.once('error', (e) => resolve(e.message))
      child.once('spawn', () => {
        child.unref()
        resolve(null)
      })
    } catch (e) {
      resolve((e as Error).message)
    }
  })
}

/**
 * works:apps answers per app whether it can be started from here; works:open-app answers a toast text, or null.
 * suitePath is BaseWorks.exe from VoxWorks.settings.json (read each time: BaseWorks rewrites the file).
 */
export function registerSwitcher(ipc: IpcMain, suitePath: () => Promise<string | null>): void {
  const env = async (): Promise<SwitchEnv> => ({ execPath: process.execPath, suitePath: await suitePath(), exists: existsSync })
  ipc.handle('works:apps', async () => availability(await env()))
  ipc.handle('works:open-app', async (_e, id: unknown) => {
    if (typeof id !== 'string') return null
    const plan = planOpen(id, await env())
    if (!plan) return id === SELF_APP_ID ? null : NO_SWITCH_TEXT
    const err = await launch(plan)
    return err ? `Couldn't open ${WORKS_APPS.find((a) => a.id === id)?.name ?? id}: ${err}` : null
  })
}
