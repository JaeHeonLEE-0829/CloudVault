// IPC contract shared by main, preload and renderer.
import type { UiPrefs } from './uiPrefs'
import type { Favorites } from './favorites'
import type { BinDeleteResult, BinListing, BinProgress, BinRestoreResult, BinRunning } from './recycleBin'
import type { BackupSetView, CheckReport, HeldWork, SafetyAction, SafetyState } from './safety'
import type { FileKind } from './fileKinds'
import type { UpdateChannel, UpdateRelease, UpdateState } from './update'
import type { LiteBatchScope, LiteBatchState, LiteCleanupPreview, LiteCleanupState } from './liteCopy'

export type RemoteInfo = { name: string; type: string }

/**
 * Whether the Google sign-in runs out, as Google answers a refresh of it. 'expired': Google turned the refresh
 * down (the sign-in has run out or was revoked). 'unknown': no usable answer.
 */
export type DriveLoginExpiry =
  | { kind: 'none' }
  | { kind: 'expires'; at: number }
  | { kind: 'expired' }
  | { kind: 'unknown' }

export type SetupStatus = {
  rclonePath: string
  rcloneVersion: string
  remotes: RemoteInfo[]
  hasSource: boolean
  hasDrive: boolean
  hasVault: boolean
  /** Drive is connected through rclone's shared client id (rate-limited, being retired). */
  driveSharedClient: boolean
  /** Set while Drive is connected: whose OAuth client the connection uses (the user's own client id or rclone's). */
  driveClient?: 'own' | 'shared'
  /** The own client id shortened for the screen ('123456…abcd'). The full id and the secrets stay in the main process. */
  driveClientMasked?: string
  /** When the last Google sign-in through this app finished (epoch ms). Missing for sign-ins made before it was kept. */
  driveLoggedInAt?: number
  /** Whether the sign-in runs out, as Google answered when last asked (an answer is kept ten minutes). */
  driveLoginExpiry?: DriveLoginExpiry
  /** The vault exists but holds nothing yet, so it may still be re-created with other passwords. */
  vaultResettable: boolean
  recoveryKitSaved: boolean
  winfspInstalled: boolean
  protectedRemotes: string[]
}

export type DirEntry = {
  name: string
  path: string
  isDir: boolean
  size: number
  modTime: string
}

/** One match of the name search; `folder` is the folder holding it ('' = the top of the vault). */
export type SearchHit = DirEntry & { folder: string }
/** `ready` false: there is no usable index yet. */
export type SearchResult = { ready: boolean; total: number; hits: SearchHit[] }
export type IndexStatus =
  | { state: 'none' }
  | { state: 'building'; count: number; has: { count: number; builtAt: number } | null }
  | { state: 'ready'; count: number; builtAt: number }
  | { state: 'failed'; reason: string; has: { count: number; builtAt: number } | null }

export type ItemStatus = 'pending' | 'running' | 'done' | 'error'

export type MigrationItem = {
  id: string
  /** Path inside the source remote. '' means the remote root. */
  src: string
  /** Copy only the files directly in `src`, not its sub-folders. */
  rootFilesOnly: boolean
  status: ItemStatus
  attempts: number
  lastError?: string
  /** Bytes of the files the running (or last) run moved. */
  bytes?: number
  /** Bytes of the files the runs before that one moved; `bytes` is never part of it. */
  movedBefore?: number
  finishedAt?: number
}

export type TransferStats = {
  bytes: number
  totalBytes: number
  speed: number
  eta: number | null
  transfers: number
  totalTransfers: number
  errors: number
  transferring: { name: string; percentage: number; speed: number; size: number }[]
}

export type MigrationPhase = 'idle' | 'running' | 'paused' | 'waiting-quota' | 'finished'

export type MigrationState = {
  phase: MigrationPhase
  /** When phase is 'waiting-quota': epoch ms at which the queue retries. */
  resumeAt?: number
  waitReason?: string
  items: MigrationItem[]
  currentId?: string
  stats?: TransferStats
  /** Set while the fast path is handling the current item's big files. */
  fast?: FastState
}

/** Progress of the fast path: MEGA's own client downloads into a capped local folder, rclone uploads from it. */
export type FastState = {
  totalFiles: number
  totalBytes: number
  doneFiles: number
  doneBytes: number
  downloading: number
  uploading: number
  stagedBytes: number
  capBytes: number
  /** Big files left for the ordinary copy. */
  left: number
}

export type FastSettings = {
  enabled: boolean
  /** Folder the big files pass through. Empty until the user picks one. */
  stagingDir: string
  capGb: number
  /** MEGA's command-line client is installed. */
  installed: boolean
  /** Free space on the staging folder's drive, when a folder is set. */
  freeBytes?: number
  /** Optional separate folder for files larger than the cap. Empty when not used. */
  bigDir: string
  bigFreeBytes?: number
  /** Why fast mode could not be used the last time it was tried. */
  lastProblem?: string
}

export type VerifyKind = 'size' | 'quick' | 'download'

export type VerifyResult = {
  kind: VerifyKind
  path: string
  startedAt: number
  finishedAt: number
  ok: boolean
  summary: string
  source?: { count: number; bytes: number }
  dest?: { count: number; bytes: number }
  /** At most LIST_CAP entries each; the true totals are in the *Count fields. */
  missingOnDst?: string[]
  differ?: string[]
  errors?: string[]
  missingCount?: number
  differCount?: number
  errorCount?: number
  /** Text file holding the complete lists, written when any list was cut short. */
  listFile?: string
}

export type VerifyState = {
  running: boolean
  kind?: VerifyKind
  path?: string
  startedAt?: number
  results: VerifyResult[]
  error?: string
}

export type MountState = { mounted: boolean; mountPoint: string; autoMount: boolean }

export type Usage = { total?: number; used?: number; free?: number }

/**
 * Google does not expose the subscription end date, so the user enters it.
 * Independently the app watches the Drive quota and warns if it shrinks.
 */
export type SubscriptionWarning =
  | 'none'
  /** 7 days or less until `endsOn`. */
  | 'ending-soon'
  /** `endsOn` has passed. */
  | 'ended'
  /** Drive's total quota is smaller than the last time we looked. */
  | 'quota-shrunk'
  /** More is stored than the quota allows. */
  | 'over-quota'

export type SubscriptionState = {
  /** YYYY-MM-DD, local time. Undefined until the user enters it. */
  endsOn?: string
  /** Whole days until endsOn (0 = today, negative = past). */
  daysLeft?: number
  warning: SubscriptionWarning
  /** True when the user should be asked right now (warning active and not snoozed). */
  asking: boolean
  /** Epoch ms until which the question is silenced ("ask me again tomorrow"). */
  snoozedUntil?: number
  total?: number
  used?: number
  previousTotal?: number
  /** Epoch ms of the last completed local backup. */
  lastBackupAt?: number
  lastBackupDir?: string
}

/** Decrypted copy of the whole vault to a local folder. */
export type BackupState = {
  running: boolean
  dest?: string
  stats?: TransferStats
  startedAt?: number
  finishedAt?: number
  ok?: boolean
  error?: string
}

export type TransferDirection = 'up' | 'down'
export type TransferStatus = 'waiting' | 'scanning' | 'asking' | 'running' | 'done' | 'failed' | 'cancelled'
export type ConflictPolicy = 'replace' | 'skip' | 'keepBoth'

/**
 * One upload or download request (one drop / one pick).
 *
 * `sources`: upload = absolute local paths; download = paths inside the vault ('/' separated, relative to the
 * vault root). `target`: upload = vault folder ('' for the root); download = local folder.
 * Keys of `conflicts` and `keepBothNames` are paths relative to the batch ('/' separated).
 *
 * Counters:
 * - plannedFiles: files inside what was picked. Fixed at the first pre-check (`scannedAt`), never changes.
 * - plannedBytes: bytes this batch has to send = new files + overlapping files. Shrinks by the overlapping
 *   files when the user chooses 'skip'.
 * - doneFiles / doneBytes: what this batch has sent so far (counted across restarts).
 * - skipped: files that were already identical at the first pre-check + overlaps the user chose to skip.
 * - failed: files that had to be sent but were not when the batch ended.
 * - For a finished batch: plannedFiles === doneFiles + skipped + failed.
 */
export type TransferBatch = {
  id: string
  direction: TransferDirection
  sources: string[]
  target: string
  name: string
  status: TransferStatus
  policy?: ConflictPolicy
  /**
   * Its meaning depends on the state. While 'asking': the names waiting for the answer. After 'replace': the
   * names that may be overwritten (the list that was answered). After 'skip': the names that choice skipped
   * (each counted once in `skipped`). After 'keepBoth': the list that was answered (the new names are in
   * `keepBothNames`).
   */
  conflicts?: string[]
  keepBothNames?: Record<string, string>
  /**
   * v13.11 (review S1), uploads only: the vault paths of the top-level items this batch really put into `target` (a
   * file it sent or replaced, a folder it sent something into or made), as rclone wrote them (a kept-both name
   * included), in the order they landed; at most FOCUS_MAX. Saved; never sent to the windows (review S3).
   */
  tops?: string[]
  scannedAt?: number
  plannedFiles: number
  plannedBytes: number
  doneFiles: number
  doneBytes: number
  skipped: number
  failed: number
  failedNames: string[]
  speed: number
  eta: number | null
  /**
   * While 'scanning' and comparing content: pairs compared of those to compare, and (v13) the seconds the rest is
   * expected to take (null or absent: not known).
   */
  checking?: { done: number; total: number; eta?: number | null }
  /**
   * v13.3 P2. The step the queue is in while 'scanning' or 'running'; never saved (a batch restored after a restart has
   * none and shows the plain status). `since`: when the step began (ms, Date.now()). `count`: what the step has
   * honestly counted so far, absent while nothing is (then the row shows the seconds); `total` only for 'folders'.
   * prepare: waiting for rclone · source: listing the sending side (files counted) · target: listing the receiving
   * side (entries read) · send: copying · folders: making the empty folders at the end of a send (made of total).
   */
  stage?: { kind: 'prepare' | 'source' | 'target' | 'send' | 'folders'; since: number; count?: number; total?: number }
  /**
   * Only while 'running', and never saved: the files the batch is sending right now (at most 32, `percent` from
   * 0 to 100; since v13 with each file's size, the bytes of it that are sent and its speed in bytes a second), and
   * how many more are on their way beside them (absent when there are none).
   */
  current?: { name: string; percent: number; size?: number; bytes?: number; speed?: number }[]
  currentMore?: number
  /**
   * v13 B3. `dateOnly`: set while the batch asks ('asking') whether files that differ from their counterpart in the
   * date only are to be compared by content: how many, and the seconds comparing is expected to take.
   * `dateOnlyAnswer`: the user's answer, kept for the batch's later runs ('same': such files are skipped as already
   * there; nothing is overwritten or deleted by it).
   */
  dateOnly?: { count: number; seconds: number }
  dateOnlyAnswer?: 'compare' | 'same'
  /**
   * v13.7 (review M2): the files taken as identical WITHOUT a comparison because they differ from their counterpart in
   * the date only and the answer or the setting said 'same'. The most any run of the batch found (review pass 2, N2: a
   * later run's such file counts as sent by an earlier run, so the mark must come from every run); absent when there were
   * none. (Files with the same size and time, or found the same by comparing content, are not counted here.)
   */
  assumedSame?: number
  /**
   * Never saved: the user pressed [취소] on this batch while it was being checked or sent, and its job has not stopped
   * yet. The batch ends as 'cancelled' once it has.
   */
  stopping?: true
  error?: string
  createdAt: number
  startedAt?: number
  finishedAt?: number
}

export type LaneBlock = 'needs-login' | 'waiting-quota'

/**
 * One line of a native menu. `mark`: the line is one of a set of choices and says whether it is the chosen one (drawn
 * with the system's ●). `separator`: a thin line instead of an item (its id and label are not used).
 * `submenu`: the line opens these lines beside it (one level only; its own id is never the answer).
 */
export type MenuChoice = {
  id: string
  label: string
  enabled: boolean
  mark?: boolean
  separator?: boolean
  submenu?: MenuChoice[]
}

/** Content of transfers.json. Speed limits live here only (not in settings.json). */
export type TransferState = {
  batches: TransferBatch[]
  paused: boolean
  blocked: { up?: LaneBlock; down?: LaneBlock }
  quotaRetryAt?: number
  limits: { uploadMBps?: number; downloadMBps?: number }
  /** Whether `limits` apply; missing = on. Off keeps the numbers. */
  limitsOn?: boolean
  /**
   * Never saved: Google Drive could not be reached, so no batch starts until it can be again. `retryAt` (epoch ms) is
   * when the app asks next.
   */
  offline?: { retryAt: number }
  /**
   * Never saved: transfers.json is there but could not be read. The list is shown empty, nothing is written to the
   * file, and every change of the queue is refused until a later read succeeds.
   */
  unreadable?: true
  /**
   * v13.4, never saved: safe mode did not resume these batches (the ids of batches that were waiting when the app
   * started). They wait until safety:startHeld { what: 'transfers' }, or until the user acts on one of them.
   */
  held?: string[]
}

/**
 * One file in rclone's upload queue of the mounted drive. 'waiting': not tried yet (starts in `startsInSec`);
 * 'uploading': being sent now; 'retrying': failed at least once and waits for the next try.
 */
export type XDrivePhase = 'waiting' | 'uploading' | 'retrying'

export type XDriveFile = {
  /** rclone's queue id. */
  id: number
  /** Path inside the vault ('/' separated). */
  path: string
  size: number
  phase: XDrivePhase
  tries: number
  startsInSec?: number
  /** Set while uploading, when rclone's stats name the file: 0-100, bytes/s, seconds (null = unknown). */
  percent?: number
  speed?: number
  etaSec?: number | null
}

/** A file that left the queue: sent to the vault, or removed before it was sent. */
export type XDriveRecent = { path: string; size: number; at: number; result: 'uploaded' | 'removed' }

/** A file whose copy into the drive was cut short; it was set aside, not uploaded. */
export type XDriveInterrupted = { path: string; size: number; at: number }

/** What the mounted drive (X:) is doing. */
export type XDriveState = {
  mounted: boolean
  mountPoint: string
  /** Every file in the queue that is not being sent (retrying ones included). */
  waiting: number
  uploading: number
  /** rclone's count of files whose upload failed. */
  errored: number
  /** Uploading files first, then in the order they start. At most 100; `more` counts the rest. */
  files: XDriveFile[]
  more: number
  /** Newest first, at most 100, kept in memory only. */
  recent: XDriveRecent[]
  /** Bytes in rclone's cache of the drive. */
  cacheBytes: number
  outOfSpace: boolean
  /** Only while not mounted and a previous run left files waiting to be uploaded: how many. */
  leftover?: number
  /** Kept in xdrive.json until the user clears the list. */
  interrupted: XDriveInterrupted[]
  /** Files Explorer is still writing into the drive. At most 20; `copyingMore` counts the rest. */
  copying: { path: string; size: number }[]
  copyingMore: number
}

/** A vault item as the window names it: its vault path and whether it is a folder. */
export type VaultItem = { path: string; isDir: boolean }
/** An item hidden on this PC's app screens (src/shared/hidden.ts). `at`: when it was hidden (epoch ms). */
export type HiddenItem = { path: string; isDir: boolean; at: number }
/** While locked `items` is always empty: no hidden name reaches the window. */
export type HiddenState = { unlocked: boolean; items: HiddenItem[] }
/** The answer of Windows Hello, with the state after it. */
export type HiddenUnlock = { result: 'ok' | 'cancelled' | 'failed' | 'busy' | 'not-set-up' | 'blocked'; state: HiddenState }
/**
 * `went` (v13.6, review M-1): the picked paths, as they were asked, that went all the way, in the asked order. Since
 * files go several at once and in name order, "the first `moved` of the picked items" is no longer what went; whoever
 * needs the items (the undo) reads this. Absent only from an answer of an older shape (then nothing is assumed).
 */
export type MoveResult = { moved: number; total: number; failed?: { name: string; error: string }; went?: string[] }
/**
 * v13.1 B1: what a move does with an item whose name the target already has. `keepBoth`: it goes as `이름 (1)` (a file
 * `이름 (1).ext`); `merge`: a folder onto a folder is merged, any other such item is kept both. Nothing is ever replaced.
 */
export type MoveChoice = 'keepBoth' | 'merge'
/** A picked item whose name the target already has (or an earlier picked item takes there), and whether each is a folder. */
export type MoveClash = { name: string; isDir: boolean; takenIsDir: boolean }
/** What a move with a choice did (v13.1). */
export type MoveDone = {
  choice: MoveChoice
  /** Files and folders that went, each once: inside a merged folder, every one that went at its own level. */
  items: number
  /** Of those, how many went under a numbered name. */
  renamed: number
  /** Folders merged into one of the same name (inside merged folders too). */
  merged: number
  /** Merged folders not removed because something is still in them (or removing failed); vault paths. */
  kept: string[]
}
/**
 * 'vault:move''s answer. `moved` counts the picked items that went all the way (a merged folder only once all of it went);
 * `failed.name` is the picked item's name, or the path below it where a merge stopped. `done`: only after a move with a choice.
 * `stopped` (v13.6 M3): [멈추기] ended it before everything went (`failed` absent; what went is counted as after a failure).
 */
export type MoveReport = MoveResult & { done?: MoveDone; stopped?: true }

/**
 * v13.6 T1: a move or merge inside the vault as a job of the transfer tab (main: vault/moveJobs.ts). In memory only:
 * the running one and the newest 30 finished, never in transfers.json nor in TransferState.
 */
export type VaultJob = {
  id: string
  /** What was asked: a plain move, or a move with a choice. */
  kind: 'move' | 'keepBoth' | 'merge'
  /** The first picked item's name, and how many were picked. */
  name: string
  count: number
  /** The vault folder moved into ('' is the top). */
  target: string
  status: 'running' | 'stopping' | 'done' | 'failed' | 'stopped'
  /** Picked items that went all the way, and every item that went (a merge's children included). */
  done: number
  moved: number
  /** Items a second over the last seconds (absent until two items went); once finished, over the whole job. */
  rate?: number
  startedAt: number
  endedAt?: number
  /** A cut-off move that was taken up again (v13.4). */
  resumed?: true
  /** 'failed': where it stopped and why (already without ids). */
  failedName?: string
  error?: string
  /** Merged folders left in place because they were not empty. */
  kept?: number
  /**
   * v13.11, once ended: the vault paths (in the target) of the picked items that arrived, under the names they got
   * there (a kept-both `이름 (1)` included; a merged folder by the folder it was merged into). At most ARRIVED_MAX.
   */
  arrived?: string[]
}

// ---- v13.7: extracting archives (zip, 7z, rar) inside the app (main: src/main/archive/*) ----

/** `푼 뒤 압축 파일`: left where it is (default), or sent to the trash once everything is confirmed uploaded. */
export type ExtractAfterwards = 'keep' | 'trash'
/**
 * When the archive's top level is not one single folder: a folder named after the archive (default), a folder with the
 * typed name (`wrapName`; only when one archive is picked), or the entries straight into the archive's folder.
 */
export type ExtractWrap = 'archive' | 'typed' | 'none'
/** `파일 이름 글자 (zip)`: 7-Zip's own choice (default), or the code page of an old zip's names (949 / 932 / 65001). */
export type ExtractCodepage = 'auto' | 'ko' | 'ja' | 'utf8'

/** [풀기] of the window: one job per picked archive (a split set counts once, by its first volume). */
export type ExtractRequest = {
  /** Archive files of ONE vault folder (first volumes; a later volume of a picked set is dropped, one alone refused). */
  items: VaultItem[]
  afterwards: ExtractAfterwards
  wrap: ExtractWrap
  /** Only with wrap 'typed' and one archive; checked like a new folder's name. */
  wrapName?: string
  codepage: ExtractCodepage
}

/** What the window shows before [풀기] (archive:check). Advisory: archive:start checks everything again. */
export type ExtractCheck = {
  /** The archives' folder, where they are extracted ('' = the top of the vault). */
  folder: string
  /** Each picked archive with its volumes (1 = a single file) and their bytes together. */
  archives: { path: string; name: string; volumes: number; bytes: number }[]
  /** All of them together. */
  bytes: number
  /** The drive of the app's temp folder ('C:') and its free bytes (null: not known). */
  temp: { drive: string; free: number | null }
  /** Why [풀기] would be refused now (the first reason that applies), or null. */
  refusal: string | null
  /** Saved passwords work on this PC (Windows account encryption is available). */
  canSave: boolean
}

/** The steps of a job: 받는 중 · 확인 중 · 암호 · 푸는 중 · 정리 · 올리는 중 (the end is the status). */
export type ExtractPhase = 'receive' | 'check' | 'password' | 'extract' | 'tidy' | 'upload'
/**
 * waiting: queued behind another job (or, after its password fitted, for its turn again) · running · asking: waits for
 * the password window (`ask.checking` while a given password is tried) · stopping: [멈추기] was pressed and it has not
 * ended yet · done: everything of the archive is confirmed in the vault (and the archive went to the trash when that
 * was chosen) · kept (after review M1/M2): what was extracted went up, but not every file of the archive is confirmed
 * in the vault, or the trash step could not be made — the archive was left where it is, `summary` says why · failed ·
 * stopped ([멈추기], or the password was skipped).
 */
export type ExtractStatus = 'waiting' | 'running' | 'asking' | 'stopping' | 'done' | 'kept' | 'failed' | 'stopped'

/** What became of `이 암호 저장` (review S4): saved, the same password was saved already, fifty are saved, or saving is off. */
export type ExtractSaveNote = 'saved' | 'alreadySaved' | 'full' | 'unavailable'

/**
 * v13.7: one archive being extracted, as a job of the transfer tab (main: archive/extractJobs.ts). Kept in
 * extract-jobs.json (never a password). One job at a time goes through receive … tidy; others wait in order. From
 * 'upload' on, the job follows its transfer batches (ordinary rows of the list) and the next job may start.
 */
export type ExtractJob = {
  id: string
  /** The archive (its first volume): name and vault path. `folder`: where it is extracted (its own folder; '' = top). */
  name: string
  path: string
  folder: string
  /** Files of the set (1 = a single archive) and their bytes together. */
  volumes: number
  bytes: number
  afterwards: ExtractAfterwards
  status: ExtractStatus
  /** The step it is in, or was in when it ended ('receive' while waiting). */
  phase: ExtractPhase
  /** receive: bytes received of `bytes`, and bytes a second (absent until known). */
  received?: number
  speed?: number
  /** Waits for room on the temp drive: archives before this one still upload what they unpacked. */
  waitsRoom?: true
  /** extract: 0-100, as 7-Zip tells it. */
  percent?: number
  /** Known after 'check': files in the archive, their unpacked bytes, whether any entry is encrypted. */
  files?: number
  unpacked?: number
  encrypted?: boolean
  /**
   * Only while 'asking': the password window is wanted. `wrong`: the last password given did not fit (the window says
   * `암호가 맞지 않습니다.`). `canSave`: `이 암호 저장` can be offered (false: saving is off on this PC, the window says so).
   * `checking` (review S1): a password given in the window is being tried now; the window stays open (`확인 중…`)
   * until its `archive:password` call returns.
   */
  ask?: { wrong: boolean; canSave: boolean; checking?: true }
  /** What became of `이 암호 저장` for this job's password (review S4); absent when it was not asked for. */
  saveNote?: ExtractSaveNote
  /** From 'upload' on: the ids of the job's transfer batches (TransferState.batches), first one first. */
  batches?: string[]
  /**
   * From 'upload' on: what goes up. 'folder': the archive's single top folder as it is; 'wrapped': everything inside a
   * new folder; 'loose': the entries straight into `folder`. `name`: the folder's name in the vault (or the first
   * entry's); `renamed`: the name was taken there, so it got the next free `이름 (n)`.
   */
  upload?: { shape: 'folder' | 'wrapped' | 'loose'; name: string; renamed: boolean }
  /**
   * v13.11, from 'upload' on: the vault paths of what goes up at the top of `folder` (the folder, the wrap folder, or
   * every loose entry), under the names they get there.
   */
  tops?: string[]
  /** Ended (done, failed, stopped): the row's sentence, ready to show (no ids, no paths of this PC, never a password). */
  summary?: string
  /** 7-Zip finished with warnings (exit 1). */
  warnings?: true
  /** The archive and its volumes were handed to the app's ordinary delete (to the trash, with its undo time). */
  trashed?: true
  createdAt: number
  startedAt?: number
  endedAt?: number
  /** It was uploading when the app was closed and goes on following its batches after the restart. */
  resumed?: true
}

/** The answer of the password window: a password to try (and maybe save), or [이 압축은 건너뛰기]. */
export type ExtractPasswordAnswer = { id: string; password: string; save?: boolean; label?: string } | { id: string; skip: true }

/**
 * What `archive:password` resolves to, once the password was tried (review S1). ok: it fitted (the job goes on;
 * `saveNote` when `save` was asked), or the skip was taken (`skipped`). Not ok: 'wrong' (the job still asks, with
 * `ask.wrong`), 'busy' (another password of this job is being tried right now), 'gone' (the job no longer asks).
 */
export type ExtractPasswordResult = { ok: true; skipped?: true; saveNote?: ExtractSaveNote } | { ok: false; reason: 'wrong' | 'busy' | 'gone' }

/** A saved archive password as the screens see it: never its value. */
export type ArchivePassword = { id: string; label: string; addedAt: number; usedAt?: number }
/** `canSave` false: Windows account encryption is not available, so nothing can be saved (the settings say so). */
export type ArchivePasswords = { canSave: boolean; items: ArchivePassword[] }

/**
 * A delete from the vault that was asked for and is not sent before `commitAt` (epoch ms); it can be taken back until then.
 * `sending`: the delete has been sent and can no longer be taken back (true from the moment its ten seconds are over until its outcome).
 */
export type PendingDelete = { id: string; path: string; name: string; isDir: boolean; commitAt: number; sending?: boolean }

/** How a pending delete ended once it was sent. `error`: why it was refused or failed. */
export type DeleteOutcome = { path: string; name: string; ok: boolean; error?: string }

export type TrashStatus = { available: true } | { available: false; reason: string }
export type DeletedItem = { id?: string; path: string; name: string; isDir: boolean; size?: number; at: number }
export type RestoreMarker = { id: string; path: string; name: string; at: number }
export type TrashRecent = { items: DeletedItem[]; restoring: RestoreMarker | null }
export type Settings = {
  /** Files migrated at the same time (default 8). */
  transfers?: number
  /** Small files copied at the same time while fast mode handles the big ones (default 16). */
  smallTransfers?: number
  /** Big files go through MEGA's own client and a local staging folder. */
  fastMode?: boolean
  stagingDir?: string
  /** Most the staging folder may hold, in GB (default 20). */
  stagingCapGb?: number
  /** Separate staging folder for files larger than the cap. */
  stagingBigDir?: string
  subscriptionEndsOn?: string
  subscriptionSnoozedUntil?: number
  lastKnownTotal?: number
  quotaShrunkFrom?: number
  lastBackupAt?: number
  lastBackupDir?: string
  /** When the last Google sign-in through this app finished (epoch ms). */
  driveLoggedInAt?: number
  /** Where the user last left the transfer window. */
  transferWindow?: { x: number; y: number; width: number; height: number }
  /** Whether the transfer window opens by itself when a transfer starts; missing = true. */
  showTransferWindow?: boolean
  /** The vault folder of the last confirmed right-click upload; read only when isVaultPath allows it. */
  lastUploadFolder?: string
  /** The PC folder of the last pick in '올릴 파일/폴더 고르기' (v13 B4); where those dialogs start while the setting is on. */
  lastUploadSourceDir?: string
  /** The folder the last asked-for download went to; where the folder dialog starts. */
  lastDownloadFolder?: string
  /** Where the user last left an '올릴 곳 고르기' window. */
  pickerWindow?: { x: number; y: number; width: number; height: number }
  /** UI preferences, stored as given; read through uiPrefsOf (shared/uiPrefs). */
  ui?: unknown
  /**
   * v13.9: the folder the user chose for the drive's playback cache (rclone keeps it in `<this>\CloudVault-cache`).
   * Missing: rclone's own place (%LOCALAPPDATA%\rclone).
   */
  playbackCacheDir?: string
  /** v13.9: most the playback cache may hold, in GB: 5, 10, 20, 50 or 0 (no limit). Missing: 10. */
  playbackCacheMaxGB?: number
  /** v13.9: how long a cached copy not used is kept. Missing: '1h'. */
  playbackCacheMaxAge?: CacheMaxAge
  /** v13.20: 주기적으로 GitHub 릴리즈를 확인해 새 버전을 받아 둔다. Missing = true. */
  autoUpdate?: boolean
  /** 받는 방식: 'test' 면 커밋마다 만든 시험판도. Missing = 'stable'. */
  updateChannel?: UpdateChannel
  /** 사용자가 골라 머무는 버전('13.29.0'). 옛 버전의 앱도 알아듣게 autoUpdate=false 와 함께 저장한다. */
  updatePinned?: string
  sourceRemote: string
  driveRemote: string
  vaultRemote: string
  vaultFolder: string
  mountPoint: string
  autoMount: boolean
  recoveryKitSaved: boolean
  extraProtected: string[]
}

/**
 * An Explorer right-click request as its '올릴 곳 고르기' window shows it (spec 5). The paths themselves stay in the
 * main process: the window reads the request by its id and never sends paths back.
 */
export type UploadView = {
  id: string
  /** The first 200 names (the last part of each path) of what is to be uploaded. */
  names: string[]
  count: number
  /** What was set aside (items already in the vault, drive roots). */
  note?: string
  /** 'starting': rclone is not up yet; the window shows that it is getting ready, and only cancelling works. */
  phase: 'starting' | 'ready'
  /** Why nothing can be uploaded now (the first that applies, in this order). Only when ready. */
  problem?: 'no-vault' | 'no-drive' | 'login-expired'
  /** Where the folder tree starts: the last confirmed upload's folder when it is a vault path, else '' (the top). */
  startFolder: string
}

/** One file the vault screen wants a thumbnail of (the key of a made one is its path, size and modTime). */
export type ThumbItem = { path: string; size: number; modTime: string }
/** The answer for a ThumbItem in `folder`: a picture data URL (WebP since v13.2), or null when it has no thumbnail. */
/** `css`: the css size the thumbnail was asked for (32 in the list, the tile size in the icon view). */
/** How a thumbnail came about (v13.1 A3): made now, taken from memory or the disk, none exists, given up on after the time limit, or the worker died. */
export type ThumbOutcome = 'made' | 'stored' | 'none' | 'timeout' | 'failed'
/**
 * `outcome` and `ms` (how long making it took, when it was made or given up on) are for the progress log only.
 * `background` (v13.2): the answer to an item of the want's `background` list, not to a row in view.
 */
export type ThumbResult = ThumbItem & {
  folder: string
  url: string | null
  css: number
  outcome?: ThumbOutcome
  ms?: number
  background?: true
}
/**
 * A request for thumbnails (v13.2). `items`: the rows in view (they replace what waited before). `background`: the rest
 * of the folder in the order to make it (from the view outward); it replaces the earlier list, `[]` drops it, left out
 * it stays as it was. Its answers come counted as 'vault:thumbBackground' (no pictures), at a lower rate, after the rows
 * in view; the reply to the want holds the rows' answers only.
 */
export type ThumbWant = { folder: string; scale: number; items: ThumbItem[]; tile?: number; background?: ThumbItem[] }
/** One line of the thumbnail log: a file's name, what came of it, and how long it took when it was made or given up on. */
export type ThumbLogItem = { name: string; outcome: ThumbOutcome; ms?: number }
/**
 * Background answers since the last batch (review S1): how many, for which folder and css size, and the last few of
 * them for the log (at most 30). Never a picture: the window keeps none of files that are not in view.
 */
export type ThumbBackgroundBatch = { folder: string; css: number; done: number; log: ThumbLogItem[] }
/** The thumbnails kept on this PC: how many files, and their size together. */
export type ThumbUsage = { count: number; bytes: number }

/** v13.9: how long rclone keeps a cached copy of a file of the drive that is not used. */
export type CacheMaxAge = '1h' | '1d' | '7d'

/** v13.9: the playback cache card (설정 › 재생 캐시). */
export type PlaybackCacheView = {
  /** The folder rclone keeps the cache in now; null while rclone has not said. */
  root: string | null
  /** Whether that is a folder the user chose (else rclone's own place). */
  chosen: boolean
  /** Free bytes of the drive that holds it; null when not known. */
  freeBytes: number | null
  /** 0 = no limit. */
  maxGB: number
  maxAge: CacheMaxAge
  /** The saved place could not be used at this start: the default is in use for this run (the sentence), else null. */
  fellBack: string | null
  /** Why clearing or changing would be refused now (from what main holds; checked again on the press), else null. */
  busy: string | null
}

/** v13.9: the playback cache's size on disk (allocated, not apparent); null when it could not be counted. */
export type PlaybackCacheUsage = { bytes: number | null; files: number | null }

/** v13.9: the result of [캐시 비우기], [바꾸기…], [기본 위치로] and a limit change. `note`: a sentence to show beside it. */
export type PlaybackCacheResult = { view: PlaybackCacheView; note: string | null }

/**
 * Where the items of one vault folder were last downloaded to on this PC. `under`: the PC folder that holds the
 * vault folder itself or one above it (so everything in it has a place), or null. `own`: vault path -> the PC path
 * of an item downloaded by itself.
 */
export type DownloadMarks = { under: string | null; own: Record<string, string> }

/** The first pictures and videos directly in a vault folder (at most four), for its tile. */
export type FolderPreview = { path: string; items: ThumbItem[] }

/**
 * v13.5 P2: the combined count of a selection, from the name index in one pass. `picked`: the picks themselves, once
 * each (a pick inside another picked folder is left out: it is counted with that folder). `files` / `folders` / `bytes`:
 * the picked files and everything under the picked folders (the picked folders themselves are not in `folders`).
 * `kinds`: the files counted, by kind (only kinds that occur). `unknown`: picks the index holds nothing for.
 */
export type PropertiesTotals = {
  picked: { files: number; folders: number }
  files: number
  folders: number
  bytes: number
  kinds: Partial<Record<FileKind, number>>
  unknown: number
}
/** What the index knows of one picked path; null: nothing (missing, or not indexed yet). A folder's own size is 0. */
export type PropertiesItem = { isDir: boolean; size: number; modTime: string } | null
/** `index`: the index's state and when it was built (the "색인 기준" line); `totals` null while there is no index. */
export type PropertiesView = { index: IndexStatus; items: Record<string, PropertiesItem>; totals: PropertiesTotals | null }

/** What the name index knows of registered favourites: `known` false = no index to ask (nothing is called missing). */
export type FavoriteInfo = { known: boolean; items: Record<string, { size: number; modTime: string } | null> }

export type Result<T = void> = { ok: true; value: T } | { ok: false; error: string }

/** channel -> [argument, return value]. Every call resolves to Result<return>. */
export type Api = {
  'setup:status': [void, SetupStatus]
  'setup:createMega': [{ user: string; pass: string; twoFactor?: string }, void]
  'setup:createDrive': [{ clientId?: string; clientSecret?: string }, void]
  'setup:createVault': [{ password?: string; salt?: string }, void]
  /** Abandons a Google sign-in that is waiting on the browser. The previous connection stays. */
  'setup:cancelDrive': [void, void]
  /** Deletes the (still empty) vault definition so step 3 can be done again. */
  'setup:resetVault': [void, void]
  'setup:exportRecoveryKit': [void, { saved: boolean; path?: string }]
  'fs:list': [{ remote: 'source' | 'vault'; path: string; dirsOnly?: boolean }, DirEntry[]]
  /**
   * Finds by name in the whole vault through the name index; `ready: false` when there is no index yet. v13.10 A:
   * `under` (a vault path) keeps the answer to what lies inside that folder, at any depth (the folder itself is not
   * found); '' or none is the whole vault.
   */
  'search:query': [{ query: string; under?: string }, SearchResult]
  'search:status': [void, IndexStatus]
  /**
   * v13.10 C: the recent searches, owned by main (recent-searches.json, never in the backups). Each answers the list as
   * it is now, newest first; main applies the rules (no repeats, the count, nothing while recording is off).
   */
  'recent:list': [void, string[]]
  'recent:add': [{ query: string }, string[]]
  'recent:remove': [{ query: string }, string[]]
  'recent:clear': [void, string[]]
  /** Reads the whole vault again; a build that is running is left as it is. */
  'search:rebuild': [void, IndexStatus]
  'migration:get': [void, MigrationState]
  'migration:setItems': [{ items: { src: string; rootFilesOnly?: boolean }[] }, MigrationState]
  'migration:start': [void, MigrationState]
  'migration:pause': [void, MigrationState]
  'migration:retryFailed': [void, MigrationState]
  /** Re-reads MEGA and runs every finished item again; only files missing from the vault are copied. */
  'migration:recheck': [void, MigrationState]
  'fast:get': [void, FastSettings]
  /** Turning it on checks that MEGA's client is installed and logged in (logging it in if needed). */
  'fast:set': [{ enabled?: boolean; capGb?: number; clearBigDir?: boolean }, FastSettings]
  /** Main shows a folder picker for the staging folder. */
  'fast:pickFolder': [void, FastSettings]
  /** Same, for the optional folder that takes files larger than the cap. */
  'fast:pickBigFolder': [void, FastSettings]
  'verify:get': [void, VerifyState]
  'verify:run': [{ kind: VerifyKind; path: string }, VerifyState]
  'verify:stop': [void, VerifyState]
  'vault:mountState': [void, MountState]
  /** The configured drive as the user knows it ('X:'), connected or not. No rclone call. */
  'vault:driveLetter': [void, string]
  'vault:mount': [void, MountState]
  'vault:unmount': [void, MountState]
  'vault:setAutoMount': [{ enabled: boolean }, MountState]
  'vault:usage': [void, Usage]
  'vault:upload': [{ localPaths: string[]; destPath: string }, { jobs: number }]
  'vault:download': [{ path: string; isDir: boolean }, { saved: boolean; path?: string }]
  'vault:openMount': [void, void]
  'app:openLog': [void, void]
  'sub:get': [void, SubscriptionState]
  /** Sets or clears the end date. Also acknowledges a quota-shrunk warning. */
  'sub:set': [{ endsOn: string | null }, SubscriptionState]
  /** "Not now": stop asking until tomorrow. */
  'sub:snooze': [void, SubscriptionState]
  'backup:get': [void, BackupState]
  /** Main shows a folder picker. Returns unchanged state if the user cancels. */
  'backup:start': [void, BackupState]
  'backup:stop': [void, BackupState]
  'transfer:get': [void, TransferState]
  /** Upload batches into a vault folder ('' for the root). Every transfer:* action returns the whole state. */
  'transfer:enqueueUpload': [{ localPaths: string[]; vaultFolder: string }, TransferState]
  /** Main shows a folder picker for where to download. `null` when the user cancels it. */
  'transfer:enqueueDownload': [{ items: { path: string; isDir: boolean }[] }, TransferState | null]
  'transfer:answer': [{ id: string; policy: ConflictPolicy }, TransferState]
  /** The answer to a batch's question about files that differ in the date only; `remember`: it becomes the setting. */
  'transfer:answerDates': [{ id: string; choice: 'compare' | 'same'; remember?: boolean }, TransferState]
  'transfer:cancel': [{ id: string }, TransferState]
  'transfer:retry': [{ id: string }, TransferState]
  'transfer:moveToFront': [{ id: string }, TransferState]
  'transfer:clearFinished': [void, TransferState]
  'transfer:pause': [void, TransferState]
  'transfer:resume': [void, TransferState]
  /** [지금 다시 확인] while the transfers rest for a lost internet connection: asks Google Drive at once. */
  'transfer:retryOffline': [void, TransferState]
  /** MB/s per direction; a missing, zero or negative value means no limit. */
  'transfer:setLimits': [{ uploadMBps?: number | null; downloadMBps?: number | null; on?: boolean }, TransferState]
  'xdrive:get': [void, XDriveState]
  /** Empties the list of interrupted copies (and removes the files the app set aside for them). */
  'xdrive:clearInterrupted': [void, XDriveState]
  /**
   * What a delete would remove (the count is left out when rclone can not give it in time) and whether it goes to
   * the trash. `count: false` (default true): only the trash answer, at once.
   */
  'vault:deleteInfo': [{ path: string; isDir: boolean; count?: boolean }, { files?: number; bytes?: number; trash: boolean }]
  /** Schedules the delete; returns what is pending. */
  'vault:delete': [{ path: string; isDir: boolean; name: string }, PendingDelete[]]
  /** Makes a folder `name` directly in `parent` of the vault screen; its new path. */
  'vault:newFolder': [{ parent: string; name: string }, { path: string }]
  /** Renames one item in place; its new path. */
  'vault:rename': [{ path: string; isDir: boolean; newName: string }, { path: string }]
  /**
   * Moves items (all of one folder) into `target` ('' is the top); nothing moves unless every one can. Without `choice` a
   * name the target has is refused; with one it is kept both or merged (v13.1).
   */
  'vault:move': [{ items: VaultItem[]; target: string; choice?: MoveChoice }, MoveReport]
  /** v13.1 B1: which items clash with a name in `target`, asked before a move. Advisory: 'vault:move' checks again. */
  'vault:moveClashes': [{ items: VaultItem[]; target: string }, MoveClash[]]
  /**
   * v13.6 T1: the moves and merges of the vault as jobs of the transfer tab: running ones first (oldest first), then the
   * newest 30 finished (newest first). In memory only. The event 'vault:jobs' sends the same list on every change.
   */
  'vault:jobs': [void, VaultJob[]]
  /**
   * [멈추기] of a running job: nothing new starts, what is under way ends, then it is 'stopped' (until then 'stopping').
   * An unknown or finished id changes nothing. Resolves to the list.
   */
  'vault:jobStop': [{ id: string }, VaultJob[]]
  /** Drops the finished jobs (the screen's [끝난 항목 지우기] calls it beside transfer:clearFinished). Resolves to the list. */
  'vault:jobsClear': [void, VaultJob[]]
  // ---- v13.7 archive extraction (main: src/main/archive/*) ----
  /** What the 압축 풀기 window shows: the archives with their volumes and sizes, the temp drive's room, a refusal. */
  'archive:check': [{ items: VaultItem[] }, ExtractCheck]
  /** [풀기]: queues one job per archive; throws the sentence when refused. Resolves to the job list. */
  'archive:start': [ExtractRequest, ExtractJob[]]
  /** Active jobs first (in order), then the newest 30 ended ones (newest first). The event 'archive:jobs' sends the same. */
  'archive:jobs': [void, ExtractJob[]]
  /** [멈추기] of a waiting, running or asking job. An unknown or ended id changes nothing. Resolves to the list. */
  'archive:jobStop': [{ id: string }, ExtractJob[]]
  /** Drops the ended jobs from the list (the screen's [끝난 항목 지우기] calls it beside the others). */
  'archive:jobsClear': [void, ExtractJob[]]
  /**
   * The password window's answer. Resolves once it was tried (ExtractPasswordResult); meanwhile the job stays 'asking'
   * with `ask.checking`. The password is never kept beyond the job, except encrypted with `save`.
   */
  'archive:password': [ExtractPasswordAnswer, ExtractPasswordResult]
  /** The saved passwords: labels and dates only. The event 'archive:passwords' sends the same after a change. */
  'archive:passwords': [void, ArchivePasswords]
  /** 설정 › 압축 파일 암호 › [암호 추가]. Throws the sentence when saving is off or the value is empty. */
  'archive:passwordAdd': [{ label: string; password: string }, ArchivePasswords]
  'archive:passwordRemove': [{ id: string }, ArchivePasswords]
  /** The folders directly in a vault folder, for one move window (`dialog`) with its own fresh fs string. */
  'vault:listFolders': [{ dialog: string; path: string }, DirEntry[]]
  /** Whether deleting these goes to the Drive trash; throws why they can not all be deleted. */
  'vault:deleteCheck': [{ items: VaultItem[] }, { trash: boolean }]
  /** Schedules the delete of every item (all or none); returns what is pending. */
  'vault:deleteMany': [{ items: VaultItem[] }, PendingDelete[]]
  /**
   * v13.19: makes a lightweight copy (480p / 720p H.264 MP4) of one vault video. The original is read in memory and
   * the copy is streamed encrypted into the vault beside it; answers when the copy is there.
   */
  'vault:liteCopy': [{ path: string; quality: '480p' | '720p' }, { companionPath: string; bytes: number }]
  // ---- v13.21 right-click lite copy removal (main: src/main/vault/liteCopy.ts) ----
  /**
   * How many lightweight copies exist in the folders of these picked videos (`paths`): copies named after one of
   * them, in its own folder. The menu shows [경량 사본 지우기] only when this is more than 0.
   */
  'vault:liteCopies': [{ paths: string[] }, { count: number }]
  /**
   * [경량 사본 지우기]: moves the lightweight copies linked to these picked videos to the Drive trash (the originals
   * are never touched) and forgets the folders in the X: cache. Answers with how many went and how many failed.
   */
  'vault:liteDelete': [{ paths: string[] }, { deleted: number; failed: number }]
  // ---- v13.20 lite copy batch (main: src/main/vault/liteBatch.ts) ----
  /** 설정 › 영상 경량 사본: the batch running or the last one ended (IDLE_LITE_BATCH before the first). 'lite:batch' pushes changes. */
  'lite:batchGet': [void, LiteBatchState]
  /**
   * [경량 사본 만들기]: starts a batch over `scope` (Settings: all or one folder), or over the items picked in the vault's
   * right-click menu (`paths`: videos, `folders`: folders whose videos are scanned, v13.24); throws the sentence when one
   * is already under way or copying is not possible now.
   */
  'lite:batchStart': [
    { scope?: LiteBatchScope; quality: '480p' | '720p'; paths?: string[]; folders?: string[] },
    LiteBatchState
  ]
  /** v13.22 [일시정지]: cancels the videos being converted (not saved) and keeps the remaining queue and counts. */
  'lite:batchPause': [void, LiteBatchState]
  /** v13.22 [계속]: continues a paused batch from its remaining videos, with every count kept. */
  'lite:batchResume': [void, LiteBatchState]
  /** [중지]: cancels the video being converted and starts no further one. Resolves to the state as it is then. */
  'lite:batchStop': [void, LiteBatchState]
  // ---- v13.21 lite copy cleanup (main: src/main/vault/liteBatch.ts, LiteCleanupRunner) ----
  /** 설정 › 영상 경량 사본: the cleanup running or the last one ended (IDLE_LITE_CLEANUP before the first). 'lite:cleanup' pushes changes. */
  'lite:cleanupGet': [void, LiteCleanupState]
  /** [경량 사본 정리]: removes every lightweight copy in the scope to the Drive trash; refused while a copy batch runs. */
  'lite:cleanupStart': [{ scope: LiteBatchScope }, LiteCleanupState]
  /** What a cleanup of the scope would remove (looks only, removes nothing): for the question before it starts. */
  'lite:cleanupPreview': [{ scope: LiteBatchScope }, LiteCleanupPreview]
  /** v13.22 [일시정지]: stops removing after the copy under way; keeps the remaining queue and counts. */
  'lite:cleanupPause': [void, LiteCleanupState]
  /** v13.22 [계속]: continues a paused cleanup from its remaining copies. */
  'lite:cleanupResume': [void, LiteCleanupState]
  /** [중지]: no further copy is removed. Resolves to the state as it is then. */
  'lite:cleanupStop': [void, LiteCleanupState]
  /** `undone` false: it was already being sent, or is not there. */
  'vault:undoDelete': [{ id: string }, { undone: boolean; pending: PendingDelete[] }]
  'vault:undoDeletes': [{ ids: string[] }, { undone: string[]; pending: PendingDelete[] }]
  'vault:pendingDeletes': [void, PendingDelete[]]
  /** What disconnecting X: now would delay or lose (counted afresh); null when nothing, or when X: is not connected. */
  'vault:unmountCheck': [void, { warning: string | null }]
  'trash:status': [void, TrashStatus]
  /**
   * The bin (v13): everything in the vault's trash on Google Drive as one list. While it is read, 'bin:progress' tells
   * how far it is; 'bin:stopList' ends the reading (the call then fails with the fixed "stopped" sentence).
   */
  'bin:list': [void, BinListing]
  'bin:stopList': [void, void]
  /** Lines by their ids, as 'bin:list' gave them. One run at a time; 'bin:running' (event) tells how far it is. */
  'bin:restore': [{ ids: string[] }, BinRestoreResult]
  'bin:delete': [{ ids: string[] }, BinDeleteResult]
  /** Deletes for good exactly the lines named (the window passes the lines it shows). */
  'bin:empty': [{ ids: string[] }, BinDeleteResult]
  /** Lets the items under way end and starts no further one. */
  'bin:stop': [void, void]
  'bin:running': [void, { running: BinRunning | null }]
  /** Opens the transfer window, or brings it to the front. */
  'window:openTransfers': [void, void]
  /** Whether the transfer window opens by itself when a transfer starts. Without `enabled` it only reads the setting. */
  'window:autoShow': [{ enabled?: boolean }, { enabled: boolean }]
  /** The right-click request of a picker window. Works while the app is still starting. */
  'upload:get': [{ id: string }, UploadView]
  /** Drops the request and closes its window. Works while the app is still starting. */
  'upload:cancel': [{ id: string }, void]
  /** Queues the request's own paths for upload into `vaultFolder` ('' for the top) and closes its window. */
  'upload:confirm': [{ id: string; vaultFolder: string }, void]
  /** The folders (dirs only) directly in a vault folder, through the request's own fresh fs string. */
  'upload:listFolders': [{ id: string; path: string }, DirEntry[]]
  /** How much the request holds: counted in the background from the first call. `null`: it could not be counted. */
  'upload:size': [{ id: string }, { files: number; bytes: number } | 'counting' | null]
  /** Makes a folder `name` directly in `parent` for a picker window; `existed`: one of that name was there already. */
  'vault:mkdir': [{ id: string; parent: string; name: string }, { path: string; existed: boolean }]
  /** Shows the main window on the 연결 설정 screen; the picker window stays open. */
  'upload:openSetup': [{ id: string }, void]
  /** Opens a vault file with its Windows default app, through X:. Throws the refusal text. */
  'vault:open': [{ path: string }, void]
  /** Shows the file or folder picker and queues what was chosen; `null`: the picker was closed. */
  'vault:pickUpload': [{ kind: 'files' | 'folders'; vaultFolder: string }, { count: number; state: TransferState } | null]
  /**
   * Pops a native menu; resolves with the chosen item's id, or `null` when it closed without a choice. `x`/`y`: where,
   * in the window's CSS pixels (a toolbar button's corner works as well as a right-click point). `revealOf` (v13.5 W3):
   * the vault path of the one item the menu is for, when the menu is shown outside the folder view (search results,
   * favourites) and offers "탐색기에서 보기" — main reads that item's folder into the drive at once.
   */
  'vault:menu': [{ items: MenuChoice[]; x?: number; y?: number; revealOf?: string }, string | null]
  /** The rows in view that may have thumbnails: answers those known now; the rest come as 'vault:thumbnail'. */
  'vault:wantThumbnails': [ThumbWant, ThumbResult[]]
  /**
   * The sharp hover preview of one item (may read the file); `null`: none. `group` (v13.3 P1): the calls of one hover
   * (a folder's pictures) do not drop one another; a call of another group drops what an older one still waits for.
   */
  'vault:largeThumbnail': [{ folder: string; scale: number; item: ThumbItem; css?: number; group?: number }, string | null]
  /**
   * v13.3 P1: the best picture of one item stored now for its preview (memory or disk; never a read), shown at once
   * while the sharp one comes. `sharp`: it already is the one the preview needs.
   */
  'vault:previewStored': [{ scale: number; item: ThumbItem; css?: number }, { url: string | null; sharp: boolean }]
  /** v13.3 P1: the pointer left the item: a sharp preview request that has not started is dropped. */
  'vault:dropPreview': [void, void]
  /**
   * v13.16: a local URL the hover preview plays one moving file from (a webm or gif, motionKind); null when it is none or
   * can not be read. One at a time: the next call, or 'vault:dropMotion' (the pointer left), ends it.
   */
  'vault:motionUrl': [{ item: ThumbItem }, { url: string; kind: 'video' | 'image' } | null]
  'vault:dropMotion': [void, void]
  /** The thumbnails kept on this PC (the thumbs folder): how many, and their size in bytes. */
  'thumbs:usage': [void, ThumbUsage]
  /** Removes them all; resolves to what is left (nothing). Throws when a file can not be removed. */
  'thumbs:clear': [void, ThumbUsage]
  // ---- v13.9 playback cache (main: index.ts, vault/playbackCache.ts, vault/cacheDisk.ts) ----
  /** Where the cache is, its drive's free room, the limits, and why an action would be refused now. No disk walk. */
  'cache:get': [void, PlaybackCacheView]
  /** The cache's size on disk (our remote's part only). */
  'cache:usage': [void, PlaybackCacheUsage]
  /**
   * [캐시 비우기]: the drive letter goes away for a moment, our remote's cached copies are removed, it comes back.
   * Throws the refusal sentence while anything is being written, uploaded, transferred, moved or extracted.
   */
  'cache:clear': [void, PlaybackCacheResult]
  /** [바꾸기…]: a folder picker, then rclone restarts with the new place (same refusals). null when the picker was closed. */
  'cache:pickPlace': [void, PlaybackCacheResult | null]
  /** [기본 위치로]: back to rclone's own place (same refusals and restart). */
  'cache:useDefault': [void, PlaybackCacheResult]
  /** 최대 크기 / 보관 기간: saved and applied by a restart of rclone at once (same refusals; nothing changes when refused). */
  'cache:setLimits': [{ maxGB?: number; maxAge?: CacheMaxAge }, PlaybackCacheResult]
  'ui:get': [void, UiPrefs]
  /** Validated and merged in main; resolves to the complete prefs. */
  'ui:set': [Partial<UiPrefs>, UiPrefs]
  /** Folder dialog for the download folder; null when cancelled. */
  'ui:pickDownloadDir': [void, UiPrefs | null]
  /** Shows a vault item selected in Explorer through X: (`open`, or path '': opens the folder itself). Throws the refusal text. */
  /** v13.11: with `open` and `item`, the folder is opened in Explorer with `item` selected (the folder alone when it is not there). */
  'vault:reveal': [{ path: string; open?: boolean; item?: string }, void]
  /**
   * v13.8: brings the main window forward on the vault screen at this vault folder ('' = the top). From the transfer
   * window too. Throws the refusal text for a path that is not a vault path. No drive call: the screen lists the folder.
   */
  /** v13.11: `select` — vault paths in that folder to select there once it is read (a transfer row's 앱에서 열기). */
  'vault:showFolder': [{ path: string; select?: string[] }, void]
  /** Opens where a batch put its files: an upload's vault folder on X:, a download's PC folder. */
  /** v13.11: `{ extract }` — an extract job's folder, with the first item it put there selected. */
  'transfer:openTarget': [{ id: string } | { extract: string }, void]
  /**
   * v13.11: 앱에서 열기 of an upload batch (`id`) or an extract job (`extract`): the main window at its folder, with the
   * top items it put there selected (main reads them from its own records).
   */
  'transfer:showInApp': [{ id: string } | { extract: string }, void]
  /** Where the items of a vault folder (or the given items) were last downloaded to. */
  'downloads:for': [{ dir: string } | { paths: string[] }, DownloadMarks]
  /** Shows the downloaded copy of a vault item in Explorer (its folder when the item itself is gone). */
  'downloads:open': [{ path: string }, void]
  /** The first pictures and videos in each folder, from the name index; a folder with none is left out. */
  'vault:folderPreviews': [{ paths: string[] }, FolderPreview[]]
  'favorites:get': [void, Favorites]
  /** Every favorites:* change resolves to the whole list (kept on this PC only; nothing in the vault changes). */
  'favorites:add': [{ items: VaultItem[]; folderId: string | null }, Favorites]
  'favorites:remove': [{ paths: string[] }, Favorites]
  'favorites:move': [{ paths: string[]; folderIds: string[]; to: string | null }, Favorites]
  'favorites:newFolder': [{ parentId: string | null; name: string }, { favorites: Favorites; id: string }]
  'favorites:renameFolder': [{ id: string; name: string }, Favorites]
  'favorites:removeFolders': [{ ids: string[] }, Favorites]
  'favorites:info': [{ paths: string[] }, FavoriteInfo]

  // ---- hidden items (shared by the PCs of a vault; nothing in the vault changes) ----
  /** Throws the sentence for the screen while hidden.json does not read (what was hidden then shows). */
  'hidden:get': [void, HiddenState]
  /** Hides items, locked or not. `count`: how many were not hidden by themselves before. */
  'hidden:add': [{ items: VaultItem[] }, { count: number }]
  /** Shows items again. Refused while locked. */
  'hidden:remove': [{ paths: string[] }, HiddenState]
  /** Asks Windows Hello; one question at a time ('busy' meanwhile). */
  'hidden:unlock': [void, HiddenUnlock]
  /** Opens the sign-in options of the Windows settings, where Windows Hello is set up. */
  'hidden:openSetup': [void, void]
  'hidden:lock': [void, HiddenState]
  /** How many items hidden by themselves lie inside these folders (told before a delete), locked or not. */
  'hidden:inside': [{ paths: string[] }, number]

  // ---- v13.5 properties window ----
  /**
   * P2: what the name index knows of each picked vault path ('' = the top: the whole vault), and one combined count of
   * them all (one pass, nothing counted twice). At most 5,000 paths. No Drive call.
   */
  'vault:properties': [{ paths: string[] }, PropertiesView]
  /**
   * P3: a picture's pixel size, from one ranged read of its first 256 KB (under the thumbnail rate); null for a file that
   * is not a picture, a header beyond 256 KB, or a read that could not be made. Remembered for the run.
   */
  'vault:pictureSize': [{ path: string; size: number; modTime: string }, { width: number; height: number } | null]

  // ---- v13.4 safety nets (src/shared/safety.ts; main: src/main/safety/*) ----
  /** Everything the troubleshooting screen and the banners show; 'safety:changed' sends the same. */
  'safety:state': [void, SafetyState]
  /** Runs the start check now. `drive`: also asks Google Drive once (only on demand, never at start). */
  'safety:check': [{ drive?: boolean }, CheckReport]
  /** Whether an action would cut something short now; `reason` is the sentence the screen shows instead. */
  'safety:canRun': [{ action: SafetyAction }, { ok: boolean; reason?: string }]
  /**
   * Every action at once, from what main holds in memory (cheap: no look into the drive's cache). For the screen's
   * disabled buttons; the handlers check again, afresh, when a button is pressed.
   */
  'safety:canRunAll': [void, Record<SafetyAction, { ok: boolean; reason?: string }>]
  /** 드라이브 다시 연결: disconnects the drive letter when connected, then connects it. Refused while it would cut work. */
  'safety:reconnectDrive': [void, MountState]
  /** rclone 다시 시작: stops and starts rclone (the drive letter comes back when it was connected). Refused while busy. */
  'safety:restartRclone': [void, void]
  /** 검색 색인 다시 만들기 (as search:rebuild). */
  'safety:rebuildIndex': [void, IndexStatus]
  /** 지금 백업: a backup set of the state files and rclone.conf now. */
  'safety:backupNow': [void, BackupSetView]
  /** The backup sets, newest first, each with what differs from now. */
  'safety:backups': [void, BackupSetView[]]
  /**
   * 백업에서 되돌리기: `files` (default: every file of the set that reads; never rclone.conf) and rclone.conf only with
   * `rcloneConf: true`. The current files are saved as a set first; the files are put back at the next start, and the
   * app restarts itself now. Refused while it would cut work.
   */
  'safety:restore': [{ id: string; files?: string[]; rcloneConf?: boolean }, void]
  /** A check line's [되살리기]: `file` from the newest set in which it read, as safety:restore does (restarts). */
  'safety:heal': [{ file: string }, void]
  /** 안전 모드로 다시 시작 / 보통으로 다시 시작. Refused while it would cut work. */
  'safety:restart': [{ mode: 'safe' | 'normal' }, void]
  /** Safe mode: starts by hand one thing it held back. */
  'safety:startHeld': [{ what: HeldWork }, SafetyState]
  /** [이어서 하기] of a cut-off move: the same request again, without what already went. Progress as 'vault:moveProgress'. */
  'safety:resumeMove': [void, MoveReport]
  /** [그대로 두기]: the journal of the cut-off move is removed (a line stays in app.log). */
  'safety:dismissMove': [void, SafetyState]
  'safety:dismissNotice': [{ id: string }, SafetyState]
  /** The window has gone to the troubleshooting screen that `startScreen` asked for: it is cleared. */
  'safety:startScreenSeen': [void, SafetyState]
  /** The diagnostics text as it would be saved (no secrets, no paths, no names; rclone.log only with `rcloneLog`). */
  'safety:diagnostics': [{ rcloneLog?: boolean }, string]
  /** 진단 파일 저장: the same text through the system's save dialog. Never sent anywhere. */
  'safety:saveDiagnostics': [{ rcloneLog?: boolean }, { saved: boolean; path?: string }]
  /** v13.20: 자동 업데이트 — 지금 버전과 상태(토큰 값은 main 밖으로 나오지 않는다: 있다/없다만). */
  'update:get': [void, UpdateState]
  /** GitHub 의 최신 릴리즈를 확인한다(자동 업데이트가 켜져 있으면 새 버전을 곧바로 내려받는다). */
  'update:check': [void, UpdateState]
  /** [지금 업데이트]: 새 버전 설치 파일을 내려받기 시작한다(진행률은 'update:changed' 로). */
  'update:download': [void, UpdateState]
  /** [지금 다시 시작해 업데이트]: 진행 중인 일을 묻고, 앱을 끝낸 뒤 조용히 설치하고 다시 띄운다. */
  'update:install': [void, UpdateState]
  /** 주기적 자동 업데이트를 켜거나 끈다. */
  'update:setAuto': [{ on: boolean }, UpdateState]
  /** 정식만 받을지, 커밋마다 만든 시험판도 받을지. 바꾸면 곧바로 다시 확인한다. */
  'update:setChannel': [{ channel: UpdateChannel }, UpdateState]
  /** [다른 버전 고르기]의 목록. */
  'update:list': [void, UpdateRelease[]]
  /** 목록의 버전 하나를 받기 시작하고 그 버전에 머문다(자동 업데이트가 꺼진다). */
  'update:pick': [{ tag: string }, UpdateState]
  /** GitHub 토큰을 암호화해 저장한다(값은 돌아오지 않는다). */
  'update:setToken': [{ token: string }, UpdateState]
  'update:clearToken': [void, UpdateState]
}

export type Events = {
  'migration:update': MigrationState
  'verify:update': VerifyState
  'sub:update': SubscriptionState
  'backup:update': BackupState
  'transfer:update': TransferState
  'xdrive:update': XDriveState
  /** The pending deletes, and how each delete that ended since the previous event ended (in order). */
  'vault:deletes': { pending: PendingDelete[]; outcomes?: DeleteOutcome[] }
  'bin:progress': BinProgress
  'bin:running': { running: BinRunning | null }
  /** The name index changed its state or its count. To the main and the transfer window. */
  'search:update': IndexStatus
  /**
   * Main asks the main window to show a screen (tray menu, a clicked notification). Never sent to the transfer window.
   * `folder` (v13.8, only with 'vault'): the vault folder to show ('' = the top).
   */
  'app:navigate': { screen: 'setup' | 'migration' | 'verify' | 'vault' | 'transfers' | 'mega' | 'settings'; folder?: string; select?: string[]; noneLanded?: true }
  /** The request's state changed (rclone is ready, a sign-in ran out): read upload:get again. Only to its picker window. */
  'upload:changed': { id: string }
  /** A small thumbnail made for the folder on display. Only to the main window. */
  'vault:thumbnail': ThumbResult
  /**
   * v13.2: Google refused thumbnail reads three times in a row, so none are read until `until` (epoch ms); null when
   * reading goes on again. Only to the main window.
   */
  'vault:thumbPause': { until: number | null }
  /** v13.2 (review S1): background answers, counted in batches (no pictures). Only to the main window. */
  'vault:thumbBackground': ThumbBackgroundBatch
  /**
   * How far a 'vault:move' of two or more items is: sent after each item that went (`done` of `total` picked items),
   * only to the window that asked for the move. A move with a choice (v13.1) is told after every file or folder that
   * went, one picked item too: `moved` counts them, a merge's children included.
   */
  'vault:moveProgress': { done: number; total: number; moved?: number }
  /**
   * v13.6 T1: the vault's move jobs changed (as 'vault:jobs' answers). To the main and the transfer window; at most four
   * times a second while one runs, at once when one begins, is asked to stop or ends, and when the list is cleared.
   */
  'vault:jobs': VaultJob[]
  /**
   * v13.7: the archive jobs changed (as 'archive:jobs' answers). To the main and the transfer window; at most four times
   * a second while one runs, at once when one begins, asks, is asked to stop, ends, and when the list is cleared.
   */
  'archive:jobs': ExtractJob[]
  /** v13.7: the saved archive passwords changed (labels only). Only to the main window. */
  'archive:passwords': ArchivePasswords
  /** The UI preferences changed. To the main and the transfer window. */
  'ui:changed': UiPrefs
  /** v13.10 C: the recent searches changed (an add, a remove, a clear, or the settings). */
  'recent:changed': string[]
  /** A download was recorded or a record dropped: read downloads:for again. Only to the main window. */
  'downloads:changed': { at: number }
  /** The app changed these vault folders (their direct content). Only to the main window. */
  'vault:changed': { folders: string[] }
  /** To the main window. */
  'favorites:changed': Favorites
  /** Something was hidden or shown again, or the lock changed. Only to the main window. */
  'hidden:changed': HiddenState
  /** Another PC of the vault hid or showed something: the folder on display is read again. Only to the main window. */
  'hidden:elsewhere': void
  /** v13.4: the safety nets' state changed (a check ran, the disk level, a notice, a cut-off move). Only to the main window. */
  'safety:changed': SafetyState
  /** v13.20: 자동 업데이트의 상태가 바뀌었다(확인 결과, 내려받기 진행률, 준비 완료). Only to the main window. */
  'update:changed': UpdateState
  /** v13.20: the lightweight copy batch changed (scanning, each video, progress, end). Only to the main window. */
  'lite:batch': LiteBatchState
  /** v13.21: the lightweight copy cleanup changed (scanning, each copy, progress, end). Only to the main window. */
  'lite:cleanup': LiteCleanupState
}
