import { join, sep } from 'path'
import { describe, expect, it } from 'vitest'
import { availability, planOpen, type SwitchEnv } from '../../src/main/switcher'
import { WORKS_APPS } from '@shared/works'

const ROOT = join(sep, 'Works AppData')
const EXE = join(ROOT, 'VoxWorks', 'VoxWorks.exe')
const SIBLING = join(ROOT, 'ClipWorks', 'ClipWorks.exe')
const SUITE = join(ROOT, 'BaseWorks', 'BaseWorks.exe')

const env = (files: string[], suitePath: string | null = null): SwitchEnv => ({ execPath: EXE, suitePath, exists: (p) => files.includes(p) })

describe('the app switcher', () => {
  it('lists the six Works apps with their codes and colours', () => {
    expect(WORKS_APPS.map((a) => `${a.code} ${a.colour}`)).toEqual(['Ba #F5B400', 'Cl #7C4DFF', 'Ro #0FA3A0', 'Vo #FF6A13', 'Ca #1F7FFF', 'Le #23A55A'])
  })

  it('opens the app beside this one, on its own', () => {
    expect(planOpen('clipworks', env([SIBLING], SUITE))).toEqual({ exe: SIBLING, args: [] })
  })

  it('asks BaseWorks to open it when the exe is not beside this app', () => {
    expect(planOpen('clipworks', env([], SUITE))).toEqual({ exe: SUITE, args: ['--open', 'clipworks'] })
  })

  it('starts BaseWorks itself without --open when BaseWorks is the target', () => {
    expect(planOpen('baseworks', env([], SUITE))).toEqual({ exe: SUITE, args: [] })
  })

  it('has no way from source or without BaseWorks', () => {
    expect(planOpen('clipworks', env([]))).toBeNull()
  })

  it('does nothing for this app, and for an app that is not a Works app', () => {
    expect(planOpen('voxworks', env([SIBLING], SUITE))).toBeNull()
    expect(planOpen('notepad', env([SIBLING], SUITE))).toBeNull()
  })

  it('says per app whether it can be started from here', () => {
    expect(availability(env([SIBLING]))).toMatchObject({ clipworks: true, roadworks: false, voxworks: false })
    expect(availability(env([], SUITE))).toMatchObject({ clipworks: true, roadworks: true, leafworks: true, voxworks: false })
  })
})
