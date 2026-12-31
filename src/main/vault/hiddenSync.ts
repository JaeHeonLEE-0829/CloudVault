// Shares the hidden list (hidden.json) between the PCs of a vault: one small file, encrypted with the vault's own keys
// (names and content), in the folder 'cloudvault-sync' of the same Google Drive, beside the vault folder and not in it: no
// listing, search or drive letter shows it. The rules of the merge are src/shared/hiddenSync.ts.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Hidden } from '../../shared/hidden'
import { hiddenDifference, mergeShared, parseShared, type HiddenSyncState, type SharedHidden, type ShownMark } from '../../shared/hiddenSync'
import { waitJob, type RcCaller } from '../rclone/client'
import { buildCopyFile, syncFolderFs, type RcCommand } from '../rclone/commands'
import { freshNonce } from './trash'

export const SHARED_NAME = 'hidden.json'
/** A list of tens of thousands of paths; more than this is not one this app wrote. */
const SHARED_MAX = 32 * 1024 * 1024
const CALL_MS = 30_000
const COPY_MS = 60_000
/** After a failure it is tried again by itself: soon, then seldom. */
const RETRY_MS = [15_000, 60_000, 300_000]

export type HiddenSyncResult = 'synced' | 'off'

export type HiddenSyncDeps = {
  rc: () => RcCaller
  /** The two remote names of the vault, or null while there is no vault to share with (setup unfinished, safe mode). */
  place: () => Promise<{ vaultRemote: string; driveRemote: string } | null>
  protectedRemotes: () => Promise<string[]>
  /** A folder of the profile for the two passing files. */
  dir: string
  /** This PC's list, or null while hidden.json does not read: nothing is shared then. */
  read: () => { hidden: Hidden; state: HiddenSyncState } | null
  /** Saves the merged list here. `changed`: the paths hidden or shown by it. */
  apply: (merged: { hidden: Hidden; shown: ShownMark[] }, changed: string[]) => void
  log: (line: string) => void
  copyPollMs?: number
}

export class HiddenSync {
  private current: Promise<HiddenSyncResult> | undefined
  private next: Promise<HiddenSyncResult> | undefined
  private failures = 0
  private retry: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  private lastAt = 0
  /** The one string of the shared folder: each new one stays in rclone's memory. A new one after a failure. */
  private nonce = freshNonce()

  constructor(private readonly deps: HiddenSyncDeps) {}

  /** Shares now. A call while one runs is answered by the one after it, which sees what changed since. */
  sync(): Promise<HiddenSyncResult> {
    if (this.current) {
      this.next ??= this.current.then(
        () => this.follow(),
        () => this.follow()
      )
      return this.next
    }
    this.current = this.once().then(
      (r) => {
        this.current = undefined
        this.failures = 0
        this.lastAt = Date.now()
        this.clearRetry()
        return r
      },
      (e: unknown) => {
        this.current = undefined
        this.later(e)
        throw e
      }
    )
    return this.current
  }

  /** Shares in the background, unless it was done less than `ms` ago. A failure is tried again by itself. */
  soon(ms = 0): void {
    if (this.stopped || (ms > 0 && Date.now() - this.lastAt < ms)) return
    this.sync().catch(() => undefined)
  }

  stop(): void {
    this.stopped = true
    this.clearRetry()
  }

  private follow(): Promise<HiddenSyncResult> {
    this.next = undefined
    return this.sync()
  }

  private clearRetry(): void {
    if (this.retry !== undefined) clearTimeout(this.retry)
    this.retry = undefined
  }

  private later(e: unknown): void {
    this.nonce = freshNonce()
    // The first of a row only: a PC without a connection would fill the log.
    if (this.failures === 0) this.deps.log(`숨긴 목록 맞추기 실패: ${String((e as Error)?.message ?? e)}`)
    const wait = RETRY_MS[Math.min(this.failures, RETRY_MS.length - 1)]
    this.failures++
    this.clearRetry()
    if (this.stopped) return
    this.retry = setTimeout(() => this.soon(), wait)
    this.retry.unref?.()
  }

  private async once(): Promise<HiddenSyncResult> {
    const place = await within(this.deps.place(), CALL_MS)
    if (place === null) return 'off'
    if (this.deps.read() === null) throw new Error('hidden.json 을 읽지 못함')
    const protectedRemotes = await within(this.deps.protectedRemotes(), CALL_MS)
    const fs = syncFolderFs({ ...place, nonce: this.nonce })
    mkdirSync(this.deps.dir, { recursive: true })
    const shared = await this.fetch(fs, protectedRemotes)
    // Read after the wait: the user may have hidden something meanwhile.
    const mine = this.deps.read()
    if (mine === null) throw new Error('hidden.json 을 읽지 못함')
    const merged = mergeShared(mine.hidden, mine.state.shown, shared)
    this.deps.apply({ hidden: merged.hidden, shown: merged.shown }, hiddenDifference(mine.hidden, merged.hidden))
    if (merged.upload) await this.send(fs, protectedRemotes, { version: 1, items: merged.hidden.items, shown: merged.shown })
    return 'synced'
  }

  private async fetch(fs: string, protectedRemotes: string[]): Promise<SharedHidden | null> {
    const found = await within(
      this.deps.rc()<{ item?: { Size?: number } | null }>('operations/stat', { fs, remote: SHARED_NAME, opt: { filesOnly: true, noMimeType: true } }),
      CALL_MS
    )
    if (!found?.item) return null
    if ((found.item.Size ?? 0) > SHARED_MAX) throw new Error('나눠 쓰는 파일이 너무 큼')
    const local = path.join(this.deps.dir, 'in.json')
    try {
      rmSync(local, { force: true })
      await this.copy(buildCopyFile({ srcFs: fs, srcRemote: SHARED_NAME, dstFs: this.deps.dir, dstRemote: 'in.json', protectedRemotes, group: 'hidden-sync' }))
      if (!existsSync(local)) throw new Error('나눠 쓰는 파일을 받지 못함')
      let raw: unknown
      try {
        raw = JSON.parse(readFileSync(local, 'utf8'))
      } catch {
        raw = null
      }
      const shared = parseShared(raw)
      if (shared === null) throw new Error('나눠 쓰는 파일의 형식을 모름')
      return shared
    } finally {
      rmSync(local, { force: true })
    }
  }

  private async send(fs: string, protectedRemotes: string[], shared: SharedHidden): Promise<void> {
    const local = path.join(this.deps.dir, 'out.json')
    try {
      writeFileSync(local, JSON.stringify(shared))
      await this.copy(buildCopyFile({ srcFs: this.deps.dir, srcRemote: 'out.json', dstFs: fs, dstRemote: SHARED_NAME, protectedRemotes, group: 'hidden-sync' }))
    } finally {
      rmSync(local, { force: true })
    }
  }

  private async copy(cmd: RcCommand): Promise<void> {
    const { jobid } = await within(this.deps.rc()<{ jobid: number }>(cmd.path, cmd.params), CALL_MS)
    const until = Date.now() + COPY_MS
    const done = await waitJob(this.deps.rc(), jobid, { pollMs: this.deps.copyPollMs ?? 150, shouldStop: () => this.stopped || Date.now() > until })
    if (!done.success) throw new Error(done.stopped ? '시간 초과' : (done.error ?? 'rclone 오류'))
  }
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('시간 초과')), ms)
    work.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e: unknown) => (clearTimeout(t), reject(e as Error))
    )
  })
}
