import { useEffect } from 'react'
import { findTheme, themeVars } from '@shared/theme'
import { closePopup, init, mark, openCommands } from './actions'
import { get, useStore } from './store'
import { EngineNotice, ToastView } from './ui/Bars'
import { Spine, StatusBar, Toolbar, TopBar } from './ui/Spine'
import { Capture } from './pages/Capture'
import { Library } from './pages/Library'
import { Plugins } from './pages/Plugins'
import { Review } from './pages/Review'
import { Share } from './pages/Share'
import { Popups } from './popups/Popups'

function useTheme(): void {
  const { themeId, accent, customThemes } = useStore((s) => s.settings)
  useEffect(() => {
    const vars = themeVars(findTheme(themeId, customThemes), accent)
    const root = document.documentElement
    for (const [k, v] of Object.entries(vars)) {
      if (k === 'color-scheme') root.style.colorScheme = v
      else root.style.setProperty(k, v)
    }
    root.dataset.theme = findTheme(themeId, customThemes).id
  }, [themeId, accent, customThemes])
}

export function App(): React.JSX.Element {
  const loaded = useStore((s) => s.loaded)
  const listsLoaded = useStore((s) => s.listsLoaded)
  const page = useStore((s) => s.page)
  useTheme()
  useEffect(() => {
    void init()
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'm') {
        e.preventDefault()
        void mark()
      } else if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (get().popup === 'commands') closePopup()
        else if (get().popup === null) openCommands()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div id="app" className={loaded ? '' : 'loading'} data-ready={listsLoaded ? '' : undefined}>
      <Spine />
      <TopBar />
      <Toolbar />
      <main id="page-root">
        <EngineNotice />
        {page === 'capture' && <Capture />}
        {page === 'library' && <Library />}
        {page === 'review' && <Review />}
        {page === 'share' && <Share />}
        {page === 'plugins' && <Plugins />}
      </main>
      <StatusBar />
      <Popups />
      <ToastView />
    </div>
  )
}
