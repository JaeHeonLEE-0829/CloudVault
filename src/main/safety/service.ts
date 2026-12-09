// The safety nets of v13.4 in one place: what index.ts calls at start, what the troubleshooting screen reads
// (safety:state) and the notices. Everything touching rclone, the queues or the windows comes in through the deps.
import path from 'node:path'
import type { BackupSetView, CheckReport, DiskState, HeldWork, SafeMode, SafetyNotice, SafetyState } from '../../shared/safety'
import { applyRestore, backupDue, BackupStore, parsePending, PENDING_RESTORE, REASON_TEXT, type PendingRestore } from './backups'
import { readJson, removeFile, writeJsonAtomic } from './files'
import { MoveJournalFile, noticeOf, type MoveJournal } from './moveJournal'
import { lastRunEnd, RunMarker, safeModeFor } from './runMarker'
import { healChoices, keepBroken, putBack, type HealChoice } from './selfHeal'
import { RCLONE_CONF, scanStateFiles, stateFile, type FileScan } from './stateFiles'
import { shortDate, verdicts, worstOf, type CheckFacts } from './startCheck'

export const BIN_RUN_FILE = 'bin-run.json'

export type SafetyDeps = {
  /** userData. */
  profile: string
  argv: readonly string[]
  appVersion: string
  build: string
  log: (line: string) => void
  /** 'safety:changed' to the main window (never throws). */
  emit: (s: SafetyState) => void
  /** A Windows notification (never throws). */
  toast: (title: string, body: string) => void
  now?: () => number
}

/** What the start found, for the start check and the diagnostics. */
export type StartFindings = {
  files: FileScan[]
  heal: HealChoice[]
  healed: { name: string; at: number }[]
  lastRun: 'clean' | 'unclean' | 'first'
  transfersCut: number
  binCut: 'restore' | 'delete' | 'empty' | null
}

export class SafetyService {
  readonly dir: string
  readonly marker: RunMarker
  readonly backups: BackupStore
  readonly journal: MoveJournalFile
  readonly safeMode: SafeMode
  readonly held = new Set<HeldWork>()
  private readonly now: () => number
  private notices: SafetyNotice[] = []
  private check: CheckReport | null = null
  private disk: DiskState = { level: 'ok', drive: null, freeBytes: null }
  private unexpectedCount = 0
  private unexpectedAt = 0
  private unexpectedTold = false
  private startScreen: 'troubleshoot' | null = null
  /** The journal while it is a notice (found at start, or kept after rclone went away). */
  private cutMove: MoveJournal | null = null
  /** Where rclone keeps its config (from rclone; else as last known). */
  confPath: string | null
  /** The build of the run before this one (early() reads it before this run's is written). */
  private priorBuild: string | null = null
  findings: StartFindings = { files: [], heal: [], healed: [], lastRun: 'first', transfersCut: 0, binCut: null }

  constructor(private readonly deps: SafetyDeps) {
    this.now = deps.now ?? Date.now
    this.dir = path.join(deps.profile, 'safety')
    this.marker = new RunMarker(this.dir)
    this.confPath = this.marker.rcloneConf
    this.backups = new BackupStore({
      profile: deps.profile,
      rcloneConf: () => this.confPath,
      app: deps.appVersion,
      build: deps.build,
      now: this.now,
      log: deps.log
    })
    this.journal = new MoveJournalFile(this.dir, { now: this.now, log: deps.log })
    this.safeMode = safeModeFor({ runs: this.marker.previous, now: this.now(), argv: deps.argv })
    if (this.safeMode.on) for (const h of ['transfers', 'drive', 'index', 'thumbs'] as const) this.held.add(h)
  }

  private log(line: string): void {
    try {
      this.deps.log(line)
    } catch {
      /* never */
    }
  }

  /**
   * The first thing boot() does, before the settings or any store is read: the run is written down, a restore asked
   * for is applied, the state files are looked at, broken 'auto' ones are put back and broken 'ask' ones kept aside.
   */
  early(): void {
    const previous = this.marker.previous
    this.priorBuild = this.marker.lastBuild
    this.findings.lastRun = lastRunEnd(previous)
    this.marker.begin({ now: this.now(), build: this.deps.build, safe: this.safeMode.on })
    if (this.safeMode.on) this.log(`안전 모드로 시작 (${this.safeMode.reason})`)
    this.applyPending()
    const files = scanStateFiles(this.deps.profile)
    const heal = healChoices(files, (name) => {
      const g = this.backups.newestGood(name)
      return g ? { id: g.id, at: g.at } : null
    })
    for (const h of heal) {
      const label = stateFile(h.name)?.label ?? h.name
      if (h.action === 'auto' && h.from) {
        const bytes = this.backups.read(h.from.id, h.name)
        if (bytes && putBack(this.deps.profile, h.name, bytes)) {
          this.findings.healed.push({ name: h.name, at: h.from.at })
          this.log(`깨진 기록 파일을 백업에서 되살림: ${h.name}`)
          this.notice('healed', `${label} 파일이 깨져 있어 ${shortDate(h.from.at)} 백업에서 되살렸습니다. 깨진 파일은 옆에 남겨 두었습니다.`)
          continue
        }
      }
      // Kept aside now, before the store that reads it leniently saves over it.
      keepBroken(this.deps.profile, h.name)
      this.log(`깨진 기록 파일: ${h.name} (${h.action === 'none' ? '되살릴 백업 없음' : '되살리기를 기다림'})`)
    }
    // As found (a healed file shows as the broken one it was; its check line says it was put back).
    this.findings.files = files
    this.findings.heal = heal.filter((h) => !this.findings.healed.some((x) => x.name === h.name))
    // Batches that were running or being checked when the last run ended (read before the queue resets them).
    const t = readJson(path.join(this.deps.profile, 'transfers.json')) as { batches?: { status?: unknown }[] } | undefined
    this.findings.transfersCut = Array.isArray(t?.batches) ? t.batches.filter((b) => b?.status === 'running' || b?.status === 'scanning').length : 0
    // A run of the bin that the end of the app cut off: one line in the check, then forgotten.
    const bin = readJson(path.join(this.dir, BIN_RUN_FILE)) as { kind?: unknown } | undefined
    if (bin && (bin.kind === 'restore' || bin.kind === 'delete' || bin.kind === 'empty')) this.findings.binCut = bin.kind
    removeFile(path.join(this.dir, BIN_RUN_FILE))
    const j = this.journal.read()
    if (j) {
      this.cutMove = j
      this.log(`지난번 옮기기가 끊겨 있음: ${j.paths.length}개 중 ${j.done}개 완료`)
    }
    if (this.safeMode.on) this.startScreen = 'troubleshoot'
  }

  /** A restore asked for in the last run: applied once (the request goes first, so a failure never repeats). */
  private applyPending(): void {
    const file = path.join(this.dir, PENDING_RESTORE)
    const pending = parsePending(readJson(file))
    removeFile(file)
    if (!pending) return
    const r = applyRestore(this.backups, pending, { profile: this.deps.profile, confNow: this.confPath })
    const when = r.at !== null ? shortDate(r.at) : ''
    if (r.refused) {
      this.log(`백업에서 되돌리기 안 함 (${r.refused === 'no-set' ? '백업을 찾지 못함' : '지금 파일을 먼저 저장하지 못함'})`)
      this.notice('restore-failed', r.refused === 'no-set' ? '되돌릴 백업을 찾지 못해 아무것도 바꾸지 않았습니다.' : '지금 파일을 먼저 백업하지 못해 아무것도 바꾸지 않았습니다.')
      return
    }
    this.log(`백업에서 되돌림: 파일 ${r.put.length}개${r.failed.length ? `, 실패 ${r.failed.length}개` : ''}`)
    if (r.failed.length) this.notice('restore-failed', `${when} 백업에서 ${r.put.length}개를 되돌렸고 ${r.failed.length}개는 되돌리지 못했습니다. 바꾸기 전 파일은 백업으로 남겨 두었습니다.`)
    else this.notice('restored', `${when} 백업에서 ${r.put.length}개 파일을 되돌렸습니다. 바꾸기 전 파일은 백업으로 남겨 두었습니다.`)
  }

  /**
   * Right after rclone answered (before the stores load): where its config is, then the start's backup set when one is
   * due (the first start of another build, or the newest set older than a day).
   */
  afterRclone(confPath: string | null): void {
    if (confPath) {
      this.confPath = confPath
      this.marker.setRcloneConf(confPath)
    }
    const reason = backupDue({ newestAt: this.backups.info().newestAt, now: this.now(), build: this.deps.build, lastBuild: this.priorBuild })
    if (reason) this.backups.make(reason)
  }

  // ---- notices ----

  notice(kind: SafetyNotice['kind'], text: string): void {
    this.notices = [...this.notices.filter((n) => n.kind !== kind || kind === 'healed'), { id: `${kind}-${this.now()}-${this.notices.length}`, kind, text, at: this.now() }].slice(-20)
    this.changed()
  }

  dismissNotice(id: unknown): void {
    this.notices = this.notices.filter((n) => n.id !== id)
    this.changed()
  }

  /** An error the main process did not expect: counted, and told once per run. */
  unexpected(): void {
    this.unexpectedCount++
    this.unexpectedAt = this.now()
    if (!this.unexpectedTold) {
      this.unexpectedTold = true
      const text = '예상하지 못한 문제가 생겼습니다. 앱은 계속 동작합니다. 진행 중인 전송이 없을 때 앱을 다시 시작하는 것이 좋습니다.'
      this.notices = [...this.notices, { id: `unexpected-${this.now()}`, kind: 'unexpected' as const, text, at: this.now() }].slice(-20)
      try {
        this.deps.toast('CloudVault', text)
      } catch {
        /* the notice stays in the window */
      }
    }
    this.changed()
  }

  // ---- the parts the state shows ----

  setCheck(facts: CheckFacts, withDrive: boolean): CheckReport {
    const lines = verdicts(facts)
    this.check = { at: this.now(), lines, worst: worstOf(lines), withDrive }
    this.changed()
    return this.check
  }

  setDisk(d: DiskState): void {
    this.disk = d
    this.changed()
  }

  get diskNow(): DiskState {
    return this.disk
  }

  setStartScreen(s: 'troubleshoot' | null): void {
    this.startScreen = s
    this.changed()
  }

  /** The cut-off move as a notice (null when there is none). */
  get move(): MoveJournal | null {
    return this.cutMove
  }

  /** A move ended while rclone was away: its journal stays and is offered like one found at start. */
  moveCut(): void {
    this.cutMove = this.journal.read()
    this.changed()
  }

  /** The journal of the cut-off move is gone (resumed, or the user let it be). */
  moveSettled(): void {
    this.cutMove = null
    this.changed()
  }

  release(what: HeldWork): void {
    this.held.delete(what)
    this.changed()
  }

  state(): SafetyState {
    return {
      safeMode: this.safeMode,
      held: [...this.held],
      startScreen: this.startScreen,
      check: this.check,
      disk: this.disk,
      move: this.cutMove ? noticeOf(this.cutMove) : null,
      notices: [...this.notices],
      backups: this.backups.info(),
      unexpected: this.unexpectedCount ? { count: this.unexpectedCount, lastAt: this.unexpectedAt } : null
    }
  }

  private changed(): void {
    try {
      this.deps.emit(this.state())
    } catch {
      /* the window is going away */
    }
  }

  // ---- backups, restore ----

  backupNow(): BackupSetView {
    const made = this.backups.make('manual')
    if (!made) throw new Error('백업을 만들지 못했습니다. 디스크 공간과 앱의 데이터 폴더를 확인해 주세요.')
    this.changed()
    const view = this.backups.views(this.confPath).find((v) => v.id === made.id)
    if (!view) throw new Error('백업을 만들지 못했습니다.')
    return view
  }

  backupViews(): BackupSetView[] {
    return this.backups.views(this.confPath)
  }

  /**
   * Writes down a restore for the next start. `files` absent: every state file of the set; rclone.conf only with
   * `rcloneConf`. Throws the sentence for the screen when there is nothing to restore.
   */
  askRestore(set: unknown, files: unknown, rcloneConf: unknown): void {
    const m = typeof set === 'string' ? this.backups.manifestOf(set) : null
    if (!m || typeof set !== 'string') throw new Error('그 백업을 찾지 못했습니다.')
    const names = Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string' && (!!stateFile(f) || f === RCLONE_CONF)) : undefined
    const pending: PendingRestore = {
      version: 1,
      set,
      rcloneConf: rcloneConf === true,
      at: this.now(),
      ...(names ? { files: names.filter((n) => n !== RCLONE_CONF) } : {})
    }
    writeJsonAtomic(path.join(this.dir, PENDING_RESTORE), pending)
    this.log(`백업에서 되돌리기 예약 (${REASON_TEXT[m.reason]} ${shortDate(m.at)})${pending.rcloneConf ? ', rclone 설정 포함' : ''}`)
  }

  /** [되살리기] of a check line: the file from the newest set in which it read. */
  askHeal(name: unknown): void {
    if (typeof name !== 'string' || !stateFile(name)) throw new Error('되살릴 파일이 올바르지 않습니다.')
    const good = this.backups.newestGood(name)
    if (!good) throw new Error('이 파일을 되살릴 백업이 없습니다.')
    this.askRestore(good.id, [name], false)
  }

  // ---- the bin run marker ----

  binRunning(kind: 'restore' | 'delete' | 'empty' | null): void {
    const file = path.join(this.dir, BIN_RUN_FILE)
    try {
      if (kind) writeJsonAtomic(file, { kind, at: this.now() })
      else removeFile(file)
    } catch {
      /* only a hint for the next start's check */
    }
  }
}
