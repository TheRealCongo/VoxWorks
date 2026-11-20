// Third-party notices: the licence of every npm package that ships inside this app, in one text file.
//
// Two sources, so the list is what actually ships, not a guess from package.json:
//  1. noticesPlugin(name) in the Vite config records which node_modules packages end up in that build's bundle
//     (out/notices/<name>.json). Libraries bundled by Vite are devDependencies, so package.json alone can't say.
//  2. The production dependencies in package-lock.json: electron-builder (or the package script) copies those into
//     the app as they are.
// Run after the build:  node scripts/third-party-notices.mjs [out file, default out/THIRD-PARTY-NOTICES.txt]
// It writes nothing outside out/ and uses no packages of its own.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RECORDS = join(ROOT, 'out', 'notices')

/** The package folder a bundled module comes from: the part up to node_modules/<name> or node_modules/@scope/<name>. */
function packageDir(id) {
  const p = id.replace(/^\0/, '').split('?')[0].replace(/\\/g, '/')
  const i = p.lastIndexOf('/node_modules/')
  if (i < 0) return null
  const rest = p.slice(i + '/node_modules/'.length).split('/')
  const name = rest[0].startsWith('@') ? rest.slice(0, 2).join('/') : rest[0]
  return p.slice(0, i) + '/node_modules/' + name
}

/** Vite/Rollup plugin: records the packages bundled into this build. Add it to each build (main, preload, renderer, workers). */
export function noticesPlugin(name) {
  return {
    name: 'third-party-notices',
    generateBundle(_options, bundle) {
      const dirs = new Set()
      for (const chunk of Object.values(bundle)) {
        for (const id of Object.keys(chunk.modules || {})) {
          const d = packageDir(id)
          if (d) dirs.add(d)
        }
      }
      // A package the app imports itself counts even when the bundler folded it away (a wrapper that only re-exports).
      for (const id of this.getModuleIds()) {
        const d = packageDir(id)
        const info = d && this.getModuleInfo(id)
        if (info && info.importers.some((i) => !packageDir(i))) dirs.add(d)
      }
      mkdirSync(RECORDS, { recursive: true })
      const file = join(RECORDS, `${name}.json`)
      const before = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
      // A build can emit several bundles (a page and its workers); keep them all, but start fresh each build.
      const seen = globalThis.__noticesSeen ?? (globalThis.__noticesSeen = new Set())
      const merged = seen.has(name) ? new Set([...before, ...dirs]) : dirs
      seen.add(name)
      writeFileSync(file, JSON.stringify([...merged].sort(), null, 1))
    }
  }
}

function lockfileProduction() {
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
  return Object.entries(lock.packages || {})
    .filter(([k, v]) => k.startsWith('node_modules/') && !v.dev && !v.devOptional)
    .map(([k]) => join(ROOT, k).replace(/\\/g, '/'))
}

function licenceText(dir) {
  const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)([.\-_]|$)/i.test(f)).sort()
  return files.map((f) => readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n').trim()).join('\n\n')
}

function licenceName(pkg) {
  if (typeof pkg.license === 'string') return pkg.license
  if (pkg.license && pkg.license.type) return pkg.license.type
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type || l).join(' OR ')
  return 'not stated'
}

function main() {
  const out = resolve(ROOT, process.argv[2] || 'out/THIRD-PARTY-NOTICES.txt')
  const own = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const dirs = new Set(lockfileProduction())
  if (existsSync(RECORDS)) for (const f of readdirSync(RECORDS)) if (f.endsWith('.json')) for (const d of JSON.parse(readFileSync(join(RECORDS, f), 'utf8'))) dirs.add(d)

  const entries = new Map()
  const missing = []
  for (const dir of dirs) {
    if (!existsSync(join(dir, 'package.json'))) continue
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    if (!pkg.name || pkg.name === own.name) continue
    const key = `${pkg.name}@${pkg.version}`
    if (entries.has(key)) continue
    // A package that ships no licence file: the project's own text, kept in licenses/<name>.txt (see licenses/README.txt).
    const kept = join(ROOT, 'licenses', `${pkg.name.replace('/', '__')}.txt`)
    const text = licenceText(dir) || (existsSync(kept) ? readFileSync(kept, 'utf8').replace(/\r\n/g, '\n').trim() : '')
    if (!text) missing.push(`${key} (${licenceName(pkg)})`)
    const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || pkg.homepage || ''
    const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name || ''
    entries.set(key, { name: pkg.name, version: pkg.version, licence: licenceName(pkg), repo, text, author })
  }

  const list = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name))
  const lines = [
    `${own.productName || own.name} ${own.version}: third-party notices`,
    '',
    `${own.productName || own.name} includes the open-source packages below. Each is listed with its licence as its authors ship it.`,
    'Electron and Chromium have their own files beside the program (LICENSE.electron.txt or LICENSE, and LICENSES.chromium.html).',
    '',
    ...list.map((e) => `- ${e.name} ${e.version} (${e.licence})`),
    ''
  ]
  for (const e of list) {
    lines.push('='.repeat(78), `${e.name} ${e.version}`, `Licence: ${e.licence}`)
    if (e.repo) lines.push(`Source: ${e.repo.replace(/^git\+/, '')}`)
    lines.push('', e.text || `(The package carries no licence file. Its package.json states the licence: ${e.licence}${e.author ? `; author: ${e.author}` : ''}.)`, '')
  }
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, lines.join('\n'))
  console.log(`third-party notices: ${list.length} packages -> ${out}`)
  if (missing.length) console.log(`  without a licence file (licence named in package.json only): ${missing.join(', ')}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
