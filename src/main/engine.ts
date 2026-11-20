/**
 * Runs the engine as a child process and talks to it over stdin and stdout (src/shared/protocol.ts). Restarts it
 * after a crash, up to maxRestarts times a minute, then reports it as failed. No Electron imports, so it is tested
 * with plain Node (tests/unit/engine.test.ts).
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { EventEmitter } from 'events'
import { LineDecoder, encode, isEvent, isResponse, type ArgsOf, type Command, type EngineEvent, type Hello, type ResultOf } from '../shared/protocol'
import type { CallResult, EngineInfo, EngineKind, EngineState } from '../shared/api'

export interface EngineSpec {
  kind: EngineKind
  command: string
  args: string[]
  env?: NodeJS.ProcessEnv
  cwd?: string
}

export interface EngineOptions {
  maxRestarts: number
  windowMs: number
  restartDelayMs: number
  callTimeoutMs: number
  helloTimeoutMs: number
  stopTimeoutMs: number
}

const DEFAULTS: EngineOptions = { maxRestarts: 3, windowMs: 60_000, restartDelayMs: 1000, callTimeoutMs: 30_000, helloTimeoutMs: 20_000, stopTimeoutMs: 3000 }

interface Pending {
  cmd: string
  resolve: (r: CallResult<unknown>) => void
  timer: NodeJS.Timeout
}

export interface EngineClient {
  on(event: 'event', cb: (e: EngineEvent) => void): this
  on(event: 'info', cb: (info: EngineInfo) => void): this
}

export class EngineClient extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private state: EngineState = 'stopped'
  private hello: Hello | null = null
  private error: string | null = null
  private readonly stderrTail: string[] = []
  private crashes: number[] = []
  private stopping = false
  private restartTimer: NodeJS.Timeout | null = null
  private readonly opts: EngineOptions

  constructor(
    private readonly spec: EngineSpec,
    opts: Partial<EngineOptions> = {}
  ) {
    super()
    this.opts = { ...DEFAULTS, ...opts }
  }

  info(): EngineInfo {
    return { kind: this.spec.kind, state: this.state, pid: this.child?.pid ?? null, hello: this.hello, error: this.error }
  }

  /** Starts the engine and waits for its hello. Resolves with the engine's state either way. */
  async start(): Promise<EngineInfo> {
    if (this.child) return this.info()
    this.stopping = false
    this.error = null
    this.setState('starting')
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(this.spec.command, this.spec.args, { cwd: this.spec.cwd, env: this.spec.env ?? process.env, stdio: 'pipe', windowsHide: true })
    } catch (e) {
      this.fail(`The engine could not start: ${(e as Error).message}`)
      return this.info()
    }
    this.child = child
    const decoder = new LineDecoder(
      (m) => this.onMessage(m),
      (line, why) => this.emit('event', { event: 'log', time: new Date().toISOString(), source: 'engine', text: `Ignored output (${why}): ${line}` } satisfies EngineEvent)
    )
    child.stdout.on('data', (b: Buffer) => decoder.push(b))
    child.stdout.on('end', () => decoder.end())
    child.stdin.on('error', () => {}) // a write after the engine died; the exit handler reports it
    let errBuf = ''
    child.stderr.on('data', (b: Buffer) => {
      errBuf += b.toString('utf8')
      let nl: number
      while ((nl = errBuf.indexOf('\n')) >= 0) {
        const line = errBuf.slice(0, nl).trimEnd()
        errBuf = errBuf.slice(nl + 1)
        if (!line) continue
        this.stderrTail.push(line)
        if (this.stderrTail.length > 20) this.stderrTail.shift()
        this.emit('event', { event: 'log', time: new Date().toISOString(), source: 'engine', text: line } satisfies EngineEvent)
      }
    })
    const exited = new Promise<void>((resolve) => {
      child.once('error', (e) => {
        // Spawn failures (no such file) arrive here and are followed by 'close' on some platforms only.
        if (this.child === child) this.onExit(child, null, null, `The engine could not start: ${e.message}`)
        resolve()
      })
      child.once('close', (code, signal) => {
        if (this.child === child) this.onExit(child, code, signal)
        resolve()
      })
    })
    const hello = await Promise.race([this.call('hello', {}, this.opts.helloTimeoutMs), exited.then(() => null)])
    if (this.child !== child) return this.info()
    if (hello && hello.ok) {
      this.hello = hello.result
      this.setState('ready')
    } else {
      this.error = hello && !hello.ok ? `The engine didn't start: ${hello.error.message}` : "The engine didn't start."
      child.kill()
    }
    return this.info()
  }

  call<K extends Command>(cmd: K, args: ArgsOf<K>, timeoutMs = this.opts.callTimeoutMs): Promise<CallResult<ResultOf<K>>> {
    const child = this.child
    if (!child || (this.state !== 'ready' && cmd !== 'hello')) {
      return Promise.resolve({ ok: false, error: { code: 'engine_unavailable', message: "The engine isn't running." } })
    }
    const id = this.nextId++
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({ ok: false, error: { code: 'timeout', message: `The engine didn't answer ${cmd} in time.` } })
      }, timeoutMs)
      this.pending.set(id, { cmd, resolve: resolve as Pending['resolve'], timer })
      child.stdin.write(encode({ id, cmd, args }))
    })
  }

  /** Asks the engine to finish (end of stdin), then ends it if it doesn't. */
  async stop(): Promise<void> {
    this.stopping = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
    const child = this.child
    if (!child) {
      this.setState('stopped')
      return
    }
    const closed = new Promise<void>((r) => child.once('close', () => r()))
    const wait = (ms: number): Promise<boolean> => Promise.race([closed.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))])
    child.stdin.end()
    if (!(await wait(this.opts.stopTimeoutMs))) {
      child.kill()
      await wait(2000)
    }
  }

  /** A restart the person asked for: forgets earlier crashes. */
  async restart(): Promise<EngineInfo> {
    await this.stop()
    this.crashes = []
    return this.start()
  }

  private onMessage(m: unknown): void {
    if (isResponse(m)) {
      const p = this.pending.get(m.id)
      if (!p) return
      this.pending.delete(m.id)
      clearTimeout(p.timer)
      p.resolve(m.ok ? { ok: true, result: m.result } : { ok: false, error: m.error })
    } else if (isEvent(m)) {
      this.emit('event', m)
    }
  }

  private onExit(child: ChildProcessWithoutNullStreams, code: number | null, signal: NodeJS.Signals | null, reason?: string): void {
    this.child = null
    this.hello = null
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.resolve({ ok: false, error: { code: 'engine_exited', message: `The engine stopped before answering ${p.cmd}.` } })
      this.pending.delete(id)
    }
    child.removeAllListeners()
    if (this.stopping) {
      this.setState('stopped')
      return
    }
    const last = this.stderrTail[this.stderrTail.length - 1]
    const why = reason ?? `The engine stopped (${signal ?? `exit code ${code}`})${last ? `: ${last}` : '.'}`
    const now = Date.now()
    this.crashes = [...this.crashes.filter((t) => now - t < this.opts.windowMs), now]
    if (this.crashes.length > this.opts.maxRestarts) {
      this.fail(`${why} It stopped ${this.crashes.length} times in a row, so it won't be restarted automatically.`)
      return
    }
    this.error = why
    this.setState('restarting')
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      void this.start()
    }, this.opts.restartDelayMs)
  }

  private fail(message: string): void {
    this.child = null
    this.error = message
    this.setState('failed')
  }

  private setState(s: EngineState): void {
    this.state = s
    this.emit('info', this.info())
  }
}
