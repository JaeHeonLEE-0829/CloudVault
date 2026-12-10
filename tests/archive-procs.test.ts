// v13.7 review note 10: a 7-Zip that a crash left running is found by its process id, checked to be exactly the app's
// own 7z.exe started when the job said, and ended (never by image name). With the real 7z.exe and Windows' own tools.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { isOwn7z, processInfo, START_SLACK_MS } from '../src/main/archive/procs'
import { killTreeWindows, systemTool } from '../src/main/archive/sevenZip'
import { SEVEN_ZIP } from './helpers/archives'

const dir = mkdtempSync(path.join(tmpdir(), 'cv-procs-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('Windows tools are named by their full path', () => {
  expect(systemTool('taskkill.exe', { SystemRoot: 'C:\\Windows' })).toBe('C:\\Windows\\System32\\taskkill.exe')
  expect(systemTool('tasklist.exe', {})).toBe('C:\\Windows\\System32\\tasklist.exe')
})

it('finds our 7z.exe by its id, path and start; ends it; another process or another start is never taken for it', async () => {
  // `a -si` waits for its input: a 7z.exe that runs until it is ended.
  const at = Date.now()
  const c = spawn(SEVEN_ZIP, ['a', '-si', path.join(dir, 'never.7z')], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
  const closed = new Promise<void>((r) => c.on('close', () => r()))
  try {
    const pid = c.pid as number
    const info = await processInfo(pid)
    expect(info?.image.toLowerCase()).toBe('7z.exe')
    expect(path.resolve(info?.path ?? '').toLowerCase()).toBe(path.resolve(SEVEN_ZIP).toLowerCase())
    expect(isOwn7z(info, SEVEN_ZIP, at)).toBe(true)
    expect(isOwn7z(info, SEVEN_ZIP.toUpperCase(), at)).toBe(true)
    expect(isOwn7z(info, path.join(dir, '7z.exe'), at)).toBe(false)
    expect(isOwn7z(info, SEVEN_ZIP, at - START_SLACK_MS - 60_000)).toBe(false)
    await killTreeWindows(pid)
    await closed
    expect(await processInfo(pid)).toBeNull()
  } finally {
    if (c.exitCode === null) c.kill()
  }
  // This test's own process: alive, but no 7z.exe.
  const self = await processInfo(process.pid)
  expect(self?.image.toLowerCase()).toBe('node.exe')
  expect(isOwn7z(self, SEVEN_ZIP, Date.now())).toBe(false)
  expect(await processInfo(-1)).toBeNull()
}, 60_000)
