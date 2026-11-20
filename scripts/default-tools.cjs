/**
 * Makes resources/mcp/agent-tools.default.json when the app is built (npm run build), from VoxWorks' real tool
 * definitions (src/shared/mcp.ts) and this version: the same shape as the agent-tools.json VoxWorks writes while AI access
 * is on. Works Connector answers from it while VoxWorks is closed and has never written its own.
 * Usage: node scripts/default-tools.cjs [output file]
 */
const { buildSync } = require('esbuild')
const { mkdirSync, writeFileSync } = require('fs')
const Module = require('module')
const { dirname, join } = require('path')

const root = join(__dirname, '..')
const source = join(root, 'src', 'shared', 'mcp.ts')
const { outputFiles } = buildSync({ entryPoints: [source], bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'warning' })
const mcp = new Module(source)
mcp._compile(outputFiles[0].text, source)
const out = process.argv[2] || join(root, 'resources', 'mcp', mcp.exports.DEFAULT_TOOLS_FILE)
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, JSON.stringify(mcp.exports.agentTools(require(join(root, 'package.json')).version), null, 2) + '\n')
