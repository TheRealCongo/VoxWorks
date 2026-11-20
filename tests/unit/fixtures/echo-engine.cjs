// A tiny engine for EngineClient's tests: answers hello and echo, can crash on request.
const readline = require('readline')
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n')
process.stdout.write('booting, not JSON\n')
process.stderr.write('a warning on stderr\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.cmd === 'hello') {
    out({ id: m.id, ok: true, result: { version: 'echo', api_version: 1, cuda: false, demo: true } })
    out({ event: 'log', time: 'now', source: 'echo', text: 'hello answered' })
  } else if (m.cmd === 'echo') out({ id: m.id, ok: true, result: m.args })
  else if (m.cmd === 'fail') out({ id: m.id, ok: false, error: { code: 'nope', message: 'Asked to fail.' } })
  else if (m.cmd === 'crash') {
    process.stderr.write('Traceback: asked to crash\n')
    process.exit(3)
  } else if (m.cmd === 'slow') {
    /* never answers */
  }
}).on('close', () => process.exit(0))
