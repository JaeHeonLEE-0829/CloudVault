// Rules for following and stopping an rclone job, and for telling which rclone process answers. Shared by the
// transfer queue and its pre-check. Deadlines and intervals are measured with performance.now(), which a change
// of the wall clock does not move.
import { RcError, sleep, type JobStatus, type RcCaller } from './client'

/**
 * A job as rclone started it: its number, and the rclone process that numbered it. A restarted rclone numbers
 * its jobs from 1 again, so there the same number can name another job.
 */
export type Job = { jobid: number; executeId?: string }

/** Consecutive failed status reads after which a job is stopped instead of being followed any longer. */
export const MAX_POLL_FAILURES = 5

/**
 * The job's status, or 'gone' when the rclone that answers does not have it: it says there is no such job, or
 * the job under that number belongs to another rclone process (a job without executeId is not compared). A read
 * that simply fails throws: rclone may still be running the job.
 */
export async function jobStatus(rc: RcCaller, job: Job): Promise<JobStatus | 'gone'> {
  let st: JobStatus
  try {
    st = await rc<JobStatus>('job/status', { jobid: job.jobid })
  } catch (e) {
    if (e instanceof RcError && /job not found/i.test(e.message)) return 'gone'
    throw e
  }
  return job.executeId !== undefined && st.executeId !== job.executeId ? 'gone' : st
}

/**
 * Stops the job and waits until it has ended. job/stop is sent only once a status read shows the job is this
 * rclone process's and still running, and is sent again on the next round if it failed. 'ended': it has finished.
 * 'gone': the rclone that answers does not have it. 'unknown': its end could not be confirmed within waitMs (no
 * answer, or it kept running), so it may still be sending.
 */
export async function stopJob(
  rc: RcCaller,
  job: Job,
  o: { waitMs?: number; pollMs?: number } = {}
): Promise<'ended' | 'gone' | 'unknown'> {
  const deadline = performance.now() + (o.waitMs ?? 5000)
  const pollMs = o.pollMs ?? 200
  let stopSent = false
  for (;;) {
    const st = await jobStatus(rc, job).catch(() => undefined)
    if (st === 'gone') return 'gone'
    if (st?.finished) return 'ended'
    if (st && !stopSent) {
      stopSent = await rc('job/stop', { jobid: job.jobid }).then(
        () => true,
        () => false
      )
    }
    if (performance.now() >= deadline) return 'unknown'
    await sleep(pollMs)
  }
}

/**
 * A reader of the job's status. Each call reads once: a failed read gives 'retry' until maxFailures of them in a
 * row, and that one throws its error; a good read starts the count again.
 */
export function statusReader(
  rc: RcCaller,
  job: Job,
  maxFailures: number = MAX_POLL_FAILURES
): () => Promise<JobStatus | 'gone' | 'retry'> {
  let failures = 0
  return async () => {
    try {
      const st = await jobStatus(rc, job)
      failures = 0
      return st
    } catch (e) {
      if (++failures < maxFailures) return 'retry'
      throw e
    }
  }
}

/**
 * Names the rclone process that answers: 'x:<executeId>' from job/list when it has one, else 'pid:<n>' from
 * core/pid when job/list answers without one (an older rclone). A job/list that fails throws its error and core/pid
 * is not asked: one rclone process must not be named by pid at one time and by executeId at another.
 */
export async function rcloneIdentity(rc: RcCaller): Promise<string> {
  const list = await rc<{ executeId?: string }>('job/list')
  if (typeof list.executeId === 'string' && list.executeId) return `x:${list.executeId}`
  const { pid } = await rc<{ pid: number }>('core/pid')
  return `pid:${pid}`
}
