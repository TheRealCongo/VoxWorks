/**
 * Renders build/icon.svg into the app icons: build/icon.png (512) and build/icon.ico (16 to 256).
 * Uses the Electron in node_modules, so the SVG renders exactly as Chromium draws it (Barlow Semi Condensed from
 * @fontsource is loaded for any text an SVG uses). The shipped icons come ready-made from the Works branding set
 * (voxworks.svg, voxworks.ico, voxworks-256.png); this is only for a new SVG.
 * Usage: npm run icon (on Linux without a display: xvfb-run -a npm run icon)
 */
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

/** An ICO whose frames are PNGs (Windows Vista and later). */
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(pngs.length, 4)
  let offset = head.length
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i
    head[e] = size >= 256 ? 0 : size
    head[e + 1] = size >= 256 ? 0 : size
    head.writeUInt16LE(1, e + 4)
    head.writeUInt16LE(32, e + 6)
    head.writeUInt32LE(data.length, e + 8)
    head.writeUInt32LE(offset, e + 12)
    offset += data.length
  })
  return Buffer.concat([head, ...pngs.map((p) => p.data)])
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  try {
    const font = fs.readFileSync(path.join(root, 'node_modules/@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-700-normal.woff2')).toString('base64')
    const svg = fs
      .readFileSync(path.join(root, 'build/icon.svg'), 'utf8')
      .replace('<defs>', `<defs><style>@font-face{font-family:'Barlow Semi Condensed';font-weight:700;src:url(data:font/woff2;base64,${font}) format('woff2')}</style>`)
    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
    await win.loadURL('about:blank')
    const sizes = [...ICO_SIZES, 512]
    const out = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image()
      img.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}'
      await img.decode()
      const result = {}
      for (const n of ${JSON.stringify(sizes)}) {
        const c = document.createElement('canvas')
        c.width = c.height = n
        c.getContext('2d').drawImage(img, 0, 0, n, n)
        result[n] = c.toDataURL('image/png').split(',')[1]
      }
      return result
    })()`)
    const png = (n) => Buffer.from(out[n], 'base64')
    fs.writeFileSync(path.join(root, 'build/icon.png'), png(512))
    fs.writeFileSync(path.join(root, 'build/icon.ico'), ico(ICO_SIZES.map((size) => ({ size, data: png(size) }))))
    console.log('wrote build/icon.png and build/icon.ico')
  } catch (e) {
    console.error(e)
    process.exitCode = 1
  }
  app.quit()
})
