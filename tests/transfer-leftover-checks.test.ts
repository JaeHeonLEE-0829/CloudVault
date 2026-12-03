import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { leftoverCheckPids, listRcloneProcesses, parseProcessList, stopLeftoverChecks } from '../src/main/transfer/leftoverChecks'

const BOOT = 1000
const TMP = 'C:\\Users\\x\\AppData\\Roaming\\cloudvault\\transfer-tmp'

describe('leftoverCheckPids', () => {
  it('matches rclone cryptcheck with --config <tmpDir>\\cryptcheck-ab12cd34ef56.conf', () => {
    const cl = `"C:\\app\\rclone.exe" cryptcheck a: b: --config ${TMP}\\cryptcheck-ab12cd34ef56.conf --one-way`
    expect(leftoverCheckPids([{ pid: 7, commandLine: cl, createdMs: 1 }], TMP, BOOT)).toEqual([7])
    const quoted = `rclone.exe cryptcheck --config "${TMP}\\cryptcheck-ab12cd34ef56.conf" a: b:`
    expect(leftoverCheckPids([{ pid: 8, commandLine: quoted, createdMs: 1 }], TMP, BOOT)).toEqual([8])
  })
  it('ignores the main rclone rcd', () => {
    const cl = `"C:\\app\\rclone.exe" rcd --rc-addr 127.0.0.1:5572 --config C:\\Users\\x\\AppData\\Roaming\\rclone\\rclone.conf`
    expect(leftoverCheckPids([{ pid: 1, commandLine: cl, createdMs: 1 }], TMP, BOOT)).toEqual([])
  })
  it("ignores a cryptcheck of another profile's tmpDir", () => {
    const cl = 'rclone.exe cryptcheck a: b: --config C:\\sb\\transfer-tmp\\cryptcheck-ab12cd34ef56.conf'
    expect(leftoverCheckPids([{ pid: 2, commandLine: cl, createdMs: 1 }], TMP, BOOT)).toEqual([])
    expect(leftoverCheckPids([{ pid: 2, commandLine: cl, createdMs: 1 }], 'C:\\sb\\transfer-tmp', BOOT)).toEqual([2])
  })
  it('does not match a deeper folder or another file name', () => {
    const deeper = `rclone.exe cryptcheck --config ${TMP}\\sub\\cryptcheck-ab12.conf`
    const other = `rclone.exe cryptcheck --config ${TMP}\\cryptcheck-ab12.conf.bak`
    const name = `rclone.exe cryptcheck --config ${TMP}\\cryptcheck-xyz.conf`
    const list = [deeper, other, name].map((commandLine, i) => ({ pid: i, commandLine, createdMs: 1 }))
    expect(leftoverCheckPids(list, TMP, BOOT)).toEqual([])
  })
  it('matches across letter case and / vs \\', () => {
    const up = TMP.toUpperCase().split('\\').join('/')
    const cl = `rclone.exe cryptcheck --config ${up}/CRYPTCHECK-AB12CD34EF56.CONF`
    expect(leftoverCheckPids([{ pid: 3, commandLine: cl, createdMs: 1 }], TMP, BOOT)).toEqual([3])
    expect(leftoverCheckPids([{ pid: 3, commandLine: cl, createdMs: 1 }], TMP.split('\\').join('/'), BOOT)).toEqual([3])
  })
})

describe('leftover age (R13)', () => {
  const cl = `rclone.exe cryptcheck --config ${TMP}\\cryptcheck-aa11.conf`
  it('kills a match created before boot, not one created after boot or without a creation time', () => {
    const list = [
      { pid: 1, commandLine: cl, createdMs: BOOT - 1 },
      { pid: 2, commandLine: cl, createdMs: BOOT },
      { pid: 3, commandLine: cl, createdMs: BOOT + 500 },
      { pid: 4, commandLine: cl }
    ]
    expect(leftoverCheckPids(list, TMP, BOOT)).toEqual([1])
  })
})

describe('parseProcessList', () => {
  it('handles empty output, bad JSON, one object and an array', () => {
    expect(parseProcessList('')).toEqual([])
    expect(parseProcessList('  \r\n')).toEqual([])
    expect(parseProcessList('not json')).toEqual([])
    expect(parseProcessList('{"ProcessId":5,"CommandLine":"a","CreatedMs":99}')).toEqual([
      { pid: 5, commandLine: 'a', createdMs: 99 }
    ])
    expect(
      parseProcessList('[{"ProcessId":1,"CommandLine":"x","CreatedMs":2},{"ProcessId":3,"CommandLine":"y"}]')
    ).toEqual([{ pid: 1, commandLine: 'x', createdMs: 2 }, { pid: 3, commandLine: 'y' }])
  })
  it('turns a null CommandLine into an empty string and skips rows without a pid', () => {
    expect(parseProcessList('[{"ProcessId":7,"CommandLine":null,"CreatedMs":1},{"CommandLine":"z"}]')).toEqual([
      { pid: 7, commandLine: '', createdMs: 1 }
    ])
  })
})

describe('stopLeftoverChecks', () => {
  const procs = [
    { pid: 10, commandLine: `rclone.exe cryptcheck --config ${TMP}\\cryptcheck-aa11.conf`, createdMs: 5 },
    { pid: 11, commandLine: 'rclone.exe rcd', createdMs: 5 },
    { pid: 12, commandLine: `rclone.exe cryptcheck --config ${TMP}\\cryptcheck-bb22.conf`, createdMs: 5 }
  ]
  it('kills only matches and logs the count', async () => {
    const kill = vi.fn()
    const log = vi.fn()
    const n = await stopLeftoverChecks(TMP, { bootStartedAt: BOOT, list: async () => procs, kill, log })
    expect(n).toBe(2)
    expect(kill.mock.calls.map((c) => c[0])).toEqual([10, 12])
    expect(log).toHaveBeenCalledWith('남아 있던 내용 비교 2개를 끝냈습니다')
  })
  it('logs nothing when there is nothing to end', async () => {
    const log = vi.fn()
    expect(await stopLeftoverChecks(TMP, { bootStartedAt: BOOT, list: async () => [procs[1]], kill: vi.fn(), log })).toBe(0)
    expect(log).not.toHaveBeenCalled()
  })
  it('swallows a failing list or kill', async () => {
    const failing = async (): Promise<never> => {
      throw new Error('x')
    }
    expect(await stopLeftoverChecks(TMP, { bootStartedAt: BOOT, list: failing, kill: vi.fn() })).toBe(0)
    const kill = vi.fn((pid: number) => {
      if (pid === 10) throw new Error('gone')
    })
    const log = vi.fn()
    expect(await stopLeftoverChecks(TMP, { bootStartedAt: BOOT, list: async () => procs, kill, log })).toBe(1)
    expect(kill).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledWith('남아 있던 내용 비교 1개를 끝냈습니다')
  })
  it('leaves the temp folder alone: a batch resumed at start may already be using files there (B7-1)', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cloudvault-leftover-'))
    try {
      // The killed leftover's files, and those of a check and a send that a resumed batch has just begun: the queue's
      // own sweep at its start is the only one, and a file the leftover still held goes at the next start.
      const names = [
        'cryptcheck-aa11.conf',
        'cryptcheck-aa11-result.txt',
        'cryptcheck-cc33.conf',
        'cryptcheck-cc33-files.txt',
        'transfer-0f1e-1.txt'
      ]
      for (const n of names) writeFileSync(path.join(dir, n), 'x')
      const leftover = { pid: 10, commandLine: `rclone.exe cryptcheck --config ${dir}\\cryptcheck-aa11.conf`, createdMs: 5 }
      const kill = vi.fn()
      expect(await stopLeftoverChecks(dir, { bootStartedAt: BOOT, list: async () => [leftover], kill })).toBe(1)
      expect(kill).toHaveBeenCalledWith(10)
      expect(readdirSync(dir).sort()).toEqual([...names].sort())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('listRcloneProcesses', () => {
  it('returns an array (smoke; kills nothing)', async () => {
    expect(Array.isArray(await listRcloneProcesses())).toBe(true)
  }, 20000)
})
