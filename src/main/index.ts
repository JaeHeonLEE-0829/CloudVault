import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  safeStorage,
  screen,
  shell,
  Tray,
  type WebContents
} from 'electron'
import appIcon from '../../build/icon.ico?asset'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SafetyService } from './safety/service'
import { maySave, readSettings, writeSettings } from './settingsFile'
import { Updater, pendingInstalled, updaterDirOf } from './update/updater'
import { UPDATE_TOKEN_FILE, UpdateTokenStore } from './update/token'
import { spawnInstaller } from './update/install'
import { attemptSync, failureText, runSteps, type QuitStep, type ShutdownLog } from './shutdown'
import { UPDATE_TEXT, releaseName, type UpdateFetchResponse } from '../shared/update'
import { appendBounded, crashEntry, errorLine, isWindowGone, type CrashKind } from './safety/crashLog'
import { guardWindow, type WindowKind } from './safety/windowGuard'
import { CRITICAL_BYTES, DiskGuard, driveOf, noRoomText } from './safety/diskGuard'
import { ExtractJobs, planJobs, type FolderEntry, type PlannedArchive } from './archive/extractJobs'
import { receiveRoomText } from './archive/archiveRules'
import { SevenZip, sevenZipDir } from './archive/sevenZip'
import { checkPassword, PASSWORDS_FILE, PasswordStore } from './archive/passwords'
import { receiveVolumes } from './archive/receive'
import { windowsProcs } from './archive/procs'
import { pairKey } from './transfer/names'
import { pickedArchives, wrapNameProblem } from '../shared/archiveNames'
import { migrationMoving, pauseMigrationAtQuit, refusalFor, type ActiveWork } from './safety/busyRule'
import { needsJournal, remainingPaths } from './safety/moveJournal'
import { HEALTHY_MS, PREVIEWS_OFF_ARG, relaunchArgv, restartArgs } from './safety/runMarker'
import { RCLONE_CONF, confRemotes, scanStateFiles } from './safety/stateFiles'
import { healChoices } from './safety/selfHeal'
import type { CheckFacts } from './safety/startCheck'
import { diagnosticsText, RCLONE_LOG_LINES } from './safety/diagnostics'
import { vocabFrom } from './safety/mask'
import { hideImages, hideImagesInOldLogs, hideInLogs, keepOutOfLogs } from './safety/imageLog'
import type { CheckReport, DiskLevel, DiskState, HeldWork, SafetyAction } from '../shared/safety'
import { RcloneDaemon } from './rclone/daemon'
import { atMost, sleep } from './rclone/client'
import { buildVaultRmdir, freshVaultFs, freshVaultTopFs, joinFs, vaultTopFs, type FreshVault } from './rclone/commands'
import { classifyError, isTransient, MigrationQueue, type FastRunner } from './migration/queue'
import { BIG_FILE_MIN, runFast } from './migration/fast'
import { MegaCmd } from './megacmd'
import { Verifier } from './verify/report'
import * as setup from './setup'
import * as vault from './vault/mount'
import originalFs from 'original-fs'
import { checkFolderName, makeBrowserFolder, makeVaultFolder } from './vault/mkdir'
import { MOVE_TEXT, manyDeleteProblems, notDeletedText, placeRefusal, vaultItemsOf, type ChangeContext } from './vault/changeRules'
import { goesOn, lookNote, openFailed, openTargetChecked, quickLook, revealItemOr } from './vault/open'
import { WarmScheduler, refreshOutcome, refreshParams } from './vault/warm'
import { imageSize } from './vault/thumbRules'
import { fileKind } from '../shared/fileKinds'
import { fromLocalName, fromLocalPath } from './vault/rcloneNames'
import { changedFolders } from './vault/folderChanges'
import {
  DOWNLOAD_GONE,
  applyVaultMove as moveDownloadRecords,
  dropRecord,
  localOf,
  lookUp,
  marksForFolder,
  marksForPaths,
  parseDownloads,
  recordDownloads,
  type DownloadRecord
} from './downloads'
import { JsonStore, StoreBlocked, versionOne } from './jsonStore'
import { menuChoicesOk } from '../shared/menuChoices'
import {
  addItems,
  applyVaultMove,
  EMPTY_FAVORITES,
  FAV_MAX_ITEMS,
  moveEntries,
  newFolder,
  parseFavorites,
  removeFolders,
  removeItems,
  renameFolder,
  type Favorites
} from '../shared/favorites'
import { applyHiddenMove, EMPTY_HIDDEN, hideItems, insideCount, isHidden, maskDeletes, parseHidden, shownIn, unhideItems, type Hidden } from '../shared/hidden'
import { EMPTY_SYNC, noteHiddenChange, parseMarks, type HiddenSyncState } from '../shared/hiddenSync'
import { verifyWithHello } from './hello'
import { restartLowered } from './elevation'
import { moveClashes, moveFailed, moveVaultFile, moveVaultItems, renameFailed, renameVaultItem, type MoveChange, type MoveDeps } from './vault/move'
import { MoveJobs, arrivedOf, moveTimeText } from './vault/moveJobs'
import { limiter } from './vault/limiter'
import { RecentChanges, type VaultChange } from './vault/recentChanges'
import { IndexService } from './search/indexService'
import { RECENT_FILE, RecentStore } from './search/recentStore'
import { menuPoint, mergeUiPrefs, PREVIEWS_OFF, previewCssOf, thumbStoreBytes, uiPrefsOf, type UiPrefs } from '../shared/uiPrefs'
import { evaluate, LocalBackup, nextMorning, recordQuota, warningText, daysUntil } from './subscription'
import { KeptRecent } from './keepRecent'
import { STATE_UNREADABLE, TransferQueue } from './transfer/queue'
import { reachOf } from './transfer/offline'
import { cryptcheckChecker } from './transfer/scan'
import { stopLeftoverChecks } from './transfer/leftoverChecks'
import { applyBwLimit, effectiveLimits } from './transfer/bwlimit'
import { ComparedStore } from './transfer/compared'
import { comparePairsPerSecond, cryptcheckFlags, daemonPacerEnv, dateOnlyDecision, movePool, newBurstBudget, thumbRate } from './transfer/perf'
import { pickedSourceDir, pickerStartFolder, uploadDialogStart } from './upload/place'
import { stat } from 'node:fs/promises'
import { downloadChoice, INSIDE_MOUNT, insideMount } from './transfer/downloadTarget'
import { loginNotice, needsAwake, newlyNeedsLogin, newlyOffline, noticeText, offlineNotice } from './transfer/notice'
import { Attention } from './transfer/attention'
import { isDownloadItems, isVaultPath } from './transfer/paths'
import { FOCUS_MAX, batchNames, batchTops, extractTops } from '../shared/landed'
import { checkLocalPaths, QUITTING } from './transfer/batches'
import { stateForWindows } from './transfer/state'
import { blockerOf } from './transfer/blocks'
import { launchRequestOf } from './upload/launchArgs'
import { clearStaleInbox, LIST_TOO_BIG, LIST_UNREADABLE, readUploadList } from './upload/listFile'
import { preparedNote, prepareUploadPaths } from './upload/uploadPaths'
import { UploadRequests, type UploadRequest } from './upload/requests'
import { listFailed, mkdirFailed, withoutIds } from './upload/pickerErrors'
import { XDriveWatcher } from './vault/xdrive'
import { ThumbnailService, previewCssOk, tileCssOk } from './vault/thumbnails'
import { UploadMaker } from './vault/thumbUpload'
import { ThumbStore } from './vault/thumbStore'
import { createServeFetcher, readThumbSource } from './vault/thumbFetch'
import { LITE_CLEAN_TEXT, LITE_TEXT, LiteCopyService, linkedCompanionPaths, moveCompanionsAfterMove, removeCompanionsAfterDelete, removeLinkedCompanions, staleCompanionNames, type CompanionOps, type LiteFolderEntry } from './vault/liteCopy'
import { LiteBatchRunner, LiteCleanupRunner, LiteRunLock, listVaultForLite, LITE_BATCH_CONCURRENCY } from './vault/liteBatch'
import { IDLE_LITE_BATCH, IDLE_LITE_CLEANUP, shownInVault, planLiteCleanup, type LiteBatchScope, type LiteQuality } from '../shared/liteCopy'
import { RangeSession, VideoProxy, createVideoMaker, ffmpegPath, type VideoMaker } from './vault/videoThumb'
import { createThumbDecoder, createThumbWorkers } from './thumbWorkers'
import { extensionOf, motionKind, xPathOf } from '../shared/vaultNames'
import {
  cacheDirs,
  QuarantineError,
  quarantine,
  quarantineDir,
  removeQuarantine,
  scanCache,
  type CacheDirs,
  type Scan
} from './vault/interrupted'
import {
  CACHE_MAX_AGE_CHOICES,
  CACHE_MAX_GB_CHOICES,
  FELL_BACK_TEXT,
  cacheEnv,
  cacheMaxAge,
  cacheMaxGB,
  cacheRootOf,
  chosenPlace,
  driveKindOf,
  letterOf,
  placeRefusal as cachePlaceRefusal,
  placeWords,
  plainRemote,
  BAD_REMOTE_TEXT,
  samePathKey,
  startPlace,
  within,
  type DriveKind,
  type PlaceFacts
} from './vault/playbackCache'
import { cacheBytes, dirtyRecords, dropIfNoFiles, partsOf, removeParts, usableRoot, usableRootTimed } from './vault/cacheDisk'
import { restartOnExit, runCacheChange, runCacheClear, safeError } from './vault/cacheChange'
import { deleteInfo, deleteVaultPath, overlaps, refusal, refusalReason, refusalText, usesTrash, type DeleteContext } from './vault/remove'
import { PendingDeletes } from './vault/pendingDeletes'
import { DeletedLog, deletedRecord } from './vault/deletedLog'
import { HiddenSync } from './vault/hiddenSync'
import { freshNonce, liveItem, trashSource, trashStatus, type RestoreContext } from './vault/trash'
import { DriveApi } from './drive/api'
import { BinError, RecycleBin, binScreenError } from './vault/recycleBin'
import { binCreds, binRefusal, binVault } from './vault/recycleBinSource'
import { CONNECT_REFUSED, clearElsewhereQuestion, driveLetter, driveTakenText, driveTitle, unmountWarning, wakeNotice, xdriveNoticeText } from './vault/xdriveNotice'
import { stageFs } from './stagefs'
import { isBusy, quitLines, shouldAutoShow, type Work } from './busy'
import { placeTransferWindow, TRANSFER_WINDOW, type Bounds } from './transferWindow'
import { pickerPlaceChanged, placePickerWindow, PICKER_WINDOW } from './pickerWindow'
import { grownBounds, MAIN_WINDOW, zoomedMin } from './windowZoom'
import { INBOX_DIR } from '../shared/shellContract'
import type {
  Api,
  CacheMaxAge,
  DirEntry,
  HiddenItem,
  HiddenState,
  HiddenUnlock,
  PlaybackCacheResult,
  PlaybackCacheView,
  ThumbItem,
  ArchivePasswords,
  Events,
  ExtractCheck,
  ExtractJob,
  ExtractPasswordResult,
  FastSettings,
  MenuChoice,
  MountState,
  MoveChoice,
  MoveReport,
  PendingDelete,
  Result,
  Settings,
  SetupStatus,
  SubscriptionState,
  TransferBatch,
  TransferState,
  TransferStatus,
  UploadView,
  Usage,
  VaultItem
} from '../shared/types'

const DEFAULT_SETTINGS: Settings = {
  sourceRemote: 'mega',
  driveRemote: 'gdrive',
  vaultRemote: 'gcrypt',
  vaultFolder: 'vault',
  mountPoint: 'X:',
  autoMount: false,
  recoveryKitSaved: false,
  extraProtected: []
}

/** The Explorer right-click request this process was started with (spec 4); a running first instance is handed it. */
const launch = launchRequestOf(undefined, process.argv)

let win: BrowserWindow | undefined
/** The second, small window that shows only the transfers (spec 5.3). Gone (destroyed) once the user closes it. */
let transferWin: BrowserWindow | undefined
/** boot() has finished: rclone runs, every channel is registered and the main window exists. */
let booted = false
/** A plain second start came before boot() had finished: the main window is shown once it has. */
let pendingShow = false
/** boot() has read the settings and registered the picker's channels: right-click requests are taken from then on. */
let uploadsOpen = false
/** List files of right-click requests that came before that; boot() takes them right after. */
const waitingLists: string[] = []
/** Right-click requests waiting in their picker windows for the user's choice (spec 4); only in memory. */
const requests = new UploadRequests()

/** An '올릴 곳 고르기' window (spec 5) and what the main process keeps for it besides its request. */
type Picker = {
  win: BrowserWindow
  /**
   * The fs string of the top of the vault its folder tree is read through (sub-folders as `remote`): one rclone has not
   * seen before, made at the first use, one per window (spec 5). See pickerFs.
   */
  fs?: Promise<string>
  /** How much its request holds: counted in the background from the first ask. */
  size?: { files: number; bytes: number } | 'counting' | null
  /** When its folder listing met an expired Google sign-in; a sign-in made after that lifts it. */
  loginExpiredAt?: number
}
/** The open picker windows by request id. An entry goes when its window has closed, and the request with it. */
const pickers = new Map<string, Picker>()
let tray: Tray | undefined
let daemon: RcloneDaemon
let queue: MigrationQueue
let transferQueue: TransferQueue
/** The verdicts of content comparisons kept across batches and restarts (v13 B3; compared.bin). */
let compared: ComparedStore | undefined
/** Tells the user that a transfer batch asks (window, flashing, notification, one reminder) and that a long check ended. */
let attention: Attention | undefined
let verifier: Verifier
let settings: Settings
let backup: LocalBackup
let quitting = false
let blockerId: number | undefined
let xdrive: XDriveWatcher
/**
 * Thumbnails of the vault screen (v13.2): read straight from rclone (--rc-serve) and decoded in a hidden window, or
 * Windows' own through the drive in hidden worker windows; kept in the thumbs folder (thumbStore).
 */
let thumbWorkers: ReturnType<typeof createThumbWorkers> | undefined
let thumbDecoder: ReturnType<typeof createThumbDecoder> | undefined
let thumbFetcher: ReturnType<typeof createServeFetcher> | undefined
let thumbVideo: VideoMaker | undefined
let liteCopyService: LiteCopyService | undefined
/** v13.20: 설정 › 영상 경량 사본: the batch over the vault (scan, skip existing copies, convert one by one). */
let liteBatch: LiteBatchRunner | undefined
/** v13.21: 설정 › 영상 경량 사본 › 경량 사본 정리: removes every lightweight copy in a scope to the Drive trash. */
let liteCleanup: LiteCleanupRunner | undefined
/** v13.21: one lock for the batch and the cleanup: they never run at the same time. */
const liteRunLock = new LiteRunLock()
// v13.16: the one moving file the hover preview plays (a webm or gif), served to the window from 127.0.0.1 as ffmpeg's are.
const motionProxy = new VideoProxy()
let motion: { stop: () => void } | null = null
let motionSeq = 0
function dropMotion(): void {
  motionSeq++
  motion?.stop()
  motion = null
}
let thumbs: ThumbnailService | undefined
/** v13.2 T4: thumbnails of files just uploaded. */
let uploadMaker: UploadMaker | undefined
let thumbStore: ThumbStore | undefined
/** What the app deleted from the vault lately, and the folder restore that was cut short (deleted.json). */
let deletedLog: DeletedLog
/** The bin (v13): the vault's trash on Google Drive as one list, restored and deleted for good by Drive id. */
let bin: RecycleBin
/** Ends the reading of the bin that is under way, if any. */
let binListStop: AbortController | null = null
/** The name index of the vault (spec 7): made in boot() before any channel is registered. */
let indexService: IndexService
/** v13.10 C: the recent searches (recent-searches.json, never backed up); made in boot() with the index. */
let recentStore: RecentStore
/** X: was connected by the app and has not been disconnected by the user since: it comes back with rclone. */
let driveWanted = false
/** The transfer window was closed during the current activity: it does not open by itself again until that ends. */
let closedThisBurst = false
/** Whether there was work under way when the PC went to sleep. */
let busyAtSuspend = false
/** Deletes from the vault wait ten seconds before they are sent (spec 5.5); quitting drops those not yet sent. */
// At most DELETE_SENDS_AT_ONCE are sent at the same time; the others wait their turn (they still count as being sent).
const DELETE_SENDS_AT_ONCE = 4
const deleteSlot = limiter(DELETE_SENDS_AT_ONCE)
const pendingDeletes = new PendingDeletes({ commit: (d) => deleteSlot(() => commitDelete(d)) })
let lastUsage: Usage | undefined
let lastNotifiedDay = ''
const megacmd = new MegaCmd()
let fastProblem: string | undefined

/** v13.20: 자동 업데이트 (GitHub Releases). boot() 에서 만든다. */
let updater: Updater | undefined
/** v13.20: 저장된 GitHub 토큰(DPAPI 암호화). 값은 이 프로세스 밖으로 나가지 않는다. */
let updateTokens: UpdateTokenStore | undefined
/** v13.20: 사용자가 '지금 다시 시작해 업데이트'를 눌렀을 때. shutdown() 이 앱을 끝낸 뒤 설치 파일을 넘긴다. */
let updateInstall: { file: string; relaunch: boolean } | null = null
/** v13.4: the safety nets (src/main/safety), made first thing in boot(). */
let safety: SafetyService | undefined
/** The main window exists: from here on an unexpected error no longer ends the start (S2). */
let windowUp = false
/** The start-up failure dialog is open or was shown: it shows once. */
let startupDialogShown = false
/** The start was given up (the start-up dialog): boot() starts nothing more after its next wait (review S3). */
let startAbandoned = false
/** Counted up each time rclone went away: a move that saw it change keeps its journal (S6). */
let rcloneGeneration = 0
/** The free-space guard (S5), made in boot(). */
let diskGuard: DiskGuard | undefined
/** v13.7: the shipped 7-Zip, the saved archive passwords and the archive jobs (made in boot, after the transfer queue). */
let sevenZip: SevenZip | undefined
let archivePasswords: PasswordStore | undefined
let extractJobs: ExtractJobs | undefined
/** Whether an archive job asked when the jobs were last told (its asking flashed the transfer window). */
let extractAsking = false
/** rclone's cache folder, as rclone said at start (S3 writable check, S5 drives). */
let rcloneCacheDir: string | null = null
/** The IPC channels handle() registered: the diagnostics keep these words as they are. */
const channelNames: string[] = []

const GB = 1024 ** 3
const DEFAULT_CAP_GB = 20
const stageRoot = (): string => path.join(settings.stagingDir ?? '', 'cloudvault-stage')

const bigStageRoot = (): string => path.join(settings.stagingBigDir ?? '', 'cloudvault-stage')

function freeOn(dir: string | undefined): number | undefined {
  try {
    if (!dir) return undefined
    const st = statfsSync(dir)
    return Number(st.bavail) * Number(st.bsize)
  } catch {
    return undefined // folder is gone or the drive is unplugged
  }
}

function fastSettings(): FastSettings {
  const freeBytes = freeOn(settings.stagingDir)
  return {
    bigDir: settings.stagingBigDir ?? '',
    bigFreeBytes: freeOn(settings.stagingBigDir),
    enabled: !!settings.fastMode,
    stagingDir: settings.stagingDir ?? '',
    capGb: settings.stagingCapGb ?? DEFAULT_CAP_GB,
    installed: megacmd.installed,
    freeBytes,
    lastProblem: fastProblem
  }
}

let webdavChecked = false

/** MEGA's own client must be logged in to the same account; it is logged in with the stored MEGA login if not. */
async function ensureMegaClient(shouldStop?: () => boolean): Promise<void> {
  if (!megacmd.installed) {
    throw new Error('MEGA 공식 도구(MEGAcmd)가 설치되어 있지 않습니다. https://mega.io/cmd 에서 설치할 수 있습니다.')
  }
  if (!(await megacmd.loggedIn(shouldStop))) {
    if (shouldStop?.()) throw new Error('멈춤')
    const src = (await setup.dumpConfig(daemon.rc))[settings.sourceRemote]
    if (!src?.user || !src.pass) {
      throw new Error('저장된 MEGA 로그인 정보가 없습니다. 연결 설정에서 MEGA 로그인을 다시 해 주세요.')
    }
    await megacmd.login(src.user, await setup.reveal(daemon.rclonePath, src.pass), shouldStop)
  }
  if (!webdavChecked && !shouldStop?.()) {
    // Left on by an earlier version of this app; nothing uses it now and it could be written through.
    webdavChecked = true
    appLog(`MEGA 공식 도구 WebDAV: ${await megacmd.disableWebdav(shouldStop).catch((e) => String(e?.message ?? e))}`)
  }
}

const fastUsable = (): boolean => !!settings.fastMode && !!settings.stagingDir && megacmd.installed

/**
 * Big files of every item, side by side with the ordinary copy of its small files.
 * Any problem here only means the final ordinary copy does more of the work.
 */
const fastRunner: FastRunner = async (item, ctl) => {
  if (!fastUsable()) return { stopped: false }
  try {
    await ensureMegaClient(ctl.shouldStop)
    const sub = createHash('sha1').update(item.id).digest('hex').slice(0, 8)
    // An unplugged or missing drive must not stop the fast path for everything else.
    const bigOk = !!settings.stagingBigDir && freeOn(settings.stagingBigDir) !== undefined
    const r = await runFast({
      rc: daemon.rc,
      downloader: megacmd,
      // MEGA's own client lists from its in-memory copy of the account: minutes, where its WebDAV view took hours.
      listSource: () => megacmd.listFiles(item.src, !item.rootFilesOnly, BIG_FILE_MIN, ctl.shouldStop),
      destFs: joinFs(settings.vaultRemote, item.src),
      remoteRoot: item.src ? '/' + item.src : '',
      stageRoot: stageRoot(),
      stageDir: path.join(stageRoot(), sub),
      capBytes: (settings.stagingCapGb ?? DEFAULT_CAP_GB) * GB,
      bigStage: bigOk ? { root: bigStageRoot(), dir: path.join(bigStageRoot(), sub) } : undefined,
      protectedRemotes: await protectedNow(),
      rootFilesOnly: item.rootFilesOnly,
      shouldStop: ctl.shouldStop,
      onProgress: ctl.onProgress,
      classify: classifyError,
      transient: isTransient
    })
    fastProblem = r.error && classifyError(r.error) === 'other' ? r.error : undefined
    appLog(
      `고속 모드: 옮김 ${r.doneFiles}개 (${Math.round(r.doneBytes / 1024 ** 2)}MB), 일반 방식으로 넘김 ${r.left}개` +
        (r.stopped ? ' (멈춤)' : '') +
        (r.error ? ` - ${r.error}` : '')
    )
    return { stopped: r.stopped, error: r.error, left: r.left }
  } catch (e: any) {
    // Cut short by a pause (or by the other lane giving up): nothing went wrong with fast mode itself.
    if (ctl.shouldStop()) return { stopped: true }
    fastProblem = String(e?.message ?? e)
    appLog(`고속 모드를 쓰지 못해 일반 방식으로 진행: ${fastProblem}`)
    return { stopped: false, error: fastProblem }
  }
}

/**
 * Start hidden in the tray at login when there is a reason to be running:
 * the drive should be mounted, or a subscription end date needs watching.
 */
function syncLoginItem(): void {
  if (!app.isPackaged) return
  const wanted = settings.autoMount || !!settings.subscriptionEndsOn
  app.setLoginItemSettings({ openAtLogin: wanted, args: ['--hidden'] })
}

const subState = (): SubscriptionState => evaluate(settings, lastUsage, new Date())

/** Reads the Drive quota, re-evaluates the warning, and asks the user at most once a day. */
async function refreshSubscription(): Promise<SubscriptionState> {
  try {
    const dump = await setup.dumpConfig(daemon.rc)
    if (dump[settings.driveRemote]) {
      lastUsage = await vault.usage(daemon.rc, settings.driveRemote)
      if (recordQuota(settings, lastUsage)) saveSettings()
    }
  } catch {
    /* offline: keep judging by the date alone */
  }
  const st = subState()
  send('sub:update', st)
  const today = new Date().toDateString()
  if (st.asking && lastNotifiedDay !== today) {
    lastNotifiedDay = today
    const { title, body } = warningText(st)
    if (Notification.isSupported()) {
      const n = new Notification({ title, body })
      keepNotice(n)
      n.on('click', showWindow)
      n.show()
    }
    showWindow()
  }
  return st
}

const userData = (): string => app.getPath('userData')
/** v13.20: 내려받은 업데이트를 두는 폴더. 시작 점검이 `pending` 을 보는 자리와 같다. */
function updaterDir(): string {
  return updaterDirOf(process.env.LOCALAPPDATA, userData())
}
/**
 * v13.23: `pending` 표시가 남아 있는가. 표시의 버전이 지금 설치된 버전 이하면(업데이트가 이미 설치됐는데 옛 도우미가
 * 표시를 못 지운 것) 조용히 지우고 알리지 않는다. 그 밖에는 남겨 시작 점검이 알리게 한다.
 */
function updatePendingLeftover(): boolean {
  const dir = process.env.LOCALAPPDATA
  if (!dir) return false
  const file = path.join(dir, 'cloudvault-updater', 'pending')
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return false
  }
  if (!pendingInstalled(raw, app.getVersion())) return true
  try {
    rmSync(file, { force: true })
    appLog(`업데이트: 이미 설치된 ${app.getVersion()} 의 남은 pending 표시를 지움`)
  } catch {
    /* 표시가 남아 다음 시작 점검이 알린다 */
    return true
  }
  return false
}
const settingsPath = (): string => path.join(userData(), 'settings.json')
const logPath = (): string => path.join(userData(), 'logs', 'rclone.log')
/** Where the Explorer handler leaves the list files of this profile's right-click requests (spec 4). */
const inboxDir = (): string => path.join(userData(), INBOX_DIR)

/** App-side log next to rclone's. Never pass arguments here: they can hold passwords. */
function appLog(line: string): void {
  try {
    appendFileSync(path.join(userData(), 'logs', 'app.log'), `${new Date().toISOString()} ${hideImages(line)}\n`)
  } catch {
    /* logging must never break the app */
  }
}

function loadSettings(): Settings {
  return readSettings(settingsPath(), DEFAULT_SETTINGS).value
}

/**
 * v13.4 (sandbox review FAIL 2): settings.json was there at start but did not read (and no backup put it back): the
 * app runs on the defaults in memory and writes nothing over the file until the user changes a setting.
 */
let settingsHeld = false
let settingsHeldTold = false

/**
 * `byUser`: the save of a setting the user changed. Every other save (window places, remembered folders, the quota read,
 * …) is skipped while settingsHeld. Written beside, flushed and swapped in (settingsFile.ts).
 */
function saveSettings(o: { byUser?: boolean } = {}): void {
  if (!maySave({ held: settingsHeld, byUser: o.byUser === true })) {
    if (!settingsHeldTold) {
      settingsHeldTold = true
      appLog('설정 파일이 깨져 있어 기본 설정으로 동작 중: 설정을 바꿀 때까지 파일에 쓰지 않음')
    }
    return
  }
  mkdirSync(userData(), { recursive: true })
  // These are tuned by hand in the file and read from it at every item; a save from the app must not undo them.
  const disk = loadSettings()
  settings.transfers = disk.transfers
  settings.smallTransfers = disk.smallTransfers
  writeSettings(settingsPath(), settings)
  if (settingsHeld) {
    settingsHeld = false
    appLog('설정을 바꿔 새 설정 파일을 저장함 (깨진 파일은 settings.json.bad 로 남아 있음)')
  }
}

/** The UI preferences as stored, completed with defaults. */
function uiPrefs(): UiPrefs {
  return uiPrefsOf(settings.ui)
}

/**
 * `--previews-off` (v13.32). At a first start this runs before any window is made; in a running instance the window
 * gets 'ui:changed' and takes its pictures away at once. A settings file that does not read stays as it is (saveSettings).
 */
function turnPreviewsOff(): void {
  settings.ui = mergeUiPrefs(uiPrefs(), PREVIEWS_OFF)
  saveSettings()
  thumbs?.dropAll()
  if (windowUp) send('ui:changed', uiPrefs())
  appLog('썸네일과 미리보기를 끔 (--previews-off)')
}
/** A second start asked for it before the first had read its settings. */
let previewsOffAsked = process.argv.includes(PREVIEWS_OFF_ARG)
let settingsRead = false

/**
 * Sets the zoom of one of the app's own windows (main, transfer, upload picker) and keeps it across page loads.
 * Never called for the hidden thumbnail worker windows.
 */
function zoomWindow(w: BrowserWindow): void {
  const apply = (): void => {
    try {
      if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.setZoomFactor(uiPrefs().zoom / 100)
    } catch {
      /* the window is going away */
    }
  }
  apply()
  w.webContents.on('did-finish-load', apply)
}

/**
 * A window's place `place` (a size, with a position when one is kept) grown to the least size at the current zoom on
 * the display that shows it (the primary display when it has no position); never shrunk, kept within the work area.
 */
function growPlace(
  place: { width: number; height: number; x?: number; y?: number },
  base: { minWidth: number; minHeight: number }
): { width: number; height: number; x?: number; y?: number } {
  const zoom = uiPrefs().zoom
  if (place.x !== undefined && place.y !== undefined) {
    const b = { x: place.x, y: place.y, width: place.width, height: place.height }
    const work = screen.getDisplayMatching(b).workArea
    return grownBounds(b, zoomedMin(base, zoom, work), work) ?? place
  }
  const work = screen.getPrimaryDisplay().workArea
  const min = zoomedMin(base, zoom, work)
  return { width: Math.min(Math.max(place.width, min.minWidth), work.width), height: Math.min(Math.max(place.height, min.minHeight), work.height) }
}

/** Applies the theme and the zoom of the UI preferences to the app and to its open windows, which grow to the zoom. */
function applyUiPrefs(): void {
  const p = uiPrefs()
  nativeTheme.themeSource = p.theme
  applyTitleBar()
  const open: [BrowserWindow | undefined, { minWidth: number; minHeight: number }][] = [
    [win, MAIN_WINDOW],
    [transferWin, TRANSFER_WINDOW],
    ...[...pickers.values()].map((v): [BrowserWindow, { minWidth: number; minHeight: number }] => [v.win, PICKER_WINDOW])
  ]
  for (const [w, base] of open) {
    try {
      if (!w || w.isDestroyed() || w.webContents.isDestroyed()) continue
      w.webContents.setZoomFactor(p.zoom / 100)
      const work = screen.getDisplayMatching(w.getBounds()).workArea
      const min = zoomedMin(base, p.zoom, work)
      w.setMinimumSize(min.minWidth, min.minHeight)
      // A maximized, full-screen or minimized window keeps its size (only the minimum changes).
      if (w.isMaximized() || w.isFullScreen() || w.isMinimized()) continue
      const grown = grownBounds(w.getBounds(), min, work)
      if (grown) w.setBounds(grown)
    } catch {
      /* the window is going away */
    }
  }
}

/**
 * To the main and the transfer window; 'app:navigate' only to the main window (the transfer window has no screens);
 * 'vault:thumbnail', 'vault:thumbPause' and 'vault:thumbBackground' only to the main window; 'upload:changed' only to the picker window of that request. A window that is closing is skipped, and nothing throws
 * out of here: listeners of the queues call this.
 */
function send<K extends keyof Events>(event: K, payload: Events[K]): void {
  const targets =
    event === 'app:navigate' ||
    event === 'vault:thumbnail' ||
    event === 'vault:thumbPause' ||
    event === 'vault:thumbBackground' ||
    event === 'vault:changed' ||
    event === 'downloads:changed' ||
    event === 'favorites:changed' ||
    event === 'hidden:changed' ||
    event === 'hidden:elsewhere' ||
    event === 'safety:changed' ||
    event === 'update:changed' ||
    event === 'lite:batch' ||
    event === 'lite:cleanup'
      ? [win]
      : event === 'upload:changed'
        ? [pickers.get((payload as Events['upload:changed']).id)?.win]
        : [win, transferWin]
  for (const w of targets) {
    try {
      if (w && !w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(event, payload)
    } catch {
      /* the window is going away; the next update reaches the next one */
    }
  }
}

/** v13.7: channels about archive passwords: app.log gets neither their calls nor the text of a failure (only that one failed). */
const SECRET_CHANNELS: readonly string[] = [
  'archive:password',
  'archive:passwords',
  'archive:passwordAdd',
  'archive:passwordRemove',
  // v13.20: the GitHub token for update checks goes by value; nothing about it is logged.
  'update:setToken',
  // v13.10 C: the recent searches carry query text.
  'recent:list',
  'recent:add',
  'recent:remove',
  'recent:clear'
]

/** Reads that are not named like one but come as often (several on every window focus); their failures still log. */
const QUIET_CHANNELS: readonly string[] = [
  'fs:list',
  'search:query',
  'upload:listFolders',
  // Asked every second while the picker window counts.
  'upload:size',
  'window:autoShow',
  'vault:pendingDeletes',
  'vault:listFolders',
  'vault:menu',
  'vault:wantThumbnails',
  'vault:largeThumbnail',
  'vault:previewStored',
  'vault:dropPreview',
  'vault:motionUrl',
  'vault:dropMotion',
  'vault:unmountCheck',
  // v13.20: the settings card reads the batch state whenever it is shown.
  'lite:batchGet',
  // v13.21: the same for the cleanup; the right-click menu asks which picked videos have copies before it opens.
  'lite:cleanupGet',
  'vault:liteCopies',
  // v13.6: read by both windows whenever the transfer list is shown.
  'vault:jobs',
  // v13.7: the same for the archive jobs.
  'archive:jobs',
  'vault:folderPreviews',
  'downloads:for',
  'favorites:info',
  'trash:status',
  'bin:running',
  // v13.4: read by the window whenever the troubleshooting screen or a banner looks.
  'safety:state',
  'safety:canRun',
  'safety:backups',
  // v13.7 (design "Saved passwords": nothing about passwords is logged): neither their calls nor, below, their reasons.
  ...SECRET_CHANNELS
]

/** The body of a drag-and-drop or picked upload: refused while quitting or for bad paths (the queue turns the drive top down). */
function enqueueUploadChecked(localPaths: unknown, vaultFolder: unknown): { count: number; state: TransferState } {
  if (quitting) throw new Error(QUITTING)
  const checkedPaths = checkLocalPaths(localPaths)
  if (!isVaultPath(vaultFolder)) throw new Error(BAD_VAULT_PATH)
  transferQueue.enqueueUpload(checkedPaths, vaultFolder)
  return { count: checkedPaths.length, state: stateForWindows(transferQueue.state) }
}

/** The strings of a list that came over IPC (anything else is left out). */
function stringsOf(list: unknown): string[] {
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
}

/** How many files one want may name for background work (v13.2 T3). */
const THUMB_BACKGROUND_MAX = 30_000

/** A thumbnail request item: a vault path below the top, a finite size >= 0, a modTime of at most 64 characters. */
function thumbItemOk(it: unknown): it is ThumbItem {
  const t = it as ThumbItem | null | undefined
  return (
    !!t &&
    typeof t.path === 'string' &&
    t.path !== '' &&
    isVaultPath(t.path) &&
    typeof t.size === 'number' &&
    Number.isFinite(t.size) &&
    t.size >= 0 &&
    typeof t.modTime === 'string' &&
    t.modTime.length <= 64
  )
}

/**
 * `sender` is the window contents that asked (for a handler that reports back to that window alone). `note` (v13.5 R4)
 * adds a few words to the call's line in app.log (`완료 (Nms, <note>)`): times and counts only, never a name.
 */
function handle<K extends keyof Api>(
  channel: K,
  fn: (arg: Api[K][0], sender: WebContents, note: (words: string) => void) => Promise<Api[K][1]> | Api[K][1]
): void {
  // Polled or trivial reads would drown the log.
  const quiet = /:(get|status|mountState|usage)$/.test(channel) || QUIET_CHANNELS.includes(channel)
  channelNames.push(channel)
  ipcMain.handle(channel, async (e, arg): Promise<Result<Api[K][1]>> => {
    const started = Date.now()
    const notes: string[] = []
    const note = (words: string): void => void notes.push(words)
    const extra = (): string => (notes.length ? `, ${notes.join(', ')}` : '')
    if (!quiet) appLog(`${channel} 시작`)
    try {
      const value = await fn(arg, e.sender, note)
      if (!quiet) appLog(`${channel} 완료 (${Date.now() - started}ms${extra()})`)
      return { ok: true, value }
    } catch (e: any) {
      // v13.25: failureText 는 message 가 빈 오류에도 이유를 남긴다(v13.23 의 `update:install 실패 (6289ms)` 처럼
      // 이유 없이 끝나지 않게) — 비밀번호·토큰은 SECRET_CHANNELS 와 failureText 가 거른다.
      const error = failureText(e)
      appLog(`${channel} 실패 (${Date.now() - started}ms${extra()})${SECRET_CHANNELS.includes(channel) ? '' : `: ${error}`}`)
      return { ok: false, error }
    }
  })
}

const migrationBusy = (): boolean => queue.state.phase === 'running' || queue.state.phase === 'waiting-quota'

const protectedNow =(): Promise<string[]> => setup.protectedRemotes(daemon.rc, settings)

async function mountState(): Promise<MountState> {
  return {
    mounted: await vault.isMounted(daemon.rc, settings.mountPoint),
    mountPoint: settings.mountPoint,
    autoMount: settings.autoMount
  }
}

/** rclone's cache folder and X:'s part of it, from the last connect (or clear) that asked rclone; the X: watcher reads it. */
let driveCache: { cache: string; dirs: CacheDirs } | undefined

async function readDriveCache(): Promise<{ cache: string; dirs: CacheDirs }> {
  const { cache } = await daemon.rc<{ cache: string }>('config/paths')
  driveCache = { cache, dirs: cacheDirs(cache, settings.vaultRemote) }
  return driveCache
}

/**
 * Why a look at, or a move in, X:'s cache failed, without any path: file-system errors name the file, and these
 * reasons reach app.log (handle() and the connect at start log them), which never holds names from the cache.
 */
function cacheFailure(e: unknown): string {
  const cause = e instanceof QuarantineError ? e.cause : e
  const code = (cause as { code?: unknown } | null | undefined)?.code
  if (typeof code === 'string' && code) return code
  // Not from the file system (stageFs errors all carry a code): no path in it.
  return cause instanceof Error ? cause.message : String(cause)
}

/** <날짜-시각> of a quarantine folder, local time: 2026-12-02_09-57-03. */
function stamp(d = new Date()): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_` +
    `${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`
  )
}

/** The connect under way, shared by a second call while it runs. */
let connecting: Promise<void> | undefined

/**
 * The only way the app connects X: (the button, the connect at start, the reconnect after rclone came back).
 * One at a time: a second connect beside the first would no longer find the files the first one set aside, and
 * turn the drive down.
 */
function connectDrive(): Promise<void> {
  connecting ??= connectDriveOnce().finally(() => {
    connecting = undefined
  })
  return connecting
}

async function connectDriveOnce(): Promise<void> {
  if (!setup.winfspInstalled()) throw new Error('WinFsp 가 설치되어 있지 않습니다. `winget install WinFsp.WinFsp`')
  // Never touch the cache of a live drive.
  if (await vault.isMounted(daemon.rc, settings.mountPoint)) return
  // Not ours, yet the letter is there: an rclone left from a run that ended without shutting down may still hold the
  // drive, with Explorer writing through it. Its cache is neither looked at nor moved (spec 5.1).
  if (driveExists(settings.mountPoint)) throw new Error(driveTakenText(settings.mountPoint))
  const { cache, dirs } = await readDriveCache()
  let scan: Scan
  try {
    scan = scanCache(dirs)
  } catch (e) {
    throw new Error(CONNECT_REFUSED.cacheUnread(driveLetter(settings.mountPoint), cacheFailure(e)))
  }
  // One line with the count, no file names.
  if (scan.unknown.length) appLog(`X: 임시 보관의 기록을 읽지 못함 (판단하지 않음): ${scan.unknown.length}개`)
  if (scan.interrupted.length) {
    try {
      xdrive.addInterrupted(quarantine(dirs, scan, quarantineDir(cache), stamp(), Date.now()).map(vaultNamed))
    } catch (e) {
      // What was moved before the failure is still told; nothing half-copied is left to be uploaded: no mount.
      if (e instanceof QuarantineError && e.moved.length) xdrive.addInterrupted(e.moved.map(vaultNamed))
      throw new Error(CONNECT_REFUSED.notSetAside(driveLetter(settings.mountPoint), cacheFailure(e)))
    }
  }
  await vault.mount(daemon.rc, settings.vaultRemote, settings.mountPoint)
  driveWanted = true
  connectedAt = Date.now()
  // The watcher learns at once that the drive is there (R1 reads its state).
  void xdrive.poll().catch(() => undefined)
  void checkCachePath(dirs)
}

/**
 * A file set aside from the drive's cache, named as the vault names it: the cache holds the names rclone writes on a
 * Windows disk (a '?' of the vault is a fullwidth one there), and the list of cut-off copies shows vault paths.
 */
const vaultNamed = <T extends { path: string }>(f: T): T => ({ ...f, path: fromLocalPath(f.path) })

/** Whether a path of the drive holds something (never throws). original-fs: Electron's own fs takes a *.asar file for a folder. */
const onDrive = (xPath: string): Promise<boolean> =>
  originalFs.promises.stat(xPath).then(
    () => true,
    () => false
  )

/**
 * v13.5 R1: whether X: is this app's mount, from what main holds (the watcher's last look; a connect the app made just
 * now, before the watcher looked again, counts too) — no rc call while the user waits.
 */
function driveConnectedNow(): boolean {
  try {
    return xdrive.state.mounted || (driveWanted && connectedAt > 0 && Date.now() - connectedAt < 10_000)
  } catch {
    return false
  }
}
/** When the app last connected X: (ms; 0 never). */
let connectedAt = 0

/**
 * v13.5 R2/R4: the look at the drive for a click, at most LOOK_MS: Windows is asked unless it answered "missing" in
 * time. `note` gets what the look came to, for the call's line in app.log.
 */
const quickOnDrive =
  (note: (words: string) => void) =>
  async (xPath: string): Promise<boolean> => {
    const look = await quickLook(() => onDrive(xPath), { now: Date.now, after: (ms) => sleep(ms) })
    note(lookNote(look))
    return goesOn(look)
  }

/**
 * v13.5 W2-W4: the folder on display (and the parent of an item whose menu offers reveal) is read into the drive's
 * cache once, so that Explorer finds it listed. Made at module level; reads only while the drive is connected and not
 * held, and not while quitting.
 */
const warm = new WarmScheduler({
  refresh: async (dir) => {
    try {
      return refreshOutcome(await daemon.rc('vfs/refresh', refreshParams(`${settings.vaultRemote}:`, dir)))
    } catch {
      return 'failed'
    }
  },
  allowed: () => booted && !quitting && xdrive?.state.mounted === true && safety?.held.has('drive') !== true,
  log: appLog
})

/** The app's own vfs/forget of a vault folder (every call site of index.ts): the warm marks under it go too (W2). */
async function forgetFolder(dir: string): Promise<void> {
  warm.forgot(dir)
  await vault.forget(daemon.rc, settings.vaultRemote, dir)
}

/** Whether the drive (X:\) is there. When that can not even be asked, it is taken as there: its cache is left alone. */
function driveExists(mountPoint: string): boolean {
  try {
    return stageFs.existsSync(`${driveLetter(mountPoint)}\\`)
  } catch {
    return true
  }
}

const samePath = (p: string): string =>
  path.win32.normalize(p.replace(/^\\\\\?\\/, '')).replace(/[\\/]+$/, '').toLowerCase()

/** If rclone's cache of the drive is not the folder the app looks in, the look for interrupted copies sees nothing. */
async function checkCachePath(dirs: CacheDirs): Promise<void> {
  try {
    const stats = await daemon.rc<{ diskCache?: { path?: unknown } }>('vfs/stats', { fs: `${settings.vaultRemote}:` })
    const actual = stats.diskCache?.path
    if (typeof actual === 'string' && samePath(actual) !== samePath(dirs.files)) {
      appLog(`X: 임시 보관 폴더가 예상과 다름 (rclone: ${actual}, 앱이 보는 곳: ${dirs.files}) - 끊긴 복사를 가려내지 못함`)
    }
  } catch {
    /* rclone is away: the next connect looks again */
  }
}

/** Ask the cache for files being copied into X: no more often than 20 times the last look took (2 s to 60 s). */
const COPYING_LOOK_FACTOR = 20
const COPYING_MIN_MS = 2_000
const COPYING_MAX_MS = 60_000

/**
 * The X: watcher's view of the files Explorer is writing into the drive. Looking through a cache of thousands of
 * records takes time on the main thread, so a slow look is repeated less often: until then the last answer stands.
 */
function copyingLooker(): () => { rel: string; size: number }[] {
  let last: { rel: string; size: number }[] = []
  let nextAt = 0
  return () => {
    if (!driveCache || Date.now() < nextAt) return last
    const started = Date.now()
    try {
      // The cache is a folder of this PC: its names are those rclone writes on a Windows disk, not the vault's (v13 A1).
      last = scanCache(driveCache.dirs).interrupted.map((c) => ({ rel: fromLocalPath(c.rel), size: c.size }))
    } finally {
      const took = Date.now() - started
      nextAt = Date.now() + Math.min(COPYING_MAX_MS, Math.max(COPYING_MIN_MS, took * COPYING_LOOK_FACTOR))
    }
    return last
  }
}

/**
 * Files Explorer is writing into X: right now, counted afresh (while the drive is connected, an unclosed record is
 * one being written). The watcher's last count when the cache can not be read.
 */
function copyingNow(): number {
  const last = xdrive.state.copying.length + xdrive.state.copyingMore
  if (!driveCache) return last
  try {
    return scanCache(driveCache.dirs).interrupted.length
  } catch {
    return last
  }
}

/**
 * One fresh look at X: (a second at most, never failing) for a step that must count a file closed in the last
 * seconds: the watcher's last look can be up to 5 s old.
 */
function lookAtDriveNow(): Promise<void> {
  return Promise.race([xdrive.poll(), sleep(1000)]).catch(() => undefined)
}

/** Batches that are not finished: waiting, being checked, asking, or running. */
const UNFINISHED: TransferStatus[] = ['waiting', 'scanning', 'asking', 'running']
const unfinishedBatches = (): number => transferQueue.state.batches.filter((b) => UNFINISHED.includes(b.status)).length

/** Everything under way that quitting, a shutdown or a sleep would cut short (spec 5.8). */
function work(): Work {
  return {
    transfers: unfinishedBatches(),
    xdrivePending: xdrive.pending(),
    xdriveCopying: xdrive.state.mounted ? copyingNow() : 0,
    migrating: migrationBusy(),
    verifying: verifier.state.running,
    backingUp: backup.state.running,
    restoring: bin.running() !== null,
    // A delete being sent can not be cancelled by quitting: it is not one of those that are dropped.
    pendingDeletes: pendingDeletes.list().filter((d) => !d.sending).length,
    // v13.7: archive jobs before their upload (an uploading one's batches are counted above).
    extracting: extractJobs?.working() ?? 0,
    // v13.9 review M4: quitting asks first, and waits for it.
    cacheAction: cacheActing,
    moving: vaultChanging,
    lite: liteRunLock.busy
  }
}

/**
 * v13.4 S4: what is moving now, for the rule of the troubleshooting buttons (safety/busyRule.ts). Waiting, asking and
 * held batches and a migration that waits for its quota are not cut by a restart: they are not counted.
 */
function activeWork(fresh: boolean): ActiveWork {
  return {
    sending: transferQueue.state.batches.filter((b) => b.status === 'running' || b.status === 'scanning').length,
    xdrivePending: xdrive.pending(),
    // Review S5: the look into the drive's cache is slow with thousands of records; only a pressed button asks afresh,
    // the screen's disabled buttons take the watcher's last look.
    xdriveCopying: xdrive.state.mounted ? (fresh ? copyingNow() : xdrive.state.copying.length + xdrive.state.copyingMore) : 0,
    migrating: migrationMoving({ phase: queue.state.phase, held: migrationHeld }),
    verifying: verifier.state.running,
    backingUp: backup.state.running,
    binRun: bin.running() !== null,
    deletes: pendingDeletes.list().length,
    moving: vaultChanging,
    // v13.7: an archive being received, checked or extracted (a restart would cut it).
    extracting: extractJobs?.working() ?? 0
  }
}

/** Why `action` may not run now (the sentence for the screen), or null. `fresh`: a button was pressed (S5). */
function refusalNow(action: SafetyAction, fresh = true, ownCacheAction = false): string | null {
  if (quitting) return QUITTING
  if (!booted) return PREPARING
  // v13.9: a change of the playback cache restarts rclone and lets go of the drive: nothing of the kind beside it.
  if (cacheActing && !ownCacheAction) return CACHE_ACTING
  return refusalFor(action, activeWork(fresh), driveLetter(settings.mountPoint))
}

/**
 * v13.4 review S4: the MEGA migration would have resumed by itself at this start and is held (safe mode, or a restore
 * that put its file back). Ends when the user starts or pauses it; while it lasts, quitting leaves its saved phase alone.
 */
let migrationHeld = false

/** Activity that opens the transfer window by itself: X: copying, waiting or uploading, an unfinished batch, an archive job. */
const transferActive = (): boolean => xdrive.active() || unfinishedBatches() > 0 || (extractJobs?.working() ?? 0) > 0

/**
 * v13.2 T3: background thumbnails wait while a transfer batch, a file copied onto the drive or a bin run is under way
 * (they would take Google's allowance from it).
 */
function thumbsHeld(): boolean {
  try {
    // v13.4: also while safe mode holds them back (S2) and while the disk is low (S5).
    if (safety?.held.has('thumbs') || (diskGuard && diskGuard.now.level !== 'ok')) return true
    return unfinishedBatches() > 0 || xdrive.active() || bin.running() !== null
  } catch {
    return false
  }
}
let thumbsWereHeld = false
/** Called when the queue, the drive watcher or the bin changed: the background work goes on at once when the hold has ended. */
function thumbsHoldChanged(): void {
  try {
    const held = thumbsHeld()
    if (thumbsWereHeld && !held) thumbs?.poke()
    thumbsWereHeld = held
  } catch {
    /* the next change looks again */
  }
}

/** Opens the transfer window without taking the focus when activity has started (spec 5.3). */
function autoShowTransfers(): void {
  // The queues still send updates while the app is being closed: no window opens then.
  if (quitting) return
  const active = transferActive()
  if (!active) closedThisBurst = false
  const windowOpen = !!transferWin && !transferWin.isDestroyed()
  if (shouldAutoShow({ active, windowOpen, closedThisBurst, enabled: settings.showTransferWindow !== false })) {
    openTransferWindow({ inactive: true })
  }
}

const deleteContext = (): DeleteContext => ({
  migrationBusy: migrationBusy(),
  verifyRunning: verifier.state.running,
  batches: transferQueue.state.batches,
  // The state file could not be read: the batches it holds are hidden, so nothing can be checked against them.
  transfersUnknown: transferQueue.unreadable,
  // `copying` is the watcher's last look (spec 3.1 D49): no fresh look at the cache before a refusal.
  xdrive: {
    mounted: xdrive.state.mounted,
    letter: driveLetter(settings.mountPoint),
    queued: xdrive.queuedPaths(),
    copying: xdrive.copyingPaths(),
    leftover: xdrive.leftover()
  },
  // While lines of the bin are restored nothing in the vault is deleted, moved or made: what comes back is not known by path beforehand.
  restoring: bin.running()?.kind === 'restore' ? '' : null
})

/** What a rename, move, new folder or many-delete is checked against: the delete rules plus what is pending. */
const changeContext = (): ChangeContext => ({ ...deleteContext(), pendingDeletes: pendingDeletes.list() })

/** Review S1 (v13.1): a vault:move or vault:rename is running; another, or a delete, is refused with MOVE_TEXT.running. */
let vaultChanging = false

/** v13.6 T1: every move and merge of the vault as a job of the transfer tab (memory only); each change goes to both windows. */
const moveJobs = new MoveJobs({ tell: (jobs) => send('vault:jobs', jobs) })

/**
 * The one top-of-vault string a rename, a move or a new folder names both sides by (spec 2.1): one rclone has not seen
 * before. null when the vault is not a crypt over a Drive folder (or anything fails): the plain string, as folderFs.
 */
async function freshVault(): Promise<FreshVault | null> {
  try {
    const src = await trashSource(daemon.rc, settings.vaultRemote)
    const fresh: FreshVault = { driveRemote: src.driveRemote, vaultFolder: src.vaultFolder, nonce: freshNonce() }
    // Checked once here: a config the builder refuses keeps the plain string.
    vaultTopFs(settings.vaultRemote, fresh)
    return fresh
  } catch {
    return null
  }
}

/** What rename and move share; `drive` only while X: is this app's mount (Ruling 13). */
async function moveDeps(): Promise<MoveDeps> {
  // A failing mount check means "not this app's mount" (as in vault:open).
  const mounted = await vault.isMounted(daemon.rc, settings.mountPoint).catch(() => false)
  return {
    rc: daemon.rc,
    vaultRemote: settings.vaultRemote,
    fresh: await freshVault(),
    protectedRemotes: await protectedNow(),
    drive: mounted
      ? { letter: driveLetter(settings.mountPoint), rename: (a, b) => originalFs.promises.rename(a, b) }
      : undefined
  }
}

/** The move window's own top-of-vault string (one window at a time); a new id makes a new one. */
let browserDialog: { id: string; top: Promise<string> } | undefined

// ---- v13.7: extracting archives (src/main/archive). Main's part: the guards, the listing, the download, the trash. ----

const EXTRACT_REFUSAL = {
  safeMode: '안전 모드에서는 압축을 풀 수 없습니다. 보통으로 다시 시작한 뒤 해 주세요.',
  offline: '인터넷에 연결되지 않아 지금은 풀 수 없습니다. 연결된 뒤 다시 해 주세요.',
  login: 'Google 로그인이 만료되어 지금은 풀 수 없습니다. 다시 로그인한 뒤 해 주세요.',
  moving: '옮기기나 이름 바꾸기가 진행 중이라 지금은 풀 수 없습니다. 끝난 뒤에 다시 해 주세요.',
  pending: '삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 풀어 주세요.',
  typedOne: '이름을 정해 풀기는 압축 파일을 하나만 골랐을 때 쓸 수 있습니다.',
  notReady: '압축 풀기를 아직 쓸 수 없습니다. 잠시 뒤 다시 해 주세요.',
  listFailed: (why: string): string => `보관함 폴더를 읽지 못해 풀 수 없습니다: ${withoutIds(why)}`,
  // A delete, move or rename of an archive (or a folder holding it) that a job is extracting.
  busy: '압축을 푸는 중인 파일이나 그 폴더라 지금은 할 수 없습니다. 끝나거나 멈춘 뒤에 해 주세요.'
} as const

/** Why a delete, move or rename of `paths` is refused while an archive job not over uses them, or null. */
function extractTouchRefusal(paths: readonly unknown[]): string | null {
  const jobs = extractJobs
  if (!jobs) return null
  return paths.some((p) => typeof p === 'string' && isVaultPath(p) && jobs.touches(p, overlaps)) ? EXTRACT_REFUSAL.busy : null
}

/** The entries directly in a vault folder, read by a string rclone has not seen (a folder gone to the trash is not listed). */
async function listVaultFolder(folder: string): Promise<FolderEntry[]> {
  const list = await vault.listFs(daemon.rc, vaultTopFs(settings.vaultRemote, await freshVault()), folder)
  return list.map((e) => ({ name: e.name, isDir: e.isDir, size: e.size, modTime: e.modTime }))
}

/** The free bytes of the drive holding `dir` (the disk guard's reading, with its test override), null when not known. */
const freeBytesOf = (dir: string): number | null => (diskGuard ? diskGuard.freeOf(dir) : (freeOn(dir) ?? null))

/**
 * Why `archives` of `folder` can not be extracted now: safe mode, the vault not reachable
 * as far as the app knows (no connection, the sign-in ran out), a move or another change of that folder (a
 * pending delete, a restore, a transfer or an X: upload of the archive), the transfer list unreadable, the jobs file
 * unreadable, too little room for the archive, a changed tool. null: it may start.
 */
async function extractRefusal(folder: string, archives: readonly PlannedArchive[]): Promise<string | null> {
  if (quitting) return QUITTING
  if (!booted || !extractJobs || !sevenZip) return PREPARING
  if (safety?.safeMode.on) return EXTRACT_REFUSAL.safeMode
  if (transferQueue.unreadable) return STATE_UNREADABLE
  if (transferQueue.state.offline) return EXTRACT_REFUSAL.offline
  const blocked = transferQueue.state.blocked
  if (blocked.up === 'needs-login' || blocked.down === 'needs-login') return EXTRACT_REFUSAL.login
  if (vaultChanging) return EXTRACT_REFUSAL.moving
  const ctx = changeContext()
  const place = placeRefusal(folder, ctx, 'mkdir')
  if (place !== null) return place.replace('만들어', '풀어')
  for (const p of archives.flatMap((x) => x.volumes.map((v) => v.path))) {
    const reason = refusalReason(p, ctx)
    // A migration or a check that runs, and files X: left from a previous run, do not touch this archive.
    if (reason !== null && reason !== 'busy' && reason !== 'leftover') return refusalText(reason, ctx.xdrive.letter).replace('지울', '풀').replace('지워', '풀어')
    if (pendingDeletes.list().some((d) => overlaps(d.path, p))) return EXTRACT_REFUSAL.pending
  }
  const jobsWhy = extractJobs.refusal()
  if (jobsWhy) return jobsWhy
  const room = receiveRoomText(archives, { margin: CRITICAL_BYTES, free: freeBytesOf(userData()), drive: driveOf(userData()) })
  if (room) return room
  try {
    await sevenZip.verify()
  } catch (e: any) {
    return String(e?.message ?? e)
  }
  return null
}

/** The picked archives of a window's request: their folder and plan (one listing), or the sentence why not. */
async function extractPlan(items: unknown): Promise<{ folder: string; planned: PlannedArchive[] }> {
  const picked = pickedArchives(vaultItemsOf(items))
  if (picked.refusal !== null) throw new Error(picked.refusal)
  const folder = parentOf(picked.archives[0])
  let listing: FolderEntry[]
  try {
    listing = await listVaultFolder(folder)
  } catch (e: any) {
    throw new Error(EXTRACT_REFUSAL.listFailed(String(e?.message ?? e)))
  }
  const plan = planJobs(picked.archives, listing)
  if ('refusal' in plan) throw new Error(plan.refusal)
  return { folder, planned: plan.planned }
}

/**
 * The trash step of a job that went through (design step 7): the archive's volumes go to the app's ordinary delete, with
 * its undo time, only when deletes go to the Drive trash and nothing refuses them now. null when handed over, else the
 * few words why not (the row says `압축 파일은 그대로 두었습니다 (<why>)`).
 */
async function trashArchive(paths: string[]): Promise<string | null> {
  if (quitting) return '앱을 끄는 중이라'
  let trash: boolean
  try {
    trash = await usesTrash(daemon.rc, settings.driveRemote)
  } catch {
    return '휴지통 설정을 읽지 못해'
  }
  if (!trash) return '휴지통을 쓰지 않는 보관함이라'
  if (vaultChanging) return '옮기기가 진행 중이라'
  const items = paths.map((p) => ({ path: p, isDir: false }))
  const problems = manyDeleteProblems(items, changeContext())
  if (problems.length > 0) {
    appLog(`압축 풀기: 압축 파일을 휴지통으로 보내지 않음 (${problems.length}개가 다른 일과 겹침)`)
    return '다른 작업과 겹쳐'
  }
  pendingDeletes.addMany(
    items.map((i) => ({ path: i.path, name: lastPiece(i.path), isDir: false })),
    uiPrefs().undoSeconds * 1000
  )
  appLog(`압축 풀기: 압축 파일 ${paths.length}개를 휴지통으로 보내기 예정`)
  return null
}

/**
 * Sandbox pass 1: after [멈추기] during the upload, the folder the job made (its wrap or single top folder) is removed when
 * it holds nothing — rclone's rmdir only, which refuses a folder with anything in it; never a purge. Not while any delete
 * rule refuses the path (a transfer, a restore, X: still uploading or copying into it, a pending delete, a move or a
 * migration/check running) nor while quitting. Every failure leaves the folder and says nothing.
 */
async function removeEmptyExtractFolder(p: string): Promise<void> {
  try {
    if (quitting || vaultChanging || p === '' || !isVaultPath(p)) return
    const ctx = changeContext()
    if (refusalReason(p, ctx) !== null || pendingDeletes.list().some((d) => overlaps(d.path, p))) return
    const cmd = buildVaultRmdir({ vaultRemote: settings.vaultRemote, fresh: await freshVault(), path: p, protectedRemotes: await protectedNow() })
    await daemon.rc(cmd.path, cmd.params)
    appLog('압축 풀기: 멈춘 작업이 만든 빈 폴더를 지움')
    vaultChanged({ kind: 'remove', path: p, isDir: true })
    await forgetFolder(parentOf(p)).catch(() => undefined)
  } catch {
    /* not empty, or not removable now: it stays */
  }
}

/** The archive jobs changed: both windows hear it; the PC stays awake while one works; an asking one is brought forward. */
function extractTold(jobs: ExtractJob[]): void {
  send('archive:jobs', jobs)
  try {
    keepAwakeForExtract((extractJobs?.working() ?? 0) > 0)
    autoShowTransfers()
    const asking = jobs.some((j) => j.status === 'asking')
    // The flashing a job's question started stops once none asks (a batch that asks keeps its own).
    if (extractAsking && !asking && !transferQueue.state.batches.some((b) => b.status === 'asking')) flashTransferWindow(false)
    extractAsking = asking
  } catch {
    /* a listener's failure must not reach the jobs */
  }
}

/** A job began to ask for its password: as for an asking batch, the transfer window comes forward, flashes, and a notification. */
function extractAsked(job: ExtractJob): void {
  if (quitting) return
  try {
    showTransferWindowQuietly()
    flashTransferWindow(true)
  } catch {
    /* the notification still tells */
  }
  toast(() => ({ title: '암호가 필요합니다', body: `${job.name} — 전송 목록에서 [암호 입력] 을 눌러 주세요.` }), 'transfer-window')
}

/** Made in boot() once the transfer queue exists; start() follows after the queue has started (its batches restored). */
function makeExtractJobs(): void {
  const dir = sevenZipDir({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() })
  sevenZip = new SevenZip({ dir, hide: [userData()] })
  archivePasswords = new PasswordStore({ file: path.join(userData(), PASSWORDS_FILE), safe: safeStorage })
  const passwords = archivePasswords
  extractJobs = new ExtractJobs({
    profile: userData(),
    sevenZip,
    passwords,
    vault: {
      list: listVaultFolder,
      receive: async (o) =>
        receiveVolumes({
          // Through daemon.rc at each call: a restarted rclone has another address (the job then fails as cut off).
          rc: (p, a) => daemon.rc(p, a),
          srcFs: vaultTopFs(settings.vaultRemote, await freshVault()),
          volumes: o.volumes,
          dir: o.dir,
          group: o.group,
          protectedRemotes: await protectedNow(),
          onBytes: o.onBytes,
          stopped: o.stopped
        }),
      trash: trashArchive,
      removeEmptyFolder: removeEmptyExtractFolder
    },
    queue: {
      enqueueUpload: (localPaths, vaultFolder) => {
        if (quitting) throw new Error(QUITTING)
        return transferQueue.enqueueUpload(checkLocalPaths(localPaths), vaultFolder).map((b) => b.id)
      },
      batch: (id) => transferQueue.state.batches.find((b) => b.id === id),
      cancel: (id) => transferQueue.cancel(id),
      unreadable: () => transferQueue.unreadable,
      // Review S2: what unfinished uploads put directly into that folder (each top item, under its kept-both name).
      // Review pass 2 (N5): a failed batch too, as long as it is in the list: [다시 시도] would still put its items there.
      uploadsInto: (folder) =>
        transferQueue.state.batches
          .filter((b) => b.direction === 'up' && (UNFINISHED.includes(b.status) || b.status === 'failed') && pairKey(b.target) === pairKey(folder))
          // Review S2: keepBothNames is keyed by the vault name (as rclone lists the local side), its values vault names.
          .flatMap((b) => batchNames(b, fromLocalName))
    },
    // Review note 10: a 7-Zip a crash left running is ended at the next start (only exactly ours).
    procs: windowsProcs,
    toolExe: path.join(dir, '7z.exe'),
    disk: { free: freeBytesOf, drive: driveOf, margin: CRITICAL_BYTES },
    // Electron's own fs takes a file named *.asar for a folder: what came out of an archive is walked and removed with
    // its untouched copy (stagefs.ts).
    fs: {
      readdirSync: originalFs.readdirSync,
      lstatSync: originalFs.lstatSync,
      mkdirSync: originalFs.mkdirSync,
      renameSync: originalFs.renameSync,
      unlinkSync: originalFs.unlinkSync,
      rmdirSync: originalFs.rmdirSync,
      existsSync: originalFs.existsSync,
      rmTree: (d) => originalFs.promises.rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    },
    log: appLog,
    tell: extractTold,
    asked: extractAsked,
    passwordsChanged: () => send('archive:passwords', passwords.view())
  })
}

function registerArchiveIpc(): void {
  handle('archive:check', async (a): Promise<ExtractCheck> => {
    const { folder, planned } = await extractPlan(a?.items)
    const bytes = planned.reduce((n, p) => n + p.bytes, 0)
    return {
      folder,
      archives: planned.map((p) => ({ path: p.path, name: p.name, volumes: p.volumes.length, bytes: p.bytes })),
      bytes,
      temp: { drive: driveOf(userData()), free: freeBytesOf(userData()) },
      refusal: await extractRefusal(folder, planned),
      canSave: archivePasswords?.canSave() ?? false
    }
  })
  handle('archive:start', async (a, _sender, note) => {
    if (!extractJobs) throw new Error(EXTRACT_REFUSAL.notReady)
    const { folder, planned } = await extractPlan(a?.items)
    const wrap = a?.wrap === 'typed' || a?.wrap === 'none' ? a.wrap : 'archive'
    let wrapName: string | undefined
    if (wrap === 'typed') {
      if (planned.length !== 1) throw new Error(EXTRACT_REFUSAL.typedOne)
      // Review pass 2: the one rule the window uses too (it must be a folder name this PC's drive letter can hold).
      const bad = wrapNameProblem(a?.wrapName)
      if (bad !== null) throw new Error(bad)
      wrapName = String(a?.wrapName).trim()
    }
    const why = await extractRefusal(folder, planned)
    if (why) throw new Error(why)
    note(`압축 ${planned.length}개`)
    return extractJobs.add(planned, {
      afterwards: a?.afterwards === 'trash' ? 'trash' : 'keep',
      wrap,
      ...(wrapName !== undefined ? { wrapName } : {}),
      codepage: a?.codepage === 'ko' || a?.codepage === 'ja' || a?.codepage === 'utf8' ? a.codepage : 'auto'
    })
  })
  handle('archive:jobs', () => extractJobs?.list() ?? [])
  handle('archive:jobStop', (a) => {
    if (typeof a?.id === 'string') extractJobs?.stop(a.id)
    return extractJobs?.list() ?? []
  })
  handle('archive:jobsClear', () => {
    extractJobs?.clearFinished()
    return extractJobs?.list() ?? []
  })
  // The password is never logged, kept or sent back: handle() writes the channel and the time only.
  handle('archive:password', async (a): Promise<ExtractPasswordResult> => {
    const jobs = extractJobs
    if (!jobs || typeof a?.id !== 'string') return { ok: false, reason: 'gone' }
    if ('skip' in a && a.skip === true) return jobs.answer({ id: a.id, skip: true })
    const given = a as { id: string; password?: unknown; save?: unknown; label?: unknown }
    const password = checkPassword(given.password)
    const label = typeof given.label === 'string' ? given.label : ''
    return jobs.answer({ id: a.id, password, save: given.save === true, label })
  })
  const passwordsView = (): ArchivePasswords => archivePasswords?.view() ?? { canSave: false, items: [] }
  handle('archive:passwords', passwordsView)
  handle('archive:passwordAdd', (a) => {
    if (!archivePasswords) throw new Error(EXTRACT_REFUSAL.notReady)
    const v = archivePasswords.add(a?.label, a?.password)
    send('archive:passwords', v)
    return v
  })
  handle('archive:passwordRemove', (a) => {
    const v = archivePasswords ? archivePasswords.remove(a?.id) : passwordsView()
    send('archive:passwords', v)
    return v
  })
}

/** The last piece of a vault path. */
const lastPiece = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

/** What the app changed in the vault lately, laid over its listings (spec 4). */
const recent = new RecentChanges()
/** Who hears of a change the app made to the vault (the search index); each is called inside try/catch. */
const vaultChangeListeners: ((c: VaultChange) => void)[] = []

/** Records a change of the app's own and tells every listener; a failure here never reaches the caller. */
function vaultChanged(c: VaultChange): void {
  try {
    recent.record(c)
  } catch (e: any) {
    appLog(`보관함 변경 기록 실패: ${String(e?.message ?? e)}`)
  }
  for (const l of vaultChangeListeners) {
    try {
      l(c)
    } catch (e: any) {
      appLog(`보관함 변경 알림 실패: ${String(e?.message ?? e)}`)
    }
  }
}

/** How many pictures a folder's tile shows (v13 A5). */
const FOLDER_PREVIEW_MAX = 4

/** v13.5 P3: how much of a picture is read for its size, and how many answers are kept (oldest go first). */
const PICTURE_HEAD_BYTES = 256 * 1024
const PICTURE_SIZES_KEPT = 2000
const pictureSizes = new Map<string, { width: number; height: number } | null>()

// --- Favourites (v13 A6): favorites.json of this profile. Nothing here changes the vault. ---
// A file that is there but does not read as this build's favourites is never taken for an empty one and never saved
// over (review S1, jsonStore.ts): changes are refused with FAV_BLOCKED until it reads again.
const FAV_SAVE_FAILED = '즐겨찾기를 저장하지 못했습니다.'
const FAV_UNREADABLE = '저장된 즐겨찾기 파일을 읽지 못해 보여 줄 수 없습니다. 파일은 그대로 두었습니다. 앱을 다시 시작해도 같으면 ‘문제 해결’의 백업에서 되돌려 보세요.'
const FAV_BLOCKED =
  '저장된 즐겨찾기 파일을 읽을 수 없어 즐겨찾기를 바꾸지 않았습니다. 파일은 그대로 두었습니다. 앱을 다시 시작해도 같으면 문의해 주세요.'
let favoritesStore: JsonStore<Favorites> | undefined
const favStore = (): JsonStore<Favorites> =>
  (favoritesStore ??= new JsonStore<Favorites>({
    file: path.join(userData(), 'favorites.json'),
    read: (raw) => (versionOne(raw, ['folders', 'items']) ? parseFavorites(raw) : null),
    write: (v) => v,
    empty: EMPTY_FAVORITES,
    blocked: FAV_BLOCKED
  }))
function favorites(): Favorites {
  return favStore().get()
}
/** The favourites as a window gets them: without hidden items (they stay registered in the file). */
function shownFavorites(f: Favorites): Favorites {
  const h = hidden()
  return { ...f, items: f.items.filter((i) => !isHidden(h, i.path)) }
}
/**
 * Saves and tells the window; the list in memory changes only when the file was written. `startAnew`: the vault is
 * reset. Returns what the window may see (shownFavorites).
 */
function setFavorites(next: Favorites, o: { startAnew?: boolean } = {}): Favorites {
  if (next === favorites() && favStore().blockedBy() === null) return shownFavorites(next)
  try {
    favStore().save(next, o)
  } catch (e) {
    throw e instanceof StoreBlocked ? e : new Error(FAV_SAVE_FAILED)
  }
  const shown = shownFavorites(next)
  send('favorites:changed', shown)
  return shown
}

// --- Hidden items: hidden.json of this profile, shared with the user's other PCs (hiddenSync). Nothing here changes the vault. ---
// The same rule as for favourites: a file that does not read is left alone and changes are refused. What was hidden shows
// meanwhile, so the user is told (a notice at start, and hidden:get throws).
const HIDDEN_SAVE_FAILED = '숨긴 항목을 저장하지 못했습니다.'
const HIDDEN_UNREADABLE =
  '숨긴 항목 파일을 읽지 못해 숨긴 항목이 화면에 보일 수 있습니다. 파일은 그대로 두었습니다. 앱을 다시 시작해도 같으면 ‘문제 해결’의 백업에서 되돌려 보세요.'
const HIDDEN_BLOCKED = '숨긴 항목 파일을 읽을 수 없어 숨기기를 바꾸지 않았습니다. 파일은 그대로 두었습니다. 앱을 다시 시작해도 같으면 ‘문제 해결’의 백업에서 되돌려 보세요.'
const HIDDEN_NOT_FOLLOWED = '옮기거나 이름을 바꾼 숨긴 항목을 기록하지 못해, 그 항목이 화면에 보일 수 있습니다. 다시 숨겨 주세요.'
const HIDDEN_LOCKED = '숨김 파일이 잠겨 있습니다. 본인 확인을 한 뒤 다시 시도해 주세요.'
/** rclone's own words for a folder that is not there: the window leaves such a folder (isGoneError). */
const FOLDER_GONE = 'directory not found'
let hiddenStoreMade: JsonStore<Hidden> | undefined
const hiddenStore = (): JsonStore<Hidden> =>
  (hiddenStoreMade ??= new JsonStore<Hidden>({
    file: path.join(userData(), 'hidden.json'),
    read: (raw) => (versionOne(raw, ['items']) ? parseHidden(raw) : null),
    write: (v) => v,
    empty: EMPTY_HIDDEN,
    blocked: HIDDEN_BLOCKED
  }))
// v13.33: what was shown again and when, for the other PCs of the vault. Its loss costs little (the shared file has it too):
// one that does not read is started anew.
let hiddenSyncStoreMade: JsonStore<HiddenSyncState> | undefined
const hiddenSyncStore = (): JsonStore<HiddenSyncState> =>
  (hiddenSyncStoreMade ??= new JsonStore<HiddenSyncState>({
    file: path.join(userData(), 'hidden-sync.json'),
    read: (raw) => (versionOne(raw, ['shown']) ? { version: 1, synced: (raw as HiddenSyncState).synced === true, shown: parseMarks((raw as HiddenSyncState).shown) } : null),
    write: (v) => v,
    empty: EMPTY_SYNC,
    blocked: HIDDEN_SAVE_FAILED
  }))
function saveHiddenSync(next: HiddenSyncState): void {
  const now = hiddenSyncStore().get()
  if (hiddenSyncStore().blockedBy() === null && now.synced === next.synced && JSON.stringify(now.shown) === JSON.stringify(next.shown)) return
  try {
    hiddenSyncStore().save(next, { startAnew: true })
  } catch (e) {
    appLog(`숨긴 목록 맞추기 기록 저장 실패: ${errorLine(e)}`)
  }
}
const hiddenSync = new HiddenSync({
  rc: () => daemon.rc,
  place: async () => {
    if (safety?.safeMode.on) return null
    const dump = await setup.dumpConfig(daemon.rc)
    const crypt = dump[settings.vaultRemote]
    // The vault over its Drive folder, as the setup makes it: any other shape is not shared.
    if (crypt?.type !== 'crypt' || !dump[settings.driveRemote] || !String(crypt.remote ?? '').startsWith(`${settings.driveRemote}:`)) return null
    return { vaultRemote: settings.vaultRemote, driveRemote: settings.driveRemote }
  },
  protectedRemotes: () => protectedNow(),
  get dir() {
    return path.join(userData(), 'hidden-sync')
  },
  read: () => (hiddenStore().blockedBy() === null ? { hidden: hidden(), state: hiddenSyncStore().get() } : null),
  apply: (merged, changed) => {
    setHidden(merged.hidden, { merged: true })
    saveHiddenSync({ version: 1, synced: true, shown: merged.shown })
    if (changed.length === 0) return
    hiddenItemsChanged(changed)
    send('hidden:elsewhere', undefined)
  },
  log: (line) => appLog(withoutIds(line))
})
const HIDDEN_NOT_YET = '숨긴 목록을 아직 받지 못해 보관함을 열지 않았습니다. 인터넷 연결을 확인하고 새로 고쳐 주세요.'
/**
 * A profile that has never had a hidden list (a new PC) shows no name of the vault before the shared one is here: what is
 * hidden at home would be on the screen for a moment.
 */
async function hiddenFirst(): Promise<void> {
  const known = (): boolean => hiddenSyncStore().get().synced || existsSync(path.join(userData(), 'hidden.json'))
  if (known()) return
  const r = await hiddenSync.sync().catch(() => null)
  if (r !== 'off' && !known()) throw new Error(HIDDEN_NOT_YET)
}
let hiddenNamed: Hidden | undefined
function hidden(): Hidden {
  const h = hiddenStore().get()
  if (h !== hiddenNamed) {
    hiddenNamed = h
    keepOutOfLogs(h.items.map((i) => lastPiece(i.path)))
  }
  return h
}
/** In memory only: every start, and every new page of the main window, begins locked. */
let hiddenUnlocked = false
/** How often it was locked: a lock while Windows Hello asks makes its answer too late. */
let hiddenLocks = 0
let helloAsking = false
const hiddenState = (): HiddenState => ({ unlocked: hiddenUnlocked, items: hiddenUnlocked ? hidden().items : [] })
/** Whether nothing of this path may reach a window now. */
const lockedAway = (p: string): boolean => !hiddenUnlocked && isHidden(hidden(), p)

/** The pending deletes as a window gets them (maskDeletes). */
const shownDeletes = (): PendingDelete[] => maskDeletes(pendingDeletes.list(), lockedAway)
/** The lock or the list changed: the pending deletes are told anew too, since their names may be shown or not now. */
function hiddenChanged(): void {
  send('hidden:changed', hiddenState())
  send('vault:deletes', { pending: shownDeletes() })
}

function lockHidden(): HiddenState {
  hiddenLocks++
  if (hiddenUnlocked) {
    hiddenUnlocked = false
    hiddenChanged()
  }
  return hiddenState()
}
/**
 * Saves and tells the window; the list in memory changes only when the file was written. `merged`: it comes from the
 * shared list. `startAnew`: the vault is reset. Any other change is the user's own, and goes to the other PCs.
 */
function setHidden(next: Hidden, o: { startAnew?: boolean; merged?: boolean } = {}): void {
  if (next === hidden() && hiddenStore().blockedBy() === null) return
  const own = o.merged !== true && o.startAnew !== true
  const noted = own ? noteHiddenChange(hidden(), next, hiddenSyncStore().get().shown, Date.now()) : null
  try {
    hiddenStore().save(noted?.hidden ?? next, { startAnew: o.startAnew })
  } catch (e) {
    throw e instanceof StoreBlocked ? e : new Error(HIDDEN_SAVE_FAILED)
  }
  if (noted) {
    saveHiddenSync({ ...hiddenSyncStore().get(), shown: noted.shown })
    hiddenSync.soon()
  } else if (o.startAnew) saveHiddenSync(EMPTY_SYNC)
  hidden() // A new name is kept out of the logs first; then what they hold of it goes.
  hideInLogs(path.dirname(logPath()))
  hiddenChanged()
}
/** What else the window shows of items just hidden or shown again: its favourites, and the pictures on their folder's tile. */
function hiddenItemsChanged(paths: readonly string[]): void {
  send('favorites:changed', shownFavorites(favorites()))
  send('vault:changed', { folders: [...new Set(paths.map(parentOf))].filter((p) => !lockedAway(p)) })
}
/** One folder's listing as a window gets it. A hidden folder while locked: as one that is not there. */
function shownListing(dir: string, list: DirEntry[]): DirEntry[] {
  if (lockedAway(dir)) throw new Error(FOLDER_GONE)
  const shows = shownIn(hidden(), hiddenUnlocked, dir)
  return list.filter((e) => shows(e.path))
}
/** Hidden items the search under way leaves out (search:query; the search itself is one synchronous call). */
let searchLeavesOut: readonly HiddenItem[] = []

// --- Where downloads went (v13 A3): downloads.json of this profile. ---
// The same rule as for favourites: a file that does not read is left alone, and nothing is recorded until it reads.
const DOWNLOADS_BLOCKED = '저장된 받은 곳 기록 파일을 읽을 수 없어 기록을 바꾸지 않았습니다. 파일은 그대로 두었습니다.'
let downloadsStore: JsonStore<DownloadRecord[]> | undefined
let downloadsBlockedTold = false
const dlStore = (): JsonStore<DownloadRecord[]> =>
  (downloadsStore ??= new JsonStore<DownloadRecord[]>({
    file: path.join(userData(), 'downloads.json'),
    read: (raw) => (versionOne(raw, ['records']) ? parseDownloads(raw) : null),
    write: (records) => ({ version: 1, records }),
    empty: [],
    blocked: DOWNLOADS_BLOCKED
  }))
function downloads(): DownloadRecord[] {
  return dlStore().get()
}
/** The records in memory change only when the file was written. `startAnew`: the vault is reset. */
function setDownloads(next: DownloadRecord[], o: { startAnew?: boolean } = {}): void {
  if (next === downloads() && dlStore().blockedBy() === null) return
  try {
    dlStore().save(next, o)
  } catch (e: any) {
    if (!(e instanceof StoreBlocked)) appLog(`받은 곳 기록 저장 실패: ${String(e?.code ?? 'error')}`)
    else if (!downloadsBlockedTold) {
      downloadsBlockedTold = true
      appLog(DOWNLOADS_BLOCKED)
    }
    return
  }
  send('downloads:changed', { at: Date.now() })
}
const onDisk = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false
  )
/** A download batch ended: each picked item that is on the disk now is remembered with where it is. */
async function rememberDownloads(b: TransferBatch): Promise<void> {
  if (b.direction !== 'down' || b.doneFiles + b.skipped <= 0) return
  const fresh: DownloadRecord[] = []
  const at = Date.now()
  for (const source of b.sources) {
    const local = localOf(b.target, source, b.keepBothNames?.[lastPiece(source)])
    try {
      const st = await stat(local)
      fresh.push({ path: source, isDir: st.isDirectory(), local, at })
    } catch {
      /* nothing of it arrived */
    }
  }
  if (fresh.length === 0) return
  setDownloads(recordDownloads(downloads(), fresh))
  if (settings.lastDownloadFolder !== b.target) {
    settings.lastDownloadFolder = b.target
    saveSettings()
  }
  buildTrayMenu()
}

/** The tray's menu; built again when its last line can be used (a first download). */
function buildTrayMenu(): void {
  if (!tray) return
  const last = settings.lastDownloadFolder
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '열기', click: showWindow },
      { label: '전송 관리자', click: () => openTransferWindow() },
      {
        label: '마지막으로 받은 폴더 열기',
        enabled: typeof last === 'string' && last !== '',
        click: () => {
          void (async () => {
            const folder = settings.lastDownloadFolder
            if (folder && (await onDisk(folder)) && !(await shell.openPath(folder))) return
            toast(() => ({ title: 'CloudVault', body: DOWNLOAD_GONE }), 'vault')
          })()
        }
      },
      { label: '문제 해결', click: () => openTroubleshoot() },
      { type: 'separator' },
      { label: '종료', click: () => void quitAsked() }
    ])
  )
}

/** The vault path of `name` inside `dir` ('' is the top). */
const joinVault = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)

/** The X: files whose upload was already told as a change (`at|path`, at most 1,000). */
const xdriveTold = new Set<string>()

/** What a restore or a delete for good in the bin is checked against (spec 4.3). That one run goes at a time is the bin's own rule. */
const restoreContext = (): Omit<RestoreContext, 'restoring'> => ({
  migrationBusy: migrationBusy(),
  verifyRunning: verifier.state.running,
  batches: transferQueue.state.batches,
  transfersUnknown: transferQueue.unreadable,
  pendingDeletes: pendingDeletes.list()
})

/** The folder a vault path lies in ('' for the root). */
function parentOf(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}

/**
 * How one piece of work (a transfer batch, a delete dialog's count) names vault folders: by strings rclone has not seen
 * before, with one nonce for the piece of work (spec 2.1, 5). A string rclone has seen may still lead to a folder that
 * has since gone to the trash. When the vault is not a crypt over a Drive folder with a trash, the plain strings as ever
 * (a deleted folder is then not kept under its old id).
 */
async function folderFs(): Promise<(p: string) => string> {
  const nonce = freshNonce()
  try {
    const src = await trashSource(daemon.rc, settings.vaultRemote)
    // Checked once here (the names, the nonce, the vault folder): a config the builder refuses keeps the plain strings
    // rather than failing every folder of the batch.
    freshVaultFs({ ...src, path: '', nonce })
    return (p) => freshVaultFs({ ...src, path: p, nonce })
  } catch {
    return (p) => joinFs(settings.vaultRemote, p)
  }
}

/** Sends a pending delete when its ten seconds are over. Its error message reaches the screen. */
async function commitDelete(d: PendingDelete): Promise<void> {
  const protectedRemotes = await protectedNow()
  // Read before the delete for the list of what the app deleted (spec 4.2): a Drive id stays the same in the trash.
  // Neither read keeps the delete from being sent: without them the item is listed without an id, or not at all.
  const [live, trash] = await Promise.all([
    liveItem(daemon.rc, settings.vaultRemote, d.path).catch(() => null),
    usesTrash(daemon.rc, settings.driveRemote).catch(() => false)
  ])
  // Something of the other kind at this path is not what goes to the trash: its id must never vouch for this item.
  const record = deletedRecord(d, live)
  // Checked again: ten seconds have passed, and a transfer may have started on this path meanwhile.
  const why = refusal(d.path, deleteContext())
  if (why) throw new Error(why)
  await deleteVaultPath(daemon.rc, { vaultRemote: settings.vaultRemote, path: d.path, isDir: d.isDir, protectedRemotes })
  // v13.19: the lightweight copies of a deleted video go with it (a deleted folder carries its copies inside it).
  if (!d.isDir) {
    try {
      const copies = await removeCompanionsAfterDelete(companionOps(), d.path, false)
      if (copies.length > 0) appLog(`삭제한 영상의 경량 사본 함께 삭제: ${copies.length}개`)
    } catch (e) {
      companionError('delete', e)
    }
  }
  // A record that helps bring it back from the Drive trash.
  appLog(`보관함 삭제: ${d.path} (${d.isDir ? '폴더' : '파일'})`)
  if (trash) {
    try {
      deletedLog.add(record)
    } catch {
      /* the delete has happened; only the way to restore it without searching is lost */
    }
  }
  vaultChanged({ kind: 'remove', path: d.path, isDir: d.isDir })
  await forgetFolder(parentOf(d.path))
}

// ---- v13.19: lightweight copies follow their original (delete / rename / move / stale sweep) ----
const companionError = (op: string, why: unknown): void =>
  appLog(`경량 사본 정리 실패(${op}): ${withoutIds(String((why as { message?: unknown } | null)?.message ?? why))}`)

/** The vault operations companion cleanup needs, on the app's own rclone. */
function companionOps(): CompanionOps {
  return {
    listFolder: async (dir) => {
      const list = await vault.listFs(daemon.rc, vaultTopFs(settings.vaultRemote, await freshVault()), dir)
      return list.map((e) => ({ name: e.name, isDir: e.isDir, size: e.size, modTimeMs: e.modTime ? Date.parse(e.modTime) : NaN }))
    },
    deleteFile: async (p) => {
      await deleteVaultPath(daemon.rc, {
        vaultRemote: settings.vaultRemote,
        path: p,
        isDir: false,
        protectedRemotes: await protectedNow()
      })
    },
    moveFile: async (from, to) => {
      await moveVaultFile(
        { rc: daemon.rc, vaultRemote: settings.vaultRemote, fresh: await freshVault(), protectedRemotes: await protectedNow() },
        from,
        to
      )
    },
    onError: companionError
  }
}

/** Folders being swept of stale copies right now (one sweep per folder at a time). */
const companionSweeps = new Set<string>()

/**
 * A listing of `dir` showed copies whose original is gone or changed (replaced, moved elsewhere, or written after
 * the copy): they are removed to the Drive trash in the background. Only names, never a picture or video.
 */
function sweepStaleCompanions(dir: string, list: readonly DirEntry[]): void {
  const stale = staleCompanionNames(list.map((e) => ({ name: e.name, isDir: e.isDir, size: e.size, modTimeMs: e.modTime ? Date.parse(e.modTime) : NaN })))
  if (stale.length === 0) return
  const key = dir.toLowerCase()
  if (companionSweeps.has(key)) return
  companionSweeps.add(key)
  void (async () => {
    try {
      const ops = companionOps()
      let n = 0
      for (const name of stale) {
        const p = dir === '' ? name : `${dir}/${name}`
        try {
          await ops.deleteFile(p)
          n++
        } catch (e) {
          companionError('sweep-delete', e)
        }
      }
      if (n > 0) {
        appLog(`고아 경량 사본 정리: ${n}개`)
        await forgetFolder(dir).catch(() => undefined)
      }
    } finally {
      companionSweeps.delete(key)
    }
  })()
}

function remoteName(which: 'source' | 'vault'): string {
  return which === 'source' ? settings.sourceRemote : settings.vaultRemote
}

/** A vault path from the window that isVaultPath turns down. The path itself is left out: handle() logs this. */
const BAD_VAULT_PATH = '보관함 안의 경로가 올바르지 않습니다.'

/**
 * A bin channel's work, every failure of it through binScreenError: rclone's text holds Drive ids and encrypted paths,
 * and handle() logs what is thrown. Only the bin's and the Drive calls' own fixed sentences pass.
 */
async function screened<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (e) {
    throw binScreenError(e)
  }
}

/** The ids of bin lines as the window sent them: the bin itself checks each one. */
const binIds = (a: { ids?: unknown } | undefined): string[] => (Array.isArray(a?.ids) ? (a.ids as string[]) : [])

/** A picker channel that needs rclone or the queues, before boot() has finished. */
const PREPARING = 'CloudVault 가 아직 준비 중입니다. 잠시 뒤 다시 시도하세요.'
const SETUP_UNFINISHED = '보관함 설정이 끝나지 않았습니다. ‘연결 설정’에서 마친 뒤 다시 눌러 주세요.'
const REQUEST_ENDED = '이 창의 요청은 이미 끝났습니다.'
/** upload:confirm of a request with nothing left to upload: its window offers no [여기에 올리기] (spec 4). */
const NOTHING_TO_UPLOAD = '올릴 항목이 없습니다.'
const LOGIN_EXPIRED = 'Google 로그인이 만료되었습니다.'
/** Added to the start-failure box while right-click requests were waiting: they die with the app (spec 4). */
const NOT_UPLOADED = '\n우클릭한 항목은 올리지 않았습니다.'
/** How many names of a request its window is given. */
const NAMES_SHOWN = 200

/** The request of an open picker window and the window's own part; REQUEST_ENDED when either has gone. */
function waitingPicker(id: unknown): { req: UploadRequest; picker: Picker } {
  const req = typeof id === 'string' ? requests.get(id) : undefined
  const picker = typeof id === 'string' ? pickers.get(id) : undefined
  if (!req || !picker) throw new Error(REQUEST_ENDED)
  return { req, picker }
}

/**
 * The picker's own fs string for the top of the vault (spec 5): one rclone has not seen before, so that a folder put in
 * the trash or renamed since the app started (or a deleted lastUploadFolder) does not show from rclone's caches. Made
 * at its first use, then kept for the window's life: each new string costs rclone about 57 KB until it quits. When the
 * vault is not a crypt over a Drive folder, the plain string, as folderFs falls back.
 */
function pickerFs(picker: Picker): Promise<string> {
  if (picker.fs) return picker.fs
  const fresh = async (): Promise<{ fs: string; fresh: boolean }> => {
    try {
      const src = await trashSource(daemon.rc, settings.vaultRemote)
      // The one nonce maker of the process, as for the batches and the delete dialogs.
      return { fs: freshVaultTopFs({ ...src, nonce: freshNonce() }), fresh: true }
    } catch {
      return { fs: `${settings.vaultRemote}:`, fresh: false }
    }
  }
  const made: Promise<string> = fresh().then((r) => {
    // Only a fresh string is kept: the plain one (rclone restarting, setup unfinished) is not cached, the next call tries again.
    if (!r.fresh && picker.fs === made) picker.fs = undefined
    return r.fs
  })
  // Set at once, so that concurrent calls share one string.
  picker.fs = made
  return made
}

/**
 * Why the picker's request can not be uploaded now, the first that applies, from what the setup screen reads
 * (setup:status): no vault, no Google connection, or a sign-in that has run out, as Google answered or as the window's
 * folder listing met it after the last sign-in.
 */
async function uploadProblem(picker: Picker): Promise<UploadView['problem']> {
  const dump = await setup.dumpConfig(daemon.rc)
  if (!dump[settings.vaultRemote]) return 'no-vault'
  // An entry without a token is a sign-in that never finished.
  if (!dump[settings.driveRemote]?.token) return 'no-drive'
  if (picker.loginExpiredAt !== undefined && (settings.driveLoggedInAt ?? 0) > picker.loginExpiredAt) {
    picker.loginExpiredAt = undefined
  }
  if (picker.loginExpiredAt !== undefined) return 'login-expired'
  const drive = await setup.driveConnection(dump, settings)
  return drive.driveLoginExpiry?.kind === 'expired' ? 'login-expired' : undefined
}

/**
 * How many files and bytes `paths` hold, asked of rclone item by item (a user's file is never looked at with node:fs,
 * which takes *.asar for a folder): a folder by operations/size, a file by the size operations/stat gives. An item
 * that has gone counts nothing (the queue's own check fails it). Throws as soon as `still` turns false.
 */
async function countUpload(paths: string[], still: () => boolean): Promise<{ files: number; bytes: number }> {
  let files = 0
  let bytes = 0
  for (const p of paths) {
    if (!still()) throw new Error('stopped')
    const { item } = await daemon.rc<{ item?: { IsDir?: boolean; Size?: number } | null }>('operations/stat', {
      fs: path.win32.dirname(p),
      remote: path.win32.basename(p),
      opt: { noMimeType: true }
    })
    if (!item) continue
    if (item.IsDir) {
      const r = await daemon.rc<{ count?: number; bytes?: number }>('operations/size', { fs: p })
      files += Number(r.count) || 0
      bytes += Number(r.bytes) || 0
    } else {
      files += 1
      bytes += Math.max(0, Number(item.Size) || 0)
    }
  }
  return { files, bytes }
}

/**
 * The picker window's channels (spec 4, 5; vault:mkdir joins them), registered by boot() before rclone starts so that
 * a start from Explorer shows its window at once. Until boot() has finished, reading the request and cancelling work;
 * whatever needs rclone, the queues or the main window refuses with PREPARING (the window stays at '준비 중…').
 */
function registerUploadIpc(): void {
  handle('upload:get', async (a): Promise<UploadView> => {
    const { req, picker } = waitingPicker(a?.id)
    const view: UploadView = {
      id: req.id,
      names: req.paths.slice(0, NAMES_SHOWN).map((p) => path.win32.basename(p)),
      count: req.paths.length,
      phase: booted ? 'ready' : 'starting',
      // v13 B4: at the top while 마지막으로 올린 위치 기억 is off (the remembered folder is kept).
      startFolder: pickerStartFolder(uiPrefs().rememberUploadPlace, settings.lastUploadFolder, isVaultPath)
    }
    // This window opens from Explorer: a hidden folder never shows in it, unlocked in the main window or not.
    if (isHidden(hidden(), view.startFolder)) view.startFolder = ''
    if (req.note !== undefined) view.note = req.note
    // A request with nothing left to upload (all of it was on the drive) only says why: the window shows its note
    // and [닫기] at once, so the settings and the Google connection are not read for it.
    if (booted && req.paths.length > 0) {
      try {
        const problem = await uploadProblem(picker)
        if (problem) view.problem = problem
      } catch (e: any) {
        // The window still shows the request; its folder listing then shows what is wrong. rclone's reason goes to
        // the log as the window's other failures do: without Drive ids or encrypted names.
        appLog(`우클릭 창 설정 확인 실패: ${withoutIds(String(e?.message ?? e))}`)
      }
    }
    return view
  })
  handle('upload:cancel', (a) => {
    if (typeof a?.id !== 'string') return
    requests.drop(a.id)
    closePicker(a.id)
  })
  handle('upload:confirm', async (a) => {
    if (quitting) throw new Error(QUITTING)
    if (!booted) throw new Error(PREPARING)
    if (!isVaultPath(a?.vaultFolder)) throw new Error(BAD_VAULT_PATH)
    const dump = await setup.dumpConfig(daemon.rc)
    if (!dump[settings.vaultRemote] || !dump[settings.driveRemote]?.token) throw new Error(SETUP_UNFINISHED)
    // Quitting may have begun while the configuration was read: nothing is queued then (spec 7).
    if (quitting) throw new Error(QUITTING)
    const req = typeof a.id === 'string' ? requests.get(a.id) : undefined
    if (!req) throw new Error(REQUEST_ENDED)
    // Refused with a reason, not closed without a word.
    if (req.paths.length === 0) throw new Error(NOTHING_TO_UPLOAD)
    // Only the paths the main process holds are uploaded, never any from the window (spec 4). Nothing is awaited from
    // here to the drop, so a second press finds the request gone; an enqueue that throws (a state file that can not be
    // saved) leaves it, and the window, for another try (spec 5).
    transferQueue.enqueueUpload(req.paths, a.vaultFolder)
    requests.drop(req.id)
    const others = req.paths.length - 1
    appLog(`우클릭 올리기 확인: ${path.win32.basename(req.paths[0])}${others > 0 ? ` 외 ${others}개` : ''}`)
    try {
      settings.lastUploadFolder = a.vaultFolder
      saveSettings()
    } catch (e: any) {
      // The upload is queued; only the next window's starting folder is lost.
      appLog(`마지막으로 올린 폴더 저장 실패: ${String(e?.message ?? e)}`)
    }
    closePicker(req.id)
  })
  handle('upload:listFolders', async (a) => {
    if (!booted) throw new Error(PREPARING)
    const { req, picker } = waitingPicker(a?.id)
    if (!isVaultPath(a?.path)) throw new Error(BAD_VAULT_PATH)
    try {
      await hiddenFirst()
      if (isHidden(hidden(), a.path)) throw new Error(FOLDER_GONE)
      const entries = await vault.listFs(daemon.rc, await pickerFs(picker), a.path, true)
      picker.loginExpiredAt = undefined
      return entries.filter(({ path }) => !isHidden(hidden(), path))
    } catch (e: any) {
      // Read raw for the sign-in; thrown (and so logged) without the ids it may hold.
      const why = String(e?.message ?? e)
      if (blockerOf('up', why) === 'login') {
        // The window reads its state again and shows the sign-in problem.
        picker.loginExpiredAt = Date.now()
        send('upload:changed', { id: req.id })
        throw new Error(LOGIN_EXPIRED)
      }
      throw new Error(listFailed(why))
    }
  })
  handle('vault:mkdir', async (a) => {
    if (quitting) throw new Error(QUITTING)
    if (!booted) throw new Error(PREPARING)
    const { picker } = waitingPicker(a?.id)
    if (!isVaultPath(a?.parent)) throw new Error(BAD_VAULT_PATH)
    const name = checkFolderName(a?.name)
    let r: { path: string; existed: boolean }
    try {
      r = await makeVaultFolder({
        rc: daemon.rc,
        fs: await pickerFs(picker),
        parent: a.parent,
        name,
        protectedRemotes: await protectedNow()
      })
    } catch (e: any) {
      throw new Error(mkdirFailed(String(e?.message ?? e)))
    }
    // X: shows the new folder at once.
    if (!r.existed) await forgetFolder(a.parent).catch(() => undefined)
    return r
  })
  handle('upload:size', (a) => {
    if (!booted) throw new Error(PREPARING)
    const { req, picker } = waitingPicker(a?.id)
    if (picker.size === undefined) {
      picker.size = 'counting'
      // Ends between two items once the window has closed (the count goes with it) or the app quits.
      const still = (): boolean => pickers.get(req.id) === picker && !quitting
      void countUpload(req.paths, still).then(
        (size) => {
          picker.size = size
        },
        () => {
          picker.size = null
        }
      )
    }
    return picker.size
  })
  handle('upload:openSetup', () => {
    // The main window and its screens come at the end of boot().
    if (!booted) throw new Error(PREPARING)
    showScreen('setup')
  })
}

function registerIpc(): void {
  handle('setup:status', async (): Promise<SetupStatus> => {
    const dump = await setup.dumpConfig(daemon.rc)
    // May ask Google: started first so that it runs alongside the look at the vault folder.
    const drive = setup.driveConnection(dump, settings)
    const version = await daemon.rc<{ version: string }>('core/version')
    return {
      rclonePath: daemon.rclonePath,
      rcloneVersion: version.version,
      remotes: setup.remotesOf(dump),
      hasSource: !!dump[settings.sourceRemote],
      // An entry without a token is a sign-in that never finished.
      hasDrive: !!dump[settings.driveRemote]?.token,
      hasVault: !!dump[settings.vaultRemote],
      driveSharedClient: !!dump[settings.driveRemote] && !dump[settings.driveRemote].client_id,
      vaultResettable:
        !!dump[settings.vaultRemote] &&
        !!dump[settings.driveRemote] &&
        !migrationBusy() &&
        !transferActive() &&
        (await setup.vaultIsEmpty(daemon.rc, settings).catch(() => false)),
      recoveryKitSaved: settings.recoveryKitSaved,
      winfspInstalled: setup.winfspInstalled(),
      protectedRemotes: await protectedNow(),
      ...(await drive)
    }
  })
  handle('setup:createMega', (a) => {
    // The sign-in replaces the MEGA entry: a running migration would lose it at every file.
    if (migrationBusy()) throw new Error('이전을 일시정지한 뒤 다시 시도하세요.')
    return setup.createMega(daemon.rc, settings, a)
  })
  handle('setup:createDrive', async (a) => {
    if (migrationBusy()) throw new Error('이전을 일시정지한 뒤 다시 시도하세요.')
    let client = a ?? {}
    if (!client.clientId) {
      // Signing in again (e.g. after the weekly expiry) keeps using the user's own client.
      const existing = (await setup.dumpConfig(daemon.rc))[settings.driveRemote]
      if (existing?.client_id && existing.client_secret) {
        client = { clientId: existing.client_id, clientSecret: existing.client_secret }
      }
    }
    await setup.createDrive(daemon.rc, daemon.rclonePath, settings, client)
    // For the setup screen. The sign-in has worked even if this can not be saved.
    try {
      settings.driveLoggedInAt = Date.now()
      saveSettings()
    } catch (e: any) {
      appLog(`Google 로그인 시각 저장 실패: ${String(e?.message ?? e)}`)
    }
    // Transfers that waited for the sign-in go on. The sign-in has worked whatever happens there.
    try {
      transferQueue.loginRestored()
    } catch (e: any) {
      appLog(`전송 로그인 대기 풀기 실패: ${String(e?.message ?? e)}`)
    }
  })
  handle('setup:cancelDrive', () => setup.cancelDriveLogin())
  handle('setup:createVault', async (a) => {
    await setup.createVault(daemon.rc, settings, a)
    // The first build of the name index begins; it runs on without this call.
    try {
      void indexService.start().catch((e: any) => appLog(`색인 시작 실패: ${String(e?.message ?? e)}`))
    } catch (e: any) {
      appLog(`색인 시작 실패: ${String(e?.message ?? e)}`)
    }
  })
  handle('setup:resetVault', async () => {
    if (migrationBusy()) throw new Error('이전이 진행 중일 때는 보관함을 다시 만들 수 없습니다.')
    // The vault still looks empty while the first files are on their way: they would arrive under the old passwords.
    if (transferActive()) throw new Error('끝나지 않은 전송이나 압축 풀기가 있어 보관함을 다시 만들 수 없습니다. 끝나기를 기다리거나 취소한 뒤 다시 시도하세요.')
    if (await vault.isMounted(daemon.rc, settings.mountPoint)) await vault.unmount(daemon.rc, settings.mountPoint)
    // A later rclone restart must not connect X: over the vault being reset.
    driveWanted = false
    await setup.resetVault(daemon.rc, settings)
    // Nothing of the old vault (encrypted under the old passwords) may be restored into the new one (spec 4.2).
    deletedLog.clear()
    // What the app recently changed in the old vault must not be laid over the new one's listings.
    recent.clear()
    // A kept verdict names a file of the old vault by its path: none of them may answer for the new one.
    try {
      compared?.clear()
    } catch {
      /* a pair is then compared again only when its sizes or times differ; the next reset clears it */
    }
    // Favourites and download records name items of the old vault.
    try {
      setFavorites({ version: 1, folders: [], items: [] }, { startAnew: true })
    } catch {
      /* told when the user next changes them */
    }
    // So do the hidden ones.
    lockHidden()
    try {
      setHidden(EMPTY_HIDDEN, { startAnew: true })
    } catch {
      /* told when the user next changes them */
    }
    setDownloads([], { startAnew: true })
    // The saved kit holds the old passwords: it must be exported again.
    settings.recoveryKitSaved = false
    saveSettings({ byUser: true })
    // The names of the old vault are of no use for the new one.
    try {
      await indexService.forget()
    } catch (e: any) {
      appLog(`색인 지우기 실패: ${String(e?.message ?? e)}`)
    }
  })
  handle('setup:exportRecoveryKit', async () => {
    const text = await setup.recoveryKitText(daemon.rc, daemon.rclonePath, settings)
    const r = await dialog.showSaveDialog(win!, {
      title: '복구 키트 저장',
      defaultPath: path.join(app.getPath('documents'), 'CloudVault-복구키트.txt'),
      filters: [{ name: '텍스트', extensions: ['txt'] }]
    })
    if (r.canceled || !r.filePath) return { saved: false }
    // Inside the vault the kit could only be opened with the very passwords it holds.
    if (insideMount(r.filePath, settings.mountPoint)) {
      throw new Error(`복구 키트는 ${driveLetter(settings.mountPoint)} 드라이브(보관함 안)에 저장할 수 없습니다. 비밀번호를 잃으면 키트도 열 수 없습니다. 다른 곳을 골라 주세요.`)
    }
    writeFileSync(r.filePath, '﻿' + text, 'utf8')
    settings.recoveryKitSaved = true
    saveSettings({ byUser: true })
    return { saved: true, path: r.filePath }
  })

  handle('search:query', async (a) => {
    await hiddenFirst()
    // v13.10 A: the folder the search is kept inside (a vault path; '' or none: the whole vault).
    const under = a?.under
    if (under !== undefined && !isVaultPath(under)) throw new Error(BAD_VAULT_PATH)
    // Inside a hidden folder that is open everything is found; anywhere else nothing hidden, nor counted.
    searchLeavesOut = hiddenUnlocked && isHidden(hidden(), under ?? '') ? [] : hidden().items
    return indexService.search(String(a?.query ?? ''), under ?? '')
  })
  handle('search:status', () => indexService.status())
  // v13.10 C: the recent searches (recentStore.ts). The query text never reaches app.log (quiet channels; a failure
  // logs the channel name only, see SECRET_CHANNELS).
  const recentChanged = (list: string[]): string[] => {
    send('recent:changed', list)
    return list
  }
  handle('recent:list', () => recentStore.list())
  handle('recent:add', (a) => recentChanged(recentStore.add(String(a?.query ?? ''))))
  handle('recent:remove', (a) => recentChanged(recentStore.remove(String(a?.query ?? ''))))
  handle('recent:clear', () => recentChanged(recentStore.clear()))
  handle('search:rebuild', () => indexService.rebuild())

  handle('fs:list', async (a) => {
    // Taken before the list is read: the index drops only what it already held at this moment (spec 7).
    const startedAt = Date.now()
    if (a.remote === 'vault') {
      if (!isVaultPath(a.path)) throw new Error(BAD_VAULT_PATH)
      await hiddenFirst()
      if (lockedAway(a.path)) throw new Error(FOLDER_GONE)
    }
    const raw = await vault.list(daemon.rc, remoteName(a.remote), a.path, a.dirsOnly)
    // Only the vault gets the app's own changes laid over it.
    if (a.remote !== 'vault') return raw
    // v13.19: lightweight copies are not items of the vault: never listed, searched or indexed. A copy whose
    // original is gone or changed is swept to the Drive trash in the background.
    const list = shownInVault(raw)
    if (a.dirsOnly !== true) {
      try {
        sweepStaleCompanions(a.path, raw)
      } catch (e: any) {
        companionError('sweep', e)
      }
    }
    try {
      // The raw list, before the overlay: the index fits itself to what Drive says.
      if (a.dirsOnly !== true) indexService.fitFolder(a.path, list, startedAt)
    } catch (e: any) {
      appLog(`색인 폴더 맞추기 실패: ${String(e?.message ?? e)}`)
    }
    // v13.5 W2: the vault screen lists the folder on display (its only use of this channel for the vault): once the user
    // has stayed, the drive reads it too (a read of another folder meanwhile replaces it).
    if (a.dirsOnly !== true) warm.shown(a.path)
    let laid = list
    try {
      if (a.dirsOnly !== true) recent.seen(list)
      laid = recent.apply(a.path, list, a.dirsOnly === true)
    } catch (e: any) {
      appLog(`목록 덧씌우기 실패: ${String(e?.message ?? e)}`)
    }
    // Last: the index and the overlay above know hidden items too. Locked again while it was read: refused.
    return shownListing(a.path, laid)
  })

  handle('migration:get', () => queue.state)
  handle('migration:setItems', (a) => queue.setItems(a.items))
  handle('migration:start', async () => {
    const dump = await setup.dumpConfig(daemon.rc)
    if (!dump[settings.sourceRemote] || !dump[settings.vaultRemote]) {
      throw new Error('MEGA 와 암호화 보관함 연결을 먼저 완료하세요.')
    }
    if (!settings.recoveryKitSaved) throw new Error('복구 키트를 먼저 저장하세요.')
    // v13.4: the user's hand ends a hold of safe mode or of a restore (review S4).
    migrationHeld = false
    return queue.start()
  })
  handle('migration:pause', () => {
    migrationHeld = false
    return queue.pause()
  })
  handle('migration:retryFailed', () => {
    migrationHeld = false
    return queue.retryFailed()
  })
  handle('migration:recheck', async () => {
    if (migrationBusy() && !migrationHeld) throw new Error('이전이 진행 중일 때는 다시 확인할 수 없습니다. 먼저 일시정지하세요.')
    migrationHeld = false
    queue.recheck()
    // The daemon keeps its own picture of the MEGA account; drop it so the next run reads it fresh.
    await daemon.rc('fscache/clear')
    return queue.start()
  })

  handle('fast:get', fastSettings)
  handle('fast:set', async (a) => {
    if (a.capGb !== undefined) {
      if (!Number.isFinite(a.capGb) || a.capGb < 2 || a.capGb > 4000) {
        throw new Error('용량 제한은 2GB 이상 4000GB 이하로 정해 주세요.')
      }
      settings.stagingCapGb = Math.round(a.capGb)
    }
    if (a.clearBigDir) {
      if (migrationBusy()) throw new Error('이전을 일시정지한 뒤 폴더를 바꿔 주세요.')
      settings.stagingBigDir = undefined
    }
    if (a.enabled !== undefined) {
      if (a.enabled) {
        if (!settings.stagingDir) throw new Error('먼저 임시 폴더를 골라 주세요.')
        await ensureMegaClient()
        fastProblem = undefined
      }
      settings.fastMode = a.enabled
    }
    saveSettings({ byUser: true })
    return fastSettings()
  })
  handle('fast:pickFolder', async () => {
    if (migrationBusy()) throw new Error('이전을 일시정지한 뒤 폴더를 바꿔 주세요.')
    const r = await dialog.showOpenDialog(win!, {
      title: '고속 모드 임시 폴더 선택',
      defaultPath: settings.stagingDir,
      properties: ['openDirectory', 'createDirectory']
    })
    if (!r.canceled && r.filePaths[0]) {
      if (insideMount(r.filePaths[0], settings.mountPoint)) throw new Error(INSIDE_MOUNT(driveLetter(settings.mountPoint)))
      settings.stagingDir = r.filePaths[0]
      saveSettings({ byUser: true })
    }
    return fastSettings()
  })
  handle('fast:pickBigFolder', async () => {
    if (migrationBusy()) throw new Error('이전을 일시정지한 뒤 폴더를 바꿔 주세요.')
    const r = await dialog.showOpenDialog(win!, {
      title: '아주 큰 파일용 임시 폴더 선택',
      defaultPath: settings.stagingBigDir,
      properties: ['openDirectory', 'createDirectory']
    })
    if (!r.canceled && r.filePaths[0]) {
      if (insideMount(r.filePaths[0], settings.mountPoint)) throw new Error(INSIDE_MOUNT(driveLetter(settings.mountPoint)))
      settings.stagingBigDir = r.filePaths[0]
      saveSettings({ byUser: true })
    }
    return fastSettings()
  })

  handle('verify:get', () => verifier.state)
  handle('verify:run', (a) => verifier.run(a.kind, a.path))
  handle('verify:stop', () => verifier.stop())

  handle('vault:mountState', mountState)
  // The letter the texts of the windows name (spec 2.5): from the settings, whether the drive is connected or not.
  handle('vault:driveLetter', () => driveLetter(settings.mountPoint))
  handle('vault:mount', async () => {
    await connectDrive()
    return mountState()
  })
  handle('vault:unmount', async () => {
    // Once the drive is gone rclone can no longer be asked for its queue: the watcher keeps for the next start the
    // count of its last look while mounted, so that look is taken now (a file closed a moment ago is counted).
    await lookAtDriveNow()
    thumbs?.dropAll()
    thumbWorkers?.closeAll()
    warm.reset()
    await vault.unmount(daemon.rc, settings.mountPoint)
    driveWanted = false
    // The watcher learns now, not at its next look, that the drive is gone, and shows what was left behind.
    await lookAtDriveNow()
    return mountState()
  })
  handle('vault:unmountCheck', async () => {
    if (!(await vault.isMounted(daemon.rc, settings.mountPoint))) return { warning: null }
    // A file closed a moment ago is counted as waiting.
    await lookAtDriveNow()
    return { warning: unmountWarning({ pending: xdrive.pending(), writing: copyingNow() }, driveLetter(settings.mountPoint)) }
  })
  handle('xdrive:get', () => xdrive.state)
  handle('xdrive:clearInterrupted', async () => {
    if (cacheFellBack && settings.playbackCacheDir) {
      const r = await dialog.showMessageBox({
        type: 'warning',
        title: '복사가 끊긴 파일 목록',
        ...clearElsewhereQuestion(quarantineDir(cacheRootOf(settings.playbackCacheDir))),
        buttons: ['그래도 지우기', '취소'],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      })
      if (r.response !== 0) return xdrive.state
    }
    const { cache } = driveCache ?? (await readDriveCache())
    try {
      removeQuarantine(cache)
    } catch (e) {
      // The list stays while the files it tells about are still there.
      throw new Error(`복사가 끊긴 파일을 지우지 못했습니다: ${cacheFailure(e)}`)
    }
    xdrive.clearInterrupted()
    return xdrive.state
  })
  handle('vault:deleteInfo', async (a) => {
    const isDir = a?.isDir === true
    const count = a?.count !== false
    return deleteInfo(daemon.rc, {
      vaultRemote: settings.vaultRemote,
      driveRemote: settings.driveRemote,
      path: a?.path,
      isDir,
      count,
      // A folder is counted by a string of this dialog's own (spec 2.1).
      folderFs: isDir && count ? await folderFs() : undefined
    })
  })
  // v13.24: what a batch's log line calls its scope (counts only: never a path or a name).
  const settledLiteScopeLabel = (scope: LiteBatchScope): string => {
    if (scope.kind === 'all') return '보관함 전체'
    if (scope.kind === 'folder') return '한 폴더'
    return `선택한 항목 ${scope.paths.length + scope.folders.length}개`
  }
  // v13.21: what the batch and the cleanup share: a scope from the window (all, or one vault folder).
  const liteScopeOf = (value: unknown): LiteBatchScope => {
    const raw = value as { kind?: unknown; path?: unknown } | null | undefined
    if (raw?.kind === 'all') return { kind: 'all' }
    if (raw?.kind === 'folder' && typeof raw.path === 'string' && raw.path !== '' && isVaultPath(raw.path)) {
      return { kind: 'folder', path: raw.path }
    }
    throw new Error(BAD_VAULT_PATH)
  }
  // v13.21: the picked vault paths the right-click menu sends: each a vault path, at most 10,000, no repeats.
  const litePathsOf = (value: unknown): string[] => {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > 10_000) throw new Error(BAD_VAULT_PATH)
    const out: string[] = []
    const seen = new Set<string>()
    for (const p of value) {
      if (typeof p !== 'string' || p === '' || !isVaultPath(p)) throw new Error(BAD_VAULT_PATH)
      if (!seen.has(p)) {
        seen.add(p)
        out.push(p)
      }
    }
    return out
  }
  // v13.24: a batch over the items picked in the vault's right-click menu: the picked videos and/or the picked folders.
  const litePickScopeOf = (pathsValue: unknown, foldersValue: unknown): LiteBatchScope => {
    const paths = litePathsOf(pathsValue)
    const folders = litePathsOf(foldersValue)
    if (paths.length === 0 && folders.length === 0) throw new Error('경량 사본을 만들 항목이 없습니다.')
    return { kind: 'pick', paths, folders }
  }
  // v13.19: makes a lightweight copy (480p / 720p) of one vault video. The copy is encoded in memory and streamed
  // encrypted into the vault beside the original; the window waits for the answer and says why when it failed.
  handle('vault:liteCopy', async (a) => {
    if (quitting) throw new Error(QUITTING)
    if (!liteCopyService) throw new Error(PREPARING)
    if (!isVaultPath(a?.path) || a.path === '') throw new Error(BAD_VAULT_PATH)
    const quality = a?.quality === '720p' ? '720p' : a?.quality === '480p' ? '480p' : null
    if (quality === null) throw new Error('경량 사본 화질이 올바르지 않습니다.')
    const service = liteCopyService
    const r = await liteRunLock.single(() => service.start({ path: a.path, quality }))
    appLog(`경량 사본 완료: ${r.quality} ${r.bytes} bytes ${r.ms} ms`)
    await forgetFolder(parentOf(a.path)).catch(() => undefined)
    return { companionPath: r.companionPath, bytes: r.bytes }
  })
  // v13.20: 설정 › 영상 경량 사본. The batch runs in the background; 'lite:batch' tells how far it is and the window's
  // [중지] stops it. Every video is converted by the same LiteCopyService as the right-click menu's copy.
  handle('lite:batchGet', () => liteBatch?.current ?? { ...IDLE_LITE_BATCH, failures: [] })
  handle('lite:batchStart', async (a) => {
    if (quitting) throw new Error(QUITTING)
    if (!liteBatch) throw new Error(PREPARING)
    if (!liteCopyService) throw new Error(PREPARING)
    const quality: LiteQuality | null = a?.quality === '720p' ? '720p' : a?.quality === '480p' ? '480p' : null
    if (quality === null) throw new Error('경량 사본 화질이 올바르지 않습니다.')
    const scope: LiteBatchScope =
      a?.paths !== undefined || a?.folders !== undefined ? litePickScopeOf(a?.paths, a?.folders) : liteScopeOf(a?.scope)
    if (liteCleanup?.active) throw new Error(LITE_CLEAN_TEXT.busy)
    if (liteBatch.active) throw new Error(LITE_TEXT.busy)
    const why = await liteCopyService.unavailable()
    if (why !== null) throw new Error(why)
    const st = liteBatch.start({ scope, quality })
    appLog(`경량 사본 일괄 시작: ${settledLiteScopeLabel(scope)} ${quality}`)
    return st
  })
  handle('lite:batchStop', () => liteBatch?.stop() ?? { ...IDLE_LITE_BATCH, failures: [] })
  // v13.22: [일시정지] keeps the rest of the queue and every count (partial uploads are cancelled, never saved);
  // [계속] resumes the paused run from its remaining videos.
  handle('lite:batchPause', () => liteBatch?.pause() ?? { ...IDLE_LITE_BATCH, failures: [] })
  handle('lite:batchResume', () => liteBatch?.resume() ?? { ...IDLE_LITE_BATCH, failures: [] })
  // v13.21: the right-click menu's lightweight copy lines. 'vault:liteCopies' counts the copies linked to the picked
  // videos (so the menu offers [경량 사본 지우기] only when the folders have some); 'vault:liteDelete' moves only
  // those copies to the Drive trash (originals are never touched) and forgets each folder in the X: cache.
  handle('vault:liteCopies', async (a) => {
    if (!booted) return { count: 0 }
    const paths = litePathsOf(a?.paths)
    if (paths.length === 0) return { count: 0 }
    const scan = await linkedCompanionPaths(companionOps(), paths)
    return { count: scan.paths.length }
  })
  handle('vault:liteDelete', async (a) => {
    if (quitting) throw new Error(QUITTING)
    if (!booted) throw new Error(PREPARING)
    const paths = litePathsOf(a?.paths)
    if (paths.length === 0) return { deleted: 0, failed: 0 }
    const r = await removeLinkedCompanions(companionOps(), paths)
    if (r.removed.length > 0) {
      appLog(`경량 사본 지우기: ${r.removed.length}개`)
      for (const dir of new Set(r.removed.map(parentOf))) await forgetFolder(dir).catch(() => undefined)
    }
    if (r.removed.length === 0 && r.failed.length === 0 && r.listErrors > 0) throw new Error(LITE_CLEAN_TEXT.listFailed)
    return { deleted: r.removed.length, failed: r.failed.length }
  })
  // v13.21: 설정 › 영상 경량 사본 › 경량 사본 정리. Scans the scope and moves every lightweight copy in it to the
  // Drive trash, one at a time; the batch and the cleanup share liteRunLock, so they never run at once.
  handle('lite:cleanupGet', () => liteCleanup?.current ?? { ...IDLE_LITE_CLEANUP, failures: [] })
  handle('lite:cleanupStart', async (a) => {
    if (quitting) throw new Error(QUITTING)
    if (!liteCleanup) throw new Error(PREPARING)
    const scope = liteScopeOf(a?.scope)
    if (liteBatch?.active) throw new Error(LITE_TEXT.busy)
    if (liteCleanup.active) throw new Error(LITE_CLEAN_TEXT.busy)
    const st = liteCleanup.start({ scope })
    appLog(`경량 사본 정리 시작: ${scope.kind === 'folder' ? '한 폴더' : '보관함 전체'}`)
    return st
  })
  handle('lite:cleanupPreview', async (a) => {
    if (quitting) throw new Error(QUITTING)
    if (!booted) throw new Error(PREPARING)
    const plan = planLiteCleanup(await listVaultForLite(daemon.rc, settings.vaultRemote, liteScopeOf(a?.scope)))
    return { count: plan.todo.length, bytes: plan.bytes, orphan: plan.orphan }
  })
  handle('lite:cleanupStop', () => liteCleanup?.stop() ?? { ...IDLE_LITE_CLEANUP, failures: [] })
  handle('lite:cleanupPause', () => liteCleanup?.pause() ?? { ...IDLE_LITE_CLEANUP, failures: [] })
  handle('lite:cleanupResume', () => liteCleanup?.resume() ?? { ...IDLE_LITE_CLEANUP, failures: [] })
  handle('vault:delete', (a) => {
    if (vaultChanging) throw new Error(MOVE_TEXT.running)
    const why = refusal(a?.path, deleteContext()) ?? extractTouchRefusal([a?.path])
    if (why) throw new Error(why)
    pendingDeletes.add({ path: a.path, name: a.name, isDir: a.isDir === true }, uiPrefs().undoSeconds * 1000)
    return shownDeletes()
  })
  handle('vault:newFolder', async (a) => {
    if (quitting) throw new Error(QUITTING)
    if (!isVaultPath(a?.parent)) throw new Error(BAD_VAULT_PATH)
    const refused = placeRefusal(a.parent, changeContext(), 'mkdir')
    if (refused !== null) throw new Error(refused)
    const name = checkFolderName(a?.name)
    let r: { path: string }
    try {
      r = await makeBrowserFolder({
        rc: daemon.rc,
        fs: vaultTopFs(settings.vaultRemote, await freshVault()),
        parent: a.parent,
        name,
        protectedRemotes: await protectedNow()
      })
    } catch (e: any) {
      const why = String(e?.message ?? e)
      // The same-name refusal is already the text for the screen.
      throw new Error(why.startsWith('같은 이름이 이미 있습니다: ') ? why : mkdirFailed(why))
    }
    appLog(`보관함 새 폴더: ${r.path}`)
    vaultChanged({ kind: 'add', entry: { name, path: r.path, isDir: true, size: 0, modTime: new Date().toISOString() } })
    await forgetFolder(a.parent).catch(() => undefined)
    return r
  })
  handle('vault:rename', async (a) => {
    if (quitting) throw new Error(QUITTING)
    if (!isVaultPath(a?.path) || a.path === '' || typeof a?.newName !== 'string') throw new Error(BAD_VAULT_PATH)
    if (vaultChanging) throw new Error(MOVE_TEXT.running)
    const extracting = extractTouchRefusal([a.path])
    if (extracting) throw new Error(extracting)
    vaultChanging = true
    try {
      const deps = await moveDeps().catch((e) => {
        throw new Error(renameFailed(String(e?.message ?? e)))
      })
      // v13.19: the listing before the rename tells which lightweight copies follow the video.
      let before: LiteFolderEntry[] = []
      if (a.isDir !== true) {
        try {
          before = await companionOps().listFolder(parentOf(a.path))
        } catch {
          before = []
        }
      }
      const r = await renameVaultItem({
        ...deps,
        path: a.path,
        isDir: a.isDir === true,
        newName: a.newName,
        ctx: changeContext()
      })
      if (a.isDir !== true) {
        try {
          const movedCopies = await moveCompanionsAfterMove(companionOps(), a.path, r.path, before, false)
          if (movedCopies.length > 0) {
            appLog(`이름 바꾼 영상의 경량 사본 함께 옮김: ${movedCopies.length}개`)
            await forgetFolder(parentOf(r.path)).catch(() => undefined)
          }
        } catch (e) {
          companionError('rename', e)
        }
      }
      appLog(`보관함 이름 바꿈: ${a.path} → ${a.newName}`)
      vaultChanged({ kind: 'move', from: a.path, to: r.path, isDir: a.isDir === true })
      return r
    } finally {
      vaultChanging = false
    }
  })
  handle('vault:move', async (a, sender) => {
    if (quitting) throw new Error(QUITTING)
    const items = vaultItemsOf(a?.items)
    if (!isVaultPath(a?.target)) throw new Error(BAD_VAULT_PATH)
    // Review S1: one move or rename at a time. Set before the first await, so a second call can not slip in between.
    if (vaultChanging) throw new Error(MOVE_TEXT.running)
    const extracting = extractTouchRefusal(items.map((i) => i.path))
    if (extracting) throw new Error(extracting)
    vaultChanging = true
    try {
      return await moveNow(a, items, sender)
    } finally {
      vaultChanging = false
    }
  })
  /**
   * `resume` (v13.4 S6): the remaining items of a move that was cut off; what is no longer in its folder is left out
   * (move.ts), and the old journal goes once this run has ended and was told.
   */
  const moveNow = async (a: Api['vault:move'][0], items: VaultItem[], sender: WebContents, resume = false): Promise<MoveReport> => {
    // v13.1: keep both / merge for a name the target has; anything else (or nothing) refuses such a name, as before.
    const choice: MoveChoice | undefined = a?.choice === 'keepBoth' || a?.choice === 'merge' ? a.choice : undefined
    const paths = items.map((i) => i.path)
    // v13.6 T1: every move is a job of the transfer tab from here to its end, a refusal before anything went included.
    const job = moveJobs.begin({ choice, name: lastPiece(paths[0]), count: paths.length, target: a.target, resumed: resume })
    let r: MoveReport | undefined
    let thrown: unknown
    // Whether anything went (an item moved, or a merged folder was removed): a throw before that leaves no job.
    let wentAny = false
    // Each item that went, by its real new path (inside a merge: each that went at its own level), and each merged folder
    // removed; told after the move, a failure part way included. v13.11: also where the job's items arrived.
    const changes: MoveChange[] = []
    try {
      const deps = await moveDeps().catch((e) => {
        throw new Error(moveFailed(String(e?.message ?? e)))
      })
      // v13.4 S6: a move of more than one step leaves a journal until it has ended (and was told); a new one takes the place
      // of a cut-off one that was still offered.
      if (!resume && safety?.move && needsJournal(paths.length, choice)) {
        appLog('끊긴 옮기기 기록을 새 옮기기가 대신함')
        safety.moveSettled()
      }
      const journal = needsJournal(paths.length, choice) ? safety?.journal.begin({ paths, target: a.target, choice }) : undefined
      const generation = rcloneGeneration
      // The count after each item goes only to the window whose move dialog is waiting. The journal keeps `settled`
      // (v13.6): items now go in name order and several at once, so only the run of asked paths from the first that all
      // went may be left out by a resume.
      const onProgress = (done: number, total: number, moved?: number, settled?: number): void => {
        if ((moved ?? done) > 0) wentAny = true
        journal?.step(settled ?? done, moved ?? done)
        moveJobs.progress(job, done, moved ?? done, total)
        if (!sender.isDestroyed()) sender.send('vault:moveProgress', { done, total, moved } satisfies Events['vault:moveProgress'])
      }
      const started = Date.now()
      // v13.19: which lightweight copies sit beside the moving videos (the folder they leave).
      let beforeCompanions: LiteFolderEntry[] = []
      if (items.some((i) => i.isDir !== true)) {
        try {
          beforeCompanions = await companionOps().listFolder(parentOf(paths[0]))
        } catch {
          beforeCompanions = []
        }
      }
      try {
        r = await moveVaultItems({
          ...deps,
          // v13.6 M2: files of one folder at once by the performance level (보통 4, 빠르게 6, 최대 8).
          pool: movePool(uiPrefs().perf),
          paths,
          target: a.target,
          ctx: changeContext(),
          liveCtx: changeContext,
          choice,
          onProgress,
          onChange: (c) => {
            wentAny = true
            changes.push(c)
          },
          // v13.6 M3: [멈추기] of the transfer tab, asked before each item starts.
          stop: () => moveJobs.stopAsked(job),
          ...(resume ? { resume: true } : {})
        })
      } finally {
        for (const c of changes) vaultChanged(c)
        // rclone went away during the move: its journal stays and is offered again ([이어서 하기]). A stopped move is an
        // ended one: its journal goes and it is not offered again.
        const keep = rcloneGeneration !== generation
        journal?.end({ keep })
        if (keep && journal) safety?.moveCut()
        else if (resume && !keep) {
          if (!journal) safety?.journal.remove()
          safety?.moveSettled()
        }
      }
      // v13.19: each moved video's lightweight copies move beside it (under the new name when it was renamed).
      let copiesMoved = 0
      for (const c of changes) {
        if (c.kind !== 'move' || c.isDir) continue
        try {
          copiesMoved += (await moveCompanionsAfterMove(companionOps(), c.from, c.to, beforeCompanions, false)).length
        } catch (e) {
          companionError('move', e)
        }
      }
      if (copiesMoved > 0) {
        appLog(`옮긴 영상의 경량 사본 함께 옮김: ${copiesMoved}개`)
        await forgetFolder(a.target).catch(() => undefined)
      }
      const d = r.done
      const how = d === undefined ? '' : ` (${d.choice === 'merge' ? '합치기' : '둘 다 두기'}: ${d.items}개 옮김, 번호 붙임 ${d.renamed}개, 합친 폴더 ${d.merged}개${d.kept.length > 0 ? `, 남은 폴더 ${d.kept.length}개` : ''})`
      const cut = r.moved < r.total || r.stopped === true ? `, ${r.total - r.moved}개에서 멈춤${r.stopped === true ? ' (사용자)' : ''}` : ''
      // M4: the time and the rate over every item that went (a merge's children included).
      const rate = moveTimeText(d?.items ?? r.moved, Date.now() - started)
      appLog(`보관함 옮김${resume ? ' (이어서)' : ''}: ${r.moved}개 → ${a.target === '' ? '(맨 위)' : a.target}${cut}${how} ${rate}`)
      return r
    } catch (e) {
      thrown = e
      throw e
    } finally {
      // A report (done, failed, stopped) stays in the list, nothing gone included, except one of nothing to do (a resume
      // whose items had all gone: MoveJobs.end drops it). A throw before anything went (could not start, or the checks
      // or the dry walk refused it) leaves the list: the vault screen already shows why.
      if (r !== undefined) moveJobs.end(job, { report: r }, arrivedOf(r.went ?? [], changes, a.target))
      else if (wentAny) moveJobs.end(job, { error: thrown }, arrivedOf(paths.filter((p) => changes.some((c) => c.kind === 'move' && c.from === p)), changes, a.target))
      else moveJobs.discard(job)
    }
  }
  // v13.4 S6: [이어서 하기] / [그대로 두기] of a move that was cut off.
  handle('safety:resumeMove', async (_a, sender) => {
    if (quitting) throw new Error(QUITTING)
    if (!safety) throw new Error(PREPARING)
    const j = safety.journal.read()
    if (!j) {
      safety.moveSettled()
      throw new Error('이어서 할 옮기기가 없습니다.')
    }
    const why = refusalFor('resume-move', activeWork(true), driveLetter(settings.mountPoint))
    if (why) throw new Error(why)
    if (!isVaultPath(j.target)) throw new Error(BAD_VAULT_PATH)
    const left = remainingPaths(j)
    if (left.length === 0) {
      safety.journal.remove()
      safety.moveSettled()
      return { moved: 0, total: 0 }
    }
    // The same checks as a move from the window: vault paths, all in one folder.
    const items = vaultItemsOf(left.map((p) => ({ path: p, isDir: false })))
    if (vaultChanging) throw new Error(MOVE_TEXT.running)
    vaultChanging = true
    try {
      appLog(`끊긴 옮기기 이어서 하기: ${j.paths.length}개 중 남은 ${left.length}개`)
      return await moveNow({ items, target: j.target, ...(j.choice ? { choice: j.choice } : {}) }, items, sender, true)
    } finally {
      vaultChanging = false
    }
  })
  handle('safety:dismissMove', () => {
    if (!safety) throw new Error(PREPARING)
    if (vaultChanging) throw new Error(MOVE_TEXT.running)
    safety.journal.remove()
    appLog('끊긴 옮기기를 그대로 두기로 함 (기록 지움)')
    safety.moveSettled()
    return safety.state()
  })
  // v13.6 T1: the moves as jobs of the transfer tab. transfer:clearFinished leaves them alone; the screen calls both.
  handle('vault:jobs', () => moveJobs.list())
  handle('vault:jobStop', (a) => {
    if (typeof a?.id === 'string' && moveJobs.requestStop(a.id)) appLog('보관함 옮기기 멈추기 요청 (사용자)')
    return moveJobs.list()
  })
  handle('vault:jobsClear', () => {
    moveJobs.clearFinished()
    return moveJobs.list()
  })
  handle('vault:moveClashes', async (a) => {
    if (quitting) throw new Error(QUITTING)
    const items = vaultItemsOf(a?.items)
    if (!isVaultPath(a?.target)) throw new Error(BAD_VAULT_PATH)
    const deps = await moveDeps().catch((e) => {
      throw new Error(moveFailed(String(e?.message ?? e)))
    })
    return moveClashes({ ...deps, paths: items.map((i) => i.path), target: a.target, ctx: changeContext() })
  })
  handle('vault:listFolders', async (a) => {
    if (!booted) throw new Error(PREPARING)
    if (typeof a?.dialog !== 'string' || a.dialog === '' || a.dialog.length > 64) throw new Error(BAD_VAULT_PATH)
    if (!isVaultPath(a?.path)) throw new Error(BAD_VAULT_PATH)
    let dialog = browserDialog
    if (dialog?.id !== a.dialog) {
      const opened: { id: string; top: Promise<string> } = {
        id: a.dialog,
        top: freshVault().then((f) => {
          // Only a fresh string is kept, as in the picker window (pickerFs): the plain one (rclone restarting, the
          // configuration not readable just then) serves this call, and the next call tries for a fresh one again.
          if (f === null && browserDialog === opened) browserDialog = undefined
          return vaultTopFs(settings.vaultRemote, f)
        })
      }
      // Set at once, so that calls made meanwhile share the one string.
      browserDialog = opened
      dialog = opened
    }
    try {
      await hiddenFirst()
      if (lockedAway(a.path)) throw new Error(FOLDER_GONE)
      const list = await vault.listFs(daemon.rc, await dialog.top, a.path, true)
      let laid = list
      try {
        laid = recent.apply(a.path, list, true)
      } catch (e: any) {
        appLog(`목록 덧씌우기 실패: ${String(e?.message ?? e)}`)
      }
      return shownListing(a.path, laid)
    } catch (e: any) {
      throw new Error(listFailed(String(e?.message ?? e)))
    }
  })
  handle('vault:deleteCheck', async (a) => {
    const items = vaultItemsOf(a?.items)
    const problems = manyDeleteProblems(items, changeContext())
    if (problems.length > 0) throw new Error(notDeletedText(problems))
    const extracting = extractTouchRefusal(items.map((i) => i.path))
    if (extracting) throw new Error(extracting)
    return { trash: await usesTrash(daemon.rc, settings.driveRemote) }
  })
  handle('vault:deleteMany', (a) => {
    if (quitting) throw new Error(QUITTING)
    if (vaultChanging) throw new Error(MOVE_TEXT.running)
    const items = vaultItemsOf(a?.items)
    // Checked again: the window may have been open a while.
    const problems = manyDeleteProblems(items, changeContext())
    if (problems.length > 0) throw new Error(notDeletedText(problems))
    const extracting = extractTouchRefusal(items.map((i) => i.path))
    if (extracting) throw new Error(extracting)
    pendingDeletes.addMany(
      items.map((i) => ({ path: i.path, name: lastPiece(i.path), isDir: i.isDir })),
      uiPrefs().undoSeconds * 1000
    )
    appLog(`보관함 여러 개 삭제 예정: ${items.length}개`)
    return shownDeletes()
  })
  // A delete that is already being sent is not undone: the screen must not show it as taken back.
  handle('vault:undoDelete', (a) => ({ undone: pendingDeletes.undo(a?.id), pending: shownDeletes() }))
  handle('vault:undoDeletes', (a) => ({ undone: pendingDeletes.undoMany(Array.isArray(a?.ids) ? a.ids : []), pending: shownDeletes() }))
  handle('vault:pendingDeletes', () => shownDeletes())

  handle('trash:status', () => trashStatus(daemon.rc, settings.vaultRemote))
  handle('bin:list', () =>
    screened(async () => {
      binListStop?.abort()
      const stop = new AbortController()
      binListStop = stop
      try {
        return await bin.list({ signal: stop.signal, onProgress: (p) => send('bin:progress', p) })
      } finally {
        if (binListStop === stop) binListStop = null
      }
    })
  )
  handle('bin:stopList', () => {
    binListStop?.abort()
  })
  // The ids go on as they came: the bin checks them and each item. No run is started while the app quits.
  handle('bin:restore', (a) =>
    screened(async () => {
      if (quitting) throw new BinError('stopped')
      return bin.restore(binIds(a))
    })
  )
  handle('bin:delete', (a) =>
    screened(async () => {
      if (quitting) throw new BinError('stopped')
      return bin.deleteForGood(binIds(a))
    })
  )
  handle('bin:empty', (a) =>
    screened(async () => {
      if (quitting) throw new BinError('stopped')
      return bin.empty(binIds(a))
    })
  )
  handle('bin:stop', async () => {
    await bin.stop()
  })
  handle('bin:running', () => ({ running: bin.running() }))
  handle('vault:setAutoMount', async (a) => {
    settings.autoMount = a.enabled
    saveSettings({ byUser: true })
    syncLoginItem()
    return mountState()
  })
  handle('vault:usage', () => vault.usage(daemon.rc, settings.driveRemote))
  handle('vault:upload', async (a) => ({
    jobs: await vault.upload(daemon.rc, settings.vaultRemote, await protectedNow(), a.localPaths, a.destPath)
  }))
  handle('vault:download', async (a) => {
    const r = await dialog.showOpenDialog(win!, {
      title: '내려받을 위치 선택',
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return { saved: false }
    if (insideMount(r.filePaths[0], settings.mountPoint)) throw new Error(INSIDE_MOUNT(driveLetter(settings.mountPoint)))
    const target = await vault.download(
      daemon.rc,
      settings.vaultRemote,
      await protectedNow(),
      a.path,
      a.isDir,
      r.filePaths[0]
    )
    return { saved: true, path: target }
  })
  handle('vault:openMount', async () => {
    const err = await shell.openPath(settings.mountPoint + '\\')
    if (err) throw new Error(err)
  })
  handle('app:openLog', async () => {
    const err = await shell.openPath(logPath())
    if (err) throw new Error(err)
  })

  handle('sub:get', () => refreshSubscription())
  handle('sub:set', (a) => {
    if (a.endsOn !== null && daysUntil(a.endsOn, new Date()) === undefined) {
      throw new Error('날짜 형식이 올바르지 않습니다. 예: 2027-11-25')
    }
    settings.subscriptionEndsOn = a.endsOn ?? undefined
    settings.subscriptionSnoozedUntil = undefined
    settings.quotaShrunkFrom = undefined
    saveSettings({ byUser: true })
    syncLoginItem()
    lastNotifiedDay = ''
    return refreshSubscription()
  })
  handle('sub:snooze', () => {
    settings.subscriptionSnoozedUntil = nextMorning(new Date())
    saveSettings({ byUser: true })
    const st = subState()
    send('sub:update', st)
    return st
  })
  handle('backup:get', () => backup.state)
  handle('backup:start', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: '보관함 자료를 내려받을 폴더 선택',
      // A run that was cut short is continued in its own folder.
      defaultPath: backup.state.dest ?? settings.lastBackupDir,
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return backup.state
    const dest = r.filePaths[0]
    // Onto the vault's own drive the copy would be uploaded into the vault again.
    if (insideMount(dest, settings.mountPoint)) throw new Error(INSIDE_MOUNT(driveLetter(settings.mountPoint)))
    // Only meaningful for a fresh folder: a resumed backup already holds part of the data. The vault's own size when the
    // index is complete: the account's usage counts Gmail and Photos too and would refuse a disk that is large enough.
    if (readdirSync(dest).length === 0) {
      const known = indexService.status().state === 'ready' ? indexService.properties(['']).totals?.bytes : undefined
      LocalBackup.checkSpace(dest, known ?? lastUsage?.used)
    }
    return backup.start(dest)
  })
  handle('backup:stop', () => backup.stop())

  handle('transfer:get', () => stateForWindows(transferQueue.state))
  handle('transfer:enqueueUpload', (a) => enqueueUploadChecked(a?.localPaths, a?.vaultFolder).state)
  handle('vault:pickUpload', async (a) => {
    if (quitting) throw new Error(QUITTING)
    if (!isVaultPath(a?.vaultFolder)) throw new Error(BAD_VAULT_PATH)
    if (a.kind !== 'files' && a.kind !== 'folders') throw new Error(BAD_VAULT_PATH)
    // Refused before the dialog opens: the queue would refuse it after the user had picked the files.
    if (transferQueue.unreadable) throw new Error(STATE_UNREADABLE)
    if (!win) return null
    const files = a.kind === 'files'
    // v13 B4: the dialog opens where the last upload was picked, while the setting is on and the folder is still there.
    const remember = uiPrefs().rememberUploadPlace
    const start = uploadDialogStart(remember, settings.lastUploadSourceDir, (p) => statSync(p).isDirectory())
    const r = await dialog.showOpenDialog(win, {
      title: files ? '올릴 파일 고르기' : '올릴 폴더 고르기',
      properties: files ? ['openFile', 'multiSelections'] : ['openDirectory', 'multiSelections'],
      ...(start !== undefined ? { defaultPath: start } : {})
    })
    if (r.canceled || r.filePaths.length === 0) return null
    const queued = enqueueUploadChecked(r.filePaths, a.vaultFolder)
    const from = remember ? pickedSourceDir(r.filePaths) : undefined
    if (from !== undefined && from !== settings.lastUploadSourceDir) {
      try {
        settings.lastUploadSourceDir = from
        saveSettings()
      } catch (e: any) {
        // The upload is queued; only the next dialog's starting folder is lost. The code only: the text names the path.
        appLog(`마지막으로 올린 위치 저장 실패: ${String(e?.code ?? 'error')}`)
      }
    }
    return queued
  })
  handle('vault:open', async (a, _sender, note) => {
    if (!isVaultPath(a?.path) || a.path === '') throw new Error(BAD_VAULT_PATH)
    // v13.5 R1/R2: connected or not from what main holds (no rc call), and the look at the drive for at most 250 ms.
    const mounted = driveConnectedNow()
    // By the name the drive shows for it (v13 A1), and only when that place holds something.
    const target = await openTargetChecked({ path: a.path, mounted, mountPoint: settings.mountPoint }, quickOnDrive(note))
    if ('refused' in target) throw new Error(target.refused)
    const why = await shell.openPath(target.xPath)
    if (why) throw new Error(openFailed(why))
  })
  // Show in Explorer (v13 A2): an item is selected in its folder on the drive; the top of the vault, or a folder asked
  // to be opened itself, is opened. The refusals are those of opening (not connected, a name not followed, not found).
  handle('vault:reveal', async (a, _sender, note) => {
    if (!isVaultPath(a?.path)) throw new Error(BAD_VAULT_PATH)
    const mounted = driveConnectedNow()
    // v13.11: a folder opened for a transfer row shows the item the row put there selected (the folder alone when the
    // item is not there); only an item directly in that folder.
    const item = a.open === true && typeof a.item === 'string' ? itemIn(a.path, a.item) : null
    const target = await revealItemOr({ item, folder: a.path, openFolder: a.open === true, mounted, mountPoint: settings.mountPoint }, quickOnDrive(note))
    if ('refused' in target) throw new Error(target.refused)
    if ('select' in target) {
      shell.showItemInFolder(target.select)
      return
    }
    const why = await shell.openPath(target.open)
    if (why) throw new Error(openFailed(why))
  })
  // v13.8 B: the main window forward on a vault folder (a batch's target, a job's folder). The path is checked as
  // vault:reveal checks it; nothing is asked of the drive: the vault screen lists the folder as it always does.
  handle('vault:showFolder', (a) => {
    if (!isVaultPath(a?.path)) throw new Error(BAD_VAULT_PATH)
    const folder = a.path.replace(/^\/+|\/+$/g, '')
    // v13.11: the items a transfer row put there, selected once the folder is read (only items directly in it).
    const select = Array.isArray(a.select)
      ? a.select.slice(0, FOCUS_MAX).map((p: unknown) => itemIn(folder, p)).filter((p: string | null): p is string => p !== null)
      : []
    showVaultFolder(folder, select)
  })
  // v13.11: 앱에서 열기 of an upload batch or an extract job: its folder, with what it really put there selected (from
  // main's own records; none landed: the screen says so).
  handle('transfer:showInApp', (a) => {
    const r = rowFocus(a)
    showVaultFolder(r.folder, r.items, r.items.length === 0)
  })
  // Where a batch put its files: an upload's vault folder on the drive, a download's folder on this PC.
  handle('transfer:openTarget', async (a, _sender, note) => {
    if (a !== null && typeof a === 'object' && 'extract' in a) {
      const r = rowFocus(a)
      const mounted = driveConnectedNow()
      const first = r.items[0]
      const t = await revealItemOr({ item: first ?? null, folder: r.folder, openFolder: true, mounted, mountPoint: settings.mountPoint }, quickOnDrive(note))
      if ('refused' in t) throw new Error(t.refused)
      if ('select' in t) {
        shell.showItemInFolder(t.select)
        return
      }
      const why = await shell.openPath(t.open)
      if (why) throw new Error(openFailed(why))
      return
    }
    const b = transferQueue.state.batches.find((x) => x.id === (a as { id?: unknown } | null)?.id)
    if (!b) throw new Error(DOWNLOAD_GONE)
    if (b.direction === 'down') {
      if (!(await onDisk(b.target))) throw new Error(DOWNLOAD_GONE)
      const why = await shell.openPath(b.target)
      if (why) throw new Error(openFailed(why))
      return
    }
    const folder = b.target.replace(/^\/+|\/+$/g, '')
    if (!isVaultPath(folder)) throw new Error(BAD_VAULT_PATH)
    // v13.5 R1/R2, as vault:reveal. v13.11: the first item the batch put there is selected in Explorer (Explorer selects
    // one item when asked from here); the folder alone when there is none or it is not there.
    const mounted = driveConnectedNow()
    const first = batchTops(b)[0]
    const target = await revealItemOr(
      { item: first === undefined ? null : itemIn(folder, first), folder, openFolder: true, mounted, mountPoint: settings.mountPoint },
      quickOnDrive(note)
    )
    if ('refused' in target) throw new Error(target.refused)
    if ('select' in target) {
      shell.showItemInFolder(target.select)
      return
    }
    const why = await shell.openPath(target.open)
    if (why) throw new Error(openFailed(why))
  })
  handle('downloads:for', (a) => {
    const q = a as { dir?: unknown; paths?: unknown } | null
    if (Array.isArray(q?.paths)) {
      return marksForPaths(downloads(), q.paths.filter((p): p is string => isVaultPath(p) && p !== '').slice(0, 1000))
    }
    if (!isVaultPath(q?.dir)) throw new Error(BAD_VAULT_PATH)
    const marks = marksForFolder(downloads(), q.dir)
    const shows = shownIn(hidden(), hiddenUnlocked, q.dir)
    return { ...marks, own: Object.fromEntries(Object.entries(marks.own).filter(([p]) => shows(p))) }
  })
  handle('downloads:open', async (a) => {
    if (!isVaultPath(a?.path) || a.path === '') throw new Error(BAD_VAULT_PATH)
    const found = lookUp(downloads(), a.path)
    if (!found) throw new Error(DOWNLOAD_GONE)
    if (await onDisk(found.local)) {
      shell.showItemInFolder(found.local)
      return
    }
    // The item was moved or deleted on this PC since: the folder it was in, or the downloaded folder above it.
    for (const folder of [path.dirname(found.local), found.rootLocal]) {
      if (folder === found.local || !(await onDisk(folder))) continue
      const why = await shell.openPath(folder)
      if (why) throw new Error(openFailed(why))
      return
    }
    setDownloads(dropRecord(downloads(), found.root))
    throw new Error(DOWNLOAD_GONE)
  })
  handle('vault:folderPreviews', (a) => {
    if (!Array.isArray(a?.paths) || !uiPrefs().thumbnails || !uiPrefs().folderPreviews || !xdrive.state.mounted) return []
    const paths = a.paths.filter((p): p is string => isVaultPath(p) && p !== '').slice(0, 200)
    return paths.flatMap((p) => {
      const shows = shownIn(hidden(), hiddenUnlocked, p)
      // With something hidden inside, all candidates are read: the pictures beside it fill the tile.
      const found = indexService.previews([p], insideCount(hidden(), [p]) > 0 ? Infinity : FOLDER_PREVIEW_MAX)
      return found
        .map((f) => ({ ...f, items: f.items.filter((i) => shows(i.path)).slice(0, FOLDER_PREVIEW_MAX) }))
        .filter((f) => f.items.length > 0)
    })
  })
  handle('favorites:get', () => {
    const f = favorites()
    // A file that does not read is not an empty list: the screen says so instead of 비어 있습니다.
    if (favStore().blockedBy() !== null) throw new Error(FAV_UNREADABLE)
    return shownFavorites(f)
  })
  handle('favorites:add', (a) => {
    const items = (Array.isArray(a?.items) ? a.items : [])
      .filter((i) => !!i && isVaultPath(i.path) && i.path !== '')
      .map((i) => ({ path: i.path, isDir: i.isDir === true }))
    return setFavorites(addItems(favorites(), items, a.folderId ?? null, Date.now()))
  })
  handle('favorites:remove', (a) => setFavorites(removeItems(favorites(), stringsOf(a?.paths))))
  handle('favorites:move', (a) =>
    setFavorites(moveEntries(favorites(), { paths: stringsOf(a?.paths), folderIds: stringsOf(a?.folderIds), to: a?.to ?? null }))
  )
  handle('favorites:newFolder', (a) => {
    const id = `f${randomUUID().replace(/-/g, '').slice(0, 12)}`
    return { favorites: setFavorites(newFolder(favorites(), a?.parentId ?? null, String(a?.name ?? ''), id)), id }
  })
  handle('favorites:renameFolder', (a) => setFavorites(renameFolder(favorites(), String(a?.id ?? ''), String(a?.name ?? ''))))
  handle('favorites:removeFolders', (a) => setFavorites(removeFolders(favorites(), stringsOf(a?.ids))))
  handle('favorites:info', (a) => indexService.info(stringsOf(a?.paths).filter((p) => !lockedAway(p)).slice(0, FAV_MAX_ITEMS)))
  handle('hidden:get', () => {
    const s = hiddenState()
    // As favorites:get: a file that does not read is not an empty list.
    if (hiddenStore().blockedBy() !== null) throw new Error(HIDDEN_UNREADABLE)
    return s
  })
  handle('hidden:add', (a) => {
    const items = (Array.isArray(a?.items) ? a.items : [])
      .filter((i) => !!i && isVaultPath(i.path) && i.path !== '')
      .map((i) => ({ path: i.path, isDir: i.isDir === true }))
    const before = hidden().items.length
    setHidden(hideItems(hidden(), items, Date.now()))
    hiddenItemsChanged(items.map((i) => i.path))
    return { count: hidden().items.length - before }
  })
  handle('hidden:remove', (a) => {
    if (!hiddenUnlocked) throw new Error(HIDDEN_LOCKED)
    const paths = stringsOf(a?.paths)
    setHidden(unhideItems(hidden(), paths))
    hiddenItemsChanged(paths)
    return hiddenState()
  })
  handle('hidden:unlock', async (): Promise<HiddenUnlock> => {
    if (hiddenStore().blockedBy() !== null) throw new Error(HIDDEN_UNREADABLE)
    if (hiddenUnlocked) return { result: 'ok', state: hiddenState() }
    if (helloAsking) return { result: 'busy', state: hiddenState() }
    const w = win
    if (!w || w.isDestroyed()) return { result: 'failed', state: hiddenState() }
    helloAsking = true
    const locks = hiddenLocks
    let result: HiddenUnlock['result']
    try {
      result = await verifyWithHello(w.getNativeWindowHandle(), '숨긴 파일을 보려면 본인 확인이 필요합니다.')
    } catch {
      result = 'failed'
    } finally {
      helloAsking = false
    }
    if (w.isDestroyed()) result = 'failed'
    // The window was put away, or the PC locked, while Windows asked: it stays locked.
    else if (result === 'ok' && locks !== hiddenLocks) result = 'cancelled'
    if (result === 'ok') {
      hiddenUnlocked = true
      hiddenChanged()
      hiddenSync.soon(5_000)
    }
    return { result, state: hiddenState() }
  })
  handle('hidden:openSetup', () => shell.openExternal('ms-settings:signinoptions'))
  handle('hidden:lock', () => lockHidden())
  handle('hidden:inside', (a) => insideCount(hidden(), stringsOf(a?.paths)))
  // v13.5 P2: the properties window's numbers, from the name index only.
  handle('vault:properties', (a) =>
    indexService.properties(
      stringsOf(a?.paths)
        .filter((p) => isVaultPath(p))
        // As many as the window asks about (PROPS_ASK_MAX in propertiesView.ts): a whole large folder picked at once.
        .slice(0, 50000)
    )
  )
  // v13.5 P3: a picture's pixel size from its first 256 KB (one ranged read, under the thumbnail rate), kept for the run.
  handle('vault:pictureSize', async (a) => {
    if (!thumbItemOk(a) || a.path === '' || fileKind(lastPiece(a.path)) !== 'image') return null
    const key = `${a.path}|${a.size}|${a.modTime}`
    if (pictureSizes.has(key)) return pictureSizes.get(key) ?? null
    const head = (await thumbs?.readHead({ path: a.path, size: a.size, modTime: a.modTime }, PICTURE_HEAD_BYTES)) ?? null
    // Not read (no token in time, refused, rclone away): asked again next time. Read but not told (a header beyond the
    // first 256 KB, not a picture): remembered as unknown.
    if (head === null) return null
    const size = imageSize(head)
    pictureSizes.set(key, size)
    if (pictureSizes.size > PICTURE_SIZES_KEPT) pictureSizes.delete(pictureSizes.keys().next().value as string)
    return size
  })
  // v13.32: with the thumbnails off no picture leaves the main process, whatever a window asks for (one that has not read
  // the preferences yet asks with the defaults).
  handle('vault:wantThumbnails', (a) => {
    if (!thumbs || !uiPrefs().thumbnails || !isVaultPath(a?.folder) || !Array.isArray(a.items)) return []
    const items: ThumbItem[] = []
    for (const it of a.items.slice(0, 4000)) {
      if (thumbItemOk(it)) items.push({ path: it.path, size: it.size, modTime: it.modTime })
    }
    // A tile size outside the allowed set is refused like a bad item.
    if (a.tile !== undefined && !tileCssOk(a.tile)) return []
    // v13.2 T3: the rest of the folder, to make in the background (the largest vault folder holds ~21,500 pictures).
    let background: ThumbItem[] | undefined
    if (Array.isArray(a.background)) {
      background = []
      for (const it of a.background.slice(0, THUMB_BACKGROUND_MAX)) {
        if (thumbItemOk(it)) background.push({ path: it.path, size: it.size, modTime: it.modTime })
      }
    }
    // The thumbs folder is looked at before the file is read: what it holds is shown without reading it.
    return thumbs.wantStored(a.folder, a.scale, items, a.tile, background)
  })
  handle('vault:largeThumbnail', (a) => {
    if (!thumbs || previewCssOf(uiPrefs()) === 0 || !isVaultPath(a?.folder) || !thumbItemOk(a.item)) return null
    if (a.css !== undefined && !previewCssOk(a.css)) return null
    const group = typeof a.group === 'number' && Number.isFinite(a.group) ? a.group : undefined
    return thumbs.large(a.folder, a.scale, { path: a.item.path, size: a.item.size, modTime: a.item.modTime }, a.css, group)
  })
  // v13.3 P1: the stored picture shown at once while the sharp one comes, and the drop when the pointer left.
  handle('vault:previewStored', (a) => {
    if (!thumbs || previewCssOf(uiPrefs()) === 0 || !thumbItemOk(a?.item)) return { url: null, sharp: true }
    if (a.css !== undefined && !previewCssOk(a.css)) return { url: null, sharp: true }
    return thumbs.previewStored(a.scale, { path: a.item.path, size: a.item.size, modTime: a.item.modTime }, a.css)
  })
  handle('vault:dropPreview', () => thumbs?.dropPreview())
  handle('vault:motionUrl', async (a) => {
    dropMotion()
    const item = a?.item
    if (!thumbs || previewCssOf(uiPrefs()) === 0 || !thumbItemOk(item)) return null
    const kind = motionKind(lastPiece(item.path), item.size)
    if (kind === null) return null
    const seq = motionSeq
    const abort = new AbortController()
    // The whole file may be read (it is at most MOTION_MAX_BYTES), under the thumbnails' token bucket and refusal pause.
    const session = new RangeSession(
      item.path,
      item.size,
      (p, start, end, signal) => thumbs?.readRange(p, start, end, signal) ?? Promise.resolve({ ok: false, refused: false, why: 'not ready' }),
      abort.signal,
      false,
      item.size + 1
    )
    const served = await motionProxy.add(session, extensionOf(item.path))
    const stop = (): void => {
      abort.abort()
      served.remove()
      session.dispose()
    }
    // The pointer left (or another file was asked for) while the server started.
    if (seq !== motionSeq) {
      stop()
      return null
    }
    motion = { stop }
    return { url: served.url, kind }
  })
  handle('vault:dropMotion', () => dropMotion())
  handle('thumbs:usage', async () => (await thumbStore?.stats()) ?? { count: 0, bytes: 0 })
  handle('thumbs:clear', async () => (await thumbStore?.clear()) ?? { count: 0, bytes: 0 })
  handle('vault:menu', (a) => {
    const items = a?.items
    if (!menuChoicesOk(items) || !win) return Promise.resolve(null)
    // v13.5 W3: a menu for one item outside the folder view that offers reveal: its folder is read into the drive now.
    if (typeof a?.revealOf === 'string' && a.revealOf !== '' && isVaultPath(a.revealOf)) warm.intent(parentOf(a.revealOf))
    return new Promise<string | null>((resolve) => {
      let settled = false
      // Only the first answer counts: on some platforms a click arrives after the close callback.
      const done = (id: string | null): void => {
        if (settled) return
        settled = true
        resolve(id)
      }
      const built = (i: MenuChoice): Electron.MenuItemConstructorOptions => {
        if (i.separator === true) return { type: 'separator' }
        if (i.submenu) return { label: i.label, enabled: i.enabled, submenu: i.submenu.map(built) }
        const item = { label: i.label, enabled: i.enabled, click: () => done(i.id) }
        // A choice among its neighbours (the [정렬] menu): the system draws the ● of the chosen one.
        return typeof i.mark === 'boolean' ? { ...item, type: 'radio', checked: i.mark } : item
      }
      const menu = Menu.buildFromTemplate(items.map(built))
      const pos: { x?: number; y?: number } = {}
      if (Number.isFinite(a.x) && Number.isFinite(a.y)) {
        // clientX/clientY are CSS px; the native menu wants window DIPs, which differ by the zoom factor.
        Object.assign(pos, menuPoint(a.x as number, a.y as number, uiPrefs().zoom))
      }
      menu.popup({ window: win, ...pos, callback: () => setTimeout(() => done(null), 50) })
    })
  })
  handle('ui:get', () => uiPrefs())
  handle('ui:set', (patch) => {
    settings.ui = mergeUiPrefs(uiPrefs(), patch)
    saveSettings({ byUser: true })
    applyUiPrefs()
    if (!uiPrefs().thumbnails) thumbs?.dropAll()
    // A smaller limit prunes the thumbs folder at once (v13.2).
    void thumbStore?.setLimit(thumbStoreBytes(uiPrefs().thumbStoreGB))
    const next = uiPrefs()
    send('ui:changed', next)
    // v13.10 C: recording turned off deletes the list's file; a smaller count trims it.
    send('recent:changed', recentStore.sync())
    return next
  })
  handle('ui:pickDownloadDir', async () => {
    const cur = uiPrefs()
    const opts: Electron.OpenDialogOptions = {
      title: '내려받을 폴더 고르기',
      properties: ['openDirectory', 'createDirectory'],
      ...(cur.downloadDir ? { defaultPath: cur.downloadDir } : {})
    }
    const r = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    // A folder on the vault's own drive is not saved (spec 3.1 A90): the setting stays as it was.
    if (insideMount(r.filePaths[0], settings.mountPoint)) throw new Error(INSIDE_MOUNT(driveLetter(settings.mountPoint)))
    // Not through mergeUiPrefs (as ui:set goes): that takes what a window sends and checks its shape; this value is
    // a folder the system's own dialog just returned, put beside prefs that uiPrefs() has already made whole.
    settings.ui = { ...cur, downloadDir: r.filePaths[0] }
    saveSettings({ byUser: true })
    const next = uiPrefs()
    send('ui:changed', next)
    return next
  })
  handle('transfer:enqueueDownload', async (a) => {
    if (!isDownloadItems(a?.items)) throw new Error(BAD_VAULT_PATH)
    // Refused before any folder is asked for: the queue would refuse it after the user had picked one.
    if (transferQueue.unreadable) throw new Error(STATE_UNREADABLE)
    // A saved folder on the vault's own drive asks, like one that is gone (spec 3.1 A90).
    const choice = await downloadChoice(uiPrefs().downloadDir, async (p) => (await stat(p)).isDirectory(), settings.mountPoint)
    if (choice.kind === 'direct') {
      transferQueue.enqueueDownload(a.items, choice.dir)
      return stateForWindows(transferQueue.state)
    }
    const last = settings.lastDownloadFolder
    const r = await dialog.showOpenDialog(win!, {
      title: '내려받을 위치 선택',
      properties: ['openDirectory', 'createDirectory'],
      ...(last && !insideMount(last, settings.mountPoint) ? { defaultPath: last } : {})
    })
    if (r.canceled || !r.filePaths[0]) return null
    // A folder on the vault's own drive: no batch is made and the folder is not remembered.
    if (insideMount(r.filePaths[0], settings.mountPoint)) throw new Error(INSIDE_MOUNT(driveLetter(settings.mountPoint)))
    settings.lastDownloadFolder = r.filePaths[0]
    saveSettings()
    transferQueue.enqueueDownload(a.items, r.filePaths[0])
    return stateForWindows(transferQueue.state)
  })
  handle('transfer:answer', (a) => {
    transferQueue.answer(a.id, a.policy)
    return stateForWindows(transferQueue.state)
  })
  // The answer to a batch's question about files that differ in the date only (v13 B3). 앞으로 묻지 않기: the answer
  // becomes the setting (설정 > 전송 > 날짜만 다른 파일), for every later batch.
  handle('transfer:answerDates', (a) => {
    if (a?.choice !== 'compare' && a?.choice !== 'same') return stateForWindows(transferQueue.state)
    transferQueue.answerDates(a.id, a.choice)
    if (a.remember === true) {
      settings.ui = mergeUiPrefs(uiPrefs(), { dateOnly: a.choice })
      saveSettings({ byUser: true })
      send('ui:changed', uiPrefs())
    }
    return stateForWindows(transferQueue.state)
  })
  handle('transfer:cancel', (a) => {
    // Review S1: a waiting upload batch leaves the list without an end of its own, and an earlier run of it may have
    // sent part of its files: the drive forgets its folder here (the other endings do it in `notify`).
    const leaving = transferQueue.state.batches.find((b) => b.id === a?.id)
    transferQueue.cancel(a.id)
    if (leaving?.direction === 'up' && leaving.status === 'waiting') void forgetFolder(leaving.target).catch(() => undefined)
    return stateForWindows(transferQueue.state)
  })
  handle('transfer:retry', (a) => {
    transferQueue.retry(a.id)
    return stateForWindows(transferQueue.state)
  })
  handle('transfer:moveToFront', (a) => {
    transferQueue.moveToFront(a.id)
    return stateForWindows(transferQueue.state)
  })
  handle('transfer:clearFinished', () => {
    transferQueue.clearFinished()
    return stateForWindows(transferQueue.state)
  })
  handle('transfer:pause', () => {
    transferQueue.pause()
    return stateForWindows(transferQueue.state)
  })
  handle('transfer:resume', () => {
    transferQueue.resume()
    return stateForWindows(transferQueue.state)
  })
  handle('transfer:retryOffline', () => {
    transferQueue.retryOfflineNow()
    return stateForWindows(transferQueue.state)
  })
  handle('transfer:setLimits', async (a) => {
    await transferQueue.setLimits(a)
    return stateForWindows(transferQueue.state)
  })

  handle('window:openTransfers', () => openTransferWindow())
  handle('window:autoShow', (a) => {
    if (typeof a?.enabled === 'boolean') {
      settings.showTransferWindow = a.enabled
      saveSettings({ byUser: true })
    }
    return { enabled: settings.showTransferWindow !== false }
  })
}

// ---- v13.4: the troubleshooting screen's channels (src/main/safety; the screen itself is the renderer's) ----

const SAFETY_DOWN = '안전장치를 쓸 수 없습니다. 앱을 다시 시작해 주세요.'
const SAFETY_ACTIONS: readonly SafetyAction[] = ['reconnect-drive', 'restart-rclone', 'restore', 'restart-app', 'resume-move']

function needSafety(): SafetyService {
  if (!safety) throw new Error(SAFETY_DOWN)
  return safety
}

/** Throws the sentence of the busy rule when `action` would cut something short now. */
function refuseWhileBusy(action: SafetyAction): void {
  const why = refusalNow(action)
  if (why) throw new Error(why)
}

// ---- v13.9 A: the drive's playback cache (vault/playbackCache.ts, vault/cacheDisk.ts) ----

/** The cache root of this run, decided at start and by each change: null = rclone's own place. */
let cacheRunRoot: string | null = null
/** The saved place could not be used at this start: rclone's own place is used for this run. */
let cacheFellBack = false
/** A cache action (clear, place, limits) is under way: another is refused until it ends. */
let cacheActing = false

const CACHE_ACTING = '재생 캐시를 바꾸는 중입니다. 끝난 뒤 다시 눌러 주세요.'
const CACHE_INTERRUPTED_FIRST =
  '복사가 끊긴 파일 목록이 남아 있어 지금은 위치를 바꿀 수 없습니다. 전송 창에서 그 목록을 정리한 뒤 다시 눌러 주세요.'

/** The daemon's cache environment, read at every launch of rclone. */
function cacheEnvNow(): Record<string, string> {
  return cacheEnv({ root: cacheRunRoot, maxGB: cacheMaxGB(settings), maxAge: cacheMaxAge(settings) })
}

/** Why a cache action may not run now (the busy rule of 'rclone 다시 시작'), from what main holds; `fresh` as refusalNow. */
function cacheRefusal(fresh: boolean, own = false): string | null {
  const why = refusalNow('restart-rclone', fresh, own)
  if (why) return why
  if (!daemon.running) return 'rclone 을 다시 시작하는 중입니다. 잠시 뒤 다시 눌러 주세요.'
  return null
}

function cacheView(): PlaybackCacheView {
  const root = rcloneCacheDir
  return {
    root,
    chosen: cacheRunRoot !== null,
    freeBytes: root ? freeBytesOf(root) : null,
    maxGB: cacheMaxGB(settings),
    maxAge: cacheMaxAge(settings),
    fellBack: cacheFellBack ? FELL_BACK_TEXT : null,
    busy: cacheRefusal(false)
  }
}

/**
 * The fresh look before a cache action: nothing transferred, moved or extracted, nothing being copied into the drive or
 * waiting to go up (the watcher looked again a moment ago, and rclone's own counters agree), and the letter not held by
 * another program. Throws the sentence.
 */
async function refuseCacheAction(): Promise<void> {
  await lookAtDriveNow()
  // Called by the action itself, which has already taken the cache's turn (cacheActing).
  const why = cacheRefusal(true, true)
  if (why) throw new Error(why)
  if (await vault.isMounted(daemon.rc, settings.mountPoint)) {
    const st = await daemon.rc<{ diskCache?: { uploadsInProgress?: unknown; uploadsQueued?: unknown } }>('vfs/stats', {
      fs: `${settings.vaultRemote}:`
    })
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    const n = num(st.diskCache?.uploadsInProgress) + num(st.diskCache?.uploadsQueued)
    if (n > 0) {
      throw new Error(`${driveLetter(settings.mountPoint)} 에 넣은 파일 ${n}개가 아직 올라가는 중이라 지금은 할 수 없습니다. 다 올라간 뒤 다시 눌러 주세요.`)
    }
  } else if (driveExists(settings.mountPoint)) {
    // Not ours, yet the letter is there: what holds it may write into the cache (as connectDriveOnce).
    throw new Error(cacheLetterTaken())
  }
}

/** What Windows says of a drive ('E:'); 'unknown' when it could not be asked in time. */
function driveKind(letter: string): Promise<DriveKind> {
  const l = /^[A-Za-z]:$/.test(letter) ? letter[0].toUpperCase() : null
  if (l === null) return Promise.resolve('unknown')
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `[System.IO.DriveInfo]::new('${l}').DriveType.ToString()`],
      { windowsHide: true, timeout: 8000 },
      (err, out) => resolve(err ? 'unknown' : driveKindOf(String(out)))
    )
  })
}

/** Why `chosen` can not hold the cache, or null; the write is tried (making <chosen>\CloudVault-cache) only at the end. */
async function placeProblem(chosen: string): Promise<string | null> {
  let mountLetters = [driveLetter(settings.mountPoint)]
  try {
    const r = await daemon.rc<{ mountPoints?: { MountPoint?: unknown }[] }>('mount/listmounts')
    for (const m of r.mountPoints ?? []) {
      const l = typeof m.MountPoint === 'string' ? letterOf(m.MountPoint) : null
      if (l) mountLetters.push(l)
    }
  } catch {
    /* the vault's own letter is still refused */
  }
  mountLetters = [...new Set(mountLetters.map((l) => l.toUpperCase()))]
  const letter = letterOf(chosen)
  const facts: PlaceFacts = {
    chosen,
    mountLetters,
    currentRoot: rcloneCacheDir,
    vaultRemote: settings.vaultRemote,
    drive: letter ? await driveKind(letter) : 'unknown',
    freeBytes: freeBytesOf(chosen),
    writable: true
  }
  const first = cachePlaceRefusal(facts)
  if (first) return first
  return usableRoot(cacheRootOf(chosen)) ? null : cachePlaceRefusal({ ...facts, writable: false })
}

/** Lets go of the drive (and of what reads through it) before rclone is restarted or the cache is touched. */
async function letGoOfDrive(): Promise<void> {
  thumbs?.dropAll()
  thumbWorkers?.closeAll()
  rcloneGeneration++
  warm.reset()
  await lookAtDriveNow()
  await atMost(daemon.rc('mount/unmountall'), SHUTDOWN_STEP_MS)
  await lookAtDriveNow()
}

/** Starts rclone with the cache environment as it is now; resolves to the cache root rclone names. */
async function startRcloneForCache(): Promise<string> {
  // v13.9 review M4: no rclone is started for a cache action once quitting has begun.
  if (quitting) throw new Error('quitting')
  await daemon.start()
  driveCache = undefined
  const paths = await daemon.rc<{ cache?: unknown }>('config/paths')
  if (typeof paths?.cache !== 'string') throw new Error('rclone 이 캐시 위치를 알려 주지 않았습니다.')
  rcloneCacheDir = paths.cache
  applyTransferLimits()
  return paths.cache
}

/**
 * A change of the place or the limits: refused while busy; else the steps of vault/cacheChange.ts (review M1, M2, S1,
 * S2). `createdNewRoot`: the place check made <chosen>\CloudVault-cache now (it was not there before).
 * Resolves to a note for the screen (or null).
 */
async function changeCache(next: { chosen?: string | null; maxGB?: number; maxAge?: CacheMaxAge }, createdNewRoot = false): Promise<string | null> {
  // The turn is taken before the first wait: a second press meanwhile is refused.
  if (cacheActing) throw new Error(CACHE_ACTING)
  beginCacheAction()
  try {
    if (!plainRemote(settings.vaultRemote)) throw new Error(BAD_REMOTE_TEXT)
    await refuseCacheAction()
    const placeChange = next.chosen !== undefined
    if (placeChange && xdrive.state.interrupted.length > 0) throw new Error(CACHE_INTERRUPTED_FIRST)
    const oldRoot = rcloneCacheDir
    if (oldRoot === null) throw new Error('rclone 이 지금 쓰는 캐시 위치를 알 수 없어 바꾸지 않았습니다. 잠시 뒤 다시 눌러 주세요.')
    const before = {
      dir: settings.playbackCacheDir,
      maxGB: settings.playbackCacheMaxGB,
      maxAge: settings.playbackCacheMaxAge,
      runRoot: cacheRunRoot,
      fellBack: cacheFellBack
    }
    const wanted = driveWanted || (await vault.isMounted(daemon.rc, settings.mountPoint).catch(() => false))
    const newRoot = placeChange ? (next.chosen ? cacheRootOf(next.chosen) : null) : cacheRunRoot
    const remote = settings.vaultRemote
    const note = await runCacheChange({
      placeChange,
      oldRoot,
      newRoot,
      createdNewRoot,
      wanted,
      unmountAll: letGoOfDrive,
      dirty: (root) => dirtyRecords(partsOf(root, remote)),
      apply: () => {
        if (placeChange) {
          if (next.chosen) settings.playbackCacheDir = next.chosen
          else delete settings.playbackCacheDir
          cacheRunRoot = newRoot
        }
        if (next.maxGB !== undefined) settings.playbackCacheMaxGB = next.maxGB
        if (next.maxAge !== undefined) settings.playbackCacheMaxAge = next.maxAge
        appLog(`재생 캐시 바꿈: ${placeWords(newRoot, newRoot !== null)}, 최대 ${cacheMaxGB(settings) || '제한 없음'}${cacheMaxGB(settings) ? 'GB' : ''}, 보관 ${cacheMaxAge(settings)}`)
      },
      revert: () => {
        const put = <K extends 'playbackCacheDir' | 'playbackCacheMaxGB' | 'playbackCacheMaxAge'>(k: K, v: Settings[K]): void => {
          if (v === undefined) delete settings[k]
          else settings[k] = v
        }
        put('playbackCacheDir', before.dir)
        put('playbackCacheMaxGB', before.maxGB)
        put('playbackCacheMaxAge', before.maxAge)
        cacheRunRoot = before.runRoot
        cacheFellBack = before.fellBack
      },
      unmounted: driveGone,
      stop: () => daemon.stop(),
      start: startRcloneForCache,
      connect: connectForCache,
      drivePath: async () => {
        const st = await daemon.rc<{ diskCache?: { path?: unknown } }>('vfs/stats', { fs: `${remote}:` })
        return typeof st.diskCache?.path === 'string' ? st.diskCache.path : null
      },
      running: () => daemon.running,
      quitting: () => quitting,
      recover: recoverRclone,
      save: () => {
        saveSettings({ byUser: true })
        if (placeChange) cacheFellBack = false
      },
      removeOld: (root) => removeParts(root, remote, { dropEmpty: true }),
      dropIfNoFiles,
      log: appLog
    })
    return note
  } finally {
    endCacheAction()
  }
}

/**
 * [캐시 비우기]: the drive letter goes away, our remote's cached copies are removed, it comes back (rclone has no call
 * that empties the cache of a mounted full-mode drive). Checked on a scratch rcd + Q: mount (12-11): after an unmount the
 * folders can be removed and a mount again reads and caches afresh. Resolves to a note for the screen (or null).
 */
async function clearCache(): Promise<string | null> {
  if (cacheActing) throw new Error(CACHE_ACTING)
  beginCacheAction()
  try {
    if (!plainRemote(settings.vaultRemote)) throw new Error(BAD_REMOTE_TEXT)
    await refuseCacheAction()
    const root = rcloneCacheDir
    if (root === null) throw new Error('rclone 이 지금 쓰는 캐시 위치를 알 수 없어 비우지 않았습니다. 잠시 뒤 다시 눌러 주세요.')
    const remote = settings.vaultRemote
    const wanted = driveWanted || (await vault.isMounted(daemon.rc, settings.mountPoint).catch(() => false))
    return await runCacheClear({
      root,
      wanted,
      unmountAll: letGoOfDrive,
      unmounted: driveGone,
      dirty: (r) => dirtyRecords(partsOf(r, remote)),
      stop: () => daemon.stop(),
      start: startRcloneForCache,
      remove: (r) => removeParts(r, remote),
      connect: connectForCache,
      cacheFull: async () => {
        const st = await daemon.rc<{ opt?: { CacheMode?: unknown } }>('vfs/stats', { fs: `${remote}:` })
        const m = st.opt?.CacheMode
        if (m === undefined || m === null) return null
        return m === 3 || m === 'full'
      },
      running: () => daemon.running,
      quitting: () => quitting,
      recover: recoverRclone,
      log: appLog
    })
  } finally {
    endCacheAction()
  }
}

/** The drive's letter is held by something else (it can not be ours: nothing of ours is mounted there). */
function cacheLetterTaken(): string {
  return `${driveLetter(settings.mountPoint)} 를 다른 프로그램(또는 지난번에 남은 rclone)이 쓰고 있어 연결할 수 없습니다. 그 프로그램을 끝내거나 PC 를 다시 시작한 뒤 [연결] 을 눌러 주세요.`
}

/** connectDrive for the cache actions: a taken letter is told in the app's own words (no rclone text). */
async function connectForCache(): Promise<void> {
  if (quitting) throw new Error('quitting')
  try {
    await connectDrive()
  } catch (e) {
    const mounted = await vault.isMounted(daemon.rc, settings.mountPoint).catch(() => false)
    if (!mounted && driveExists(settings.mountPoint)) throw safeError(cacheLetterTaken())
    throw e
  }
}

/**
 * Review S7: rclone ended (or could not be started) during a cache action: the action owned the restart; when it ends
 * with rclone not running, the daemon's own recovery takes over now (one at a time).
 */
function endCacheAction(): void {
  cacheActing = false
  const done = cacheDone
  cacheDone = null
  cacheRun = null
  done?.()
  if (!quitting && !daemon.running) recoverRclone()
}

/** v13.9 review M4: the running cache action, for shutdown() to wait on (resolved when it has ended). */
let cacheRun: Promise<void> | null = null
let cacheDone: (() => void) | null = null

function beginCacheAction(): void {
  cacheActing = true
  cacheRun = new Promise<void>((resolve) => {
    cacheDone = resolve
  })
}

/** Whether the drive is gone after it was let go of: no mount of ours on its letter, and the letter not there. */
async function driveGone(): Promise<boolean> {
  if (await vault.isMounted(daemon.rc, settings.mountPoint)) return false
  return !driveExists(settings.mountPoint)
}

/** The daemon's recovery is under way (review S7: never two beside each other). */
let rcloneRecovering = false

/** Review S1: the daemon's own way back (as after rclone ended by itself): it keeps trying, then the drive returns. */
function recoverRclone(): void {
  if (rcloneRecovering) return
  rcloneRecovering = true
  appLog('rclone 을 다시 시작하지 못해 계속 다시 시도합니다')
  void daemon.keepStarting(() => quitting).then((up) => {
    rcloneRecovering = false
    if (!up) return
    void daemon.rc<{ cache?: unknown }>('config/paths').then(
      (p) => {
        if (typeof p?.cache === 'string') rcloneCacheDir = p.cache
      },
      () => undefined
    )
    rcloneCameBack()
  })
}

function registerCacheIpc(): void {
  handle('cache:get', () => cacheView())
  handle('cache:usage', async () => {
    const root = rcloneCacheDir
    if (!root) return { bytes: null, files: null }
    try {
      return await cacheBytes(root, settings.vaultRemote, originalFs.promises as unknown as Parameters<typeof cacheBytes>[2])
    } catch {
      return { bytes: null, files: null }
    }
  })
  handle('cache:clear', async (): Promise<PlaybackCacheResult> => {
    const note = await clearCache()
    return { view: cacheView(), note: note ?? '재생 캐시를 비웠습니다.' }
  })
  handle('cache:pickPlace', async (): Promise<PlaybackCacheResult | null> => {
    // Refused before the dialog: the change would be refused after the user had picked a folder.
    const early = cacheRefusal(false)
    if (early) throw new Error(early)
    const opts: Electron.OpenDialogOptions = {
      title: '재생 캐시를 둘 폴더 고르기',
      properties: ['openDirectory', 'createDirectory'],
      ...(chosenPlace(settings) ? { defaultPath: chosenPlace(settings)! } : {})
    }
    const r = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    const chosen = r.filePaths[0]
    // Review M1/N7: whether the place check makes <chosen>\CloudVault-cache now; only such a folder is ever taken away
    // again (and only with no file in it), when the check or the change refuses or fails.
    const created = !existsSync(cacheRootOf(chosen))
    let note: string | null
    try {
      const why = await placeProblem(chosen)
      if (why) throw new Error(why)
      note = await changeCache({ chosen }, created)
    } catch (e) {
      if (created && samePathKey(cacheRootOf(chosen)) !== samePathKey(rcloneCacheDir ?? '')) dropIfNoFiles(cacheRootOf(chosen))
      throw e
    }
    return { view: cacheView(), note: note ?? '재생 캐시 위치를 바꿨습니다. 예전 위치의 캐시는 지웠습니다.' }
  })
  handle('cache:useDefault', async (): Promise<PlaybackCacheResult> => {
    if (chosenPlace(settings) === null && cacheRunRoot === null) throw new Error('이미 기본 위치를 쓰고 있습니다.')
    // A saved place that fell back at start was never in use: nothing of it is removed then.
    const wasInUse = cacheRunRoot !== null
    const note = await changeCache({ chosen: null })
    return {
      view: cacheView(),
      note: note ?? (wasInUse ? '재생 캐시를 기본 위치로 되돌렸습니다. 예전 위치의 캐시는 지웠습니다.' : '재생 캐시를 기본 위치로 되돌렸습니다.')
    }
  })
  handle('cache:setLimits', async (a): Promise<PlaybackCacheResult> => {
    const maxGB = a?.maxGB
    const maxAge = a?.maxAge
    if (maxGB !== undefined && !(typeof maxGB === 'number' && CACHE_MAX_GB_CHOICES.includes(maxGB))) throw new Error('고를 수 없는 크기입니다.')
    if (maxAge !== undefined && !CACHE_MAX_AGE_CHOICES.includes(maxAge)) throw new Error('고를 수 없는 기간입니다.')
    const sameGB = maxGB === undefined || maxGB === cacheMaxGB(settings)
    const sameAge = maxAge === undefined || maxAge === cacheMaxAge(settings)
    if (sameGB && sameAge) return { view: cacheView(), note: null }
    const note = await changeCache({ ...(sameGB ? {} : { maxGB }), ...(sameAge ? {} : { maxAge }) })
    return { view: cacheView(), note: note ?? '적용했습니다.' }
  })
}

/** v13.20: 자동 업데이트의 채널. 토큰 값은 들어오기만 하고 돌아가지 않는다(있다/없다만). */
function registerUpdateIpc(): void {
  handle('update:get', () => updater!.state())
  handle('update:check', () => updater!.check({ manual: true }))
  handle('update:download', () => {
    // 시작만 하고 바로 답한다: 진행률은 'update:changed' 로 간다.
    void updater!.download()
    return updater!.state()
  })
  handle('update:setAuto', (a) => {
    settings.autoUpdate = a?.on !== false
    // 켜면 최신을 따라간다: 골라 둔 버전에 더 머물지 않는다.
    if (settings.autoUpdate) delete settings.updatePinned
    saveSettings({ byUser: true })
    appLog(`업데이트: 자동 업데이트 ${settings.autoUpdate ? '켬' : '끔'}`)
    return updater!.setAutoUpdate(settings.autoUpdate)
  })
  handle('update:setChannel', (a) => {
    settings.updateChannel = a?.channel === 'test' ? 'test' : 'stable'
    saveSettings({ byUser: true })
    appLog(`업데이트: ${settings.updateChannel === 'test' ? '시험판도 받음' : '정식만 받음'}`)
    updater!.channelChanged()
    void updater!.check({ manual: true })
    return updater!.state()
  })
  handle('update:list', () => updater!.list())
  handle('update:pick', (a) => {
    // 시작만 하고 바로 답한다. 고를 수 없는 버전이면 여기서 던진다.
    void updater!.pick(a?.tag)
    return updater!.state()
  })
  handle('update:setToken', (a) => {
    updateTokens!.set(a?.token)
    appLog('업데이트: GitHub 토큰 저장함')
    const wasAuth = updater!.state().phase === 'auth'
    updater!.refresh()
    if (wasAuth || updater!.state().autoUpdate) void updater!.check({ manual: true })
    return updater!.state()
  })
  handle('update:clearToken', () => {
    updateTokens!.clear()
    appLog('업데이트: GitHub 토큰 지움')
    return updater!.refresh()
  })
  handle('update:install', async () => {
    await installUpdateAndRestart()
    return updater!.state()
  })
}

function registerSafetyIpc(): void {
  handle('safety:state', () =>
    safety
      ? safety.state()
      : {
          safeMode: { on: false },
          held: [],
          startScreen: null,
          check: null,
          disk: { level: 'ok', drive: null, freeBytes: null },
          move: null,
          notices: [],
          backups: { count: 0, newestAt: null, newestGoodAt: null, rcloneConfCopies: 0 },
          unexpected: null
        }
  )
  handle('safety:check', (a) => runCheck(a?.drive === true))
  // Review S5: what the screen shows is computed from memory (no look into the drive's cache), once for all buttons.
  handle('safety:canRun', (a) => {
    const action = a?.action
    if (!SAFETY_ACTIONS.includes(action)) throw new Error(SAFETY_DOWN)
    const reason = refusalNow(action, false)
    return reason ? { ok: false, reason } : { ok: true }
  })
  handle('safety:canRunAll', () => {
    const early = quitting ? QUITTING : !booted ? PREPARING : cacheActing ? CACHE_ACTING : null
    const w = early === null ? activeWork(false) : null
    const out = {} as Record<SafetyAction, { ok: boolean; reason?: string }>
    for (const action of SAFETY_ACTIONS) {
      const reason = early ?? refusalFor(action, w!, driveLetter(settings.mountPoint))
      out[action] = reason ? { ok: false, reason } : { ok: true }
    }
    return out
  })
  handle('safety:reconnectDrive', async () => {
    refuseWhileBusy('reconnect-drive')
    // rclone that hangs answers nothing: the button must not wait for ever.
    const mounted = await Promise.race([vault.isMounted(daemon.rc, settings.mountPoint), sleep(5000).then(() => null)])
    if (mounted === null) throw new Error('rclone 이 응답하지 않습니다. [rclone 다시 시작]을 눌러 주세요.')
    if (mounted) {
      // As vault:unmount does: the watcher's count is taken first, and nothing of the thumbnails reads through it.
      await lookAtDriveNow()
      thumbs?.dropAll()
      thumbWorkers?.closeAll()
      await vault.unmount(daemon.rc, settings.mountPoint)
      await lookAtDriveNow()
    }
    appLog('드라이브 다시 연결 (사용자 요청)')
    await connectDrive()
    safety?.release('drive')
    return mountState()
  })
  handle('safety:restartRclone', async () => {
    refuseWhileBusy('restart-rclone')
    // Review N9: rclone that went away is being brought back already; a second start beside it could leave one orphaned.
    if (!daemon.running) throw new Error('rclone 을 다시 시작하는 중입니다. 잠시 뒤 다시 눌러 주세요.')
    appLog('rclone 다시 시작 (사용자 요청)')
    thumbs?.dropAll()
    thumbWorkers?.closeAll()
    rcloneGeneration++
    warm.reset()
    // The drive goes away with rclone: let go of it cleanly first (nothing is being written to it: the rule above).
    await atMost(daemon.rc('mount/unmountall'), SHUTDOWN_STEP_MS)
    try {
      await daemon.restart()
    } catch (e) {
      // Nothing else brings it back after a failed start: the button would refuse for the rest of the run.
      if (!quitting && !daemon.running) recoverRclone()
      throw e
    }
    rcloneCameBack()
  })
  handle('safety:rebuildIndex', () => {
    // In safe mode the saved index was not even loaded: this is the user's hand.
    if (safety?.held.has('index')) {
      safety.release('index')
      void indexService.start().catch((e: any) => appLog(`색인 시작 실패: ${String(e?.message ?? e)}`))
    }
    return indexService.rebuild()
  })
  handle('safety:backupNow', () => needSafety().backupNow())
  handle('safety:backups', () => needSafety().backupViews())
  handle('safety:restore', (a) => {
    const s = needSafety()
    refuseWhileBusy('restore')
    s.askRestore(a?.id, a?.files, a?.rcloneConf === true)
    restartApp(restartArgs('plain'))
  })
  handle('safety:heal', (a) => {
    const s = needSafety()
    refuseWhileBusy('restore')
    s.askHeal(a?.file)
    restartApp(restartArgs('plain'))
  })
  handle('safety:restart', (a) => {
    refuseWhileBusy('restart-app')
    restartApp(restartArgs(a?.mode === 'safe' ? 'safe' : 'normal'))
  })
  handle('safety:startHeld', async (a) => {
    const s = needSafety()
    const what = a?.what
    if (what === 'transfers') {
      transferQueue.releaseHeld()
      // The migration that would have resumed by itself goes on now (it is not looping: its saved phase says running).
      if (migrationHeld) {
        migrationHeld = false
        if (queue.shouldAutoResume) queue.start()
      }
    } else if (what === 'drive') {
      await connectDrive()
    } else if (what === 'index') {
      void indexService.start().catch((e: any) => appLog(`색인 시작 실패: ${String(e?.message ?? e)}`))
    } else if (what !== 'thumbs') {
      throw new Error(SAFETY_DOWN)
    }
    appLog(`멈춰 둔 일을 직접 시작: ${what}`)
    s.release(what)
    if (what === 'thumbs') thumbsHoldChanged()
    return s.state()
  })
  handle('safety:dismissNotice', (a) => {
    const s = needSafety()
    s.dismissNotice(a?.id)
    return s.state()
  })
  handle('safety:startScreenSeen', () => {
    const s = needSafety()
    s.setStartScreen(null)
    return s.state()
  })
  handle('safety:diagnostics', (a) => buildDiagnostics(a?.rcloneLog === true))
  handle('safety:saveDiagnostics', async (a) => {
    const text = await buildDiagnostics(a?.rcloneLog === true)
    const opts: Electron.SaveDialogOptions = {
      title: '진단 파일 저장',
      defaultPath: path.join(app.getPath('documents'), `CloudVault-진단-${stamp()}.txt`),
      filters: [{ name: '텍스트', extensions: ['txt'] }]
    }
    const r = win && !win.isDestroyed() ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { saved: false }
    // A BOM so that Notepad reads it as UTF-8, as the recovery kit is saved.
    writeFileSync(r.filePath, '﻿' + text, 'utf8')
    appLog('진단 파일 저장함')
    return { saved: true, path: r.filePath }
  })
}

/** Whether a file can be written in `dir` (or, when it is not there yet, in the nearest folder above it that is). */
function canWrite(dir: string): boolean {
  let d = dir
  for (let i = 0; i < 20 && !existsSync(d); i++) {
    const up = path.dirname(d)
    if (up === d) break
    d = up
  }
  const probe = path.join(d, `.cloudvault-write-${process.pid}-${Date.now()}`)
  try {
    writeFileSync(probe, 'x', { flag: 'wx' })
    rmSync(probe, { force: true })
    return true
  } catch {
    return false
  }
}

/** One cheap question to Google Drive (its quota), 15 s at most; only on demand. */
async function driveReach(): Promise<'yes' | 'no' | 'login' | 'error'> {
  const r = await Promise.race([reachOf(() => vault.usage(daemon.rc, settings.driveRemote)), sleep(15_000).then(() => 'no' as const)])
  if (r === 'yes' || r === 'no') return r
  return blockerOf('up', r.other) === 'login' ? 'login' : 'error'
}

/** The start's own check has been gathered: later ones look at the files afresh. */
let checkedOnce = false

/** The facts of the start check (S3): local and cheap; Google Drive only with `withDrive`. */
async function gatherFacts(withDrive: boolean): Promise<CheckFacts> {
  const s = needSafety()
  // A connect under way (the one at start) shows the letter before rclone lists the mount: looked at once it has ended.
  if (connecting) await Promise.race([connecting.catch(() => undefined), sleep(30_000)])
  const version = await Promise.race([
    daemon.rc<{ version?: unknown }>('core/version').then(
      (v) => (typeof v?.version === 'string' ? v.version : null),
      () => null
    ),
    sleep(5000).then(() => null)
  ])
  let confText: string | null = null
  try {
    confText = s.confPath ? readFileSync(s.confPath, 'utf8') : null
  } catch {
    confText = null
  }
  const copy = s.backups.newestGood(RCLONE_CONF)
  // The first check (at start) shows what the start found (a healed file as the broken one it was); later a fresh look.
  const fresh = checkedOnce
  checkedOnce = true
  const files = fresh ? scanStateFiles(userData()) : s.findings.files
  const heal = fresh
    ? healChoices(files, (name) => {
        const g = s.backups.newestGood(name)
        return g ? { id: g.id, at: g.at } : null
      }).map((h) => (s.findings.heal.some((x) => x.name === h.name && x.repeat) ? { ...h, repeat: true as const } : h))
    : s.findings.heal
  // null when rclone could not be asked: the letter is then not called taken (review N3).
  const mounted: boolean | null = await Promise.race([
    vault.isMounted(daemon.rc, settings.mountPoint).catch(() => null),
    sleep(5000).then(() => null)
  ])
  return {
    rclone: { version },
    conf: { known: s.confPath !== null, present: confText !== null, remotes: confText ? confRemotes(confText) : [] },
    confCopyHasVault: copy ? confRemotes(copy.bytes.toString('utf8')).includes(settings.vaultRemote) : false,
    wants: { vault: settings.vaultRemote, drive: settings.driveRemote },
    files,
    heal,
    healed: s.findings.healed,
    winfsp: setup.winfspInstalled(),
    drive: { letter: driveLetter(settings.mountPoint), mounted, exists: mounted === true || driveExists(settings.mountPoint) },
    writable: { profile: canWrite(userData()), cache: rcloneCacheDir ? canWrite(rcloneCacheDir) : null },
    cacheFellBack,
    disk: diskGuard?.now ?? { level: 'ok', drive: null, freeBytes: null },
    lastRun: s.findings.lastRun,
    safeMode: s.safeMode,
    held: [...s.held],
    heldTransfers: transferQueue.heldCount,
    heldMigration: migrationHeld,
    move: s.state().move,
    interrupted: xdrive.state.interrupted.length,
    transfersCut: s.findings.transfersCut,
    binCut: s.findings.binCut,
    updateLeftover: updatePendingLeftover(),
    recoveryKitSaved: settings.recoveryKitSaved,
    backups: s.backups.info(),
    ...(withDrive ? { reach: await driveReach() } : {})
  }
}

/** Runs the start check and keeps its report in the safety state (the window hears 'safety:changed'). */
async function runCheck(withDrive: boolean): Promise<CheckReport> {
  const s = needSafety()
  const report = s.setCheck(await gatherFacts(withDrive), withDrive)
  if (report.worst === 'problem') appLog(`시작 점검: 문제 ${report.lines.filter((l) => l.verdict === 'problem').length}개`)
  return report
}

/** The last `bytes` of a file as text (a log's tail; the first, cut line dropped). '' when it is not there. */
function readTail(file: string, bytes: number): string {
  try {
    const size = statSync(file).size
    const fd = openSync(file, 'r')
    try {
      const len = Math.min(size, bytes)
      const buf = Buffer.alloc(len)
      readSync(fd, buf, 0, len, size - len)
      const text = buf.toString('utf8')
      return size > len ? text.slice(text.indexOf('\n') + 1) : text
    } finally {
      closeSync(fd)
    }
  } catch {
    return ''
  }
}

/** The Hangul words of the app's own bundle (the words a log line of the app may hold), read once. */
let appVocab: Set<string> | undefined
function appWords(): Set<string> {
  if (!appVocab) {
    try {
      appVocab = vocabFrom(readFileSync(__filename, 'utf8'))
    } catch {
      // Without it every Hangul word is masked: less to read, nothing leaks.
      appVocab = new Set()
    }
  }
  return appVocab
}

/**
 * Names the stores hold (path pieces of favourites, download records, batches, deleted items, the cut-off move, the
 * drive's cut-off copies) and this PC's user and host names: masked wherever they appear in the logs.
 */
function knownNames(): string[] {
  const out = new Set<string>()
  const pieces = (p: unknown): void => {
    if (typeof p !== 'string') return
    for (const piece of p.split(/[\\/]+/)) if (piece.length >= 3) out.add(piece)
  }
  try {
    // First: the list is cut at its end.
    for (const i of hidden().items) pieces(i.path)
  } catch {
    /* nothing from it */
  }
  try {
    for (const i of favorites().items) pieces(i.path)
    for (const f of favorites().folders) pieces(f.name)
  } catch {
    /* not readable: nothing from it */
  }
  try {
    for (const r of downloads()) {
      pieces(r.path)
      pieces(r.local)
    }
  } catch {
    /* nothing from it */
  }
  try {
    for (const b of transferQueue.state.batches) {
      pieces(b.name)
      pieces(b.target)
      for (const src of b.sources) pieces(src)
      for (const n of b.failedNames) pieces(n)
    }
    for (const d of deletedLog.recent().items) pieces(d.path)
    for (const c of xdrive.state.interrupted) pieces(c.path)
    const j = safety?.journal.read()
    if (j) {
      for (const p of j.paths) pieces(p)
      pieces(j.target)
    }
  } catch {
    /* nothing from it */
  }
  try {
    // v13.7: the archives being (or lately) extracted, their folders and what went up.
    for (const n of extractJobs?.names() ?? []) pieces(n)
  } catch {
    /* nothing from it */
  }
  for (const v of [os.userInfo().username, os.hostname(), settings.vaultFolder]) if (v && v.length >= 3) out.add(v)
  return [...out].slice(0, 20_000)
}

/** rclone.log keeps its file names in the diagnostics (the user ticked it), but never a line that names a hidden item. */
function withoutHiddenLines(text: string): string {
  const names = hidden().items.map((i) => (lastPiece(i.path).length >= 3 ? lastPiece(i.path) : i.path))
  return text
    .split('\n')
    .filter((l) => !names.some((n) => l.includes(n)))
    .join('\n')
}

/** The diagnostics text (S4): versions, the check, settings and counts without names, the masked tails of the logs. */
async function buildDiagnostics(withRcloneLog: boolean): Promise<string> {
  const s = safety
  const logs = path.join(userData(), 'logs')
  const rcloneVersion = await Promise.race([
    daemon.rc<{ version?: unknown }>('core/version').then(
      (v) => String(v?.version ?? '?'),
      () => '(응답 없음)'
    ),
    sleep(5000).then(() => '(응답 없음)')
  ])
  let confNames: string[] = []
  try {
    confNames = s?.confPath ? confRemotes(readFileSync(s.confPath, 'utf8')) : []
  } catch {
    confNames = []
  }
  const t = transferQueue.state
  const byStatus = (list: { status: string }[]): string => {
    const n = new Map<string, number>()
    for (const x of list) n.set(x.status, (n.get(x.status) ?? 0) + 1)
    return [...n].map(([k, v]) => `${k} ${v}`).join(', ') || '없음'
  }
  const thumbsNow = await thumbStore?.stats().catch(() => null)
  const idx = indexService.status()
  const fav = favorites()
  const counts: [string, string][] = [
    ['즐겨찾기', `폴더 ${fav.folders.length}개, 항목 ${fav.items.length}개${favStore().blockedBy() ? ' (파일을 읽지 못함)' : ''}`],
    ['숨긴 항목', `${hidden().items.length}개${hiddenStore().blockedBy() ? ' (파일을 읽지 못함)' : ''}`],
    ['받은 곳 기록', `${downloads().length}개`],
    ['전송 목록', `${t.batches.length}개 (${byStatus(t.batches)})${t.paused ? ', 일시정지' : ''}${t.held?.length ? `, 안전 모드로 멈춘 것 ${t.held.length}개` : ''}${t.unreadable ? ', 파일을 읽지 못함' : ''}`],
    ['지운 항목 기록', `${deletedLog.recent().items.length}개`],
    ['드라이브', `${xdrive.state.mounted ? '연결됨' : '연결 안 됨'}, 올라갈 것 ${xdrive.pending()}개, 끊긴 복사 ${xdrive.state.interrupted.length}개`],
    ['MEGA 옮기기', `${queue.state.phase}, 항목 ${queue.state.items.length}개 (${byStatus(queue.state.items)})`],
    ['검증 결과', `${verifier.state.results.length}개`],
    ['검색 색인', idx.state === 'ready' || idx.state === 'building' ? `${idx.state} ${idx.count}개` : idx.state],
    ['썸네일', thumbsNow ? `${thumbsNow.count}개, ${Math.round(thumbsNow.bytes / 1024 ** 2)}MB` : '알 수 없음'],
    ['백업', s ? `${s.backups.info().count}개, rclone 설정 사본 ${s.backups.info().rcloneConfCopies}개` : '알 수 없음'],
    ['끊긴 옮기기', s?.move ? `${s.move.paths.length}개 중 ${s.move.done}개 완료` : '없음'],
    ['예상하지 못한 오류', `${s?.state().unexpected?.count ?? 0}번`],
    // v13.9: the place as its kind and drive letter only (never the path), and the limits.
    [
      '재생 캐시',
      `${placeWords(rcloneCacheDir, cacheRunRoot !== null)}${cacheFellBack ? ' (고른 위치를 쓸 수 없어 대신함)' : ''}, 최대 ${cacheMaxGB(settings) ? `${cacheMaxGB(settings)}GB` : '제한 없음'}, 보관 ${cacheMaxAge(settings)}`
    ],
    ['디스크', diskGuard ? `${diskGuard.now.level} (${diskGuard.now.drive ?? '?'})` : '알 수 없음'],
    // v13.7: job counts and the tool's check only (never a name, a path or anything about a password).
    [
      '압축 풀기',
      extractJobs && sevenZip
        ? `작업 ${Object.entries(extractJobs.counts()).map(([status, n]) => `${status} ${n}`).join(', ') || '없음'}, 도구 확인 ${{ ok: '정상', changed: '바뀜', missing: '없음', unchecked: '아직 안 함' }[sevenZip.verdict]}`
        : '알 수 없음'
    ]
  ]
  return diagnosticsText({
    at: Date.now(),
    versions: [
      ['앱', `${app.getVersion()} (빌드 ${buildId()})`],
      ['Electron', process.versions.electron ?? '?'],
      ['Chromium', process.versions.chrome ?? '?'],
      ['Node', process.versions.node],
      ['Windows', os.release()],
      ['rclone', rcloneVersion],
      ['WinFsp', setup.winfspInstalled() ? '설치됨' : '없음']
    ],
    safeMode: s?.safeMode ?? { on: false },
    runs: s?.marker.runs ?? [],
    check: s?.state().check ?? null,
    settings,
    // v13.7: the saved archive passwords' file is left out of the diagnostics altogether (design "Saved passwords").
    files: scanStateFiles(userData()).filter((f) => f.name !== PASSWORDS_FILE),
    counts,
    appLog: readTail(path.join(logs, 'app.log'), 256 * 1024),
    crashLog: readTail(crashLogPath(), 256 * 1024),
    ...(withRcloneLog ? { rcloneLog: withoutHiddenLines(readTail(logPath(), RCLONE_LOG_LINES * 1024)) } : {}),
    mask: {
      vocab: appWords(),
      remotes: [...new Set([settings.sourceRemote, settings.driveRemote, settings.vaultRemote, ...confNames])],
      keep: channelNames,
      names: knownNames()
    }
  })
}

/** The same for every window. */
function webPreferences(): Electron.WebPreferences {
  return {
    preload: path.join(__dirname, '../preload/index.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    // The zoom from the first paint (zoomWindow re-applies it after every load and on a change).
    zoomFactor: uiPrefs().zoom / 100
  }
}

/**
 * Windows asks every window whether the session may end (shutdown, restart, log-off). With work under way the app
 * asks Windows to wait, and shows the transfer window: Windows then lets the user cancel or end anyway, and it
 * shows that choice only for an app that has a visible window (spec 5.8). The pending deletes are dropped at that
 * moment: Windows never says when the user cancels the shutdown, so holding them could never end. Nothing is done
 * at 'session-end': the state is always saved.
 */
function delayShutdownWhileBusy(w: BrowserWindow): void {
  w.on('query-session-end', (e) => {
    try {
      // Measured before the deletes are dropped: they count as work under way.
      if (!isBusy(work())) return
      e.preventDefault()
      pendingDeletes.cancelAll()
      openTransferWindow()
      appLog('PC 종료를 미뤄 달라고 요청함 (진행 중인 일 있음)')
    } catch {
      /* the session ends as Windows wants */
    }
  })
}

/** v13.16: the main window has no title bar of its own: the page's top row is it, with Windows' own controls over its right end. */
const TITLEBAR_PX = 40
function titleBarOverlay(): { color: string; symbolColor: string; height: number } {
  // Transparent: the page shows through. The height follows the zoom, as the row under it does.
  return { color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#e5e8ee' : '#1b2230', height: Math.round((TITLEBAR_PX * uiPrefs().zoom) / 100) }
}
function applyTitleBar(): void {
  try {
    if (win && !win.isDestroyed()) win.setTitleBarOverlay(titleBarOverlay())
  } catch {
    /* the controls keep their last look */
  }
}
nativeTheme.on('updated', applyTitleBar)

function createWindow(show: boolean): void {
  const work = screen.getPrimaryDisplay().workArea
  const min = zoomedMin(MAIN_WINDOW, uiPrefs().zoom, work)
  win = new BrowserWindow({
    width: Math.min(Math.max(MAIN_WINDOW.width, min.minWidth), work.width),
    height: Math.min(Math.max(MAIN_WINDOW.height, min.minHeight), work.height),
    minWidth: min.minWidth,
    minHeight: min.minHeight,
    show,
    icon: appIcon,
    title: 'CloudVault',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlay(),
    webPreferences: webPreferences()
  })
  win.on('close', (e) => {
    if (quitting) return
    // Transfers and the mounted drive live in this process: keep running in the tray.
    e.preventDefault()
    win?.hide()
  })
  // The hidden files lock whenever the window is put away or its page is loaded anew (closing hides it).
  lockHidden()
  win.on('minimize', () => void lockHidden())
  win.on('hide', () => void lockHidden())
  // Something may have been hidden on another PC while the user was away.
  win.on('focus', () => {
    if (booted) hiddenSync.soon(60_000)
  })
  win.webContents.on('did-navigate', () => void lockHidden())
  delayShutdownWhileBusy(win)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  zoomWindow(win)
  const w = win
  const loadMain = (): void => {
    // A load cut off by the next one (a reload while loading) rejects: that is no failure of the app (v13.4).
    if (process.env.ELECTRON_RENDERER_URL) void w.loadURL(process.env.ELECTRON_RENDERER_URL).catch(loadFailed)
    else void w.loadFile(path.join(__dirname, '../renderer/index.html')).catch(loadFailed)
  }
  // v13.4 S2: a page that dies or hangs is loaded again (bounded), then a plain page with [다시 시도] / [문제 해결].
  guard(w, 'main', loadMain)
  // The end of the Windows session ends this run cleanly (nothing else is done then: the state is always saved).
  w.on('session-end', () => safety?.marker.ended())
  loadMain()
  windowUp = true
}

/** crash.log beside app.log. */
const crashLogPath = (): string => path.join(userData(), 'logs', 'crash.log')

/** v13.4 S2: the reload rules of one of the app's windows (safety/windowGuard.ts). Never throws. */
function guard(w: BrowserWindow, kind: WindowKind, load: () => void): void {
  try {
    guardWindow(w, {
      kind,
      load,
      quitting: () => quitting,
      log: appLog,
      gone: (reason) => appendBounded(crashLogPath(), crashEntry('renderer', new Error(`${kind} window page gone: ${reason}`), new Date())),
      // The heartbeat (sandbox review): a trivial script run on the page's own thread; a frozen page never answers it.
      ping: () => w.webContents.executeJavaScript('0'),
      troubleshoot: () => {
        openTroubleshoot()
        // The window that showed the plain page tries its own page again (the main window opens on the screen).
        load()
      }
    })
  } catch (e: any) {
    appLog(`창 지키기 설정 실패: ${String(e?.message ?? e)}`)
  }
}

/** Shows the main window on the troubleshooting part of the settings (it reads safety:state's startScreen). */
function openTroubleshoot(): void {
  safety?.setStartScreen('troubleshoot')
  showScreen('settings')
}

/** How long moves and resizes of the transfer and picker windows are gathered before their place is saved. */
const PLACE_SAVE_MS = 500

/**
 * Keeps where the user leaves window `w`: moves and resizes are gathered for PLACE_SAVE_MS, then `keep` puts the
 * place into the settings and they are saved; a move just before the window closes is saved as it closes. With
 * `userPlace`, only a place it accepts is kept. A failure is only logged, under `what`.
 */
function keepPlace(
  w: BrowserWindow,
  keep: (place: Bounds) => void,
  what: string,
  userPlace?: (place: Bounds) => boolean
): void {
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  const savePlace = (): void => {
    saveTimer = undefined
    try {
      // The place it has when it is neither minimized nor maximized.
      const place = w.getNormalBounds()
      if (userPlace && !userPlace(place)) return
      keep(place)
      saveSettings()
    } catch (e: any) {
      appLog(`${what} 위치 저장 실패: ${String(e?.message ?? e)}`)
    }
  }
  const placeChanged = (): void => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(savePlace, PLACE_SAVE_MS)
  }
  w.on('move', placeChanged)
  w.on('resize', placeChanged)
  w.on('close', () => {
    // A move just before closing is not lost.
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
      savePlace()
    }
  })
}

/** Loads the renderer's page into a second kind of window, told apart by `query` (`?window=…`). */
function loadPage(w: BrowserWindow, query: Record<string, string>): void {
  if (process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL)
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
    void w.loadURL(url.toString()).catch(loadFailed)
  } else {
    // v13.4: a load cut off by the next one (a reload while loading) rejects; nothing to do about it.
    void w.loadFile(path.join(__dirname, '../renderer/index.html'), { query }).catch(loadFailed)
  }
}

/**
 * A window's page did not load. One cut off by the next load (ERR_ABORTED: a reload while loading) is no failure;
 * anything else (a missing page file) is written to app.log, so that a blank window has a reason (review N4).
 */
function loadFailed(e: unknown): void {
  const code = (e as { code?: unknown } | null)?.code
  if (code === 'ERR_ABORTED') return
  appLog(`창 화면을 불러오지 못함: ${typeof code === 'string' ? code : errorLine(e)}`)
}

/**
 * Opens the transfer window, or brings it to the front (unless `inactive`: then one that is open is left as it
 * is). A new one opens where the user last left it, or at the default place; with `inactive` it does not take
 * the focus. Closing it closes only this window.
 */
function openTransferWindow(o?: { inactive?: boolean }): void {
  if (transferWin && !transferWin.isDestroyed()) {
    if (!o?.inactive) {
      transferWin.show()
      transferWin.focus()
    }
    return
  }
  const place = growPlace(
    placeTransferWindow(
      settings.transferWindow,
      screen.getAllDisplays().map((d) => d.workArea)
    ),
    TRANSFER_WINDOW
  )
  // Without a saved place the window opens on the primary display, the one growPlace grew it against.
  const shownOn =
    place.x !== undefined && place.y !== undefined
      ? screen.getDisplayNearestPoint({ x: place.x, y: place.y })
      : screen.getPrimaryDisplay()
  const min = zoomedMin(TRANSFER_WINDOW, uiPrefs().zoom, shownOn.workArea)
  const w = new BrowserWindow({
    ...place,
    minWidth: min.minWidth,
    minHeight: min.minHeight,
    show: false,
    icon: appIcon,
    title: 'CloudVault 전송',
    autoHideMenuBar: true,
    webPreferences: webPreferences()
  })
  transferWin = w
  keepPlace(
    w,
    (place) => {
      settings.transferWindow = place
    },
    '전송 창'
  )
  w.on('closed', () => {
    if (transferWin === w) transferWin = undefined
    try {
      // Closed during an activity: not opened by itself again until that activity is over.
      if (transferActive()) closedThisBurst = true
    } catch {
      /* the window is closed either way */
    }
  })
  // The user came to the window: its taskbar button stops flashing (a batch that asks started it).
  w.on('focus', () => attention?.focused())
  delayShutdownWhileBusy(w)
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  zoomWindow(w)
  guard(w, 'transfers', () => loadPage(w, { window: 'transfers' }))
  loadPage(w, { window: 'transfers' })
  if (o?.inactive) w.showInactive()
  else w.show()
}

/**
 * Puts the transfer window on screen in front of the other windows without giving it the keyboard focus (a batch
 * asks, v12.3): whatever the user is typing elsewhere goes on going there. A window that is closed is opened, a hidden
 * or minimized one is shown again (showInactive: SW_SHOWNOACTIVATE, which also brings a minimized window back), and one
 * that other windows cover is raised by making it 'always on top' for a moment: Windows grants that to a window that
 * is not the active one, and taking it back leaves the window in front of the ordinary ones. Never focus(), show() or
 * restore(): each of them would make it the active window.
 */
function showTransferWindowQuietly(): void {
  if (!transferWin || transferWin.isDestroyed()) openTransferWindow({ inactive: true })
  const w = transferWin
  // Already the window the user is in: nothing to bring anywhere.
  if (!w || w.isDestroyed() || w.isFocused()) return
  if (!w.isVisible() || w.isMinimized()) w.showInactive()
  // At the 'screen-saver' level: the default level puts the window only as high as the taskbar, which Windows lowers
  // under the other windows while a full-screen window covers the display (seen in the v12.3 check: the plain call
  // left the window under six others and isAlwaysOnTop() stayed false).
  w.setAlwaysOnTop(true, 'screen-saver')
  w.setAlwaysOnTop(false)
}

/** Starts or stops the flashing of the transfer window's taskbar button. A window that has the focus is not flashed. */
function flashTransferWindow(on: boolean): void {
  const w = transferWin
  if (!w || w.isDestroyed()) return
  if (on && w.isFocused()) return
  w.flashFrame(on)
}

function showWindow(): void {
  if (!win || win.isDestroyed()) createWindow(true)
  else {
    // A minimised window is brought back, not only shown (v13.8).
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
}

/** How long after it is shown a picker window that did not get the focus starts flashing its taskbar button. */
const FLASH_CHECK_MS = 100

/**
 * Opens the '올릴 곳 고르기' window of request `id` (spec 5): one per request, where the user last left one (each
 * further open one offset a little), and in front at once since the user has just asked for it in Explorer; when
 * Windows does not let it come forward, its taskbar button flashes. Not work under way: Windows' shutdown question is
 * not put off for it (spec 7). Closing it drops the request, its fs string and its count.
 */
function openPickerWindow(id: string): void {
  const primary = screen.getPrimaryDisplay()
  const displays = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea)
  const place = growPlace(placePickerWindow(settings.pickerWindow, displays, pickers.size), PICKER_WINDOW)
  const min = zoomedMin(PICKER_WINDOW, uiPrefs().zoom, screen.getDisplayNearestPoint({ x: place.x ?? primary.workArea.x, y: place.y ?? primary.workArea.y }).workArea)
  const w = new BrowserWindow({
    ...place,
    minWidth: min.minWidth,
    minHeight: min.minHeight,
    show: false,
    icon: appIcon,
    title: 'CloudVault — 올릴 곳 고르기',
    autoHideMenuBar: true,
    webPreferences: webPreferences()
  })
  pickers.set(id, { win: w })
  // Windows moves and resizes a window while it shows it: only a place other than where this one opened (or the last
  // one kept from it) is the user's. Kept, the place of a picker opened offset beside another would become the kept
  // place, and the next ones would creep on.
  let last: Bounds = w.getNormalBounds()
  keepPlace(
    w,
    (place) => {
      settings.pickerWindow = place
    },
    '올릴 곳 고르기 창',
    (place) => {
      if (!pickerPlaceChanged(last, place)) return false
      last = place
      return true
    }
  )
  w.on('closed', () => {
    // A listing or a count that ends later finds no entry: what it brings is dropped.
    if (pickers.get(id)?.win === w) pickers.delete(id)
    requests.drop(id)
  })
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  zoomWindow(w)
  guard(w, 'picker', () => loadPage(w, { window: 'picker', id }))
  loadPage(w, { window: 'picker', id })
  w.show()
  w.focus()
  setTimeout(() => {
    try {
      if (!w.isDestroyed() && !w.isFocused()) w.flashFrame(true)
    } catch {
      /* only a hint */
    }
  }, FLASH_CHECK_MS)
}

/** Closes the picker window of request `id`, if one is open. */
function closePicker(id: string): void {
  const w = pickers.get(id)?.win
  if (w && !w.isDestroyed()) w.close()
}

/**
 * Takes the list file of a right-click request (spec 4): reads it (which removes it), sets aside what can not be
 * uploaded and opens the request's picker window; when nothing is left and nothing was set aside there is nothing to
 * show. Runs on the UI thread and does nothing slow there; a list that can not be read is told by a dialog that is not
 * waited for. Never throws.
 */
function receiveUploadList(file: string): void {
  // Before boot() has read the settings: it takes the list right after.
  if (!uploadsOpen) {
    waitingLists.push(file)
    return
  }
  let raw: string[]
  try {
    raw = readUploadList(file, inboxDir())
  } catch (e: any) {
    const message = e?.message === LIST_TOO_BIG ? LIST_TOO_BIG : LIST_UNREADABLE
    appLog(`우클릭 목록 읽기 실패: ${message}`)
    if (!quitting) void dialog.showMessageBox({ type: 'warning', title: 'CloudVault', message })
    return
  }
  appLog(`우클릭 요청 ${raw.length}개 받음`)
  // While the app quits a request is dropped (spec 7): its list file is gone already.
  if (quitting) return
  const prepared = prepareUploadPaths(raw, settings.mountPoint)
  const note = preparedNote(prepared)
  if (prepared.paths.length === 0 && note === undefined) return
  const req = requests.add(prepared.paths, note, Date.now(), randomUUID)
  try {
    openPickerWindow(req.id)
  } catch (e: any) {
    requests.drop(req.id)
    appLog(`올릴 곳 고르기 창 열기 실패: ${String(e?.message ?? e)}`)
  }
}

/** Whether a failed start loses right-click requests: waiting in a picker window, or not read yet. */
const requestsLost = (): boolean => requests.ids().length > 0 || waitingLists.length > 0 || (!!launch && !uploadsOpen)

type ScreenId = Events['app:navigate']['screen']

/** Opens the window on `screen` (the tray menu, a clicked notification). */
function showScreen(screen: ScreenId): void {
  showWindow()
  send('app:navigate', { screen })
}

/** v13.8: the main window on the vault screen at `folder` (a vault path; checked by the caller). */
function showVaultFolder(folder: string, select: string[] = [], noneLanded = false): void {
  showWindow()
  send('app:navigate', select.length > 0 ? { screen: 'vault', folder, select } : noneLanded ? { screen: 'vault', folder, noneLanded: true } : { screen: 'vault', folder })
}

/**
 * v13.11: an upload batch's (`id`) or an extract job's (`extract`) folder and the top items it really put there (review
 * S1: landed only), as recorded by main; only items directly in the folder. Throws when there is no such row.
 */
function rowFocus(a: unknown): { folder: string; items: string[] } {
  const ask = a as { id?: unknown; extract?: unknown } | null
  let folder: string
  let items: string[]
  if (typeof ask?.extract === 'string') {
    const j = extractJobs?.list().find((x) => x.id === ask.extract)
    if (!j) throw new Error(DOWNLOAD_GONE)
    folder = j.folder
    items = extractTops(j, transferQueue.state.batches)
  } else {
    const b = transferQueue.state.batches.find((x) => x.id === ask?.id)
    if (!b || b.direction !== 'up') throw new Error(DOWNLOAD_GONE)
    folder = b.target
    items = batchTops(b)
  }
  folder = folder.replace(/^\/+|\/+$/g, '')
  if (!isVaultPath(folder)) throw new Error(BAD_VAULT_PATH)
  return { folder, items: items.map((p) => itemIn(folder, p)).filter((p): p is string => p !== null) }
}

/** v13.11: `item` when it is a vault path directly inside `folder` (as the window sent it), else null. */
function itemIn(folder: string, item: unknown): string | null {
  if (!isVaultPath(item) || item === '') return null
  const p = item.replace(/^\/+|\/+$/g, '')
  const cut = p.lastIndexOf('/')
  return (cut < 0 ? '' : p.slice(0, cut)) === folder.replace(/^\/+|\/+$/g, '') && cut < p.length - 1 ? p : null
}

/** The notifications on show (the last 20): held so that a click a while later still reaches its handler. */
const shownNotices = new KeptRecent<Notification>(20)

/** Holds `n` until it is clicked or closed. */
function keepNotice(n: Notification): void {
  const drop = shownNotices.keep(n)
  n.once('click', drop)
  n.once('close', drop)
}

/**
 * A notification that opens `target` when clicked: a screen of the main window, or the transfer window. Nothing may
 * throw out of here: the callers are the transfer queue, the X: watcher and their listeners, and a notification
 * that can not be shown is not their failure.
 */
function toast(text: () => { title: string; body: string }, target: ScreenId | 'transfer-window'): void {
  try {
    if (!Notification.isSupported()) return
    const { title, body } = text()
    if (!title) return
    const n = new Notification({ title, body })
    keepNotice(n)
    n.on('click', () => {
      try {
        if (target === 'transfer-window') openTransferWindow()
        else showScreen(target)
      } catch {
        /* nothing opens this time */
      }
    })
    n.show()
  } catch {
    /* no notification this time */
  }
}

/**
 * A connect of X: that the user did not start (at start, after rclone came back) failed: the reason goes to app.log
 * (its sentences hold no names from the cache, see cacheFailure) and, as the screen would show it, to a notification.
 */
function connectFailed(what: string, e: unknown): void {
  const reason = String((e as { message?: unknown } | null | undefined)?.message ?? e)
  appLog(`${what}: ${reason}`)
  toast(() => ({ title: driveTitle(driveLetter(settings.mountPoint)), body: reason }), 'transfer-window')
}

/**
 * A power-save blocker with its own id, apart from the migration's and from each other's: while told `true`, the PC
 * does not go to sleep by itself. Started once however often it is told so, stopped at the first `false`.
 */
function awakeKeeper(): (awake: boolean) => void {
  let id: number | undefined
  return (awake) => {
    if (awake && id === undefined) id = powerSaveBlocker.start('prevent-app-suspension')
    if (!awake && id !== undefined) {
      powerSaveBlocker.stop(id)
      id = undefined
    }
  }
}

/** The transfer queue's: an upload of hours must not stop because the PC went to sleep. */
const keepAwakeForTransfers = awakeKeeper()
/** X:'s: while files are copied in, wait or upload (spec 5.1). */
const keepAwakeForXDrive = awakeKeeper()
/** A run of the bin (restore, delete for good, empty), while it goes (spec 4.3). */
const keepAwakeForRestore = awakeKeeper()
/** v13.7: an archive job before its upload (receiving, extracting), while it works. */
const keepAwakeForExtract = awakeKeeper()

/** The quit question that is open (and the shutdown it may lead to), shared by every '종료' meanwhile. */
let quitQuestion: Promise<void> | undefined

/**
 * The tray's '종료': with work under way, asks first what the user wants (spec 5.8). One question at a time: a
 * '종료' while it is open gets the same promise, so it opens no second dialog and neither holds nor releases the
 * deletes again. Cleared when the question is over, however it ends, so quitting can never stay disabled.
 */
function quitAsked(): Promise<void> {
  quitQuestion ??= askToQuit().finally(() => {
    quitQuestion = undefined
  })
  return quitQuestion
}

async function askToQuit(): Promise<void> {
  // The question promises that the pending deletes are dropped: none may be sent while it is open.
  pendingDeletes.hold()
  try {
    // So that a file closed in the last seconds is counted as waiting.
    await lookAtDriveNow()
    const w = work()
    if (isBusy(w)) {
      const r = await dialog.showMessageBox({
        type: 'warning',
        title: 'CloudVault 종료',
        message: '아직 진행 중인 일이 있습니다.',
        detail: quitLines(w, driveLetter(settings.mountPoint)).join('\n'),
        // Ordinary buttons in the spec's order; Enter and Esc both mean '취소'.
        buttons: ['그래도 끄기', '취소'],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      })
      // Only '그래도 끄기' quits; the deletes go on with the time they had left.
      if (r.response !== 0) {
        pendingDeletes.release()
        return
      }
    }
  } catch (e: any) {
    // Taken as '취소': the app keeps running and the deletes go on.
    appLog(`종료 전 확인 실패: ${String(e?.message ?? e)}`)
    pendingDeletes.release()
    return
  }
  // shutdown() drops the held deletes first.
  await shutdown()
}

/** 낮은 버전으로 가기 전의 백업. 새 사유를 만들면 옛 버전이 그 백업을 읽지 못하므로 'manual' 로 둔다. */
const backupBeforeDowngrade = (): unknown => safety?.backups.make('manual')

/**
 * v13.20: [지금 다시 시작해 업데이트]. 진행 중인 일이 있으면 먼저 묻고(‘그래도 끄기’와 같은 뜻: 답하지 않으면 취소),
 * 확인된 때에만 앱을 끈다 — shutdown() 이 앱이 끝난 뒤 도우미에게 설치 파일을 넘긴다. 앱을 실제로 끝내면
 * 이 함수는 돌아오지 않는다(프로세스가 끝난다).
 */
async function installUpdateAndRestart(): Promise<void> {
  const file = updater?.installerPath() ?? null
  if (updater === undefined || file === null) throw new Error(UPDATE_TEXT.notReady)
  if (!app.isPackaged) throw new Error(UPDATE_TEXT.packagedOnly)
  pendingDeletes.hold()
  try {
    await lookAtDriveNow()
    const w = work()
    if (isBusy(w)) {
      const r = await dialog.showMessageBox({
        type: 'warning',
        title: 'CloudVault 업데이트',
        message: '아직 진행 중인 일이 있습니다.',
        detail: `업데이트를 설치하려면 앱을 껐다 켜야 합니다. 진행 중인 일은 끊길 수 있습니다.\n${quitLines(w, driveLetter(settings.mountPoint)).join('\n')}`,
        buttons: ['지금 다시 시작', '취소'],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      })
      if (r.response !== 0) {
        pendingDeletes.release()
        return
      }
    }
  } catch (e) {
    appLog(`업데이트 설치 전 확인 실패: ${failureText(e)}`)
    pendingDeletes.release()
    return
  }
  if (!updater.mayInstall(backupBeforeDowngrade)) {
    pendingDeletes.release()
    throw new Error(UPDATE_TEXT.noBackup)
  }
  updateInstall = { file, relaunch: true }
  // v13.25: 어느 한 줄이 던져도 shutdown()(도우미 넘기기·앱 끝내기)까지는 반드시 간다.
  attemptSync('update.markInstalling', () => {
    updater!.markInstalling()
  }, appLog)
  let tag = '새 버전'
  attemptSync('update.latestTag', () => {
    tag = updater?.state().latest?.tag ?? '새 버전'
  }, appLog)
  appLog(`업데이트 설치: ${tag} — 앱을 끝낸 뒤 설치하고 다시 시작`)
  await shutdown()
}

/** How long a failed speed-limit apply waits before its one more try. */
const LIMIT_RETRY_MS = 5000

/**
 * rclone keeps no speed limit of its own: the saved one is applied each time rclone has started. A failure is
 * tried once more a little later, so that rclone does not run unlimited while the screen shows a limit.
 */
function applyTransferLimits(retry = true): void {
  void applyBwLimit(daemon.rc, effectiveLimits(transferQueue.state)).catch((e: any) => {
    appLog(`전송 속도 제한 적용 실패${retry ? ' (잠시 뒤 다시 시도)' : ''}: ${String(e?.message ?? e)}`)
    if (retry && !quitting) setTimeout(() => applyTransferLimits(false), LIMIT_RETRY_MS)
  })
}

/** The longest one step of quitting waits on an rc call that has no time limit of its own. */
const SHUTDOWN_STEP_MS = 5000
/** v13.9 review M4: how long quitting waits for a running cache action to reach its safe point. */
const CACHE_QUIT_WAIT_MS = 60_000

/**
 * v13.25: app.exit(0) 이 끝내지 못했거나 던졌을 때, 이만큼 기다려도 프로세스가 살아 있으면 강제로 끝낸다.
 * 설치 도우미는 이 PID 가 사라지기를 기다리므로, 앱이 살아남으면 설치가 시작되지 않는다.
 */
const EXIT_WATCHDOG_MS = 8000

/** 프로세스를 곧바로 끝낸다(Electron 의 process.exit 은 app.exit 으로 바뀌어 있어 정말로 끝내는 쪽을 쓴다). */
function forceExit(code: number): boolean {
  try {
    const really = (process as unknown as { reallyExit?: (c: number) => void }).reallyExit
    if (typeof really === 'function') {
      really.call(process, code)
      return true
    }
  } catch {
    /* 아래 */
  }
  try {
    // reallyExit 이 없는 실행기에서도 이 프로세스만은 확실히 끝낸다.
    process.kill(process.pid, 'SIGKILL')
    return true
  } catch {
    return false
  }
}

/**
 * v13.25: 모든 정리 단계를 격리한다. v13.23 에서 [지금 다시 시작해 업데이트] 가 `update:install 실패` 만 남기고
 * install.log 조차 만들지 못한 것은, 이 함수의 어느 정리 단계가 던진 예외가 여기서 전체를 끝내
 * spawnInstaller() 와 app.exit(0) 에 이르지 못했기 때문이다. 이제 어느 단계가 동기로 던지든, 비동기로 거부하든,
 * 제때 끝나지 않든 실패를 한 줄 기록하고 다음 단계로 간다 — 그리고 마지막의 도우미 넘기기와 앱 끝내기까지
 * 반드시 도달한다.
 */
async function shutdown(): Promise<void> {
  const log: ShutdownLog = (line) => appLog(line)
  const steps: QuitStep[] = [
    { name: 'warm.reset', run: () => warm.reset() },
    { name: 'thumbs.dropAll', run: () => thumbs?.dropAll() },
    { name: 'thumbWorkers.closeAll', run: () => thumbWorkers?.closeAll() },
    { name: 'thumbDecoder.closeAll', run: () => thumbDecoder?.closeAll() },
    { name: 'thumbVideo.close', run: () => thumbVideo?.close() },
    { name: 'liteBatch.stop', run: () => liteBatch?.stop() },
    { name: 'liteCleanup.stop', run: () => liteCleanup?.stop() },
    { name: 'liteCopyService.close', run: () => liteCopyService?.close() },
    { name: 'dropMotion', run: () => dropMotion() },
    { name: 'motionProxy.close', run: () => motionProxy.close() },
    { name: 'thumbFetcher.close', run: () => thumbFetcher?.close() },
    // The picker windows and their requests are not work under way: they simply go (spec 7).
    { name: 'pickers.close', run: () => { for (const id of [...pickers.keys()]) closePicker(id) } },
    { name: 'requests.dropAll', run: () => requests.dropAll() },
    // Quitting drops the deletes not sent yet: they are never sent (spec 5.5).
    { name: 'pendingDeletes.cancelAll', run: () => pendingDeletes.cancelAll() }
  ]
  // Everything below can wait on the outside (rclone, a running job): each gets its own limit and never stops the next.
  quitting = true
  // v13.9 review M4: a cache action ends at a safe point once quitting is set (it starts and mounts nothing more, removes
  // nothing more); rclone is stopped below only after it has ended — 1 minute at most.
  if (cacheRun) {
    appLog('종료: 재생 캐시 작업이 멈추기를 기다림')
    steps.push({ name: 'cacheRun', run: () => cacheRun, ms: CACHE_QUIT_WAIT_MS })
  }
  // v13.7: an archive job ends where it is (7-Zip ended, the download's job stopped); the next start says it was cut.
  steps.push({ name: 'extractJobs.shutdown', run: () => extractJobs?.shutdown(), ms: SHUTDOWN_STEP_MS })
  // No reminder of an unanswered question is given any more (it never throws).
  steps.push({ name: 'attention.stop', run: () => attention?.stop() })
  // Writes how many X: files are left, for the next start.
  steps.push({ name: 'xdrive.stop', run: () => xdrive?.stop() })
  // A run of the bin takes no further item; the ones under way get 5 s to end. A reading of it is ended.
  steps.push({ name: 'binListStop.abort', run: () => binListStop?.abort() })
  steps.push({ name: 'bin.stop', run: () => bin?.stop(), ms: 5000 })
  // A delete already being sent ends (and is logged) before rclone is stopped; like the transfer queue, 5 s at most.
  steps.push({ name: 'pendingDeletes.idle', run: () => pendingDeletes.idle(), ms: 5000 })
  // A build of the name index is stopped (its list job too) and a changed index is saved: 3 s at most. After the deletes
  // above, so that a delete that ends meanwhile is in the saved index.
  steps.push({ name: 'indexService.stop', run: () => indexService?.stop(), ms: 3000 })
  // Pausing the migration waits on rc calls, which have no time limit: 5 s at most, then the next step. v13.4 review S4:
  // a migration our hold kept back, or one that only waits for its quota when we restart the app, keeps its saved
  // phase (pausing a queue that is not looping saves 'paused', and it would not resume by itself any more).
  let pauseMigration = false
  attemptSync(
    'migration.pauseCheck',
    () => {
      pauseMigration = !!queue && pauseMigrationAtQuit({ phase: queue.state.phase, held: migrationHeld, ourRestart: relaunchArgs !== null })
    },
    log
  )
  if (pauseMigration) steps.push({ name: 'queue.pause', run: () => queue.pause(), ms: SHUTDOWN_STEP_MS })
  // An rc call has no time limit, and one the transfer queue waits on must not keep the app from closing.
  steps.push({ name: 'transferQueue.stop', run: () => transferQueue?.stop(), ms: 5000 })
  // Downloads queued in MEGA's client would otherwise keep filling the staging folder after we are gone.
  if (settings.fastMode) steps.push({ name: 'megacmd.cancelAll', run: () => megacmd.cancelAll() })
  // A hung rclone answers neither this nor core/quit: each waits 5 s at most, and daemon.stop() kills what is left.
  steps.push({ name: 'daemon.unmountAll', run: () => daemon?.rc?.('mount/unmountall'), ms: SHUTDOWN_STEP_MS })
  // final: nothing started after this (a recovery or a cache action still under way) launches rclone again.
  steps.push({ name: 'daemon.stop', run: () => daemon?.stop({ final: true }) })
  steps.push({ name: 'diskGuard.stop', run: () => diskGuard?.stop() })
  // v13.4 S2: a clean quit (the start marker of this run is cleared; a restart the user asked for is one too).
  steps.push({ name: 'safety.marker.ended', run: () => safety?.marker.ended() })

  await runSteps(steps, log)

  // ---- v13.20: a ready update is installed after this process has ended — a helper waits for it, runs the installer
  // silently (in place; user data stays) and starts the app again when the restart was asked for now. A restart for
  // another reason (safe mode, a restore) keeps the ready file for the next quit instead. This last part runs whatever
  // happened above, and each call in it is isolated too.
  let installing: { file: string; relaunch: boolean } | null = updateInstall
  updateInstall = null
  attemptSync(
    'update.chooseInstaller',
    () => {
      if (installing === null && relaunchArgs === null && app.isPackaged && updater?.readyToInstallOnQuit() === true) {
        const file = updater.installerPath()
        if (file !== null && updater.mayInstall(backupBeforeDowngrade)) installing = { file, relaunch: false }
      }
    },
    log
  )
  // v13.23: 도우미는 `%LOCALAPPDATA%\cloudvault-updater\install.log` 에 비밀 없는 진행 기록을 남긴다(같은 폴더의
  // pending·다운로드 파일 옆). '지금 다시 시작해 업데이트' 는 relaunch: true — 설치가 끝나면 앱을 다시 띄운다.
  let spawned = false
  if (installing !== null) {
    const plan: { file: string; relaunch: boolean } = installing
    attemptSync(
      'update.spawnInstaller',
      () => {
        spawned = spawnInstaller({
          pid: process.pid,
          installer: plan.file,
          pendingFile: path.join(updaterDir(), 'pending'),
          logFile: path.join(updaterDir(), 'install.log'),
          exePath: process.execPath,
          relaunch: plan.relaunch,
          version: updater?.state().latest?.version ?? ''
        })
      },
      log
    )
  }
  if (spawned) appLog(`업데이트: 앱이 끝난 뒤 ${installing?.relaunch ? '설치하고 다시 시작' : '설치'}하도록 넘김`)
  else if (relaunchArgs !== null) {
    const args = relaunchArgs
    attemptSync('app.relaunch', () => app.relaunch({ args: relaunchArgv(process.argv, app.isPackaged, args) }), log)
  }

  // v13.25: ending the process is the last, guarded step. app.exit(0) 은 Electron 을 정상적으로 닫는 길이라 이 함수가
  // 돌아온 뒤에도 잠시 살아 있는데, 그것이 던지거나 끝내지 못하면 앱이 살아남아 도우미가 영영 기다린다. 그때를 위한
  // 마지막 수단으로 강제 종료와 지킴 타이머를 둔다.
  let exitCalled = false
  attemptSync(
    'app.exit',
    () => {
      app.exit(0)
      exitCalled = true
    },
    log
  )
  if (!exitCalled && forceExit(0)) return
  const watchdog = setTimeout(() => {
    forceExit(0)
  }, EXIT_WATCHDOG_MS)
  watchdog.unref?.()
}

/** v13.4: set when the user asked for a restart (safe / normal mode, a restore): shutdown() starts the app again. */
let relaunchArgs: string[] | null = null


/** Quits as the tray's 종료 does (without its question: the caller checked that nothing is cut) and starts again. */
function restartApp(args: string[]): void {
  relaunchArgs = args
  appLog(`앱 다시 시작 (${args.length ? args.join(' ') : '보통'})`)
  void shutdown()
}

/** rclone is up again after it went away: the speed limit is applied again, the drive connected again if it was wanted. */
function rcloneCameBack(): void {
  applyTransferLimits()
  // X: went away with rclone: connected again (through the look for interrupted copies) if it was wanted.
  if (driveWanted) void connectDrive().catch((e: unknown) => connectFailed('X: 다시 연결 실패', e))
}

/**
 * Which build runs (v13.4 S1: the first start of another one makes a backup set): a hash of the app's own bundles. The
 * version alone stays 0.1.0 across builds.
 */
function buildId(): string {
  const h = createHash('sha256')
  for (const f of [__filename, path.join(__dirname, '../preload/index.js'), path.join(__dirname, '../renderer/index.html')]) {
    try {
      h.update(readFileSync(f))
    } catch {
      h.update(f)
    }
  }
  return h.digest('hex').slice(0, 12)
}

async function boot(): Promise<void> {
  // Only processes older than this start are leftovers of a crash (a check of this run may already be live).
  const bootStartedAt = Date.now()
  mkdirSync(path.dirname(logPath()), { recursive: true })
  hideImagesInOldLogs(path.dirname(logPath()))
  // v13.4: before anything reads the profile — the start marker and the safe-mode decision, a restore asked for in the
  // last run, the look at the state files and the self-heal of the harmless ones (safety/service.ts early()).
  try {
    safety = new SafetyService({
      profile: userData(),
      argv: process.argv,
      appVersion: app.getVersion(),
      build: buildId(),
      log: appLog,
      emit: (s) => send('safety:changed', s),
      toast: (title, body) => toast(() => ({ title, body }), 'settings')
    })
    safety.early()
  } catch (e: any) {
    // The safety nets must never keep the app from starting.
    appLog(`안전장치 시작 실패: ${errorLine(e)}`)
  }
  // After early(): a broken settings.json has been put back from a backup there, when one had it. Still broken: the
  // defaults in memory, and the file is not written over until the user changes a setting (sandbox review FAIL 2).
  const read = readSettings(settingsPath(), DEFAULT_SETTINGS)
  settings = read.value
  settingsHeld = read.state === 'broken'
  if (settingsHeld) appLog('설정 파일을 읽지 못해 기본 설정으로 시작 (파일은 그대로 둠)')
  settingsRead = true
  if (previewsOffAsked) turnPreviewsOff()
  nativeTheme.themeSource = uiPrefs().theme
  // Before rclone is started (that can take a minute): a start from Explorer shows its picker window at once, at
  // '준비 중…' (spec 4).
  registerUploadIpc()
  const stale = clearStaleInbox(inboxDir(), Date.now())
  if (stale > 0) appLog(`오래된 우클릭 목록 ${stale}개 지움`)
  uploadsOpen = true
  if (launch) receiveUploadList(launch.uploadList)
  for (const file of waitingLists.splice(0)) receiveUploadList(file)
  // v13.9 A: the playback cache's place for this run. A saved place that can not be used falls back to rclone's own
  // for this run (said once in the settings card and the start check); the start never waits on it.
  const place = await startPlace(settings, (root) => usableRootTimed(root))
  cacheRunRoot = place.root
  cacheFellBack = place.fellBack
  if (place.fellBack) appLog('재생 캐시: 고른 위치를 쓸 수 없어 이번에는 기본 위치를 씀')
  // v13 B3: the Drive pacer of the performance level. It is the daemon's for as long as the app runs (a restart of
  // rclone keeps it): a change of the level shows at the next start of the app, as the setting's text says.
  const pacerEnv = daemonPacerEnv(uiPrefs().perf)
  daemon = new RcloneDaemon({
    logFile: logPath(),
    // v13.9 A: the cache's place and limits are read at every launch (a change restarts rclone with them).
    env: () => ({ ...pacerEnv, ...cacheEnvNow() }),
    // The end of the stderr of an rclone that ended before it answered (it never reached its own log).
    log: appLog,
    onSlow: rcloneSlow,
    onExit: () => {
      // v13.4 S6: a move under way now keeps its journal (it is offered again once it has ended).
      rcloneGeneration++
      // v13.5 W2: a new rclone has a new, empty drive cache.
      warm.reset()
      // v13.9 review S7: not while a cache action runs (it stops and starts rclone itself, and recovers after it when
      // rclone is not running), and not beside a recovery under way.
      if (restartOnExit({ quitting, cacheActing, recovering: rcloneRecovering })) {
        appLog('rclone 이 끝나 다시 시작합니다')
        rcloneRecovering = true
        void daemon.keepStarting(() => quitting).then((up) => {
          rcloneRecovering = false
          if (!up) return
          rcloneCameBack()
        })
      }
    }
  })
  await daemon.start()
  // v13.4 review S3: the start was given up meanwhile (the start-up dialog is open): nothing more starts.
  if (startAbandoned) return
  // v13.4 S1: where rclone keeps its config (a backup set holds it), then the start's set when one is due — before any
  // store below reads its file.
  try {
    const paths = await Promise.race([daemon.rc<{ config?: unknown; cache?: unknown }>('config/paths'), sleep(5000).then(() => null)])
    if (typeof paths?.cache === 'string') rcloneCacheDir = paths.cache
    safety?.afterRclone(typeof paths?.config === 'string' ? paths.config : null)
  } catch (e: any) {
    appLog(`시작 백업 실패: ${errorLine(e)}`)
  }
  // From here to the window, the queues and the drive nothing waits: this is the last place the start can be given up.
  if (startAbandoned) return

  xdrive = new XDriveWatcher({
    rc: () => daemon.rc,
    vaultRemote: settings.vaultRemote,
    mountPoint: () => settings.mountPoint,
    statePath: path.join(userData(), 'xdrive.json'),
    copying: copyingLooker(),
    cacheElsewhere: () => cacheFellBack,
    log: appLog,
    notify: (n) => toast(() => xdriveNoticeText(n, driveLetter(settings.mountPoint)), 'transfer-window')
  })
  xdrive.on('update', (s) => {
    send('xdrive:update', s)
    if (!s.mounted) {
      thumbs?.dropAll()
      // v13.5 W2: the drive is gone, and with it everything it had listed.
      warm.reset()
    }
    try {
      // A file X: just uploaded is shown in the listing at once, once per upload (spec 4).
      for (const f of s.recent) {
        if (f.result !== 'uploaded') continue
        const key = `${f.at}|${f.path}`
        if (xdriveTold.has(key)) continue
        xdriveTold.add(key)
        if (xdriveTold.size > 1000) {
          const oldest = xdriveTold.values().next()
          if (!oldest.done) xdriveTold.delete(oldest.value)
        }
        // The file's own modified time, as the vault keeps it: the time of the upload would never match its thumbnail.
        void stat(path.join(`${driveLetter(settings.mountPoint)}\\`, ...f.path.split('/')))
          .then((st) => st.mtimeMs, () => f.at)
          .then((at) => {
            vaultChanged({
              kind: 'add',
              entry: { name: lastPiece(f.path), path: f.path, isDir: false, size: f.size, modTime: new Date(at).toISOString() }
            })
          })
          .catch(() => undefined)
        // T4: its thumbnail through the drive while rclone still holds the file (the file's own modified time is read there).
        uploadMaker?.fromDrive({ path: f.path })
      }
    } catch {
      /* a listener's failure must not reach the watcher */
    }
    thumbsHoldChanged()
    try {
      keepAwakeForXDrive(xdrive.active())
      autoShowTransfers()
    } catch {
      /* a listener's failure must not reach the watcher, nor the connect that told it about interrupted copies */
    }
  })
  // v13.2 T1: Windows' thumbnails through the drive in four windows (more did not help: measured), pictures read
  // straight from rclone decoded in one more. The rc credentials stay here: the windows get paths or bytes only.
  const thumbPreload = path.join(__dirname, '../preload/index.js')
  thumbWorkers = createThumbWorkers({ preload: thumbPreload })
  thumbDecoder = createThumbDecoder({ preload: thumbPreload })
  thumbFetcher = createServeFetcher(() => {
    const base = daemon.serveBase()
    return base ? { ...base, fs: `${settings.vaultRemote}:` } : null
  })
  // v13.12: videos are made by ffmpeg (build/ffmpeg → resources\ffmpeg) from the parts of the file read through rclone's
  // ranged reads, under the same token bucket and refusal pause as the pictures; Windows' thumbnail is only the fallback.
  const ffmpegExe = ffmpegPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() })
  thumbVideo = createVideoMaker({
    ffmpeg: existsSync(ffmpegExe) ? ffmpegExe : null,
    read: (p, start, end, signal, background) => thumbs?.readRange(p, start, end, signal, background) ?? Promise.resolve({ ok: false, refused: false, why: 'not ready' })
  })
  // v13.19: lightweight copies (480p / 720p). The original is read through the same rclone rc serve as video
  // thumbnails (in memory), encoded by ffmpeg to its stdout, and streamed into rclone's uploadfile: crypt encrypts it.
  liteCopyService = new LiteCopyService({
    rc: (path, params) => daemon.rc(path, params),
    vaultRemote: settings.vaultRemote,
    rcBase: () => daemon.serveBase(),
    ffmpeg: existsSync(ffmpegExe) ? ffmpegExe : null,
    log: appLog,
    // v13.22: the batch converts up to LITE_BATCH_CONCURRENCY videos at once; the service runs as many at once.
    concurrency: LITE_BATCH_CONCURRENCY
  })
  liteBatch = new LiteBatchRunner({
    list: (scope) => listVaultForLite(daemon.rc, settings.vaultRemote, scope),
    copy: async (o) => {
      const r = await liteCopyService!.start(o)
      appLog(`경량 사본 완료: ${r.quality} ${r.bytes} bytes ${r.ms} ms`)
      await forgetFolder(parentOf(r.sourcePath)).catch(() => undefined)
      return r
    },
    onState: (s) => send('lite:batch', s),
    lock: liteRunLock,
    concurrency: LITE_BATCH_CONCURRENCY
  })
  // v13.21: 경량 사본 정리 — every lightweight copy in the scope goes to the Drive trash through the same vault delete
  // as the right-click menu's line (deleteVaultPath → rclone deletefile → Drive trash), then the folder is forgotten in
  // the X: cache. It holds the same lock as liteBatch.
  liteCleanup = new LiteCleanupRunner({
    list: (scope) => listVaultForLite(daemon.rc, settings.vaultRemote, scope),
    remove: async (o) => {
      if (o.signal.aborted) throw new Error(LITE_CLEAN_TEXT.cancelled)
      await companionOps().deleteFile(o.path)
      await forgetFolder(parentOf(o.path)).catch(() => undefined)
    },
    onState: (s) => send('lite:cleanup', s),
    lock: liteRunLock
  })
  // Counted and pruned once now (the PNG files of v13.1 removed), in the background: the first thumbnails wait for neither.
  thumbStore = new ThumbStore(path.join(userData(), 'thumbs'), { maxBytes: thumbStoreBytes(uiPrefs().thumbStoreGB) })
  void thumbStore.start()
  thumbs = new ThumbnailService({
    shell: thumbWorkers,
    decoder: thumbDecoder,
    fetcher: thumbFetcher,
    video: thumbVideo,
    xPath: (p) => xPathOf(settings.mountPoint, p),
    mounted: () => xdrive.state.mounted,
    // Asked for before the lock and made after it: not told.
    onMade: (r) => {
      if (!lockedAway(r.path)) send('vault:thumbnail', r)
    },
    onBackground: (b) => {
      if (!lockedAway(b.folder)) send('vault:thumbBackground', b)
    },
    onPause: (until) => {
      send('vault:thumbPause', { until })
      if (until !== null) appLog('썸네일: Google 이 요청을 거절해 1분 동안 읽지 않음')
    },
    // Followed at once when the level changes (rclone's Drive pacer only from the next start).
    rate: () => thumbRate(uiPrefs().perf),
    readLocal: readThumbSource,
    // v13.3 P1: read live, so a change of the preview size applies at once (every read then makes the big picture too).
    previewCss: () => previewCssOf(uiPrefs()),
    disk: thumbStore,
    backgroundHeld: thumbsHeld
  })
  // T4: a thumbnail of what was just uploaded; best effort, bounded, never awaited by what uploads.
  uploadMaker = new UploadMaker({
    makeFromLocal: (item, local) => (uiPrefs().thumbnails && thumbs?.makeFromLocal(item, local)) || Promise.resolve(false),
    makeFromDrive: (item) => (uiPrefs().thumbnails && thumbs?.makeFromDrive(item)) || Promise.resolve(false),
    stat: (p) => stat(p).then((st) => ({ size: st.size, mtime: st.mtime }), () => null),
    xPath: (p) => (xdrive.state.mounted ? xPathOf(settings.mountPoint, p) : null)
  })
  pendingDeletes.on('update', (e: Events['vault:deletes']) =>
    send('vault:deletes', { pending: maskDeletes(e.pending, lockedAway), ...(e.outcomes ? { outcomes: maskDeletes(e.outcomes, lockedAway) } : {}) })
  )
  // Made here, before any channel is registered or any window opens: no call can come before them.
  deletedLog = new DeletedLog(path.join(userData(), 'deleted.json'))
  const driveApi = new DriveApi({ creds: () => binCreds(daemon.rc, settings.vaultRemote), log: appLog })
  bin = new RecycleBin({
    api: driveApi,
    rc: () => daemon.rc,
    vault: () => binVault(daemon.rc, settings.vaultRemote),
    refusal: (p, what) => binRefusal(p, what, restoreContext()),
    deletedAt: (id) => deletedLog.atOf(id),
    onRestored: (r) => {
      // First, and whatever fails below: it is no longer a deleted item (review N8).
      deletedLog.remove(r.id)
      // The folder it is in again is forgotten in the VFS; the list and the name index are told.
      void forgetFolder(parentOf(r.path)).catch(() => undefined)
      vaultChanged({ kind: 'add', entry: { name: r.name, path: r.path, isDir: r.isDir, size: 0, modTime: '' } })
      // A restored folder brings what was inside it: read a little later (spec 7).
      indexService.refreshSubtree(r.path, r.isDir)
    },
    onDeleted: (r) => deletedLog.remove(r.id),
    appLog
  })
  // v13.4 S6: a run of the bin is written down while it goes, so that the next start can say that one was cut off.
  let binKind: 'restore' | 'delete' | 'empty' | null = null
  bin.on('update', (e: Events['bin:running']) => {
    try {
      const kind = e.running?.kind ?? null
      if (kind !== binKind) {
        binKind = kind
        safety?.binRunning(kind)
      }
    } catch {
      /* only a hint for the next start */
    }
    try {
      send('bin:running', e)
      thumbsHoldChanged()
      keepAwakeForRestore(e.running !== null)
    } catch {
      /* a listener's failure must not reach the bin */
    }
  })

  // v13.10 C: the recent searches. Kept to the settings at once: recording off leaves no file behind.
  recentStore = new RecentStore(path.join(userData(), RECENT_FILE), () => uiPrefs(), appLog)
  recentStore.sync()
  // A settings file written by an early v13.10 test build kept the list inside it: take it out (only the preferences stay).
  if (settings.ui && typeof settings.ui === 'object' && 'recentSearches' in (settings.ui as Record<string, unknown>)) {
    settings.ui = uiPrefs()
    saveSettings()
  }
  // The name index (spec 7): made here, before any channel is registered; it starts at the end of boot().
  indexService = new IndexService({
    rc: () => daemon.rc,
    vaultRemote: () => settings.vaultRemote,
    dir: path.join(userData(), 'index'),
    transfersIdle: () => unfinishedBatches() === 0 && !xdrive.active(),
    // What a search leaves out: the pending deletes, and the hidden items.
    pending: () => [...pendingDeletes.list(), ...searchLeavesOut],
    log: appLog
  })
  indexService.on('update', (s) => {
    try {
      send('search:update', s)
    } catch {
      /* the window is going away; the next update reaches the next one */
    }
  })
  vaultChangeListeners.push((c) => indexService.changed(c))
  // A hidden item follows the app's own move or rename. Before the favourites and the window hear of it: they would show it
  // at its new place. A deleted one stays in the list, so that it is not shown when it is restored.
  vaultChangeListeners.push((c) => {
    if (c.kind !== 'move') return
    try {
      setHidden(applyHiddenMove(hidden(), c.from, c.to))
    } catch {
      safety?.notice('unexpected', HIDDEN_NOT_FOLLOWED)
    }
  })
  // A registered favourite follows the app's own move or rename (v13 A6).
  vaultChangeListeners.push((c) => {
    if (c.kind !== 'move') return
    try {
      setFavorites(applyVaultMove(favorites(), c.from, c.to))
    } catch {
      /* the favourites file could not be written or read: the move itself is done, and the user is told at their next change */
    }
  })
  // So does the record of where an item was downloaded to (v13.1): setDownloads never throws.
  vaultChangeListeners.push((c) => {
    if (c.kind === 'move') setDownloads(moveDownloadRecords(downloads(), c.from, c.to))
  })
  // The window drops what it kept of these folders (the pictures on a folder's tile).
  vaultChangeListeners.push((c) => send('vault:changed', { folders: changedFolders(c).filter((p) => !lockedAway(p)) }))
  // v13.5 W2/W4: what the app changed (moves and renames forget the drive's folders inside move.ts) is read again at
  // its next visit. Not an 'add' (review M1): a file that arrived through the drive is in the drive's listing already
  // (clearing the mark made the app re-read the folder from Drive for every file Explorer copied in), and every add
  // the app makes itself is followed by its own forgetFolder.
  vaultChangeListeners.push((c) => {
    if (c.kind !== 'add') warm.changed(changedFolders(c))
  })

  queue = new MigrationQueue({
    rc: () => daemon.rc,
    statePath: path.join(userData(), 'migration.json'),
    sourceRemote: settings.sourceRemote,
    destRemote: settings.vaultRemote,
    protectedRemotes: protectedNow,
    // Re-read from disk each time so the value in settings.json can be changed without a restart.
    transfers: () => Math.min(32, Math.max(1, Number(loadSettings().transfers) || 8)),
    // Small files are limited by how many new files Google accepts per second, not by bandwidth.
    // 8 is the measured setting for ~2 files/s. More only adds rejected requests, and every rejection slows
    // the shared request pacing of the big-file uploads too.
    smallTransfers: () => Math.min(32, Math.max(1, Number(loadSettings().smallTransfers) || 8)),
    fast: fastRunner,
    fastEnabled: fastUsable,
    fastMinSize: BIG_FILE_MIN,
    // Files stored by the fast path keep their original date, which rclone's MEGA reader never reports.
    sizeOnly: true
  })
  queue.on('update', (state) => {
    send('migration:update', state)
    const busy = state.phase === 'running' || state.phase === 'waiting-quota'
    if (busy && blockerId === undefined) blockerId = powerSaveBlocker.start('prevent-app-suspension')
    if (!busy && blockerId !== undefined) {
      powerSaveBlocker.stop(blockerId)
      blockerId = undefined
    }
  })
  verifier = new Verifier({
    rc: () => daemon.rc,
    sourceRemote: settings.sourceRemote,
    destRemote: settings.vaultRemote,
    reportPath: path.join(userData(), 'verify-reports.json')
  })
  verifier.on('update', (state) => send('verify:update', state))
  backup = new LocalBackup({
    rc: () => daemon.rc,
    vaultRemote: settings.vaultRemote,
    protectedRemotes: protectedNow,
    onFinished: (dest) => {
      // Only a finished copy: the screen shows this folder beside the time of the last one.
      settings.lastBackupDir = dest
      settings.lastBackupAt = Date.now()
      saveSettings()
      send('sub:update', subState())
    }
  })
  backup.on('update', (state) => send('backup:update', state))
  const transferTmp = path.join(userData(), 'transfer-tmp')
  // What it is given may throw (a window that is going away): Attention keeps every such failure to itself.
  const telling = new Attention({
    quitting: () => quitting,
    batch: (id) => transferQueue?.state.batches.find((b) => b.id === id),
    toast: (text) => toast(() => text, 'transfer-window'),
    showWindow: showTransferWindowQuietly,
    flash: flashTransferWindow
  })
  attention = telling
  // v13 B3: what 최대 has drawn of Google's allowance by its fast comparisons; shared by every batch.
  const bursts = newBurstBudget()
  const verdicts = new ComparedStore(path.join(userData(), 'compared.bin'))
  compared = verdicts
  transferQueue = new TransferQueue({
    rc: () => daemon.rc,
    statePath: path.join(userData(), 'transfers.json'),
    tmpDir: transferTmp,
    vaultRemote: settings.vaultRemote,
    protectedRemotes: protectedNow,
    // Through daemon.rc at each call: a restarted rclone has another address. Each comparison gets the checkers and
    // the Drive pacer of the performance level as it is set then.
    check: cryptcheckChecker((p, a) => daemon.rc(p, a), transferTmp, { flags: (pairs) => cryptcheckFlags(uiPrefs().perf, pairs, bursts) }),
    perf: () => uiPrefs().perf,
    dateOnly: (found) => dateOnlyDecision(uiPrefs().dateOnly, uiPrefs().perf, found, bursts),
    compared: verdicts,
    checkRate: (pairs) => comparePairsPerSecond(uiPrefs().perf, pairs, bursts),
    pacePath: path.join(userData(), 'pace.json'),
    // v13.4 S5: a download whose files can not fit on the drive it goes to fails before it starts, with the reason.
    roomFor: (b, bytes) => noRoomText({ bytes, free: diskGuard ? diskGuard.freeOf(b.target) : freeOn(b.target) ?? null, drive: driveOf(b.target) }),
    // Each batch names its vault folders by strings of its own (spec 2.1).
    folderFs,
    log: appLog,
    // One question to Google Drive after a network error (spec 3.1): the call that reads its quota.
    reachable: () => reachOf(() => vault.usage(daemon.rc, settings.driveRemote)),
    // T4: a thumbnail of each file of an upload as it arrives (best effort).
    uploaded: (f) => uploadMaker?.fromTransfer(f),
    // The state file was read after all: its saved speed limit holds from now on.
    onReadable: () => applyTransferLimits(),
    // A check of 30 s or more that goes on to send: one notification (attention.ts decides; it never throws).
    checked: (b, info) => telling.checked(b, info),
    notify: (b) => {
      // A batch that asks is told so that it can not be missed: the window comes to the front without the focus, its
      // taskbar button flashes, and the notification is shown (and once more after five minutes without an answer).
      if (b.status === 'asking') telling.asked(b)
      else toast(() => noticeText(b), 'transfer-window')
      if (b.direction === 'down' && b.status !== 'asking') {
        void rememberDownloads(b).catch(() => appLog('받은 곳 기록 실패'))
      }
      // X: shows what was uploaded through the app now, not when its directory cache runs out (spec 5.4). A failed
      // upload batch has usually uploaded part of its files — and so has one that was cancelled or stopped to ask
      // (review S1: with the drive's listing kept for an hour, those must not wait for it to run out).
      if (b.direction === 'up') {
        void forgetFolder(b.target).catch(() => undefined)
      }
      // A finished upload shows its top items in the listing at once, whatever Drive's listing says (spec 4).
      if (b.status === 'done' && b.direction === 'up') {
        try {
          for (const src of b.sources) {
            try {
              const base = path.basename(src)
              const name = b.keepBothNames?.[base] ?? base
              const st = stageFs.statSync(src)
              vaultChanged({
                kind: 'add',
                entry: {
                  name,
                  path: joinVault(b.target, name),
                  isDir: st.isDirectory(),
                  size: st.isDirectory() ? 0 : st.size,
                  modTime: st.mtime.toISOString()
                }
              })
              try {
                // The index learns what is inside an uploaded folder (and the uploaded file's own data) a little later.
                indexService.refreshSubtree(joinVault(b.target, name), st.isDirectory())
              } catch (e: any) {
                appLog(`색인 고치기 예약 실패: ${String(e?.message ?? e)}`)
              }
            } catch {
              /* gone from the disk since: nothing to show */
            }
          }
        } catch (e: any) {
          appLog(`올리기 변경 기록 실패: ${String(e?.message ?? e)}`)
        }
      }
      // A failed upload has usually uploaded part of its files: the index reads what is there a little later.
      if (b.status === 'failed' && b.direction === 'up') {
        try {
          for (const src of b.sources) {
            try {
              const base = path.basename(src)
              const name = b.keepBothNames?.[base] ?? base
              indexService.refreshSubtree(joinVault(b.target, name), stageFs.statSync(src).isDirectory())
            } catch {
              /* gone from the disk since: nothing to read */
            }
          }
        } catch (e: any) {
          appLog(`색인 고치기 예약 실패: ${String(e?.message ?? e)}`)
        }
      }
    }
  })
  // The lane blocks of the previous update. Starting from none, a state loaded already blocked reminds once.
  let blockedBefore: TransferState['blocked'] = {}
  // Whether the previous update rested for a lost connection.
  let offlineBefore = false
  transferQueue.on('update', (state) => {
    try {
      send('transfer:update', stateForWindows(state))
    } catch {
      /* the window is going away; the next update reaches the next one */
    }
    // A batch that no longer asks is not reminded, and with none asking the flashing stops (it never throws).
    telling.update(state)
    // v13.7: an uploading archive job follows its batches (it never throws).
    extractJobs?.queueChanged()
    thumbsHoldChanged()
    try {
      // An expired sign-in puts the batch back to waiting without a notify: a hidden window would hear nothing.
      if (newlyNeedsLogin(blockedBefore, state.blocked)) toast(loginNotice, 'setup')
      blockedBefore = { ...state.blocked }
      // The same for a lost connection: told once when the rest begins.
      if (newlyOffline(offlineBefore, state)) toast(offlineNotice, 'transfer-window')
      offlineBefore = state.offline !== undefined
      keepAwakeForTransfers(needsAwake(state))
      autoShowTransfers()
    } catch {
      /* a listener's failure must not reach the queue */
    }
  })

  // v13.7: the archive jobs, before any channel (they read the queue; start() follows once the queue has started).
  try {
    makeExtractJobs()
  } catch (e: any) {
    // The rest of the app works without it; its channels say it is not ready.
    appLog(`압축 풀기 준비 실패: ${errorLine(e)}`)
  }

  // v13.20: the updater over GitHub Releases. The repository is private: with no token GitHub answers 404 and the
  // state says a token is needed; the token stays encrypted in this profile and never crosses IPC.
  updateTokens = new UpdateTokenStore({ file: path.join(userData(), UPDATE_TOKEN_FILE), safe: safeStorage })
  updater = new Updater({
    currentVersion: app.getVersion(),
    dir: updaterDir(),
    token: () => updateTokens?.get() ?? null,
    autoUpdate: () => settings.autoUpdate !== false,
    // 개발용 실행(패키지 안 된 Electron)에서는 주기 확인·자동 내려받기를 하지 않는다(앱 버전이 0.1.0 이라 늘 새 판으로 보인다).
    canAuto: () => app.isPackaged,
    channel: () => settings.updateChannel ?? 'stable',
    pinned: () => (settings.autoUpdate === false ? (settings.updatePinned ?? null) : null),
    pin: (version) => {
      // 13.30 까지의 앱은 autoUpdate 만 안다: 옛 버전이 곧바로 최신으로 되돌리지 않게 함께 끈다.
      settings.autoUpdate = false
      settings.updatePinned = version
      saveSettings({ byUser: true })
    },
    fetch: (url, init) => fetch(url, init) as unknown as Promise<UpdateFetchResponse>,
    log: appLog,
    onChange: (s) => send('update:changed', s),
    notifyReady: (release) =>
      toast(
        () => ({
          title: `CloudVault ${releaseName(release)} 준비됨`,
          body: '앱을 끌 때 이 버전으로 설치됩니다. 설정 > 업데이트에서 지금 다시 시작할 수 있습니다.'
        }),
        'settings'
      )
  })
  registerUpdateIpc()
  registerIpc()
  registerSafetyIpc()
  registerCacheIpc()
  registerArchiveIpc()

  tray = new Tray(nativeImage.createFromPath(appIcon))
  tray.setToolTip('CloudVault')
  buildTrayMenu()
  tray.on('click', showWindow)

  // A sleep the user chose can be neither stopped nor asked about: work goes on where it was after waking up.
  powerMonitor.on('lock-screen', () => void lockHidden())
  powerMonitor.on('suspend', () => {
    lockHidden()
    try {
      busyAtSuspend = isBusy(work())
    } catch {
      busyAtSuspend = false
    }
  })
  powerMonitor.on('resume', () => {
    try {
      if (busyAtSuspend) {
        busyAtSuspend = false
        toast(wakeNotice, 'transfer-window')
        openTransferWindow({ inactive: true })
      }
    } catch {
      /* the transfer screens show the state anyway */
    }
    void xdrive.poll()
  })

  // v13.4 S5: the free space of the profile's, the thumbnails' and rclone's cache's drives, now and each minute.
  diskGuard = new DiskGuard({
    dirs: () => [userData(), path.join(userData(), 'thumbs'), ...(rcloneCacheDir ? [rcloneCacheDir] : [])],
    onChange: diskChanged
  })
  diskGuard.look()

  hidden() // The names no log may hold.
  if (hiddenStore().blockedBy() !== null) safety?.notice('unexpected', HIDDEN_UNREADABLE)
  hiddenSync.soon()
  setInterval(() => hiddenSync.soon(60_000), 10 * 60 * 1000)

  // v13.4 S2: safe mode holds back what would start by itself; the window shows (it opens on the troubleshooting screen).
  const held = (what: HeldWork): boolean => safety?.held.has(what) === true
  // Started for a right-click request: only its picker window shows, as with --hidden (spec 4).
  createWindow((!process.argv.includes('--hidden') || safety?.safeMode.on === true) && !launch)

  // Check the subscription shortly after launch, then every 3 hours while running.
  setTimeout(() => void refreshSubscription(), 5000)
  setInterval(() => void refreshSubscription(), 3 * 60 * 60 * 1000)

  if (queue.shouldAutoResume) {
    if (!held('transfers')) queue.start()
    // Held (safe mode, or a restore of its file): it waits for the user, and quitting leaves its phase alone (S4).
    else migrationHeld = true
  }
  // A check a crash left running keeps reading the disk: end this profile's ones. Their files are not swept after
  // that: transferQueue.start() sweeps the folder and starts the lanes at once, and a later sweep could delete the
  // files of a check or a send that a resumed batch has just begun. A file a killed check still held goes at the next
  // start.
  void stopLeftoverChecks(transferTmp, { bootStartedAt, log: appLog })
  try {
    transferQueue.start({ holdWaiting: held('transfers') })
  } catch (e: any) {
    // The rest of the app works without it (a state file that can not be written, for example).
    appLog(`전송 큐 시작 실패: ${String(e?.message ?? e)}`)
  }
  // Nothing was held back: safe mode does not list it.
  if (held('transfers') && transferQueue.heldCount === 0 && !queue.shouldAutoResume) safety?.release('transfers')
  // v13.7: the archive jobs of the last run, now that the queue holds its batches again: a job cut before its upload ends
  // as interrupted (nothing of it resumes by itself, in safe mode or not); an uploading one follows its batches.
  void extractJobs?.start().catch((e: unknown) => appLog(`압축 풀기 시작 실패: ${errorLine(e)}`))
  try {
    xdrive.start()
  } catch (e: any) {
    // X: itself works without the watcher.
    appLog(`X: 지켜보기 시작 실패: ${String(e?.message ?? e)}`)
  }
  applyTransferLimits()
  // Files a previous run left waiting in the drive's cache are uploaded only while X: is connected (spec 5.1).
  if (xdrive.leftover() > 0 || settings.autoMount) {
    if (!held('drive')) void connectDrive().catch((e: unknown) => connectFailed('X: 자동 연결 실패', e))
  } else if (held('drive')) safety?.release('drive')

  // The name index: loaded, or built for the first time, in the background (nothing when there is no vault yet).
  try {
    const dump = await setup.dumpConfig(daemon.rc)
    if (startAbandoned) return
    if (!dump[settings.vaultRemote]) {
      if (held('index')) safety?.release('index')
    } else if (!held('index')) {
      void indexService.start().catch((e: any) => appLog(`색인 시작 실패: ${String(e?.message ?? e)}`))
    }
  } catch (e: any) {
    appLog(`색인 시작 실패: ${String(e?.message ?? e)}`)
  }

  // Every channel works from here on: the picker windows read their state again, and a plain second start that came
  // meanwhile shows the main window (spec 4).
  booted = true
  for (const id of pickers.keys()) send('upload:changed', { id })
  if (pendingShow) {
    pendingShow = false
    showWindow()
  }
  // v13.4: the disk is looked at each minute; the start check runs once everything has started (no Drive call); after
  // 60 s of healthy running this start no longer counts as an unclean one.
  diskGuard.start()
  void runCheck(false).catch((e: unknown) => appLog(`시작 점검 실패: ${errorLine(e)}`))
  setTimeout(() => safety?.marker.healthy(), HEALTHY_MS).unref?.()
  // v13.20: 자동 업데이트 — 앱을 켠 뒤 15초, 그 뒤 6시간마다(설정이 켜져 있을 때만).
  updater?.start()
}

/** v13.4 S5: the disk's level changed: the thumbnail store and the background work follow, the window is told. */
function diskChanged(s: DiskState, before: DiskLevel): void {
  try {
    thumbStore?.setGrowth(s.level === 'ok' ? 'free' : s.level === 'low' ? 'level' : 'none')
    thumbsHoldChanged()
    safety?.setDisk(s)
    appLog(`디스크 빈 공간: ${s.level === 'ok' ? '충분' : s.level === 'low' ? '5GB 아래' : '2GB 아래'} (${s.drive ?? '?'})`)
    // Once per run, when it first falls under 5 GB (the 2 GB banner stands while it lasts: the state says so).
    if (before === 'ok' && s.level !== 'ok' && !lowDiskTold) {
      lowDiskTold = true
      safety?.notice('disk-low', `${s.drive ?? '디스크'} 의 빈 공간이 5GB 아래로 줄었습니다. 썸네일을 미리 만들지 않고 더 저장하지 않습니다. 공간이 생기면 저절로 다시 합니다.`)
      toast(() => ({ title: 'CloudVault', body: `${s.drive ?? '디스크'} 의 빈 공간이 부족합니다.` }), 'settings')
    }
  } catch {
    /* the next look tells again */
  }
}
let lowDiskTold = false

// A start from Explorer hands its request to the instance that runs: additionalData first, its arguments otherwise.
if (app.isPackaged && restartLowered(process.argv)) {
  app.exit(0)
} else if (!app.requestSingleInstanceLock(launch ? { uploadList: launch.uploadList } : undefined)) {
  app.quit()
} else {
  // Returns at once: the starting process waits for this answer, and a UI thread that does not give it can get this
  // process ended in its place (spec 4). The work comes right after.
  app.on('second-instance', (_e, argv, _cwd, data) => {
    setImmediate(() => {
      try {
        // Before the window is shown again.
        if (argv.includes(PREVIEWS_OFF_ARG)) {
          if (settingsRead) turnPreviewsOff()
          else previewsOffAsked = true
        }
        const request = launchRequestOf(data, argv)
        if (request) receiveUploadList(request.uploadList)
        else if (booted) showWindow()
        else pendingShow = true
      } catch (e: any) {
        appLog(`다시 실행 처리 실패: ${String(e?.message ?? e)}`)
      }
    })
  })
  app.on('window-all-closed', () => {
    /* stay alive in the tray */
  })
  // v13.4 S2: what the main process did not expect is written down and the app keeps running; during the start (before
  // the main window is there) it ends the start in a plain dialog instead. A GPU or utility process that dies is logged.
  process.on('uncaughtException', (e) => unexpected('uncaughtException', e))
  process.on('unhandledRejection', (e) => unexpected('unhandledRejection', e))
  app.on('child-process-gone', (_e, d) => {
    if (d.reason !== 'clean-exit') unexpectedLogged('child', new Error(`${d.type} process gone: ${d.reason}`))
  })
  app.whenReady().then(() =>
    boot().catch((e) => {
      unexpectedLogged('startup', e)
      if (!windowUp) {
        void startupFailed(String(e?.message ?? e))
        return
      }
      // The window is up (and the queues may be running): the app is not ended; the user is told. Its channels were all
      // registered before the window: they answer from now on (else every button would say '준비 중' for the whole run;
      // review N5), so the troubleshooting screen can restart the app.
      booted = true
      safety?.unexpected()
    })
  )
}

/** Writes an error the app did not expect to app.log (one line) and crash.log (with its stack). Never throws. */
function unexpectedLogged(kind: CrashKind, e: unknown): void {
  try {
    appLog(`예상하지 못한 오류 (${kind}): ${errorLine(e)}`)
    appendBounded(crashLogPath(), crashEntry(kind, e, new Date()))
  } catch {
    /* logging must never break the app */
  }
}

/**
 * An uncaught exception or unhandled rejection. Never quits a running app (a transfer, an upload of the drive or a run
 * of the bin may be under way): it is logged and the user is told once. Only an exception during the start, before the
 * main window is there, ends the start (startupFailed). Errors that only say a window went away are logged only.
 */
function unexpected(kind: CrashKind, e: unknown): void {
  unexpectedLogged(kind, e)
  try {
    if (isWindowGone(e)) return
    if (kind === 'uncaughtException' && !windowUp && !booted) {
      void startupFailed(errorLine(e))
      return
    }
    safety?.unexpected()
  } catch {
    /* nothing more to do */
  }
}

/**
 * rclone runs but has not answered for 20 s. Before the main window there is nothing on the screen yet: the user is told,
 * and can end the app instead of waiting. The dialog goes away by itself when the wait is over. A start in the
 * background (--hidden) stays quiet, as its window does.
 */
function rcloneSlow(over: AbortSignal): void {
  appLog('rclone 이 20초 넘게 응답하지 않음 (실행 중이라 더 기다림)')
  if (windowUp || startupDialogShown || quitting || process.argv.includes('--hidden')) return
  void dialog
    .showMessageBox({
      type: 'info',
      title: 'CloudVault',
      message: 'CloudVault 를 시작하는 데 오래 걸리고 있습니다.',
      detail:
        'PC 를 켠 직후에는 rclone 이 늦게 준비될 수 있습니다. 준비되면 이 창은 저절로 닫힙니다. 2분 안에 준비되지 않으면 알려 드립니다.' +
        (requestsLost() ? '\n지금 끄면 우클릭한 항목은 올리지 않습니다.' : ''),
      buttons: ['계속 기다리기', '앱 끄기'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal: over
    })
    .then(async (r) => {
      if (r.response !== 1 || over.aborted) return
      // As [닫기] of startupFailed: boot() starts nothing more, and its failed start opens no second dialog.
      startupDialogShown = true
      startAbandoned = true
      quitting = true
      await atMost(daemon.stop({ final: true }), 8000)
      app.exit(0)
    })
    .catch((e: unknown) => appLog(`시작 안내 창 실패: ${errorLine(e)}`))
}

/**
 * The start failed before the main window was there: a plain dialog with [안전 모드로 시작] / [닫기] ([닫기] only when
 * this start already was in safe mode: no loop). rclone, if it was started, is stopped first. Shown once.
 */
async function startupFailed(message: string): Promise<void> {
  if (startupDialogShown) return
  startupDialogShown = true
  // Review S3: the start is halted before the dialog shows — boot() looks at this after each of its waits and starts
  // nothing more (no window, no transfers, no drive). So [닫기] stops only rclone, which nothing uses yet.
  startAbandoned = true
  quitting = true
  const inSafeMode = safety?.safeMode.on === true
  let safe = false
  try {
    const r = await dialog.showMessageBox({
      type: 'error',
      title: 'CloudVault 시작 실패',
      message: 'CloudVault 를 시작하지 못했습니다.',
      detail:
        message +
        (requestsLost() ? NOT_UPLOADED : '') +
        (inSafeMode ? '\n안전 모드로도 시작하지 못했습니다.' : '\n안전 모드는 드라이브 자동 연결·전송 이어 하기·썸네일 미리 만들기·색인 새로 고침 없이 시작합니다.'),
      buttons: inSafeMode ? ['닫기'] : ['안전 모드로 시작', '닫기'],
      defaultId: 0,
      cancelId: inSafeMode ? 0 : 1,
      noLink: true
    })
    safe = !inSafeMode && r.response === 0
  } catch {
    /* no dialog: closed */
  }
  try {
    await atMost(daemon?.stop(), 8000)
  } catch {
    /* there was no rclone yet */
  }
  if (safe) app.relaunch({ args: relaunchArgv(process.argv, app.isPackaged, restartArgs('dialog')) })
  app.exit(1)
}
