import { describe, expect, it } from 'vitest'
import { OPEN_TEXT, openFailed, openTarget, openTargetChecked, revealTarget } from '../src/main/vault/open'

describe('openTarget', () => {
  it('an executable is refused first, even with X: away', () => {
    expect(openTarget({ path: '도구/SETUP.EXE', mounted: false, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.executable('X:') })
    expect(openTarget({ path: 'a.lnk', mounted: true, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.executable('X:') })
  })

  it("X: not this app's mount → notConnected", () => {
    expect(openTarget({ path: '문서/a.txt', mounted: false, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.notConnected('X:') })
  })

  it('a name or a parent folder the app does not follow onto X: → nameDiffers (v13: only the still-refused names)', () => {
    for (const path of ['con.txt', '끝 /a.txt', 'a./b.txt', 'a\\b.txt']) {
      expect(openTarget({ path, mounted: true, mountPoint: 'X:' })).toEqual({ refused: OPEN_TEXT.nameDiffers('X:') })
    }
  })

  it('otherwise the X: path with the configured letter', () => {
    expect(openTarget({ path: '문서/a.txt', mounted: true, mountPoint: 'Y:' })).toEqual({ xPath: String.raw`Y:\문서\a.txt` })
  })

  it('a name with a character Windows forbids opens by the name X: shows for it (v13 A1)', () => {
    const bar = String.fromCharCode(0xf07c)
    const what = String.fromCharCode(0xf03f)
    const colon = String.fromCharCode(0xf03a)
    expect(openTarget({ path: 'a:b.txt', mounted: true, mountPoint: 'X:' })).toEqual({ xPath: `X:\\a${colon}b.txt` })
    expect(openTarget({ path: 'x?/a.txt', mounted: true, mountPoint: 'X:' })).toEqual({ xPath: `X:\\x${what}\\a.txt` })
    expect(openTarget({ path: 'fold|er/pic.png', mounted: true, mountPoint: 'y' })).toEqual({ xPath: `Y:\\fold${bar}er\\pic.png` })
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
    expect(openTarget({ path: 'aux.txt', mounted: true, mountPoint: 'Y:' })).toEqual({
      refused: '이 이름은 Y: 에서 다르게 보여 앱에서 열 수 없습니다. 내려받기를 써 주세요.'
    })
  })
})

describe('openTargetChecked: nothing is handed to Windows unless the mapped path is on the drive (v13 A1)', () => {
  const asked: string[] = []
  const exists = (yes: boolean) => async (p: string): Promise<boolean> => {
    asked.push(p)
    return yes
  }

  it('a path that is there is the target', async () => {
    asked.length = 0
    expect(await openTargetChecked({ path: '문서/a?b.txt', mounted: true, mountPoint: 'X:' }, exists(true))).toEqual({
      xPath: `X:\\문서\\a${String.fromCharCode(0xf03f)}b.txt`
    })
    expect(asked).toEqual([`X:\\문서\\a${String.fromCharCode(0xf03f)}b.txt`])
  })

  it('a path that is not there is told, with the letter', async () => {
    expect(await openTargetChecked({ path: '문서/a.txt', mounted: true, mountPoint: 'y:' }, exists(false))).toEqual({
      refused: 'Y: 에서 이 항목을 찾지 못했습니다. 새로 고친 뒤 다시 해 보거나 내려받기를 써 주세요.'
    })
    expect(OPEN_TEXT.notFound('X:')).toBe('X: 에서 이 항목을 찾지 못했습니다. 새로 고친 뒤 다시 해 보거나 내려받기를 써 주세요.')
  })

  it('a refusal is given without looking at the drive', async () => {
    asked.length = 0
    expect(await openTargetChecked({ path: 'a.exe', mounted: true, mountPoint: 'X:' }, exists(true))).toEqual({ refused: OPEN_TEXT.executable('X:') })
    expect(await openTargetChecked({ path: 'a.txt', mounted: false, mountPoint: 'X:' }, exists(true))).toEqual({ refused: OPEN_TEXT.notConnected('X:') })
    expect(await openTargetChecked({ path: 'con.txt', mounted: true, mountPoint: 'X:' }, exists(true))).toEqual({ refused: OPEN_TEXT.nameDiffers('X:') })
    expect(asked).toEqual([])
  })
})

describe('revealTarget: show in Explorer (v13 A2)', () => {
  const yes = async (): Promise<boolean> => true
  const no = async (): Promise<boolean> => false

  it('an item is selected in its folder; a folder asked to be opened, and the top, are opened', async () => {
    expect(await revealTarget({ path: '사진/a.jpg', openFolder: false, mounted: true, mountPoint: 'X:' }, yes)).toEqual({ select: 'X:\\사진\\a.jpg' })
    expect(await revealTarget({ path: '사진', openFolder: false, mounted: true, mountPoint: 'X:' }, yes)).toEqual({ select: 'X:\\사진' })
    expect(await revealTarget({ path: '사진', openFolder: true, mounted: true, mountPoint: 'X:' }, yes)).toEqual({ open: 'X:\\사진' })
    expect(await revealTarget({ path: '', openFolder: false, mounted: true, mountPoint: 'x' }, yes)).toEqual({ open: 'X:\\' })
    expect(await revealTarget({ path: '', openFolder: true, mounted: true, mountPoint: 'X:' }, yes)).toEqual({ open: 'X:\\' })
  })

  it('an executable is shown like anything else, and a mapped name by the name the drive shows', async () => {
    expect(await revealTarget({ path: '도구/setup.exe', openFolder: false, mounted: true, mountPoint: 'X:' }, yes)).toEqual({ select: 'X:\\도구\\setup.exe' })
    expect(await revealTarget({ path: 'a|b/c.txt', openFolder: false, mounted: true, mountPoint: 'X:' }, yes)).toEqual({
      select: `X:\\a${String.fromCharCode(0xf07c)}b\\c.txt`
    })
  })

  it('refusals are the texts of opening: not connected, a name not followed, not found', async () => {
    expect(await revealTarget({ path: 'a.txt', openFolder: false, mounted: false, mountPoint: 'X:' }, yes)).toEqual({ refused: OPEN_TEXT.notConnected('X:') })
    expect(await revealTarget({ path: '', openFolder: true, mounted: false, mountPoint: 'X:' }, yes)).toEqual({ refused: OPEN_TEXT.notConnected('X:') })
    expect(await revealTarget({ path: 'a/con.txt', openFolder: false, mounted: true, mountPoint: 'X:' }, yes)).toEqual({ refused: OPEN_TEXT.nameDiffers('X:') })
    expect(await revealTarget({ path: 'a.txt', openFolder: false, mounted: true, mountPoint: 'X:' }, no)).toEqual({ refused: OPEN_TEXT.notFound('X:') })
    // A mount point that is not a drive letter has no place for the top either.
    expect(await revealTarget({ path: '', openFolder: true, mounted: true, mountPoint: 'C:\\mnt' }, yes)).toEqual({ refused: OPEN_TEXT.nameDiffers('C:\\mnt') })
  })
})
