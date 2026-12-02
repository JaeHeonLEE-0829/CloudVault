import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('app icon', () => {
  it('build/icon.ico holds the nine square sizes from 16 to 256, and the installer uses it', () => {
    const ico = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.ico'))
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1])
    const count = ico.readUInt16LE(4)
    const sizes: number[] = []
    for (let i = 0; i < count; i++) {
      // ICONDIRENTRY: width/height bytes at 6 + 16 * i (0 means 256)
      const w = ico[6 + 16 * i] || 256
      const h = ico[7 + 16 * i] || 256
      expect(w).toBe(h)
      sizes.push(w)
    }
    expect(sizes.sort((a, b) => a - b)).toEqual([16, 20, 24, 32, 40, 48, 64, 128, 256])
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
    expect(pkg.build.win.icon).toBe('build/icon.ico')
  })
})
