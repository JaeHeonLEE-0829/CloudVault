// Job rules of src/main/rclone/job.ts: status, stop, polling failures and rclone's identity. A scripted rc
// stands in for rclone; the last test asks the real rcd of transfer-fixture.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RcError, waitJob, type JobStatus, type RcCaller } from '../src/main/rclone/client'
import { jobStatus, rcloneIdentity, statusReader, stopJob } from '../src/main/rclone/job'
import { openVault, type VaultFixture } from './transfer-fixture'

type Answer = unknown | Error

/** An rc that answers each path from its script in order (the last answer repeats) and records the paths called. */
function scripted(script: Record<string, Answer[]>): { rc: RcCaller; calls: string[] } {
  const calls: string[] = []
  const used: Record<string, number> = {}
  const rc = (async (path: string) => {
    calls.push(path)
    const answers = script[path]
    if (!answers) throw new RcError(`no script for ${path}`, 404, path)
    const n = used[path] ?? 0
    used[path] = n + 1
    const a = answers[Math.min(n, answers.length - 1)]
    if (a instanceof Error) throw a
    return a
  }) as RcCaller
  return { rc, calls }
}

const running = (executeId?: string): JobStatus => ({ finished: false, success: false, error: '', executeId }) as JobStatus
const finished = (executeId?: string): JobStatus => ({ finished: true, success: true, error: '', executeId }) as JobStatus
const notFound = () => new RcError('job not found', 500, 'job/status')
const failed = () => new RcError('connection refused', 500, 'job/status')

describe('waitJob', () => {
  it('reads again after a missed answer, and gives up after five in a row', async () => {
    const once = scripted({ 'job/status': [running(), failed(), finished()] })
    expect((await waitJob(once.rc, 1, { pollMs: 1 })).success).toBe(true)
    const never = scripted({ 'job/status': [failed()] })
    await expect(waitJob(never.rc, 1, { pollMs: 1 })).rejects.toThrow('connection refused')
    expect(never.calls.length).toBe(5)
  })

  it('ends at once when rclone no longer has the job', async () => {
    const { rc, calls } = scripted({ 'job/status': [notFound()] })
    await expect(waitJob(rc, 1, { pollMs: 1 })).rejects.toThrow('job not found')
    expect(calls.length).toBe(1)
  })
})

describe('jobStatus', () => {
  it("returns 'gone' for an RcError 'job not found'", async () => {
    const { rc } = scripted({ 'job/status': [notFound()] })
    expect(await jobStatus(rc, { jobid: 1, executeId: 'a' })).toBe('gone')
  })

  it("returns 'gone' for another executeId", async () => {
    const { rc } = scripted({ 'job/status': [running('b')] })
    expect(await jobStatus(rc, { jobid: 1, executeId: 'a' })).toBe('gone')
  })

  it('compares nothing when the job has no executeId', async () => {
    const st = running('b')
    const { rc } = scripted({ 'job/status': [st] })
    expect(await jobStatus(rc, { jobid: 1 })).toBe(st)
  })

  it('returns the status when the executeId matches', async () => {
    const st = running('a')
    const { rc } = scripted({ 'job/status': [st] })
    expect(await jobStatus(rc, { jobid: 1, executeId: 'a' })).toBe(st)
  })

  it('rethrows other read errors', async () => {
    const err = failed()
    const { rc } = scripted({ 'job/status': [err] })
    await expect(jobStatus(rc, { jobid: 1, executeId: 'a' })).rejects.toBe(err)
  })
})

describe('stopJob', () => {
  const job = { jobid: 7, executeId: 'a' }

  it("returns 'ended' without job/stop when the first read shows it finished", async () => {
    const { rc, calls } = scripted({ 'job/status': [finished('a')] })
    expect(await stopJob(rc, job)).toBe('ended')
    expect(calls).toEqual(['job/status'])
  })

  it("sends job/stop once and returns 'ended' when the job then finishes", async () => {
    const { rc, calls } = scripted({
      'job/status': [running('a'), finished('a')],
      'job/stop': [{}]
    })
    expect(await stopJob(rc, job, { pollMs: 10 })).toBe('ended')
    expect(calls).toEqual(['job/status', 'job/stop', 'job/status'])
  })

  it('keeps trying job/stop until it is sent', async () => {
    const { rc, calls } = scripted({
      'job/status': [running('a'), running('a'), finished('a')],
      'job/stop': [failed(), {}]
    })
    expect(await stopJob(rc, job, { pollMs: 10 })).toBe('ended')
    expect(calls).toEqual(['job/status', 'job/stop', 'job/status', 'job/stop', 'job/status'])
  })

  it("returns 'unknown' when reads keep failing until waitMs", async () => {
    const { rc, calls } = scripted({ 'job/status': [failed()] })
    const t0 = performance.now()
    expect(await stopJob(rc, job, { waitMs: 300, pollMs: 50 })).toBe('unknown')
    expect(performance.now() - t0).toBeGreaterThanOrEqual(290)
    expect(calls).not.toContain('job/stop')
  })

  it("returns 'gone' when rclone does not have the job", async () => {
    const { rc, calls } = scripted({ 'job/status': [notFound()] })
    expect(await stopJob(rc, job)).toBe('gone')
    expect(calls).toEqual(['job/status'])
  })
})

describe('statusReader', () => {
  const job = { jobid: 1, executeId: 'a' }

  it("returns 'retry' for maxFailures-1 failed reads, then throws", async () => {
    const err = failed()
    const { rc } = scripted({ 'job/status': [err] })
    const read = statusReader(rc, job, 3)
    expect(await read()).toBe('retry')
    expect(await read()).toBe('retry')
    await expect(read()).rejects.toBe(err)
  })

  it('throws at the first failed read when maxFailures is 1', async () => {
    const err = failed()
    const { rc } = scripted({ 'job/status': [err] })
    await expect(statusReader(rc, job, 1)()).rejects.toBe(err)
  })

  it('resets after a good read', async () => {
    const st = running('a')
    const err = failed()
    const { rc } = scripted({ 'job/status': [err, err, st, err, err, err] })
    const read = statusReader(rc, job, 3)
    expect(await read()).toBe('retry')
    expect(await read()).toBe('retry')
    expect(await read()).toBe(st)
    expect(await read()).toBe('retry')
    expect(await read()).toBe('retry')
    await expect(read()).rejects.toBe(err)
  })

  it("returns 'gone' without counting it as a failure", async () => {
    const { rc } = scripted({ 'job/status': [notFound()] })
    const read = statusReader(rc, job, 1)
    expect(await read()).toBe('gone')
    expect(await read()).toBe('gone')
  })
})

describe('rcloneIdentity', () => {
  it('prefers job/list executeId', async () => {
    const { rc, calls } = scripted({ 'job/list': [{ executeId: 'abc', jobids: [] }], 'core/pid': [{ pid: 42 }] })
    expect(await rcloneIdentity(rc)).toBe('x:abc')
    expect(calls).toEqual(['job/list'])
  })

  it('falls back to core/pid', async () => {
    const { rc } = scripted({ 'job/list': [{ jobids: [] }], 'core/pid': [{ pid: 42 }] })
    expect(await rcloneIdentity(rc)).toBe('pid:42')
  })

  it('throws when job/list fails, without asking core/pid', async () => {
    const err = failed()
    const { rc, calls } = scripted({ 'job/list': [err], 'core/pid': [{ pid: 42 }] })
    await expect(rcloneIdentity(rc)).rejects.toBe(err)
    expect(calls).toEqual(['job/list'])
  })

  it('throws when job/list has no executeId and core/pid fails', async () => {
    const { rc } = scripted({ 'job/list': [{ jobids: [] }], 'core/pid': [failed()] })
    await expect(rcloneIdentity(rc)).rejects.toThrow()
  })
})

describe('rcloneIdentity on a real rcd', () => {
  let fx: VaultFixture
  beforeAll(async () => {
    fx = await openVault('cloudvault-job-')
  }, 60000)
  afterAll(async () => {
    await fx?.close()
  })

  it('names the rcd the same way every time', async () => {
    const first = await rcloneIdentity(fx.daemon.rc)
    expect(first).toMatch(/^x:/)
    expect(await rcloneIdentity(fx.daemon.rc)).toBe(first)
  })
})
