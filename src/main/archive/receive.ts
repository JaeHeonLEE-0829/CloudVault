// v13.7 step 1 (받는 중): every volume of the archive into the job's temp folder by an rclone copy job of the job's own
// stats group, one volume after the other; the bytes received and the speed are told as they come. [멈추기] stops the job
// (and waits for it to end). Nothing here writes anywhere but the job's temp folder: the destination is a local folder,
// the source the vault (assertWritable in buildCopyFile still refuses any remote that is protected as a destination).
import { sleep, type JobStatus, type RcCaller } from '../rclone/client'
import { buildCopyFile } from '../rclone/commands'
import { jobStatus, stopJob, type Job, MAX_POLL_FAILURES } from '../rclone/job'
import { shownError } from '../transfer/errorText'
import { withoutIds } from '../upload/pickerErrors'

export type Volume = { /** vault path */ path: string; /** the name in the temp folder */ local: string; size: number }

export const RECEIVE_TEXT = {
  failed: (why: string): string => `압축 파일을 받지 못했습니다: ${why}`,
  lost: '압축 파일을 받는 사이 rclone 이 다시 시작되어 멈췄습니다. 다시 시도해 주세요.',
  stopUnconfirmed: '받기를 멈췄는지 확인하지 못했습니다.'
} as const

/**
 * Copies `volumes` from `srcFs` (the top of the vault, one string for the job) into `dir`. Resolves 'done', or 'stopped'
 * when `stopped()` held (the running copy was stopped and has ended). Throws the sentence of a failure.
 */
export async function receiveVolumes(o: {
  rc: RcCaller
  srcFs: string
  volumes: readonly Volume[]
  dir: string
  group: string
  protectedRemotes: string[]
  onBytes: (received: number, speed: number) => void
  stopped: () => boolean
  pollMs?: number
}): Promise<'done' | 'stopped'> {
  const pollMs = o.pollMs ?? 500
  let before = 0
  try {
    for (const v of o.volumes) {
      if (o.stopped()) return 'stopped'
      const cmd = buildCopyFile({ srcFs: o.srcFs, srcRemote: v.path, dstFs: o.dir, dstRemote: v.local, protectedRemotes: o.protectedRemotes, group: o.group })
      const job = await o.rc<Job>(cmd.path, cmd.params)
      let failures = 0
      for (;;) {
        if (o.stopped()) {
          const end = await stopJob(o.rc, job)
          if (end === 'unknown') throw new Error(RECEIVE_TEXT.stopUnconfirmed)
          return 'stopped'
        }
        let st: JobStatus | 'gone'
        let stats: { bytes?: number; speed?: number } | undefined
        try {
          st = await jobStatus(o.rc, job)
          stats = await o.rc<{ bytes?: number; speed?: number }>('core/stats', { group: o.group }).catch(() => undefined)
          failures = 0
        } catch (e) {
          if (++failures < MAX_POLL_FAILURES) {
            await sleep(pollMs)
            continue
          }
          throw e
        }
        if (st === 'gone') throw new Error(RECEIVE_TEXT.lost)
        const bytes = typeof stats?.bytes === 'number' && stats.bytes >= 0 ? stats.bytes : 0
        const speed = typeof stats?.speed === 'number' && stats.speed >= 0 ? stats.speed : 0
        try {
          // The group counts every volume so far; a volume's own bytes never exceed its size.
          o.onBytes(Math.min(before + v.size, Math.max(before, bytes)), speed)
        } catch {
          /* a listener's failure is not the download's */
        }
        if (st.finished) {
          if (!st.success) throw new Error(RECEIVE_TEXT.failed(withoutIds(shownError(st.error || '알 수 없는 오류'))))
          break
        }
        await sleep(pollMs)
      }
      before += v.size
      try {
        o.onBytes(before, 0)
      } catch {
        /* as above */
      }
    }
    return 'done'
  } finally {
    await o.rc('core/stats-delete', { group: o.group }).catch(() => undefined)
  }
}
