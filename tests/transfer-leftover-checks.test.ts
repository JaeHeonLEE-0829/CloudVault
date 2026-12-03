import { describe, expect, it, vi } from 'vitest'
import { leftoverCheckPids, listRcloneProcesses, stopLeftoverChecks } from '../src/main/transfer/leftoverChecks'

const TMP = 'C:\\Users\\x\\AppData\\Roaming\\cloudvault\\transfer-tmp'

describe('leftoverCheckPids', () => {
  it('matches rclone cryptcheck with --config <tmpDir>\\cryptcheck-ab12cd34ef56.conf', () => {
    const cl = `"C:\\app\\rclone.exe" cryptcheck a: b: --config ${TMP}\\cryptcheck-ab12cd34ef56.conf --one-way`
    expect(leftoverCheckPids([{ pid: 7, commandLine: cl }], TMP)).toEqual([7])
    const quoted = `rclone.exe cryptcheck --config "${TMP}\\cryptcheck-ab12cd34ef56.conf" a: b:`
    expect(leftoverCheckPids([{ pid: 8, commandLine: quoted }], TMP)).toEqual([8])
  })
  it('ignores the main rclone rcd', () => {
    const cl = `"C:\\app\\rclone.exe" rcd --rc-addr 127.0.0.1:5572 --config C:\\Users\\x\\AppData\\Roaming\\rclone\\rclone.conf`
    expect(leftoverCheckPids([{ pid: 1, commandLine: cl }], TMP)).toEqual([])
  })
  it("ignores a cryptcheck of another profile's tmpDir", () => {
    const cl = 'rclone.exe cryptcheck a: b: --config C:\\sb\\transfer-tmp\\cryptcheck-ab12cd34ef56.conf'
    expect(leftoverCheckPids([{ pid: 2, commandLine: cl }], TMP)).toEqual([])
    expect(leftoverCheckPids([{ pid: 2, commandLine: cl }], 'C:\\sb\\transfer-tmp')).toEqual([2])
  })
  it('does not match a deeper folder or another file name', () => {
    const deeper = `rclone.exe cryptcheck --config ${TMP}\\sub\\cryptcheck-ab12.conf`
    const other = `rclone.exe cryptcheck --config ${TMP}\\cryptcheck-ab12.conf.bak`
    const name = `rclone.exe cryptcheck --config ${TMP}\\cryptcheck-xyz.conf`
    const list = [deeper, other, name].map((commandLine, i) => ({ pid: i, commandLine }))
    expect(leftoverCheckPids(list, TMP)).toEqual([])
  })
  it('matches across letter case and / vs \\', () => {
    const up = TMP.toUpperCase().split('\\').join('/')
    const cl = `rclone.exe cryptcheck --config ${up}/CRYPTCHECK-AB12CD34EF56.CONF`
    expect(leftoverCheckPids([{ pid: 3, commandLine: cl }], TMP)).toEqual([3])
    expect(leftoverCheckPids([{ pid: 3, commandLine: cl }], TMP.split('\\').join('/'))).toEqual([3])
  })
})

describe('stopLeftoverChecks', () => {
  const procs = [
    { pid: 10, commandLine: `rclone.exe cryptcheck --config ${TMP}\\cryptcheck-aa11.conf` },
    { pid: 11, commandLine: 'rclone.exe rcd' },
    { pid: 12, commandLine: `rclone.exe cryptcheck --config ${TMP}\\cryptcheck-bb22.conf` }
  ]
  it('kills only matches and logs the count', async () => {
    const kill = vi.fn()
    const log = vi.fn()
    const n = await stopLeftoverChecks(TMP, { list: async () => procs, kill, log })
    expect(n).toBe(2)
    expect(kill.mock.calls.map((c) => c[0])).toEqual([10, 12])
    expect(log).toHaveBeenCalledWith('남아 있던 내용 비교 2개를 끝냈습니다')
  })
  it('logs nothing when there is nothing to end', async () => {
    const log = vi.fn()
    expect(await stopLeftoverChecks(TMP, { list: async () => [procs[1]], kill: vi.fn(), log })).toBe(0)
    expect(log).not.toHaveBeenCalled()
  })
  it('swallows a failing list or kill', async () => {
    const failing = async (): Promise<never> => {
      throw new Error('x')
    }
    expect(await stopLeftoverChecks(TMP, { list: failing, kill: vi.fn() })).toBe(0)
    const kill = vi.fn((pid: number) => {
      if (pid === 10) throw new Error('gone')
    })
    const log = vi.fn()
    expect(await stopLeftoverChecks(TMP, { list: async () => procs, kill, log })).toBe(1)
    expect(kill).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledWith('남아 있던 내용 비교 1개를 끝냈습니다')
  })
})

describe('listRcloneProcesses', () => {
  it('returns an array (smoke; kills nothing)', async () => {
    expect(Array.isArray(await listRcloneProcesses())).toBe(true)
  }, 20000)
})
