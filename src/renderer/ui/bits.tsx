/** Small pieces of the Spine look: panes, toggles, tags, section heads. */
import type { ReactNode } from 'react'
import { useStore } from '../store'
import type { PageId } from '@shared/settings'

export function Pane({ page, id, title, head, children, width, className }: {
  page: PageId
  id: string
  title: string
  head?: ReactNode
  children: ReactNode
  width?: number
  className?: string
}): React.JSX.Element | null {
  const hidden = useStore((s) => (s.settings.hiddenPanes[page] ?? []).includes(id))
  if (hidden) return null
  return (
    <section className={`pane${width ? '' : ' grow'}${className ? ' ' + className : ''}`} style={width ? { width } : undefined} data-pane={id} aria-label={title}>
      <header className="pane-head">
        <span className="title">{title}</span>
        {head}
      </header>
      {children}
    </section>
  )
}

export function Toggle({ label, on, onChange, disabled, id }: { label: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean; id?: string }): React.JSX.Element {
  return (
    <button type="button" id={id} className={`toggle${on ? ' on' : ''}`} role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      <span>{label}</span>
      <span className="state">{on ? 'On' : 'Off'}</span>
    </button>
  )
}

export function Tag({ kind, children }: { kind?: 'acc' | 'ok' | 'warn' | 'off' | 'rec'; children: ReactNode }): React.JSX.Element {
  return <span className={`tag${kind ? ' ' + kind : ''}`}>{children}</span>
}

export function SectionHead({ children, right }: { children: ReactNode; right?: ReactNode }): React.JSX.Element {
  return (
    <div className="section-head">
      <span>{children}</span>
      <span className="grow" />
      {right}
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="empty">{children}</div>
}
