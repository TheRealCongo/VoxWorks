import type { ScribeApi } from '../shared/api'

declare global {
  interface Window {
    scribe: ScribeApi
  }
}

export {}
