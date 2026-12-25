import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_TTL_MS, clearMemo, memo } from '@/lib/memo'

// The per-instance memo for public page data (slice 76).
describe('memo', () => {
  beforeEach(() => clearMemo())

  it('answers from memory inside the window, then reads again', async () => {
    let t = 0
    let reads = 0
    const read = async () => ++reads
    expect(await memo('k', 1000, read, () => t)).toBe(1)
    t = 999
    expect(await memo('k', 1000, read, () => t)).toBe(1)
    t = 1000
    expect(await memo('k', 1000, read, () => t)).toBe(2)
  })

  it('never keeps an answer longer than five minutes', async () => {
    let t = 0
    let reads = 0
    const read = async () => ++reads
    await memo('k', 60 * 60 * 1000, read, () => t)
    t = MAX_TTL_MS - 1
    expect(await memo('k', 60 * 60 * 1000, read, () => t)).toBe(1)
    t = MAX_TTL_MS
    expect(await memo('k', 60 * 60 * 1000, read, () => t)).toBe(2)
    expect(MAX_TTL_MS).toBe(300_000)
  })

  it('keeps keys apart: a new day is a new entry', async () => {
    expect(await memo('free:2026-12-26', 1000, async () => 'sat 26', () => 0)).toBe('sat 26')
    expect(await memo('free:2027-01-02', 1000, async () => 'sat 2', () => 0)).toBe('sat 2')
  })

  it('shares one read between concurrent callers', async () => {
    let reads = 0
    let release!: (v: number) => void
    const read = () => { reads++; return new Promise<number>((r) => { release = r }) }
    const a = memo('k', 1000, read, () => 0)
    const b = memo('k', 1000, read, () => 0)
    release(7)
    expect(await Promise.all([a, b])).toEqual([7, 7])
    expect(reads).toBe(1)
  })

  it('does not keep a failed read', async () => {
    let reads = 0
    const flaky = async () => { reads++; if (reads === 1) throw new Error('db down'); return 'ok' }
    await expect(memo('k', 1000, flaky, () => 0)).rejects.toThrow('db down')
    await new Promise((r) => setTimeout(r, 0))
    expect(await memo('k', 1000, flaky, () => 1)).toBe('ok')
    expect(reads).toBe(2)
  })

  it('a zero window reads every time', async () => {
    let reads = 0
    await memo('k', 0, async () => ++reads, () => 0)
    expect(await memo('k', 0, async () => ++reads, () => 0)).toBe(2)
  })
})
