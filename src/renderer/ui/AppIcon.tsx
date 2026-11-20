/**
 * The VoxWorks icon, drawn from the same geometry as build/icon.svg (the "VW" monogram and a voice level meter on the
 * VoxWorks orange tile). Its colors are fixed (ICON): themes and the accent never change it.
 */
import { useId } from 'react'
import { ICON } from '@shared/theme'

const TILE = 'M112,0 H400 A112,112 0 0 1 512,112 V400 A112,112 0 0 1 400,512 H112 A112,112 0 0 1 0,400 V112 A112,112 0 0 1 112,0 Z'
/** The level meter's bars: x and height, centred on y = 404. */
const BARS: [number, number][] = [
  [123, 14], [151, 30], [179, 48], [207, 26], [235, 56], [263, 36], [291, 20], [319, 44], [347, 28], [375, 14]
]

export function AppIcon({ size = 32, title = 'VoxWorks' }: { size?: number; title?: string }): React.JSX.Element {
  const id = 'ic' + useId().replace(/[^\w-]/g, '')
  return (
    <svg className="app-icon" viewBox="0 0 512 512" width={size} height={size} role="img" aria-label={title} data-icon="voxworks">
      <defs>
        <linearGradient id={`${id}-hl`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.16" />
          <stop offset="0.55" stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="1" stopColor="#000000" stopOpacity="0.12" />
        </linearGradient>
      </defs>
      <path className="tile" d={TILE} fill={ICON.tile} />
      <path d={TILE} fill={`url(#${id}-hl)`} />
      <g className="mark" fill="none" stroke={ICON.mark} strokeWidth="34" strokeLinejoin="round" strokeLinecap="round">
        <path transform="translate(86,160)" d="M8,17 L75,175 L142,17" />
        <path transform="translate(250,160)" d="M10,17 L56,175 L88,72 L120,175 L166,17" />
      </g>
      {size >= 24 && (
        <g fill={ICON.mark}>
          {BARS.map(([x, h]) => (
            <rect key={x} x={x} y={404 - h / 2} width="14" height={h} rx="7" />
          ))}
        </g>
      )}
    </svg>
  )
}
