/** The six Works apps (WORKS-IDENTITY.md): the spine's switcher and the Ctrl K list read this one list. */
export interface WorksApp {
  /** The lowercase Works name: the --open argument of BaseWorks. */
  id: string
  name: string
  /** Two letters on the switcher button. */
  code: string
  colour: string
}

export const WORKS_APPS: readonly WorksApp[] = [
  { id: 'baseworks', name: 'BaseWorks', code: 'Ba', colour: '#F5B400' },
  { id: 'clipworks', name: 'ClipWorks', code: 'Cl', colour: '#7C4DFF' },
  { id: 'roadworks', name: 'RoadWorks', code: 'Ro', colour: '#0FA3A0' },
  { id: 'voxworks', name: 'VoxWorks', code: 'Vo', colour: '#FF6A13' },
  { id: 'capworks', name: 'CapWorks', code: 'Ca', colour: '#1F7FFF' },
  { id: 'leafworks', name: 'LeafWorks', code: 'Le', colour: '#23A55A' }
]

/** This app. */
export const SELF_APP_ID = 'voxworks'

/** What the switcher says when no other Works app can be started from here (run from source, or BaseWorks isn't installed). */
export const NO_SWITCH_TEXT = 'Install BaseWorks to switch apps'

/** Per app: could the switcher start it from here? */
export type AppsAvailable = Record<string, boolean>
