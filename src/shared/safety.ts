// v13.4 safety nets and ways back, as the main process and the windows share them. Kept apart from types.ts on purpose
// (as recycleBin.ts is). Nothing here carries a secret; vault paths appear only where the screen needs them (the target
// of a cut-off move) and never leave the profile.

/** One line of the start check: 정상 / 주의 / 문제. */
export type Verdict = 'ok' | 'warn' | 'problem'

/** What safe mode holds back until the user starts it by hand (safety:startHeld). */
export type HeldWork = 'transfers' | 'drive' | 'index' | 'thumbs'

/**
 * What a check line's button does; the window calls the channel named here.
 * - heal-file: safety:heal { file } (the file from the newest backup in which it read; the app restarts)
 * - open-restore: the list of backups (safety:backups, then safety:restore); for rclone.conf its own check box there
 * - reconnect-drive: safety:reconnectDrive · restart-rclone: safety:restartRclone
 * - resume-move: safety:resumeMove (and safety:dismissMove for [그대로 두기])
 * - show-interrupted: the transfer screen's list of cut-off copies into the drive (xdrive:get / xdrive:clearInterrupted)
 * - export-recovery-kit: setup:exportRecoveryKit · open-bin: the bin (휴지통) view of the vault screen
 * - start-held: safety:startHeld { what } · restart-normal: safety:restart { mode: 'normal' }
 * - backup-now: safety:backupNow
 */
export type RepairId =
  | 'heal-file'
  | 'open-restore'
  | 'backup-now'
  | 'reconnect-drive'
  | 'restart-rclone'
  | 'resume-move'
  | 'show-interrupted'
  | 'export-recovery-kit'
  | 'open-bin'
  | 'start-held'
  | 'restart-normal'

export type Repair = { id: RepairId; label: string; file?: string; what?: HeldWork }

/** `id` is stable per kind of fact (e.g. 'file:settings.json', 'rclone', 'disk'), for the window's keys. */
export type CheckLine = { id: string; verdict: Verdict; text: string; repair?: Repair }

/** `withDrive`: the on-demand check that also asked Google Drive once. */
export type CheckReport = { at: number; lines: CheckLine[]; worst: Verdict; withDrive: boolean }

/** Why this run is in safe mode: the `--safe` argument, three unclean starts in ten minutes, or the start-up dialog. */
export type SafeModeReason = 'arg' | 'crashes' | 'dialog'
export type SafeMode = { on: false } | { on: true; reason: SafeModeReason }

export type DiskLevel = 'ok' | 'low' | 'critical'
/** The worst of the drives that hold the profile, the thumbnails and rclone's cache. `drive`: its letter ('C:'). */
export type DiskState = { level: DiskLevel; drive: string | null; freeBytes: number | null }

/**
 * A move of several steps that was cut off (S6): `done` of `total` picked items went; `moved` counts every file and
 * folder that went (a merge's children too). `cut`: the app ended during it, or rclone went away during it.
 * `target`: the vault folder it moved into ('' = the top).
 */
export type MoveNotice = {
  total: number
  done: number
  moved: number
  choice: 'keepBoth' | 'merge' | null
  target: string
  startedAt: number
  cut: 'crash' | 'rclone'
}

/**
 * A one-time notice of the safety nets, shown until dismissed (safety:dismissNotice).
 * healed: a broken state file was put back from a backup at start · restored: a restore asked for was done at start ·
 * restore-failed: some of it could not be · unexpected: an error the app did not expect (a restart is advised when no
 * transfer runs) · disk-low: free space fell under 5 GB.
 */
export type SafetyNotice = { id: string; kind: 'healed' | 'restored' | 'restore-failed' | 'unexpected' | 'disk-low'; text: string; at: number }

export type BackupInfo = {
  count: number
  newestAt: number | null
  /** The newest set in which every file read. */
  newestGoodAt: number | null
  /** Sets that hold a copy of rclone.conf (the vault's key on this PC). */
  rcloneConfCopies: number
}

export type SafetyState = {
  safeMode: SafeMode
  /** What safe mode holds back and the user has not started yet (empty outside safe mode). */
  held: HeldWork[]
  /** The window should open (or go) on the troubleshooting part of the settings (safe mode, the fallback page's button). */
  startScreen: 'troubleshoot' | null
  /** The last start check (at start, or on demand); null until the first has run. */
  check: CheckReport | null
  disk: DiskState
  move: MoveNotice | null
  notices: SafetyNotice[]
  backups: BackupInfo
  /** Errors in the main process the app did not expect, since it started. */
  unexpected: { count: number; lastAt: number } | null
}

export type BackupReason = 'daily' | 'new-build' | 'before-restore' | 'manual'

/**
 * Files that hold work in progress (the transfer list, the MEGA migration, v13.7 the archive jobs): restoring one brings back old, unfinished
 * work. They are never ticked by default, and a restore or heal that put one back holds that work at the next start
 * until the user starts it (as safe mode does).
 */
export const WORK_FILES: readonly string[] = ['transfers.json', 'migration.json', 'extract-jobs.json']
/** Not ticked when a set is opened (the work files, and the drive's record, whose old count can connect the drive). */
export const UNTICKED_FILES: readonly string[] = [...WORK_FILES, 'xdrive.json']

/**
 * One file of a backup set as the restore list shows it. `parsed` false: the copy does not read (it is never restored).
 * `change`: what differs from the file as it is now, in plain words ('12 → 9개', '다름', '같음', '지금은 없음'), null when
 * it can not be told.
 */
export type BackupFileView = { name: string; label: string; parsed: boolean; change: string | null; rcloneConf?: true }

export type BackupSetView = {
  id: string
  at: number
  reason: BackupReason
  /** '하루 한 번' · '새 판으로 처음 시작' · '되돌리기 전' · '직접 만듦' */
  reasonText: string
  allParsed: boolean
  bytes: number
  files: BackupFileView[]
  /** The changes as lines for the list ('즐겨찾기 12 → 9개'); files that are the same are left out. */
  changes: string[]
}

/** The actions of the troubleshooting screen that may be refused while they would cut something short. */
export type SafetyAction = 'reconnect-drive' | 'restart-rclone' | 'restore' | 'restart-app' | 'resume-move'
