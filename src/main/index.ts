import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerSaveBlocker,
  shell,
  Tray
} from 'electron'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statfsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { RcloneDaemon } from './rclone/daemon'
import { sleep } from './rclone/client'
import { joinFs } from './rclone/commands'
import { classifyError, isTransient, MigrationQueue, type FastRunner } from './migration/queue'
import { BIG_FILE_MIN, runFast } from './migration/fast'
import { MegaCmd } from './megacmd'
import { Verifier } from './verify/report'
import * as setup from './setup'
import * as vault from './vault/mount'
import { evaluate, LocalBackup, nextMorning, recordQuota, warningText, daysUntil } from './subscription'
import { TransferQueue } from './transfer/queue'
import { cryptcheckChecker } from './transfer/scan'
import { applyBwLimit } from './transfer/bwlimit'
import { loginNotice, needsAwake, newlyNeedsLogin, noticeText } from './transfer/notice'
import { isVaultPath } from './transfer/paths'
import type {
  Api,
  Events,
  FastSettings,
  MountState,
  Result,
  Settings,
  SetupStatus,
  SubscriptionState,
  TransferState,
  Usage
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

let win: BrowserWindow | undefined
let tray: Tray | undefined
let daemon: RcloneDaemon
let queue: MigrationQueue
let transferQueue: TransferQueue
let verifier: Verifier
let settings: Settings
let backup: LocalBackup
let quitting = false
let blockerId: number | undefined
/** The transfer queue's own power-save blocker, apart from the migration's. */
let transferBlockerId: number | undefined
let lastUsage: Usage | undefined
let lastNotifiedDay = ''
const megacmd = new MegaCmd()
let fastProblem: string | undefined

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
      n.on('click', showWindow)
      n.show()
    }
    showWindow()
  }
  return st
}

const userData = (): string => app.getPath('userData')
const settingsPath = (): string => path.join(userData(), 'settings.json')
const logPath = (): string => path.join(userData(), 'logs', 'rclone.log')

/** App-side log next to rclone's. Never pass arguments here: they can hold passwords. */
function appLog(line: string): void {
  try {
    appendFileSync(path.join(userData(), 'logs', 'app.log'), `${new Date().toISOString()} ${line}\n`)
  } catch {
    /* logging must never break the app */
  }
}

function loadSettings(): Settings {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(readFileSync(settingsPath(), 'utf8')) }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function saveSettings(): void {
  mkdirSync(userData(), { recursive: true })
  // These are tuned by hand in the file and read from it at every item; a save from the app must not undo them.
  const disk = loadSettings()
  settings.transfers = disk.transfers
  settings.smallTransfers = disk.smallTransfers
  writeFileSync(settingsPath(), JSON.stringify(settings, null, 2))
}

function send<K extends keyof Events>(event: K, payload: Events[K]): void {
  if (win && !win.isDestroyed()) win.webContents.send(event, payload)
}

function handle<K extends keyof Api>(channel: K, fn: (arg: Api[K][0]) => Promise<Api[K][1]> | Api[K][1]): void {
  // Polled or trivial reads would drown the log.
  const quiet = /:(get|status|mountState|usage)$/.test(channel) || channel === 'fs:list'
  ipcMain.handle(channel, async (_e, arg): Promise<Result<Api[K][1]>> => {
    const started = Date.now()
    if (!quiet) appLog(`${channel} 시작`)
    try {
      const value = await fn(arg)
      if (!quiet) appLog(`${channel} 완료 (${Date.now() - started}ms)`)
      return { ok: true, value }
    } catch (e: any) {
      const error = String(e?.message ?? e)
      appLog(`${channel} 실패 (${Date.now() - started}ms): ${error}`)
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

function remoteName(which: 'source' | 'vault'): string {
  return which === 'source' ? settings.sourceRemote : settings.vaultRemote
}

/** A vault path from the window that isVaultPath turns down. The path itself is left out: handle() logs this. */
const BAD_VAULT_PATH = '보관함 안의 경로가 올바르지 않습니다.'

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
        (await setup.vaultIsEmpty(daemon.rc, settings).catch(() => false)),
      recoveryKitSaved: settings.recoveryKitSaved,
      winfspInstalled: setup.winfspInstalled(),
      protectedRemotes: await protectedNow(),
      ...(await drive)
    }
  })
  handle('setup:createMega', (a) => setup.createMega(daemon.rc, settings, a))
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
  handle('setup:createVault', (a) => setup.createVault(daemon.rc, settings, a))
  handle('setup:resetVault', async () => {
    if (migrationBusy()) throw new Error('이전이 진행 중일 때는 보관함을 다시 만들 수 없습니다.')
    if (await vault.isMounted(daemon.rc, settings.mountPoint)) await vault.unmount(daemon.rc, settings.mountPoint)
    await setup.resetVault(daemon.rc, settings)
    // The saved kit holds the old passwords: it must be exported again.
    settings.recoveryKitSaved = false
    saveSettings()
  })
  handle('setup:exportRecoveryKit', async () => {
    const text = await setup.recoveryKitText(daemon.rc, daemon.rclonePath, settings)
    const r = await dialog.showSaveDialog(win!, {
      title: '복구 키트 저장',
      defaultPath: path.join(app.getPath('documents'), 'CloudVault-복구키트.txt'),
      filters: [{ name: '텍스트', extensions: ['txt'] }]
    })
    if (r.canceled || !r.filePath) return { saved: false }
    writeFileSync(r.filePath, '﻿' + text, 'utf8')
    settings.recoveryKitSaved = true
    saveSettings()
    return { saved: true, path: r.filePath }
  })

  handle('fs:list', (a) => vault.list(daemon.rc, remoteName(a.remote), a.path, a.dirsOnly))

  handle('migration:get', () => queue.state)
  handle('migration:setItems', (a) => queue.setItems(a.items))
  handle('migration:start', async () => {
    const dump = await setup.dumpConfig(daemon.rc)
    if (!dump[settings.sourceRemote] || !dump[settings.vaultRemote]) {
      throw new Error('MEGA 와 암호화 보관함 연결을 먼저 완료하세요.')
    }
    if (!settings.recoveryKitSaved) throw new Error('복구 키트를 먼저 저장하세요.')
    return queue.start()
  })
  handle('migration:pause', () => queue.pause())
  handle('migration:retryFailed', () => queue.retryFailed())
  handle('migration:recheck', async () => {
    if (migrationBusy()) throw new Error('이전이 진행 중일 때는 다시 확인할 수 없습니다. 먼저 일시정지하세요.')
    queue.recheck()
    // The daemon keeps its own picture of the MEGA account; drop it so the next run reads it fresh.
    await daemon.rc('fscache/clear')
    return queue.start()
  })

  handle('fast:get', fastSettings)
  handle('fast:set', async (a) => {
    if (a.capGb !== undefined) {
      if (!Number.isFinite(a.capGb) || a.capGb < 2 || a.capGb > 4000) {
        throw new Error('용량 제한은 2GB 이상으로 정해 주세요.')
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
    saveSettings()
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
      settings.stagingDir = r.filePaths[0]
      saveSettings()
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
      settings.stagingBigDir = r.filePaths[0]
      saveSettings()
    }
    return fastSettings()
  })

  handle('verify:get', () => verifier.state)
  handle('verify:run', (a) => verifier.run(a.kind, a.path))
  handle('verify:stop', () => verifier.stop())

  handle('vault:mountState', mountState)
  handle('vault:mount', async () => {
    if (!setup.winfspInstalled()) throw new Error('WinFsp 가 설치되어 있지 않습니다. `winget install WinFsp.WinFsp`')
    await vault.mount(daemon.rc, settings.vaultRemote, settings.mountPoint)
    return mountState()
  })
  handle('vault:unmount', async () => {
    await vault.unmount(daemon.rc, settings.mountPoint)
    return mountState()
  })
  handle('vault:setAutoMount', async (a) => {
    settings.autoMount = a.enabled
    saveSettings()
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
    saveSettings()
    syncLoginItem()
    lastNotifiedDay = ''
    return refreshSubscription()
  })
  handle('sub:snooze', () => {
    settings.subscriptionSnoozedUntil = nextMorning(new Date())
    saveSettings()
    const st = subState()
    send('sub:update', st)
    return st
  })
  handle('backup:get', () => backup.state)
  handle('backup:start', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: '보관함 자료를 내려받을 폴더 선택',
      defaultPath: settings.lastBackupDir,
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return backup.state
    const dest = r.filePaths[0]
    // Only meaningful for a fresh folder: a resumed backup already holds part of the data.
    if (readdirSync(dest).length === 0) LocalBackup.checkSpace(dest, lastUsage?.used)
    settings.lastBackupDir = dest
    saveSettings()
    return backup.start(dest)
  })
  handle('backup:stop', () => backup.stop())

  handle('transfer:get', () => transferQueue.state)
  handle('transfer:enqueueUpload', (a) => {
    if (!isVaultPath(a?.vaultFolder)) throw new Error(BAD_VAULT_PATH)
    transferQueue.enqueueUpload(a.localPaths, a.vaultFolder)
    return transferQueue.state
  })
  handle('transfer:enqueueDownload', async (a) => {
    if (!Array.isArray(a?.items) || !a.items.every((i) => isVaultPath(i?.path))) throw new Error(BAD_VAULT_PATH)
    const r = await dialog.showOpenDialog(win!, {
      title: '내려받을 위치 선택',
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return null
    transferQueue.enqueueDownload(a.items, r.filePaths[0])
    return transferQueue.state
  })
  handle('transfer:answer', (a) => {
    transferQueue.answer(a.id, a.policy)
    return transferQueue.state
  })
  handle('transfer:cancel', (a) => {
    transferQueue.cancel(a.id)
    return transferQueue.state
  })
  handle('transfer:retry', (a) => {
    transferQueue.retry(a.id)
    return transferQueue.state
  })
  handle('transfer:moveToFront', (a) => {
    transferQueue.moveToFront(a.id)
    return transferQueue.state
  })
  handle('transfer:clearFinished', () => {
    transferQueue.clearFinished()
    return transferQueue.state
  })
  handle('transfer:pause', () => {
    transferQueue.pause()
    return transferQueue.state
  })
  handle('transfer:resume', () => {
    transferQueue.resume()
    return transferQueue.state
  })
  handle('transfer:setLimits', async (a) => {
    await transferQueue.setLimits(a)
    return transferQueue.state
  })
}

function trayIcon(): Electron.NativeImage {
  const size = 16
  const buf = Buffer.alloc(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const x = i % size
    const y = Math.floor(i / size)
    const inside = x >= 2 && x < 14 && y >= 4 && y < 13
    buf.set(inside ? [0xd9, 0x8a, 0x2f, 0xff] : [0, 0, 0, 0], i * 4) // BGRA
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size })
}

function createWindow(show: boolean): void {
  win = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 960,
    minHeight: 640,
    show,
    title: 'CloudVault',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  win.on('close', (e) => {
    if (quitting) return
    // Transfers and the mounted drive live in this process: keep running in the tray.
    e.preventDefault()
    win?.hide()
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

function showWindow(): void {
  if (!win || win.isDestroyed()) createWindow(true)
  else {
    win.show()
    win.focus()
  }
}

type ScreenId = Events['app:navigate']['screen']

/** Opens the window on `screen` (the tray menu, a clicked notification). */
function showScreen(screen: ScreenId): void {
  showWindow()
  send('app:navigate', { screen })
}

/**
 * A notification that opens `screen` when clicked. Nothing may throw out of here: the callers are the transfer
 * queue and its listener, and a notification that can not be shown is not the transfer's failure.
 */
function toast(text: () => { title: string; body: string }, screen: ScreenId): void {
  try {
    if (!Notification.isSupported()) return
    const { title, body } = text()
    if (!title) return
    const n = new Notification({ title, body })
    n.on('click', () => showScreen(screen))
    n.show()
  } catch {
    /* no notification this time */
  }
}

/** Like the migration's blocker, with its own id: an upload of hours must not stop because the PC went to sleep. */
function keepAwakeForTransfers(awake: boolean): void {
  if (awake && transferBlockerId === undefined) transferBlockerId = powerSaveBlocker.start('prevent-app-suspension')
  if (!awake && transferBlockerId !== undefined) {
    powerSaveBlocker.stop(transferBlockerId)
    transferBlockerId = undefined
  }
}

/** How long a failed speed-limit apply waits before its one more try. */
const LIMIT_RETRY_MS = 5000

/**
 * rclone keeps no speed limit of its own: the saved one is applied each time rclone has started. A failure is
 * tried once more a little later, so that rclone does not run unlimited while the screen shows a limit.
 */
function applyTransferLimits(retry = true): void {
  void applyBwLimit(daemon.rc, transferQueue.state.limits).catch((e: any) => {
    appLog(`전송 속도 제한 적용 실패${retry ? ' (잠시 뒤 다시 시도)' : ''}: ${String(e?.message ?? e)}`)
    if (retry && !quitting) setTimeout(() => applyTransferLimits(false), LIMIT_RETRY_MS)
  })
}

async function shutdown(): Promise<void> {
  quitting = true
  await queue?.pause().catch(() => undefined)
  // An rc call has no time limit, and one the transfer queue waits on must not keep the app from closing.
  await Promise.race([transferQueue?.stop(), sleep(5000)]).catch(() => undefined)
  // Downloads queued in MEGA's client would otherwise keep filling the staging folder after we are gone.
  if (settings.fastMode) await megacmd.cancelAll().catch(() => undefined)
  await daemon?.rc?.('mount/unmountall').catch(() => undefined)
  await daemon?.stop().catch(() => undefined)
  app.exit(0)
}

async function boot(): Promise<void> {
  settings = loadSettings()
  mkdirSync(path.dirname(logPath()), { recursive: true })
  daemon = new RcloneDaemon({
    logFile: logPath(),
    onExit: () => {
      if (!quitting) {
        void daemon.keepStarting(() => quitting).then((up) => {
          if (up) applyTransferLimits()
        })
      }
    }
  })
  await daemon.start()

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
    onFinished: () => {
      settings.lastBackupAt = Date.now()
      saveSettings()
      send('sub:update', subState())
    }
  })
  backup.on('update', (state) => send('backup:update', state))
  const transferTmp = path.join(userData(), 'transfer-tmp')
  transferQueue = new TransferQueue({
    rc: () => daemon.rc,
    statePath: path.join(userData(), 'transfers.json'),
    tmpDir: transferTmp,
    vaultRemote: settings.vaultRemote,
    protectedRemotes: protectedNow,
    // Through daemon.rc at each call: a restarted rclone has another address.
    check: cryptcheckChecker((p, a) => daemon.rc(p, a), transferTmp),
    notify: (b) => toast(() => noticeText(b), 'transfers')
  })
  // The lane blocks of the previous update. Starting from none, a state loaded already blocked reminds once.
  let blockedBefore: TransferState['blocked'] = {}
  transferQueue.on('update', (state) => {
    try {
      send('transfer:update', state)
    } catch {
      /* the window is going away; the next update reaches the next one */
    }
    try {
      // An expired sign-in puts the batch back to waiting without a notify: a hidden window would hear nothing.
      if (newlyNeedsLogin(blockedBefore, state.blocked)) toast(loginNotice, 'setup')
      blockedBefore = { ...state.blocked }
      keepAwakeForTransfers(needsAwake(state))
    } catch {
      /* a listener's failure must not reach the queue */
    }
  })

  registerIpc()

  tray = new Tray(trayIcon())
  tray.setToolTip('CloudVault')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '열기', click: showWindow },
      { label: '전송 관리자', click: () => showScreen('transfers') },
      { label: '종료', click: () => void shutdown() }
    ])
  )
  tray.on('click', showWindow)

  createWindow(!process.argv.includes('--hidden'))

  // Check the subscription shortly after launch, then every 3 hours while running.
  setTimeout(() => void refreshSubscription(), 5000)
  setInterval(() => void refreshSubscription(), 3 * 60 * 60 * 1000)

  if (queue.shouldAutoResume) queue.start()
  try {
    transferQueue.start()
  } catch (e: any) {
    // The rest of the app works without it (a state file that can not be written, for example).
    appLog(`전송 큐 시작 실패: ${String(e?.message ?? e)}`)
  }
  applyTransferLimits()
  if (settings.autoMount && setup.winfspInstalled()) {
    void vault.mount(daemon.rc, settings.vaultRemote, settings.mountPoint).catch(() => undefined)
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showWindow)
  app.on('window-all-closed', () => {
    /* stay alive in the tray */
  })
  app.whenReady().then(() =>
    boot().catch((e) => {
      dialog.showErrorBox('CloudVault 시작 실패', String(e?.message ?? e))
      app.exit(1)
    })
  )
}
