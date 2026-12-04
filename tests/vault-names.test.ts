import { describe, expect, it } from 'vitest'
import {
  EXECUTABLE_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, THUMB_SMALL_CSS, THUMB_LARGE_CSS,
  changesOnX, extensionOf, isExecutableName, showsOnX, thumbKind, xPathOf
} from '../src/shared/vaultNames'

describe('vault names', () => {
  it('has the design sizes', () => {
    expect(THUMB_SMALL_CSS).toBe(32)
    expect(THUMB_LARGE_CSS).toBe(256)
  })

  it('takes the lower-cased text after the last dot', () => {
    expect(extensionOf('a.JPG')).toBe('jpg')
    expect(extensionOf('archive.tar.gz')).toBe('gz')
    expect(extensionOf('noext')).toBe('')
    expect(extensionOf('.exe')).toBe('exe')
    expect(extensionOf('a.')).toBe('')
  })

  it('knows executables, ignoring case', () => {
    expect(EXECUTABLE_EXTENSIONS).toContain('appref-ms')
    for (const e of EXECUTABLE_EXTENSIONS) {
      expect(isExecutableName(`x.${e}`)).toBe(true)
      expect(isExecutableName(`X.${e.toUpperCase()}`)).toBe(true)
    }
    expect(isExecutableName('x.appref-ms')).toBe(true)
    expect(isExecutableName('SETUP.EXE')).toBe(true)
    expect(isExecutableName('.exe')).toBe(true)
    expect(isExecutableName('a.txt')).toBe(false)
    expect(isExecutableName('exe')).toBe(false)
    expect(isExecutableName('a.exe.txt')).toBe(false)
  })

  it('knows the packaged-app and console types too', () => {
    for (const n of ['Setup.MSIX', 'a.appinstaller', 'help.chm', 'a.msixbundle', 'a.appx', 'a.appxbundle', 'a.application', 'a.msc', 'a.diagcab']) {
      expect(isExecutableName(n)).toBe(true)
    }
    expect(isExecutableName('a.docx')).toBe(false)
  })

  it('tells pictures from videos', () => {
    for (const e of IMAGE_EXTENSIONS) {
      expect(thumbKind(`a.${e}`)).toBe('image')
      expect(thumbKind(`A.${e.toUpperCase()}`)).toBe('image')
    }
    for (const e of VIDEO_EXTENSIONS) {
      expect(thumbKind(`a.${e}`)).toBe('video')
      expect(thumbKind(`A.${e.toUpperCase()}`)).toBe('video')
    }
    for (const n of ['a.svg', 'a.pdf', 'a.mp3', 'a']) expect(thumbKind(n)).toBeNull()
  })

  it('finds names X: shows differently', () => {
    for (const c of ['<', '>', ':', '"', '|', '?', '*', '\\']) expect(changesOnX(`a${c}b`), c).toBe(true)
    for (const n of ['a\u0001b', 'a\u007f', '끝 ', '메모.txt.', 'CON', 'con.txt', 'Nul.tar.gz', 'COM1', 'lpt9.log'])
      expect(changesOnX(n), n).toBe(true)
    for (const n of ['사진.jpg', 'a b', '.hidden', 'a..b', 'console.txt', 'COM10'])
      expect(changesOnX(n), n).toBe(false)
  })

  it('checks every segment of a vault path', () => {
    expect(showsOnX('사진/2024/a.jpg')).toBe(true)
    expect(showsOnX('')).toBe(false)
    expect(showsOnX('a:b/c.jpg')).toBe(false)
    expect(showsOnX('끝 /c.jpg')).toBe(false)
  })

  it('an empty segment is no path X: can show (B1)', () => {
    for (const p of ['a//b', 'a/', 'a/b/', '/a', '/', '//']) expect(showsOnX(p), JSON.stringify(p)).toBe(false)
    for (const p of ['a//b', 'a/', '/a']) expect(xPathOf('X:', p), JSON.stringify(p)).toBeNull()
    // The same names without the empty segment do show.
    for (const p of ['a/b', 'a']) expect(showsOnX(p), p).toBe(true)
  })

  it('maps a vault path to the X: drive', () => {
    expect(xPathOf('X:', '사진/2024/a.jpg')).toBe('X:\\사진\\2024\\a.jpg')
    expect(xPathOf('y:\\', 'a.jpg')).toBe('Y:\\a.jpg')
    expect(xPathOf('x', 'a.jpg')).toBe('X:\\a.jpg')
    expect(xPathOf('x:', 'a.jpg')).toBe('X:\\a.jpg')
    expect(xPathOf('X:\\', 'a.jpg')).toBe('X:\\a.jpg')
    expect(xPathOf('X:', '')).toBeNull()
    expect(xPathOf('X:', 'a:b/c.jpg')).toBeNull()
    expect(xPathOf('X:', '끝 /c.jpg')).toBeNull()
    expect(xPathOf('C:\\mnt', 'a.jpg')).toBeNull()
  })
})
