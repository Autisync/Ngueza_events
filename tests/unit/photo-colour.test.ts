import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HEX_COLOUR, dominantColour, photoColour, photoGround } from '@/lib/photo-colour'

/**
 * Slice 79 (V7): a photograph's dominant colour, read in the parceiro's
 * browser at upload and painted behind the image while it loads.
 */

/** An RGBA buffer: `n` pixels of each [r, g, b, a?] given. */
function pixels(...runs: [number, [number, number, number, number?]][]): Uint8ClampedArray {
  const out: number[] = []
  for (const [n, [r, g, b, a = 255]] of runs) for (let i = 0; i < n; i++) out.push(r, g, b, a)
  return new Uint8ClampedArray(out)
}

describe('dominantColour', () => {
  it('returns the one colour of a flat image as #rrggbb', () => {
    expect(dominantColour(pixels([1024, [18, 102, 181]]))).toBe('#1266b5')
    expect(dominantColour(pixels([4, [255, 255, 255]]))).toBe('#ffffff')
    expect(dominantColour(pixels([4, [0, 0, 0]]))).toBe('#000000')
  })

  it('picks the fullest bin, not the average of the whole photo', () => {
    // 60% white wall, 40% dark red curtains: the average would be a pink
    // that is nowhere in the photo.
    const out = dominantColour(pixels([600, [250, 250, 248]], [400, [120, 10, 20]]))
    expect(out).toBe('#fafaf8')
  })

  it('averages the pixels inside the winning bin', () => {
    // 200 and 210 share a bin (200 >> 5 = 210 >> 5 = 6): the answer is their mean.
    expect(dominantColour(pixels([3, [200, 40, 40]], [1, [210, 40, 40]], [2, [0, 0, 255]]))).toBe('#cb2828')
  })

  it('skips pixels under half opacity, and answers null when nothing is left', () => {
    expect(dominantColour(pixels([10, [255, 0, 0, 0]], [2, [0, 0, 255]]))).toBe('#0000ff')
    expect(dominantColour(pixels([10, [255, 0, 0, 127]]))).toBeNull()
    expect(dominantColour(new Uint8ClampedArray(0))).toBeNull()
  })

  it('breaks a tie towards the bin filled first, so the same photo always gives the same colour', () => {
    expect(dominantColour(pixels([5, [10, 200, 10]], [5, [200, 10, 10]]))).toBe('#0ac80a')
    expect(dominantColour(pixels([5, [200, 10, 10]], [5, [10, 200, 10]]))).toBe('#c80a0a')
  })

  it('always answers something the database accepts (0076: ^#[0-9a-f]{6}$)', () => {
    let seed = 7
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % 256
    for (let t = 0; t < 50; t++) {
      const px = new Uint8ClampedArray(32 * 32 * 4).map((_, i) => (i % 4 === 3 ? 255 : rand()))
      expect(dominantColour(px)).toMatch(HEX_COLOUR)
    }
  })
})

describe('photoColour: the gate before the database and before the page', () => {
  it('keeps a lowercase #rrggbb', () => {
    expect(photoColour('#1266b5')).toBe('#1266b5')
  })
  it('drops anything else, since the value lands in a style attribute', () => {
    for (const bad of ['#1266B5', '#fff', '1266b5', '#1266b5;', '#1266b5 ', 'red', 'url(x)',
      '#1266b5;background:url(https://x)', '', null, undefined, 0x1266b5, {}]) {
      expect(photoColour(bad), String(bad)).toBeNull()
    }
  })
})

describe('photoGround', () => {
  it('sets --foto-cor for a valid colour', () => {
    expect(photoGround('#0b4f8f')).toEqual({ '--foto-cor': '#0b4f8f' })
  })
  it('sets nothing at all otherwise, so the module\'s fallback ground shows', () => {
    expect(photoGround(null)).toBeUndefined()
    expect(photoGround(undefined)).toBeUndefined()
    expect(photoGround('#ff0000;color:red')).toBeUndefined()
  })
})

// Budget (plan §5 V7): the colour code ships in the painel photo route's
// upload chunk only. No visitor page or component is a client module
// that pulls it in; server components read photoColour/photoGround and
// send none of it to the browser.
describe('where the colour code runs', () => {
  const root = new URL('../../', import.meta.url).pathname
  const files = (dir: string): string[] => readdirSync(join(root, dir)).flatMap((f) => {
    const p = join(dir, f)
    return statSync(join(root, p)).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : []
  })
  const clientImporters = files('app').filter((f) => {
    const src = readFileSync(join(root, f), 'utf8')
    return /^['"]use client['"]/m.test(src) && src.includes('@/lib/photo-colour')
  })

  it('only PhotoUpload, a client component on the painel photo route, imports it', () => {
    expect(clientImporters).toEqual(['app/painel/[providerId]/fotos/PhotoUpload.tsx'])
  })

  it('PhotoUpload sends the colour beside the object key and nothing heavier', () => {
    const src = readFileSync(join(root, 'app/painel/[providerId]/fotos/PhotoUpload.tsx'), 'utf8')
    expect(src).toMatch(/JSON\.stringify\(\{ providerId, externalId: objectId, dominantColour: colour \?\? undefined \}\)/)
    // A 32×32 copy is all that is read; never the full-size canvas.
    expect(src).toMatch(/getImageData\(0, 0, 32, 32\)/)
  })
})

// Review finding (slice 79): the colour is cosmetic and the photograph is
// already in storage when the record step runs, so a malformed colour of
// any type is dropped and the photograph is still recorded.
describe('POST /api/painel/foto record body', async () => {
  const { recordBody } = await import('@/app/api/painel/foto/body')
  const base = { providerId: '0c8f2a4e-5b7d-4e1f-9a3c-2d6b8e0f1a24', externalId: 'p/abc.jpg' }

  it('keeps a lowercase #rrggbb', () => {
    const r = recordBody.safeParse({ ...base, dominantColour: '#0b4f8f' })
    expect(r.success && r.data.dominantColour).toBe('#0b4f8f')
  })

  it.each([
    ['absent', undefined],
    ['null', null],
    ['a number', 0x0b4f8f],
    ['an object', { r: 1 }],
    ['a string longer than 32 characters', '#0b4f8f'.repeat(6)],
    ['upper case', '#0B4F8F'],
    ['a CSS injection', 'red;background:url(//x)'],
  ])('drops a colour that is %s and still accepts the photograph', (_, dominantColour) => {
    const r = recordBody.safeParse({ ...base, dominantColour })
    expect(r.success).toBe(true)
    expect(r.success && r.data.dominantColour).toBeNull()
  })

  it('still refuses a body without a valid provider or object key', () => {
    expect(recordBody.safeParse({ ...base, providerId: 'x', dominantColour: '#0b4f8f' }).success).toBe(false)
    expect(recordBody.safeParse({ providerId: base.providerId, dominantColour: '#0b4f8f' }).success).toBe(false)
  })
})
