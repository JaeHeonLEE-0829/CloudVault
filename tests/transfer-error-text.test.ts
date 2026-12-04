// The reason a failed batch shows (spec 2.3, D27 + D91): rclone's text with the long-path head and the app's own
// connection-string piece taken out, and nothing else changed.
import { describe, expect, it } from 'vitest'
import { shownError } from '../src/main/transfer/errorText'

describe('shownError', () => {
  it('takes the \\\\?\\ head off local paths, and turns \\\\?\\UNC\\ into \\\\', () => {
    expect(
      shownError(
        'failed to open source object: open \\\\?\\C:\\Users\\me\\사진\\a.jpg: The process cannot access the file because it is being used by another process.'
      )
    ).toBe('failed to open source object: open C:\\Users\\me\\사진\\a.jpg: The process cannot access the file because it is being used by another process.')
    expect(shownError('open \\\\?\\UNC\\nas\\share\\a.bin: Access is denied.')).toBe('open \\\\nas\\share\\a.bin: Access is denied.')
    // Every path of the text, not only the first.
    expect(shownError('rename \\\\?\\D:\\a.partial -> \\\\?\\D:\\a: file exists')).toBe('rename D:\\a.partial -> D:\\a: file exists')
    // rclone also names a local folder with forward slashes.
    expect(shownError('error reading source root directory: //?/C:/Users/me/x: not found')).toBe('error reading source root directory: C:/Users/me/x: not found')
    expect(shownError('//?/UNC/nas/share/x: not found')).toBe('//nas/share/x: not found')
  })

  it('takes the description=cv-… piece out of a connection string', () => {
    expect(shownError('failed to make fs for gcrypt,remote="gdrive,description=cv-0mhk3x9q1-00000007:vault":사진: directory not found')).toBe(
      'failed to make fs for gcrypt,remote="gdrive:vault":사진: directory not found'
    )
    expect(shownError('gdrive,server_side_across_configs,description=cv-0mhk3x9q1-0000000a:vault/abc: quota')).toBe(
      'gdrive,server_side_across_configs:vault/abc: quota'
    )
    // Two strings in one text.
    expect(shownError('a,description=cv-1-2:x and b,description=cv-3-4:y')).toBe('a:x and b:y')
  })

  it('leaves everything else as it is', () => {
    for (const text of [
      '',
      'connect ECONNREFUSED 127.0.0.1:9',
      'Google Drive 저장 공간이 부족합니다.',
      '3개 파일을 보내지 못했습니다.',
      'googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded',
      // Not the app's piece: a description the user's own config carries, a file named like it.
      'gdrive,description=my drive:x: not found',
      'open C:\\a\\description=cv-notes.txt: not found',
      'a question? yes \\ no'
    ]) {
      expect(shownError(text)).toBe(text)
    }
  })
})
