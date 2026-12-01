import { describe, expect, it } from 'vitest'
import { blockerOf } from '../src/main/transfer/blocks'

const EXPIRED = 'couldn\'t fetch token: invalid_grant: maybe token expired? - try refreshing with "rclone config reconnect gdrive:"'
const DAILY_LIMIT = 'googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded'
const FULL = "googleapi: Error 403: The user's Drive storage quota has been exceeded., storageQuotaExceeded"
const PER_MINUTE = 'googleapi: Error 403: Rate Limit Exceeded, rateLimitExceeded'

describe('blockerOf', () => {
  it('names what an rclone error stops beyond its run', () => {
    expect(blockerOf('up', EXPIRED)).toBe('login')
    expect(blockerOf('down', EXPIRED)).toBe('login')
    expect(blockerOf('up', DAILY_LIMIT)).toBe('quota')
    expect(blockerOf('up', FULL)).toBe('full')
    // Google's per-minute limit passes by itself, and anything else is the batch's own failure.
    expect(blockerOf('up', PER_MINUTE)).toBeUndefined()
    expect(blockerOf('up', 'failed to open source object: The process cannot access the file')).toBeUndefined()
    expect(blockerOf('up', undefined)).toBeUndefined()
  })

  it("reads core/stats' lastError when the job's own error only says that it failed", () => {
    expect(blockerOf('up', 'failed to copy 2 files', FULL)).toBe('full')
    expect(blockerOf('up', DAILY_LIMIT, 'failed to open source object')).toBe('quota')
    expect(blockerOf('up', 'failed to copy 2 files', 'failed to open source object')).toBeUndefined()
  })

  it('a file whose name contains the words of a quota error does not block the upload lane', () => {
    // rclone's per-file errors carry the path, and these names hold the bare words the quota pattern knows.
    const locked = (name: string): string =>
      `failed to open source object: open C:\\Users\\me\\Pictures\\${name}: The process cannot access the file because it is being used by another process.`
    for (const name of ['MEGA over quota.png', 'upload limit.txt', 'bandwidth limit notes.docx', 'overquota.jpg']) {
      expect(blockerOf('up', locked(name))).toBeUndefined()
      expect(blockerOf('up', 'failed to copy 1 file', locked(name))).toBeUndefined()
    }
    // Google's own reason codes still block.
    expect(blockerOf('up', 'googleapi: Error 403: Daily Limit Exceeded, dailyLimitExceeded')).toBe('quota')
    expect(blockerOf('up', 'failed to copy 1 file', DAILY_LIMIT)).toBe('quota')
  })

  it('a daily limit met by a download does not stop the upload lane: it is the batch\'s own failure', () => {
    expect(blockerOf('down', DAILY_LIMIT)).toBeUndefined()
    expect(blockerOf('down', 'failed to copy 1 file', DAILY_LIMIT)).toBeUndefined()
  })
})
