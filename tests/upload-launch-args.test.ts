import { describe, expect, it } from 'vitest'
import { launchRequestOf, uploadListOf } from '../src/main/upload/launchArgs'

const exe = 'C:\\Program Files\\CloudVault\\CloudVault.exe'

describe('upload-list launch argument', () => {
  it('reads --upload-list <v>', () => {
    expect(uploadListOf([exe, '--upload-list', 'C:\\in\\a.txt'])).toBe('C:\\in\\a.txt')
  })
  it('reads --UPLOAD-LIST=<v>', () => {
    expect(uploadListOf([exe, '--UPLOAD-LIST=C:\\in\\a.txt'])).toBe('C:\\in\\a.txt')
  })
  it('ignores a switch without a value', () => {
    expect(uploadListOf([exe, '--upload-list'])).toBeUndefined()
    expect(uploadListOf([exe, '--upload-list='])).toBeUndefined()
    expect(uploadListOf([exe, '--upload-list', '--other'])).toBeUndefined()
    expect(uploadListOf([exe])).toBeUndefined()
  })
  it('prefers additionalData', () => {
    expect(launchRequestOf({ uploadList: 'C:\\in\\x.txt' }, [exe, '--upload-list', 'C:\\in\\a.txt'])).toEqual({ uploadList: 'C:\\in\\x.txt' })
  })
  it('ignores additionalData that is not { uploadList: string }', () => {
    const argv = [exe, '--upload-list', 'C:\\in\\a.txt']
    for (const d of [undefined, null, 'x', 5, {}, { uploadList: 3 }, { uploadList: '' }, []]) {
      expect(launchRequestOf(d, argv)).toEqual({ uploadList: 'C:\\in\\a.txt' })
    }
    expect(launchRequestOf({}, [exe])).toBeUndefined()
  })
  it("finds it after Chromium's added switches", () => {
    expect(uploadListOf([exe, '--original-process-start-time=1', '--upload-list', 'C:\\in\\a.txt'])).toBe('C:\\in\\a.txt')
  })
})
