// v13.7 step 1: the volumes of an archive into the job's temp folder by rclone copy jobs (receive.ts), with a fake rc.
import { describe, expect, it } from 'vitest'
import { RcError } from '../src/main/rclone/client'
import { RECEIVE_TEXT, receiveVolumes } from '../src/main/archive/receive'
import { isBusy, quitLines, type Work } from '../src/main/busy'
import { refusalFor, type ActiveWork } from '../src/main/safety/busyRule'
import { STATE_FILES, judgeBytes, stateFile } from '../src/main/safety/stateFiles'
import { UNTICKED_FILES, WORK_FILES } from '../src/shared/safety'

type Call = { path: string; params: Record<string, unknown> }

/** An rc whose copy jobs finish after `rounds` status reads, the group counting `perRound` bytes a read. */
function fakeRc(o: { rounds?: number; perRound?: number; fail?: string; gone?: boolean } = {}) {
  const calls: Call[] = []
  let job = 0
  let reads = 0
  let bytes = 0
  let stopped = false
  const rc = async <T,>(p: string, params: Record<string, unknown> = {}): Promise<T> => {
    calls.push({ path: p, params })
    if (p === 'operations/copyfile') {
      reads = 0
      return { jobid: ++job, executeId: 'x1' } as T
    }
    if (p === 'job/stop') {
      stopped = true
      return {} as T
    }
    if (p === 'job/status') {
      if (o.gone) throw new RcError('job not found', 500, p)
      if (stopped) return { finished: true, success: false, error: 'context canceled', executeId: 'x1' } as T
      reads++
      bytes += o.perRound ?? 10
      const finished = reads >= (o.rounds ?? 2)
      return { finished, success: finished && !o.fail, error: finished && o.fail ? o.fail : '', executeId: 'x1' } as T
    }
    if (p === 'core/stats') return { bytes, speed: 5 } as T
    return {} as T
  }
  return { rc, calls }
}

const volumes = [
  { path: 'docs/x.7z.001', local: 'a.7z.001', size: 20 },
  { path: 'docs/x.7z.002', local: 'a.7z.002', size: 20 }
]

describe('receiveVolumes', () => {
  it('copies each volume under its temp name with the job’s group, telling the bytes; the group is dropped after', async () => {
    const { rc, calls } = fakeRc()
    const seen: number[] = []
    const r = await receiveVolumes({
      rc,
      srcFs: 'gcrypt:',
      volumes,
      dir: 'C:\\p\\extract-tmp\\abc123\\a',
      group: 'extract-abc123',
      protectedRemotes: ['mega'],
      onBytes: (b) => seen.push(b),
      stopped: () => false,
      pollMs: 1
    })
    expect(r).toBe('done')
    const copies = calls.filter((c) => c.path === 'operations/copyfile').map((c) => c.params)
    expect(copies).toEqual([
      { srcFs: 'gcrypt:', srcRemote: 'docs/x.7z.001', dstFs: 'C:\\p\\extract-tmp\\abc123\\a', dstRemote: 'a.7z.001', _async: true, _group: 'extract-abc123' },
      { srcFs: 'gcrypt:', srcRemote: 'docs/x.7z.002', dstFs: 'C:\\p\\extract-tmp\\abc123\\a', dstRemote: 'a.7z.002', _async: true, _group: 'extract-abc123' }
    ])
    expect(seen[seen.length - 1]).toBe(40)
    expect(seen.every((b, i) => i === 0 || b >= seen[i - 1])).toBe(true)
    expect(calls[calls.length - 1]).toEqual({ path: 'core/stats-delete', params: { group: 'extract-abc123' } })
  })

  it('[멈추기] stops the running copy job and says stopped', async () => {
    const { rc, calls } = fakeRc({ rounds: 1000 })
    let polls = 0
    const r = await receiveVolumes({
      rc,
      srcFs: 'gcrypt:',
      volumes,
      dir: 'C:\\t',
      group: 'g',
      protectedRemotes: [],
      onBytes: () => polls++,
      stopped: () => polls >= 2,
      pollMs: 1
    })
    expect(r).toBe('stopped')
    expect(calls.some((c) => c.path === 'job/stop')).toBe(true)
    expect(calls.filter((c) => c.path === 'operations/copyfile')).toHaveLength(1)
  })

  it('a failed copy throws rclone’s reason; a job rclone no longer has throws the cut-off sentence', async () => {
    const a = fakeRc({ fail: 'object not found' })
    await expect(receiveVolumes({ rc: a.rc, srcFs: 'g:', volumes, dir: 'C:\\t', group: 'g', protectedRemotes: [], onBytes: () => undefined, stopped: () => false, pollMs: 1 })).rejects.toThrow(
      RECEIVE_TEXT.failed('object not found')
    )
    const b = fakeRc({ gone: true })
    await expect(receiveVolumes({ rc: b.rc, srcFs: 'g:', volumes, dir: 'C:\\t', group: 'g', protectedRemotes: [], onBytes: () => undefined, stopped: () => false, pollMs: 1 })).rejects.toThrow(
      RECEIVE_TEXT.lost
    )
  })
})

describe('the app’s guards know archive jobs', () => {
  const idle: Work = { transfers: 0, xdrivePending: 0, xdriveCopying: 0, migrating: false, verifying: false, backingUp: false, restoring: false, pendingDeletes: 0 }
  it('quitting asks while a job works before its upload', () => {
    expect(isBusy(idle)).toBe(false)
    expect(isBusy({ ...idle, extracting: 1 })).toBe(true)
    expect([isBusy({ ...idle, moving: true }), isBusy({ ...idle, lite: true })]).toEqual([true, true])
    expect(quitLines({ ...idle, moving: true, lite: true }, 'X:')).toHaveLength(2)
    expect(quitLines({ ...idle, extracting: 2 }, 'X:')).toEqual(['압축 풀기 2개가 끝나지 않았습니다. 멈추며, 다음에 다시 풀어야 합니다 (압축 파일은 그대로입니다).'])
  })

  it('restarting rclone or the app, or restoring, is refused while one works; reconnecting the drive is not', () => {
    const w: ActiveWork = { sending: 0, xdrivePending: 0, xdriveCopying: 0, migrating: false, verifying: false, backingUp: false, binRun: false, deletes: 0, moving: false, extracting: 1 }
    for (const a of ['restart-rclone', 'restore', 'restart-app'] as const) expect(refusalFor(a, w, 'X:')).toBe('압축을 푸는 중이라 지금은 할 수 없습니다. 끝나거나 멈춘 뒤 다시 눌러 주세요.')
    expect(refusalFor('reconnect-drive', w, 'X:')).toBeNull()
    expect(refusalFor('restart-app', { ...w, extracting: 0 }, 'X:')).toBeNull()
  })

  it('extract-jobs.json and archive-passwords.json are state files (backed up, healed by their rule)', () => {
    expect(stateFile('extract-jobs.json')).toMatchObject({ label: '압축 풀기 기록', heal: 'ask' })
    expect(stateFile('archive-passwords.json')).toMatchObject({ label: '압축 파일 암호', heal: 'auto' })
    expect(WORK_FILES).toContain('extract-jobs.json')
    expect(UNTICKED_FILES).toContain('extract-jobs.json')
    const jobs = stateFile('extract-jobs.json')!
    expect(judgeBytes(jobs, Buffer.from(JSON.stringify({ version: 1, jobs: [] })))).toBe('ok')
    expect(judgeBytes(jobs, Buffer.from('{"version":2,"jobs":[]}'))).toBe('other')
    const pw = stateFile('archive-passwords.json')!
    expect(judgeBytes(pw, Buffer.from(JSON.stringify([{ id: 'a', label: 'l', secret: 'c2VjcmV0', addedAt: 1 }])))).toBe('ok')
    expect(judgeBytes(pw, Buffer.from('[{"id":"a"}]'))).toBe('other')
    expect(STATE_FILES.map((f) => f.name)).toContain('archive-passwords.json')
  })
})
