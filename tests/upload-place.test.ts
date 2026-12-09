// v13 B4: where the upload dialogs and the right-click picker start (place.ts).
import { describe, expect, it } from 'vitest'
import { pickedSourceDir, pickerStartFolder, uploadDialogStart } from '../src/main/upload/place'
import { isVaultPath } from '../src/main/transfer/paths'

describe('the last upload place', () => {
  it('the folder of a pick is the folder that holds the first picked file or folder', () => {
    expect(pickedSourceDir(['C:\\Users\\me\\Pictures\\a.jpg', 'C:\\Users\\me\\Pictures\\b.jpg'])).toBe('C:\\Users\\me\\Pictures')
    expect(pickedSourceDir(['D:\\사진\\2026 여름'])).toBe('D:\\사진')
    expect(pickedSourceDir(['C:\\file.txt'])).toBe('C:\\')
    expect(pickedSourceDir([])).toBeUndefined()
    expect(pickedSourceDir([''])).toBeUndefined()
    expect(pickedSourceDir(['file.txt'])).toBeUndefined()
  })

  it('the dialog starts there while the setting is on and the folder is still a folder; else at the system’s own place', () => {
    const there = (p: string): boolean => p === 'C:\\Pictures'
    expect(uploadDialogStart(true, 'C:\\Pictures', there)).toBe('C:\\Pictures')
    expect(uploadDialogStart(false, 'C:\\Pictures', there)).toBeUndefined()
    expect(uploadDialogStart(true, 'C:\\Gone', there)).toBeUndefined()
    expect(uploadDialogStart(true, undefined, there)).toBeUndefined()
    expect(uploadDialogStart(true, '', there)).toBeUndefined()
    // A folder that can not be looked at (a drive that is not plugged in) is not there.
    expect(
      uploadDialogStart(true, 'E:\\usb', () => {
        throw new Error('ENOENT')
      })
    ).toBeUndefined()
  })

  it('the right-click picker starts at the last vault folder while the setting is on, at the top while it is off', () => {
    expect(pickerStartFolder(true, '가족/2026', isVaultPath)).toBe('가족/2026')
    expect(pickerStartFolder(false, '가족/2026', isVaultPath)).toBe('')
    expect(pickerStartFolder(true, undefined, isVaultPath)).toBe('')
    expect(pickerStartFolder(true, '../outside', isVaultPath)).toBe('')
  })
})
