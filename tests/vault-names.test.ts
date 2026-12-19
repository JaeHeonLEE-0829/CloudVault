import { describe, expect, it } from 'vitest'
import {
  EXECUTABLE_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, THUMB_SMALL_CSS, THUMB_LARGE_CSS,
  MOTION_MAX_BYTES, extensionOf, motionKind, fromXName, fromXPath, isExecutableName, showsOnX, thumbKind, toXName, xPathOf, xRootOf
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
    // v13.16: the hover preview plays a webm or a gif of up to MOTION_MAX_BYTES.
    expect(motionKind('a.WEBM', 10)).toBe('video')
    expect(motionKind('a.gif', MOTION_MAX_BYTES)).toBe('image')
    for (const [n, s] of [['a.webm', 0], ['a.webm', MOTION_MAX_BYTES + 1], ['a.mp4', 10], ['a.webp', 10]] as const) expect(motionKind(n, s)).toBeNull()
    // v13.16: what only ffmpeg decodes is a picture too; camera RAW has no thumbnail.
    for (const n of ['a.svg', 'a.PSD', 'a.tga']) expect(thumbKind(n)).toBe('image')
    for (const n of ['a.cr2', 'a.pdf', 'a.mid', 'a.ts', 'a']) expect(thumbKind(n)).toBeNull()
    // v13.18: music may carry its cover.
    for (const n of ['a.mp3', 'a.FLAC', 'a.m4a', 'a.opus']) expect(thumbKind(n)).toBe('audio')
  })

  // What the drive shows for a character Windows forbids in a name: the private-use character U+F000 + its code.
  const x = (c: string): string => String.fromCharCode(0xf000 + c.charCodeAt(0))

  it('gives a name the drive shows under another one its name there (v13 A1)', () => {
    // Measured on rclone 1.76 + WinFsp: | ? * : < > (the ledger), then " and the control characters.
    for (const c of ['<', '>', ':', '"', '|', '?', '*']) expect(toXName(`a${c}b`), c).toBe(`a${x(c)}b`)
    expect(toXName('a|b')).toBe(`a${String.fromCharCode(0xf07c)}b`)
    expect(toXName('what?.txt')).toBe(`what${String.fromCharCode(0xf03f)}.txt`)
    expect(toXName('q"uote')).toBe(`q${String.fromCharCode(0xf022)}uote`)
    for (let code = 1; code <= 0x1f; code++) {
      const c = String.fromCharCode(code)
      expect(toXName(`a${c}b`), `U+${code.toString(16)}`).toBe(`a${String.fromCharCode(0xf000 + code)}b`)
    }
    expect(toXName('<<a>>|?*')).toBe(['<', '<'].map(x).join('') + 'a' + ['>', '>', '|', '?', '*'].map(x).join(''))
    // Every other name shows as it is.
    for (const n of ['사진.jpg', 'a b', '.hidden', 'a..b', 'console.txt', 'COM10', 'a#b&c', 'ｆｕｌｌ？', '␁']) expect(toXName(n), n).toBe(n)
  })

  it('still refuses the names the app does not follow onto the drive', () => {
    for (const n of ['', 'a\\b', 'a\u0000b', 'a\u007f', '끝 ', '메모.txt.', 'CON', 'con.txt', 'Nul.tar.gz', 'COM1', 'lpt9.log', 'a|b ', 'a?.'])
      expect(toXName(n), JSON.stringify(n)).toBeNull()
    // A name that already holds what the drive shows for another character: the drive would read it back as that one.
    for (const c of ['|', '?', '"', '\\', '\u0001']) expect(toXName(`a${x(c)}b`), c).toBeNull()
    // Private-use characters the drive does not use stay ordinary characters.
    expect(toXName(`a${x('A')}b`)).toBe(`a${x('A')}b`)
  })

  it('reads a name of the drive back into the vault name', () => {
    for (const n of ['a|b', 'what?.txt', 'q"uote', '<a>:*', 'ctl\u0001\u001fx', '사진.jpg', 'a b']) expect(fromXName(toXName(n) as string), n).toBe(n)
    // What the drive shows for '\' is read back too, though the app never asks for such a name.
    expect(fromXName(`back${x('\\')}slash`)).toBe('back\\slash')
    // Nothing else changes: other private-use characters, fullwidth forms, control pictures.
    for (const n of [`a${x('A')}b`, 'ｆｕｌｌ？', '␁x', 'plain.txt', '']) expect(fromXName(n), n).toBe(n)
    expect(fromXPath(`d${x('|')}e\\n${x('?')}w.txt`)).toBe('d|e/n?w.txt')
    expect(fromXPath(`\\a\\b${x(':')}c\\`)).toBe('a/b:c')
    expect(fromXPath('')).toBe('')
  })

  it('checks every segment of a vault path', () => {
    expect(showsOnX('사진/2024/a.jpg')).toBe(true)
    expect(showsOnX('')).toBe(false)
    // Mapped names show (v13); the still-refused ones do not.
    expect(showsOnX('a:b/c.jpg')).toBe(true)
    expect(showsOnX('fold|er/what?.png')).toBe(true)
    expect(showsOnX('끝 /c.jpg')).toBe(false)
    expect(showsOnX('a/con/c.jpg')).toBe(false)
    expect(showsOnX('a\\b/c.jpg')).toBe(false)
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
    expect(xPathOf('X:', '끝 /c.jpg')).toBeNull()
    expect(xPathOf('C:\\mnt', 'a.jpg')).toBeNull()
  })

  it('the X: path of a mapped name is the name the drive shows (v13 A1)', () => {
    expect(xPathOf('X:', 'a:b/c.jpg')).toBe(`X:\\a${x(':')}b\\c.jpg`)
    expect(xPathOf('X:', 'fold|er/what?.png')).toBe(`X:\\fold${x('|')}er\\what${x('?')}.png`)
    expect(xPathOf('q:', 'd|e')).toBe(`Q:\\d${String.fromCharCode(0xf07c)}e`)
    expect(xPathOf('X:', 'a/con.txt')).toBeNull()
    expect(xPathOf('X:', 'a\\b')).toBeNull()
  })

  it('names the top of the drive', () => {
    expect(xRootOf('x')).toBe('X:\\')
    expect(xRootOf('X:')).toBe('X:\\')
    expect(xRootOf('y:\\')).toBe('Y:\\')
    expect(xRootOf('C:\\mnt')).toBeNull()
    expect(xRootOf('')).toBeNull()
  })
})
