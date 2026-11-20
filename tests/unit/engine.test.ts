import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'path'
import { EngineClient, type EngineSpec } from '../../src/main/engine'
import type { EngineInfo } from '@shared/api'
import type { EngineEvent } from '@shared/protocol'

const fixture = (name: string): EngineSpec => ({ kind: 'demo', command: process.execPath, args: [join(__dirname, 'fixtures', name)] })
const fast = { restartDelayMs: 20, helloTimeoutMs: 2000, callTimeoutMs: 1000, stopTimeoutMs: 1000 }
const clients: EngineClient[] = []
function client(spec: EngineSpec, opts = {}): EngineClient {
  const c = new EngineClient(spec, { ...fast, ...opts })
  clients.push(c)
  return c
}
function until(c: EngineClient, pred: (i: EngineInfo) => boolean, ms = 5000): Promise<EngineInfo> {
  return new Promise((resolve, reject) => {
    if (pred(c.info())) return resolve(c.info())
    const t = setTimeout(() => reject(new Error(`timed out; state ${c.info().state}`)), ms)
    c.on('info', (i) => {
      if (pred(i)) {
        clearTimeout(t)
        resolve(i)
      }
    })
  })
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.stop()))
})

describe('EngineClient', () => {
  it('starts, says hello, answers calls and passes events on', async () => {
    const c = client(fixture('echo-engine.cjs'))
    const events: EngineEvent[] = []
    c.on('event', (e) => events.push(e))
    const info = await c.start()
    expect(info.state).toBe('ready')
    expect(info.hello?.version).toBe('echo')
    expect(info.pid).toBeGreaterThan(0)
    expect(await c.call('echo' as never, { a: 1 } as never)).toEqual({ ok: true, result: { a: 1 } })
    expect(await c.call('fail' as never, {} as never)).toEqual({ ok: false, error: { code: 'nope', message: 'Asked to fail.' } })
    await new Promise((r) => setTimeout(r, 100))
    const logs = events.filter((e) => e.event === 'log').map((e) => (e as { text: string }).text)
    expect(logs).toContain('hello answered')
    expect(logs).toContain('a warning on stderr')
    expect(logs.some((t) => t.startsWith('Ignored output (not JSON): booting'))).toBe(true)
  })

  it('times out a call the engine never answers', async () => {
    const c = client(fixture('echo-engine.cjs'), { callTimeoutMs: 100 })
    await c.start()
    const r = await c.call('slow' as never, {} as never)
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error.code).toBe('timeout')
  })

  it('restarts after a crash and fails the call that was waiting', async () => {
    const c = client(fixture('echo-engine.cjs'))
    const first = await c.start()
    const r = await c.call('crash' as never, {} as never)
    expect(!r.ok && r.error.code).toBe('engine_exited')
    const again = await until(c, (i) => i.state === 'ready')
    expect(again.pid).not.toBe(first.pid)
  })

  it('stops restarting after too many crashes and says why', async () => {
    const c = client(fixture('echo-engine.cjs'), { maxRestarts: 1 })
    await c.start()
    await c.call('crash' as never, {} as never)
    await until(c, (i) => i.state === 'ready')
    await c.call('crash' as never, {} as never)
    const failed = await until(c, (i) => i.state === 'failed')
    expect(failed.error).toMatch(/asked to crash/)
    expect(failed.error).toMatch(/won't be restarted/)
    const r = await c.call('echo' as never, {} as never)
    expect(!r.ok && r.error.code).toBe('engine_unavailable')
  })

  it('gives up on an engine that never says hello', async () => {
    const c = client(fixture('silent-engine.cjs'), { helloTimeoutMs: 150, maxRestarts: 0 })
    await c.start()
    const failed = await until(c, (i) => i.state === 'failed')
    expect(failed.error).toBeTruthy()
  })

  it('reports an engine program that does not exist', async () => {
    const c = client({ kind: 'exe', command: join(__dirname, 'no-such-engine.exe'), args: [] }, { maxRestarts: 0 })
    await c.start()
    const failed = await until(c, (i) => i.state === 'failed')
    expect(failed.error).toMatch(/could not start/)
  })

  it('stops cleanly and refuses calls afterwards', async () => {
    const c = client(fixture('echo-engine.cjs'))
    await c.start()
    await c.stop()
    expect(c.info().state).toBe('stopped')
    const r = await c.call('echo' as never, {} as never)
    expect(!r.ok && r.error.code).toBe('engine_unavailable')
  })

  it('restarts on request', async () => {
    const c = client(fixture('echo-engine.cjs'))
    const first = await c.start()
    const second = await c.restart()
    expect(second.state).toBe('ready')
    expect(second.pid).not.toBe(first.pid)
  })
})
