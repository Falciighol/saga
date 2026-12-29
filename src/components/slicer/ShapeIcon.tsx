import { shapePath, type EnvelopePoint } from '../../lib/envelope'

/** An envelope's shape, small enough for a pad, a button or a menu. */
export function ShapeIcon({ points, size = 16 }: { points: EnvelopePoint[]; size?: number }) {
  const path = shapePath(points, 14, 10)
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <g transform="translate(1 3)">
        <path d={`${path}V10H0Z`} fill="currentColor" opacity="0.25" />
        <path d={path} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  )
}
