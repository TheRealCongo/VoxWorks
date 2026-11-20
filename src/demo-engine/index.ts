/** Runs the demo engine on stdin and stdout. Started by the app (Electron in Node mode) when there's no real engine. */
import { homedir } from 'os'
import { join } from 'path'
import { LineDecoder, encode, isRequest, type Message } from '../shared/protocol'
import { DemoEngine } from './demo'

const write = (m: Message): void => {
  process.stdout.write(encode(m))
}

const speed = Number(process.env.SCRIBE_DEMO_SPEED) || 1
const engine = new DemoEngine(write, { speed, folder: join(homedir(), 'Documents', 'VoxWorks'), random: Math.random })

const decoder = new LineDecoder(
  (m) => {
    if (!isRequest(m)) return
    void engine.handle(m.cmd, m.args).then((r) => write({ id: m.id, ...r }))
  },
  (line, why) => process.stderr.write(`demo engine ignored a line (${why}): ${line}\n`)
)
process.stdin.on('data', (b: Buffer) => decoder.push(b))
process.stdin.on('end', () => {
  decoder.end()
  engine.dispose()
  process.exit(0)
})
