// The kind of a file by its name (v13 A4): the lists, their order, and that they agree with the thumbnail rule.
import { describe, expect, it } from 'vitest'
import { KIND_EXTENSIONS, KIND_LABEL, entryKind, fileKind, type FileKind } from '../src/shared/fileKinds'
import { EXECUTABLE_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, isExecutableName, thumbKind } from '../src/shared/vaultNames'

const KINDS = Object.keys(KIND_EXTENSIONS) as Exclude<FileKind, 'unknown'>[]

describe('fileKind', () => {
  it('names the kind by the extension, in any case', () => {
    const cases: [string, FileKind][] = [
      ['사진.JPG', 'image'],
      ['a.png', 'image'],
      ['그림.psd', 'image'],
      ['clip.MP4', 'video'],
      ['a.mkv', 'video'],
      ['노래.mp3', 'audio'],
      ['a.FLAC', 'audio'],
      ['메모.txt', 'text'],
      ['자막.srt', 'text'],
      ['data.json', 'text'],
      ['보고서.pdf', 'document'],
      ['a.docx', 'document'],
      ['문서.hwp', 'document'],
      ['a.xlsx', 'document'],
      ['묶음.zip', 'archive'],
      ['a.7z', 'archive'],
      ['a.tar.gz', 'archive'],
      ['disc.iso', 'archive'],
      ['setup.exe', 'app'],
      ['a.msi', 'app'],
      ['a.apk', 'app'],
      ['바로가기.lnk', 'app']
    ]
    for (const [name, kind] of cases) expect(fileKind(name), name).toBe(kind)
  })

  it('is unknown without an extension, or for one no list holds', () => {
    for (const name of ['README', 'a.', 'a.xyz', '.', '', 'a.b.unknownext', 'jpg']) expect(fileKind(name), JSON.stringify(name)).toBe('unknown')
    // A name that is only an extension has that extension (extensionOf's rule).
    expect(fileKind('.png')).toBe('image')
  })

  it('every list is lower-cased, without a dot, and holds no extension twice', () => {
    for (const kind of KINDS) {
      const list = KIND_EXTENSIONS[kind]
      for (const ext of list) {
        expect(ext, `${kind}: ${ext}`).toBe(ext.toLowerCase())
        expect(ext.includes('.'), `${kind}: ${ext}`).toBe(false)
        expect(ext.length, kind).toBeGreaterThan(0)
      }
      expect(new Set(list).size, kind).toBe(list.length)
    }
  })

  it('no extension stands in two lists, so the order of the lists decides nothing', () => {
    const seen = new Map<string, string>()
    for (const kind of KINDS) {
      for (const ext of KIND_EXTENSIONS[kind]) {
        expect(seen.get(ext), `${ext} in ${kind}`).toBeUndefined()
        seen.set(ext, kind)
      }
    }
  })

  it('every extension of a list has that kind', () => {
    for (const kind of KINDS) for (const ext of KIND_EXTENSIONS[kind]) expect(fileKind(`a.${ext}`), ext).toBe(kind)
  })

  it('agrees with the thumbnail rule: what gets a thumbnail has the kind the thumbnail is made for', () => {
    for (const ext of [...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS]) {
      const name = `a.${ext}`
      expect(fileKind(name), ext).toBe(thumbKind(name))
    }
  })

  it('every name the app never opens is a program', () => {
    for (const ext of EXECUTABLE_EXTENSIONS) {
      expect(isExecutableName(`a.${ext}`)).toBe(true)
      expect(fileKind(`a.${ext}`), ext).toBe('app')
    }
  })
})

describe('entryKind', () => {
  it('a folder is a folder whatever its name', () => {
    expect(entryKind({ name: 'photos.zip', isDir: true })).toBe('folder')
    expect(entryKind({ name: 'tools.exe', isDir: true })).toBe('folder')
    expect(entryKind({ name: 'photos.zip', isDir: false })).toBe('archive')
    expect(entryKind({ name: 'noext', isDir: false })).toBe('unknown')
  })

  it('has a Korean name for every kind', () => {
    expect(Object.keys(KIND_LABEL).sort()).toEqual(['app', 'archive', 'audio', 'document', 'folder', 'image', 'text', 'unknown', 'video'])
    for (const label of Object.values(KIND_LABEL)) expect(label.length).toBeGreaterThan(0)
  })
})
