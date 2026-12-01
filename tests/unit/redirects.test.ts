import { describe, expect, it } from 'vitest'
import { MOVED } from '@/lib/redirects'

describe('moved addresses (slice 57)', () => {
  it('sends every old planner address to its Projects equivalent, permanently', () => {
    const map = Object.fromEntries(MOVED.map((r) => [r.source, r.destination]))
    expect(map['/conta/eventos']).toBe('/conta/projectos')
    expect(map['/conta/eventos/:path*']).toBe('/conta/projectos/:path*')
    expect(map['/admin/tipos-de-evento']).toBe('/admin/modelos')
    expect(MOVED.every((r) => r.permanent)).toBe(true)
  })
})
