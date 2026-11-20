import { describe, expect, it } from 'vitest'
import { LineDecoder, MAX_LINE, encode, isEvent, isRequest, isResponse } from '@shared/protocol'

function decode(chunks: (string | Uint8Array)[]): { msgs: unknown[]; bad: string[] } {
  const msgs: unknown[] = []
  const bad: string[] = []
  const d = new LineDecoder((m) => msgs.push(m), (_l, why) => bad.push(why))
  for (const c of chunks) d.push(c)
  d.end()
  return { msgs, bad }
}

describe('protocol', () => {
  it('encodes one message per line', () => {
    expect(encode({ id: 1, cmd: 'hello', args: {} })).toBe('{"id":1,"cmd":"hello","args":{}}\n')
  })

  it('joins lines split across chunks and skips blank lines', () => {
    const { msgs } = decode(['{"id":1,"ok":tr', 'ue,"result":5}\n\n  \n{"event":"lev', 'els","call":0.5,"mic":0}\n'])
    expect(msgs).toEqual([{ id: 1, ok: true, result: 5 }, { event: 'levels', call: 0.5, mic: 0 }])
  })

  it('keeps a multi-byte character split between chunks', () => {
    const bytes = new TextEncoder().encode('{"event":"line","t":1,"speaker":"you","text":"Оперативные ✓"}\n')
    const { msgs } = decode([bytes.slice(0, 50), bytes.slice(50)])
    expect((msgs[0] as { text: string }).text).toBe('Оперативные ✓')
  })

  it('reports a line that is not JSON and keeps going', () => {
    const { msgs, bad } = decode(['Traceback (most recent call last):\n{"id":2,"ok":true,"result":null}\n'])
    expect(bad).toEqual(['not JSON'])
    expect(msgs).toEqual([{ id: 2, ok: true, result: null }])
  })

  it('accepts a last line without a newline', () => {
    expect(decode(['{"id":3,"ok":true,"result":1}']).msgs).toHaveLength(1)
  })

  it('drops an over-long line without losing the next one', () => {
    const huge = '{"x":"' + 'a'.repeat(MAX_LINE + 10)
    const { msgs, bad } = decode([huge, 'still the same line"}\n{"id":4,"ok":true,"result":0}\n'])
    expect(bad).toEqual(['too long'])
    expect(msgs).toEqual([{ id: 4, ok: true, result: 0 }])
  })

  it('tells requests, responses and events apart', () => {
    expect(isRequest({ id: 1, cmd: 'hello', args: {} })).toBe(true)
    expect(isResponse({ id: 1, ok: false, error: { code: 'x', message: 'y' } })).toBe(true)
    expect(isEvent({ event: 'status', state: 'idle' })).toBe(true)
    expect(isResponse({ event: 'status' })).toBe(false)
    expect(isEvent(null)).toBe(false)
  })
})
