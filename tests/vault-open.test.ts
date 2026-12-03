import { describe, expect, it } from 'vitest'
import { OPEN_TEXT, openFailed, openTarget } from '../src/main/vault/open'

describe('openTarget', () => {
  it('an executable is refused first, even with X: away', () => {
    expect(openTarget({ path: '도구/SETUP.EXE', mounted: false, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.executable })
    expect(openTarget({ path: 'a.lnk', mounted: true, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.executable })
  })

  it("X: not this app's mount → notConnected", () => {
    expect(openTarget({ path: '문서/a.txt', mounted: false, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.notConnected })
  })

  it('a name or a parent folder X: shows differently → nameDiffers', () => {
    for (const path of ['a:b.txt', 'x?/a.txt', 'con.txt']) {
      expect(openTarget({ path, mounted: true, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.nameDiffers })
    }
  })

  it('otherwise the X: path with the configured letter', () => {
    expect(openTarget({ path: '문서/a.txt', mounted: true, mountPoint: 'Y:' })).toEqual({ xPath: String.raw`Y:\문서\a.txt` })
  })

  it('words the failure', () => {
    expect(openFailed('x')).toBe('열지 못했습니다: x')
  })
})
