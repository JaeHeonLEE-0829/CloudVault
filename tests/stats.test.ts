import { describe, expect, it } from 'vitest'
import { toStats } from '../src/main/migration/queue'

describe('transfer stats', () => {
  it('never shows a file past 100%, though encryption makes the upload a little bigger than the file', () => {
    const s = toStats({ transferring: [{ name: 'a.png', percentage: 101, speed: 5, size: 4180 }] })
    expect(s.transferring).toEqual([{ name: 'a.png', percentage: 100, speed: 5, size: 4180 }])
  })
})
