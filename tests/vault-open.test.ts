import { describe, expect, it } from 'vitest'
import { OPEN_TEXT, openFailed, openTarget } from '../src/main/vault/open'

describe('openTarget', () => {
  it('an executable is refused first, even with X: away', () => {
    expect(openTarget({ path: '도구/SETUP.EXE', mounted: false, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.executable('X:') })
    expect(openTarget({ path: 'a.lnk', mounted: true, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.executable('X:') })
  })

  it("X: not this app's mount → notConnected", () => {
    expect(openTarget({ path: '문서/a.txt', mounted: false, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.notConnected('X:') })
  })

  it('a name or a parent folder X: shows differently → nameDiffers', () => {
    for (const path of ['a:b.txt', 'x?/a.txt', 'con.txt']) {
      expect(openTarget({ path, mounted: true, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.nameDiffers('X:') })
    }
  })

  it('otherwise the X: path with the configured letter', () => {
    expect(openTarget({ path: '문서/a.txt', mounted: true, mountPoint: 'Y:' })).toEqual({ xPath: String.raw`Y:\문서\a.txt` })
  })

  it('words the failure', () => {
    expect(openFailed('x')).toBe('열지 못했습니다: x')
  })
})

describe('the refusal texts name the drive by its letter (spec 2.5 A46)', () => {
  it('with X: they are the sentences of v11, character for character', () => {
    expect(OPEN_TEXT.executable('X:')).toBe('실행 파일은 앱에서 열지 않습니다. 내려받거나 탐색기의 X: 에서 열어 주세요.')
    expect(OPEN_TEXT.notConnected('X:')).toBe('X: 가 연결되어 있지 않아 열 수 없습니다. 내려받기를 쓰거나 위에서 X: 를 연결해 주세요.')
    expect(OPEN_TEXT.nameDiffers('X:')).toBe('이 이름은 X: 에서 다르게 보여 앱에서 열 수 없습니다. 내려받기를 써 주세요.')
  })

  it('openTarget puts the configured letter into each, however settings.json spells it', () => {
    expect(openTarget({ path: 'a.exe', mounted: true, mountPoint: 'y:\\' })).toEqual({
      refused: '실행 파일은 앱에서 열지 않습니다. 내려받거나 탐색기의 Y: 에서 열어 주세요.'
    })
    expect(openTarget({ path: 'a.txt', mounted: false, mountPoint: 'y' })).toEqual({
      refused: 'Y: 가 연결되어 있지 않아 열 수 없습니다. 내려받기를 쓰거나 위에서 Y: 를 연결해 주세요.'
    })
    expect(openTarget({ path: 'a:b.txt', mounted: true, mountPoint: 'Y:' })).toEqual({
      refused: '이 이름은 Y: 에서 다르게 보여 앱에서 열 수 없습니다. 내려받기를 써 주세요.'
    })
  })
})
