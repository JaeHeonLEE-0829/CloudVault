// Warns before the Google storage subscription ends and offers a local copy.
import { EventEmitter } from 'node:events'
import { statfsSync } from 'node:fs'
import { buildCopy } from './rclone/commands'
import { waitJob, type RcCaller } from './rclone/client'
import { toStats } from './migration/queue'
import type { BackupState, Settings, SubscriptionState, SubscriptionWarning, Usage } from '../shared/types'

export const WARN_DAYS = 7
const DAY = 24 * 60 * 60 * 1000

/** Whole days from `now`'s local date to the local date `endsOn` (YYYY-MM-DD). */
export function daysUntil(endsOn: string, now: Date): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endsOn)
  if (!m) return undefined
  const end = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (end.getMonth() !== Number(m[2]) - 1) return undefined
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((end.getTime() - today.getTime()) / DAY)
}

/** Pure: what to tell the user given the settings, the latest quota reading and the time. */
export function evaluate(s: Settings, usage: Usage | undefined, now: Date): SubscriptionState {
  const daysLeft = s.subscriptionEndsOn ? daysUntil(s.subscriptionEndsOn, now) : undefined
  let warning: SubscriptionWarning = 'none'
  // Most urgent first.
  if (usage?.total !== undefined && usage.used !== undefined && usage.used > usage.total) warning = 'over-quota'
  else if (s.quotaShrunkFrom !== undefined) warning = 'quota-shrunk'
  else if (daysLeft !== undefined && daysLeft < 0) warning = 'ended'
  else if (daysLeft !== undefined && daysLeft <= WARN_DAYS) warning = 'ending-soon'
  const snoozed = (s.subscriptionSnoozedUntil ?? 0) > now.getTime()
  // A local copy made within the last week answers the question; older ones do not.
  const backedUp = s.lastBackupAt !== undefined && now.getTime() - s.lastBackupAt < WARN_DAYS * DAY
  return {
    endsOn: s.subscriptionEndsOn,
    daysLeft,
    warning,
    asking: warning !== 'none' && !snoozed && !backedUp,
    snoozedUntil: snoozed ? s.subscriptionSnoozedUntil : undefined,
    total: usage?.total,
    used: usage?.used,
    previousTotal: s.quotaShrunkFrom,
    lastBackupAt: s.lastBackupAt,
    lastBackupDir: s.lastBackupDir
  }
}

/** Records a quota reading; flags a shrink, and clears the flag once the quota is back. Returns true if settings changed. */
export function recordQuota(s: Settings, usage: Usage | undefined): boolean {
  if (usage?.total === undefined) return false
  let changed = false
  // The quota is back (renewed): the shrink warning ends by itself.
  if (s.quotaShrunkFrom !== undefined && usage.total >= s.quotaShrunkFrom) {
    s.quotaShrunkFrom = undefined
    changed = true
  }
  if (s.lastKnownTotal !== undefined && usage.total < s.lastKnownTotal && s.quotaShrunkFrom === undefined) {
    s.quotaShrunkFrom = s.lastKnownTotal
    changed = true
  }
  if (s.lastKnownTotal !== usage.total) {
    s.lastKnownTotal = usage.total
    changed = true
  }
  return changed
}

/** Start of the next local day: "ask me again tomorrow". */
export function nextMorning(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
}

export function warningText(st: SubscriptionState): { title: string; body: string } {
  const ask = '보관함 자료를 이 PC(로컬 저장소)에 내려받아 둘까요?'
  switch (st.warning) {
    case 'ending-soon':
      return {
        title: st.daysLeft === 0 ? 'Google 저장 용량 구독이 오늘 끝납니다' : `Google 저장 용량 구독이 ${st.daysLeft}일 뒤 끝납니다`,
        body: `종료일 ${st.endsOn}. 구독이 끝난 뒤 용량 초과가 2년 이어지면 보관함 자료가 삭제될 수 있습니다. ${ask}`
      }
    case 'ended':
      return {
        title: 'Google 저장 용량 구독 종료일이 지났습니다',
        body: `종료일 ${st.endsOn}. 용량 초과가 2년 이어지면 보관함 자료가 삭제될 수 있습니다. ${ask}`
      }
    case 'quota-shrunk':
      return {
        title: 'Google Drive 총 용량이 줄었습니다',
        body: `구독이 끝났거나 바뀐 것으로 보입니다. ${ask}`
      }
    case 'over-quota':
      return {
        title: 'Google Drive 용량을 초과했습니다',
        body: `저장된 양이 허용 용량보다 많아 새 파일을 올릴 수 없습니다. 이 상태가 2년 이어지면 Google 이 자료를 삭제할 수 있습니다. ${ask}`
      }
    default:
      return { title: '', body: '' }
  }
}

export type BackupDeps = {
  rc: () => RcCaller
  vaultRemote: string
  protectedRemotes: () => Promise<string[]> | string[]
  onFinished?: (dest: string) => void
  pollMs?: number
}

/** Copies the whole vault, decrypted, into a local folder. Re-running continues where it left off. */
export class LocalBackup extends EventEmitter {
  state: BackupState = { running: false }
  private stopRequested = false
  private done?: Promise<void>

  constructor(private deps: BackupDeps) {
    super()
  }

  /** Throws if the folder clearly can not hold the vault. `needBytes` undefined = unknown, skip the check. */
  static checkSpace(dest: string, needBytes: number | undefined): void {
    if (needBytes === undefined) return
    const fs = statfsSync(dest)
    const free = Number(fs.bavail) * Number(fs.bsize)
    if (free < needBytes) {
      const gb = (n: number): string => (n / 1024 ** 3).toFixed(1) + 'GB'
      throw new Error(`선택한 위치의 남은 공간이 부족합니다: 필요 약 ${gb(needBytes)}, 남은 공간 ${gb(free)}`)
    }
  }

  start(dest: string): BackupState {
    if (this.state.running) throw new Error('이미 로컬 저장이 진행 중입니다.')
    this.stopRequested = false
    this.state = { running: true, dest, startedAt: Date.now() }
    this.emit('update', this.state)
    this.done = this.execute(dest)
      .then((ok) => {
        this.state.ok = ok
        if (ok) this.deps.onFinished?.(dest)
      })
      .catch((e) => {
        this.state.ok = false
        this.state.error = this.stopRequested ? '로컬 저장을 중지했습니다. 다시 시작하면 이어서 진행합니다.' : String(e?.message ?? e)
      })
      .finally(() => {
        this.state.running = false
        this.state.finishedAt = Date.now()
        this.state.stats = undefined
        this.emit('update', this.state)
      })
    return this.state
  }

  async stop(): Promise<BackupState> {
    this.stopRequested = true
    await this.done
    return this.state
  }

  async wait(): Promise<BackupState> {
    await this.done
    return this.state
  }

  private async execute(dest: string): Promise<boolean> {
    const rc = this.deps.rc()
    const cmd = buildCopy({
      srcFs: `${this.deps.vaultRemote}:`,
      dstFs: dest,
      protectedRemotes: await this.deps.protectedRemotes()
    })
    const { jobid } = await rc<{ jobid: number }>(cmd.path, cmd.params)
    let errors = 0
    let lastError = ''
    const st = await waitJob(rc, jobid, {
      pollMs: this.deps.pollMs,
      shouldStop: () => this.stopRequested,
      onTick: async () => {
        const stats = await rc('core/stats', { group: `job/${jobid}` }).catch(() => undefined)
        if (!stats) return
        errors = stats.errors ?? 0
        lastError = String(stats.lastError ?? '')
        this.state.stats = toStats(stats)
        this.emit('update', this.state)
      }
    })
    if (st.stopped) throw new Error('stopped')
    if (!st.success) throw new Error(st.error || lastError)
    if (errors > 0) throw new Error(lastError || `${errors}개 파일을 내려받지 못했습니다.`)
    return true
  }
}
