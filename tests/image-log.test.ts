// v13.15: no trace of a picture in any log. Every name here is made up.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RcloneDaemon } from '../src/main/rclone/daemon'
import { appendBounded } from '../src/main/safety/crashLog'
import { hideImages, hideImagesInOldLogs, hideInLogs, keepOutOfLogs } from '../src/main/safety/imageLog'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'cv-image-log-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('hideImages', () => {
  it('names with spaces and signs, several in a line, data URLs', () => {
    expect(hideImages('보관함 삭제: 가족 여행/바다 (1).JPG (파일)')).toBe('보관함 삭제: <이름> (파일)')
    expect(hideImages('보관함 이름 바꿈: 하나.heic → 둘.png')).toBe('보관함 이름 바꿈: <이름>')
    expect(hideImages('2026/12/17 07:09:14 INFO  : 가족/a b.webp: Copied (new)')).toBe('2026/12/17 07:09:14 INFO  : <이름>: Copied (new)')
    expect(hideImages('open a.jpg: b.png: denied')).toBe('<이름>: denied')
    expect(hideImages('본문: data:image/png;base64,iVBORw0KGgo= 끝')).toBe('본문: <이름> 끝')
  })
  it('leaves every other line as it is', () => {
    const text = '보관함 삭제: 문서/a.txt (파일)\r\n썸네일 12개\nC:\\x\\index.js:1:2 a.pngx'
    expect(hideImages(text)).toBe(text)
  })
})

describe('hidden items', () => {
  it('their names and what lies below them go, look-alikes and numbers stay', () => {
    writeFileSync(path.join(dir, 'rclone.log'), "INFO  : Encrypted drive 'gcrypt:숨긴곳/안/a.txt': moved\nINFO  : 문서/숨긴(1).txt: Copied (new)\n")
    keepOutOfLogs(['숨긴곳', '숨긴(1).txt', '2024', ''])
    hideInLogs(dir)
    expect(readFileSync(path.join(dir, 'rclone.log'), 'utf8')).toBe("INFO  : Encrypted drive 'gcrypt:<이름>': moved\nINFO  : 문서/<이름>: Copied (new)\n")
    expect(hideImages('보관함 이름 바꿈: 숨긴곳 → 새 이름')).toBe('보관함 이름 바꿈: <이름> → 새 이름')
    expect(hideImages('숨긴곳/깊은 곳/b c.txt: Deleted')).toBe('<이름>: Deleted')
    expect(hideImages('안숨긴곳들 2024개, 2024-12-25')).toBe('안숨긴곳들 2024개, 2024-12-25')
  })
  it('stays quick with thousands of names', () => {
    keepOutOfLogs(Array.from({ length: 5000 }, (_, i) => `시험파일-${i}.bin`))
    const text = '2026/12/25 00:00:00 INFO  : 문서/보통 파일 이름.txt: Copied (new)\n'.repeat(2000)
    const started = performance.now()
    expect(hideImages(text)).toBe(text)
    expect(performance.now() - started).toBeLessThan(3000)
  })
})

describe('the files', () => {
  it('cleans old logs once and keeps their other lines', () => {
    const file = path.join(dir, 'app.log')
    writeFileSync(file, '첫 줄\n보관함 삭제: 가족/a.jpg (파일)\n끝\n')
    hideImagesInOldLogs(dir)
    expect(readFileSync(file, 'utf8')).toBe('첫 줄\n보관함 삭제: <이름> (파일)\n끝\n')
  })
  it('appendBounded writes no picture', () => {
    const file = path.join(dir, 'crash.log')
    appendBounded(file, 'Error: open x.gif\n')
    expect(readFileSync(file, 'utf8')).toBe('Error: <이름>\n')
  })
  it('rclone.log: a name cut between two chunks is hidden too, other lines stay', async () => {
    const script = path.join(dir, 'fake.cjs')
    writeFileSync(
      script,
      `const fs = require('node:fs')
fs.writeSync(2, 'INFO  : 문서/a.txt: Copied\\nINFO  : 가족/비밀.j')
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
fs.writeSync(2, 'pg: Copied\\nlast')
process.exit(3)`
    )
    const logFile = path.join(dir, 'rclone.log')
    const d = new RcloneDaemon({ rclonePath: process.execPath, logFile, env: { NODE_OPTIONS: `--require "${script.replace(/\\/g, '/')}"` } })
    await expect(d.start()).rejects.toThrow()
    const text = readFileSync(logFile, 'utf8')
    expect(text).toContain('INFO  : 문서/a.txt: Copied\nINFO  : <이름>: Copied\nlast')
    expect(text).not.toMatch(/비밀|가족/)
  }, 60_000)
})
