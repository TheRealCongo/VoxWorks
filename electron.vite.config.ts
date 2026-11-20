import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { noticesPlugin } from './scripts/third-party-notices.mjs'

const shared = resolve(__dirname, 'src/shared')

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
    plugins: [noticesPlugin('main')],
    build: { externalizeDeps: true }
  },
  preload: {
    resolve: { alias: { '@shared': shared } },
    plugins: [noticesPlugin('preload')],
    build: { externalizeDeps: true }
  },
  renderer: {
    resolve: { alias: { '@shared': shared, '@renderer': resolve(__dirname, 'src/renderer') } },
    plugins: [react(), noticesPlugin('renderer')]
  }
})
