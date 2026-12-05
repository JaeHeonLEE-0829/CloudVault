// Sending a routed batch: file-list copies and single-file copies, each started as an rclone job and followed until
// it ends, then the empty folders, each made by one direct call (no job).
import { mkdirSync, writeFileSync } from 'node:fs'
import { buildCopy, buildCopyFile, buildMkdir, type RcCommand } from '../rclone/commands'
import type { JobStatus, RcCaller } from '../rclone/client'
import { MAX_POLL_FAILURES, jobStatus, stopJob, type Job } from '../rclone/job'
import { blockerOf } from './blocks'
import { addFailedName, applyProgress, beginJob, beginSend, planWork, type RcStats, type Run } from './counting'
import { transfersFor } from './pace'
import type { Routed, Send } from './route'
import type { ScanGroup, ScanResult } from './scan'
import type { Reach } from './offline'
import { listFilePath } from './tempfiles'
import type { TransferBatch } from '../../shared/types'

/**
 * The error of a run whose job may still be sending: its batch fails with it rather than sending again beside the job,
 * unless a different rclone process answers by then (the job went away with the old one; the queue's run()).
 */
const STOP_UNCONFIRMED = '보내던 작업이 멈췄는지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.'

/** What the queue lends to a send. Its state is read through functions, as it is replaced as a whole. */
export type SendContext = {
  rc: RcCaller
  tmpDir: string
  pollMs: number
  protectedRemotes: () => Promise<string[]>
  halted: () => boolean
  stopping: () => boolean
  nap: (ms: number) => Promise<void>
  changed: () => void
  progressed: () => void
  /** Is Google Drive in reach? Asked by a job that ended with a network error (may take up to 15 s). */
  reach: () => Promise<Reach>
}

/**
 * One copy job of a run: a list copy of `files`, `transfers` at once, or (`to`) one file copied alone to that path.
 * `overwrite`: the files the user chose to replace; every other job leaves what is there alone.
 */
type CopyJob = { g: ScanGroup; overwrite: boolean; files: Send[]; transfers: number; to?: string }

export async function sendRouted(
  batch: TransferBatch,
  scan: ScanResult,
  run: Run,
  routed: Routed,
  ctx: SendContext
): Promise<void> {
  const { sends } = routed
  beginSend(batch, scan, run, routed)
  if (!sends.length && !scan.groups.some((g) => g.emptyDirs.length)) return

  // The copy jobs of the run, in the order they run. New files first, and they never overwrite: a file that turned
  // up on the receiving side since the pre-check (which can be hours old by the time the copy reaches it) is left
  // alone and counts as not sent. Then the files the user chose to replace.
  const jobs: CopyJob[] = []
  for (const overwrite of [false, true]) {
    for (const g of scan.groups) {
      const mine = sends.filter((s) => s.g === g && s.overwrite === overwrite)
      // A list copy writes every file under its sending-side name. How many it sends at once is decided by its own
      // files (pace.ts): small files go 8 at a time.
      const listed = mine.filter((s) => s.to === undefined)
      if (listed.length) jobs.push({ g, overwrite, files: listed, transfers: transfersFor(listed.map((s) => s.f.size)) })
      // A file that goes under another name or spelling is copied alone.
      for (const s of mine) if (s.to !== undefined) jobs.push({ g, overwrite, files: [s], transfers: 1, to: s.to })
    }
  }
  // What the run's files weigh in its time left, known before the first of them is sent.
  planWork(run, batch.direction, jobs.map((j) => ({ files: j.files.length, transfers: j.transfers })))

  batch.status = 'running'
  // Saved before anything is sent, with the names 'keepBoth' chose.
  ctx.changed()
  const protectedRemotes = await ctx.protectedRemotes()
  // A run stopped earlier on this daemon left its counts and failures in the group.
  await ctx.rc('core/stats-delete', { group: run.group })
  for (const job of jobs) {
    const { g, overwrite } = job
    beginJob(run, batch.direction, { files: job.files.length, transfers: job.transfers })
    if (job.to === undefined) {
      const list = listFilePath(ctx.tmpDir, run.group, run.listFiles.length)
      mkdirSync(ctx.tmpDir, { recursive: true })
      run.listFiles.push(list)
      writeFileSync(list, job.files.map((s) => s.f.rel).join('\n'), 'utf8')
      const cmd = buildCopy({
        srcFs: g.srcFs,
        dstFs: g.dstFs,
        filesFromRaw: list,
        group: run.group,
        ignoreExisting: !overwrite,
        transfers: job.transfers,
        protectedRemotes
      })
      if ((await follow(batch, run, cmd, overwrite, ctx)) === 'stopped') return
    } else {
      const [{ f }] = job.files
      const cmd = buildCopyFile({
        srcFs: g.srcFs,
        srcRemote: f.rel,
        dstFs: g.dstFs,
        dstRemote: job.to,
        group: run.group,
        ignoreExisting: !overwrite,
        protectedRemotes
      })
      const before = run.transfers
      const result = await follow(batch, run, cmd, overwrite, ctx)
      if (result === 'stopped') return
      // A file that can not be read fails, and one that is already there (or unchanged) is skipped, both
      // without an entry in core/transferred.
      if (result === 'failed' || run.transfers === before) addFailedName(run, f.rel)
    }
  }
  for (const g of scan.groups) {
    for (const dir of g.emptyDirs) {
      if (ctx.halted()) {
        run.cut = true
        return
      }
      const cmd = buildMkdir({ fs: g.dstFs, remote: dir, protectedRemotes })
      await ctx.rc(cmd.path, cmd.params)
    }
  }
}

function progress(batch: TransferBatch, run: Run, stats: RcStats, ctx: SendContext): void {
  applyProgress(batch, run, stats)
  ctx.progressed()
}

/**
 * Starts one job and follows it until it ends, as the migration's copyJob does: a few failed status reads
 * are tolerated, the batch's numbers come from the group's stats, and a job that succeeded with new errors
 * in its stats has failed. Whatever ends the following early, the job is stopped first: it never runs on
 * unwatched. 'stopped': the run sends nothing more (it has to end, met an error that blocks, or rclone lost
 * the job; see the queue's run()).
 */
async function follow(
  batch: TransferBatch,
  run: Run,
  cmd: RcCommand,
  overwriting: boolean,
  ctx: SendContext
): Promise<'ok' | 'failed' | 'stopped'> {
  if (ctx.halted()) {
    run.cut = true
    return 'stopped'
  }
  const job = await ctx.rc<Job>(cmd.path, cmd.params)
  let result: 'ok' | 'failed' | 'stopped' | 'halted'
  try {
    result = await watch(batch, run, job, overwriting, ctx)
  } catch (e) {
    // Its status can not be read any more. The batch runs again if rclone shows it no longer has the job; otherwise
    // the run ends with the error, and run() tells by the rclone that answers whether rclone went away.
    if ((await stopJob(ctx.rc, job)) === 'gone') {
      run.lost = true
      return 'stopped'
    }
    throw e
  }
  if (result !== 'halted') return result
  const end = await stopJob(ctx.rc, job)
  // A job that may still be sending: the run ends with an error rather than waiting to run again beside it. Its batch
  // fails, unless a different rclone process answers by then (run).
  if (end === 'unknown' && !ctx.stopping()) throw new Error(STOP_UNCONFIRMED)
  // A cancelled batch keeps the numbers of what it sent: they are read once more now the job has stopped.
  if (end === 'ended' && !ctx.stopping()) {
    const stats = await ctx.rc<RcStats>('core/stats', { group: run.group }).catch(() => undefined)
    if (stats) progress(batch, run, stats, ctx)
  }
  run.cut = true
  return 'stopped'
}

/** 'halted': the run has to end (halted()); follow() stops the job. */
async function watch(
  batch: TransferBatch,
  run: Run,
  job: Job,
  overwriting: boolean,
  ctx: SendContext
): Promise<'ok' | 'failed' | 'stopped' | 'halted'> {
  const errorsBefore = run.errors
  let failures = 0
  for (;;) {
    if (ctx.halted()) return 'halted'
    // The stats decide what was sent, so a round whose stats can not be read is read again: after the job
    // has ended, a missed read would show files that did arrive as not sent.
    let st: JobStatus | 'gone'
    let stats: RcStats
    try {
      st = await jobStatus(ctx.rc, job)
      if (st === 'gone') {
        // rclone went away and came back without the job. Its number may be another job's now: that is neither
        // read nor stopped. The batch runs again, and its next run sends what did not arrive.
        run.lost = true
        return 'stopped'
      }
      stats = await ctx.rc<RcStats>('core/stats', { group: run.group })
      failures = 0
    } catch (e) {
      if (++failures < MAX_POLL_FAILURES) {
        await ctx.nap(ctx.pollMs)
        continue
      }
      throw e
    }
    progress(batch, run, stats, ctx)
    // rclone keeps only the latest finished transfers of a group: read them on every round. A new file that
    // rclone only checked was already there and was skipped. A copy that overwrites checks each file before
    // it replaces it, so there only errors count (its checks of the new files were read when those ran).
    const done = await ctx.rc<{ transferred?: { name: string; error?: string; checked?: boolean }[] }>(
      'core/transferred',
      { group: run.group }
    ).catch(() => undefined)
    for (const t of done?.transferred ?? []) if (t.error || (t.checked && !overwriting)) addFailedName(run, t.name)
    if (st.finished) {
      const error = !st.success
        ? st.error || stats.lastError
        : run.errors > errorsBefore
          ? (stats.lastError ?? `오류 ${run.errors - errorsBefore}개`)
          : undefined
      if (!error) return 'ok'
      run.error = String(error)
      // Every further job would meet an error that blocks too. For a network error ('offline') Google Drive is asked
      // here, once: with the connection gone each further job would only run into its timeouts, so the run stops and
      // the queue uses the answer (run.reach) to rest. Should Google Drive be in reach, the error is this job's own:
      // the blocker is dropped and the run goes on with its next job, as before the rest existed.
      run.blocker = blockerOf(batch.direction, st.error, stats.lastError)
      if (run.blocker === 'offline') {
        run.reach = await ctx.reach()
        if (run.reach === 'yes') run.blocker = undefined
      }
      return run.blocker ? 'stopped' : 'failed'
    }
    await ctx.nap(ctx.pollMs)
  }
}
