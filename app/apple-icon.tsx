import { ImageResponse } from 'next/og'
import { SYMBOL } from './Logo'

export const size = { width: 180, height: 180 }
export const contentType = 'image/png'

// iOS ignores manifest icons and wants its own apple-touch-icon, without
// a transparent background or rounded corners — Springboard applies its
// own mask.
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#0a56c4',
        }}
      >
        <svg width="90" height="90" viewBox={`0 0 ${SYMBOL.size} ${SYMBOL.size}`}>
          <path fill="#ffffff" d={SYMBOL.first} />
          <path fill="#8fc4f8" d={SYMBOL.second} />
        </svg>
      </div>
    ),
    { ...size },
  )
}
