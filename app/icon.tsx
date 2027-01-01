import { ImageResponse } from 'next/og'
import { SYMBOL } from './Logo'

export const size = { width: 512, height: 512 }
export const contentType = 'image/png'

// Generated at build time rather than a checked-in PNG: the logo's symbol
// (app/Logo.tsx), no image-editing round trip for a colour tweak. Blue and white only,
// per CLAUDE.md.
export default function Icon() {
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
          borderRadius: 96,
        }}
      >
        <svg width="256" height="256" viewBox={`0 0 ${SYMBOL.size} ${SYMBOL.size}`}>
          <path fill="#ffffff" d={SYMBOL.first} />
          <path fill="#8fc4f8" d={SYMBOL.second} />
        </svg>
      </div>
    ),
    { ...size },
  )
}
