// Account connection, vault creation and the recovery kit.
import { execFile, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { askRefreshExpiry, CLIENT_ID_FORMAT, maskClientId } from './google-login'
import { computeProtected } from './rclone/commands'
import { waitJob, type RcCaller } from './rclone/client'
import type { DriveLoginExpiry, RemoteInfo, Settings, SetupStatus } from '../shared/types'

export type Dump = Record<string, Record<string, string>>

export const WINFSP_DLL = 'C:\\Program Files (x86)\\WinFsp\\bin\\winfsp-x64.dll'
export const winfspInstalled = (): boolean => existsSync(WINFSP_DLL)

export async function dumpConfig(rc: RcCaller): Promise<Dump> {
  return await rc<Dump>('config/dump')
}

/** Names and types only: secrets never leave the main process. */
export function remotesOf(dump: Dump): RemoteInfo[] {
  return Object.entries(dump).map(([name, v]) => ({ name, type: v.type }))
}

export async function protectedRemotes(rc: RcCaller, s: Settings): Promise<string[]> {
  return computeProtected(await dumpConfig(rc), [s.sourceRemote, ...s.extraProtected])
}

export async function createMega(
  rc: RcCaller,
  s: Settings,
  a: { user: string; pass: string; twoFactor?: string }
): Promise<void> {
  if (!a.user.trim() || !a.pass) throw new Error('MEGA 이메일과 비밀번호를 입력하세요.')
  const parameters: Record<string, string> = { user: a.user.trim(), pass: a.pass }
  if (a.twoFactor?.trim()) parameters['2fa'] = a.twoFactor.trim()
  await replaceRemote(rc, s.sourceRemote, 'mega', parameters, 'MEGA 로그인에 실패했습니다')
}

/**
 * Creates or replaces a remote and proves it works by listing its root.
 * If that fails, the previous working entry (if any) is put back.
 */
export async function replaceRemote(
  rc: RcCaller,
  name: string,
  type: string,
  parameters: Record<string, string>,
  failText: string
): Promise<void> {
  const previous = (await dumpConfig(rc))[name]
  // rclone keeps logged-in backends cached by name. Without this, logging in to a
  // different account would keep silently using the old one.
  await rc('fscache/clear')
  if (previous) await rc('config/delete', { name })
  try {
    await rc('config/create', { name, type, parameters, opt: { obscure: true, nonInteractive: true } })
    // As a background job: a large account can take minutes to open.
    const { jobid } = await rc<{ jobid: number }>('operations/list', {
      fs: `${name}:`,
      remote: '',
      opt: { dirsOnly: true, noModTime: true },
      _async: true
    })
    const st = await waitJob(rc, jobid, { pollMs: 500 })
    if (!st.success) throw new Error(st.error)
  } catch (e: any) {
    await rc('fscache/clear').catch(() => undefined)
    await rc('config/delete', { name }).catch(() => undefined)
    if (previous) {
      const { type: oldType, ...oldParams } = previous
      await rc('config/create', {
        name,
        type: oldType,
        parameters: oldParams,
        opt: { noObscure: true, nonInteractive: true }
      }).catch(() => undefined)
    }
    throw new Error(`${failText}: ${e?.message ?? e}`)
  }
}

/**
 * Why a command (rclone) failed, as the user may read it: what it wrote to stderr when it wrote anything; otherwise
 * a sentence made here. Never `err.message`: execFile puts the whole command line into it, and that line can hold a
 * client secret or an obscured password.
 */
export function commandFailure(err: { code?: unknown; killed?: boolean }, stderr: unknown): string {
  const text = typeof stderr === 'string' || Buffer.isBuffer(stderr) ? String(stderr).trim() : ''
  if (text) return text
  // A string code is the system's (ENOENT, EACCES): the program did not run at all.
  if (typeof err.code === 'string') return `rclone 을 실행하지 못했습니다 (${err.code})`
  // Killed by execFile's own time limit.
  if (err.killed) return '시간이 초과되었습니다'
  return `rclone 이 사유 없이 끝났습니다 (종료 코드 ${typeof err.code === 'number' ? err.code : '없음'})`
}

function run(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(commandFailure(err, stderr)))
      else resolve(stdout)
    })
  })
}

/** Opens the system browser for Google sign-in and waits for it to complete. */
export function validateClient(a: { clientId?: string; clientSecret?: string }): void {
  if (!a.clientId && !a.clientSecret) return
  if (!a.clientId || !a.clientSecret) throw new Error('클라이언트 ID와 보안 비밀번호를 모두 입력하세요.')
  if (!CLIENT_ID_FORMAT.test(a.clientId)) {
    throw new Error(
      '클라이언트 ID 형식이 아닙니다. "숫자-영문숫자.apps.googleusercontent.com" 꼴의 긴 값(70자 안팎)이어야 합니다. ' +
        '프로젝트 이름이나 프로젝트 ID가 아니라, Google Cloud Console의 "사용자 인증 정보"에서 만든 OAuth 클라이언트의 ID를 복사하세요.'
    )
  }
  if (a.clientSecret.length < 20) {
    throw new Error('클라이언트 보안 비밀번호가 너무 짧습니다. 보통 "GOCSPX-"로 시작하는 35자 안팎의 값입니다.')
  }
}

let driveLogin: ChildProcess | undefined
let driveLoginCancelled = false

/** Stops a Google sign-in that is waiting on the browser. */
export function cancelDriveLogin(): void {
  driveLoginCancelled = true
  driveLogin?.kill()
}

/**
 * Opens the system browser for Google sign-in and waits for it to complete.
 * The sign-in goes into a scratch entry first: the existing Drive connection is
 * only replaced once the new one has actually produced a token.
 */
export async function createDrive(
  rc: RcCaller,
  rclonePath: string,
  s: Settings,
  a: { clientId?: string; clientSecret?: string } = {},
  configPath?: string
): Promise<void> {
  validateClient(a)
  if (driveLogin) throw new Error('이미 Google 로그인을 기다리는 중입니다.')
  const pending = `${s.driveRemote}__pending`
  await rc('config/delete', { name: pending }).catch(() => undefined)
  const args = ['config', 'create', pending, 'drive', 'scope=drive']
  if (a.clientId) args.push(`client_id=${a.clientId}`, `client_secret=${a.clientSecret}`)
  if (configPath) args.push('--config', configPath)
  driveLoginCancelled = false
  try {
    await new Promise<void>((resolve, reject) => {
      driveLogin = execFile(rclonePath, args, { timeout: 30 * 60 * 1000, windowsHide: true }, (err, _out, stderr) => {
        driveLogin = undefined
        if (driveLoginCancelled) reject(new Error('Google 로그인을 취소했습니다. 기존 연결은 그대로입니다.'))
        else if (err) reject(new Error(`Google 로그인이 완료되지 않았습니다: ${commandFailure(err, stderr)}`))
        else resolve()
      })
    })
    if (!(await dumpConfig(rc))[pending]?.token) {
      throw new Error('Google 로그인이 완료되지 않았습니다. 기존 연결은 그대로입니다.')
    }
    await promoteRemote(rc, pending, s.driveRemote)
  } finally {
    await rc('config/delete', { name: pending }).catch(() => undefined)
  }
}

/** Replaces remote `to` with an exact copy of `from`. */
export async function promoteRemote(rc: RcCaller, from: string, to: string): Promise<void> {
  const dump = await dumpConfig(rc)
  if (!dump[from]) throw new Error(`'${from}' 설정을 찾을 수 없습니다.`)
  const { type, ...parameters } = dump[from]
  await rc('fscache/clear')
  if (dump[to]) await rc('config/delete', { name: to })
  await rc('config/create', { name: to, type, parameters, opt: { noObscure: true, nonInteractive: true } })
  const now = (await dumpConfig(rc))[to]
  for (const [k, v] of Object.entries(dump[from])) {
    if (now?.[k] !== v) throw new Error(`설정을 옮기는 중 '${k}' 값이 달라졌습니다.`)
  }
}

type GoogleCreds = { clientId: string; clientSecret: string; refreshToken: string }
type AskExpiry = (c: GoogleCreds) => Promise<DriveLoginExpiry>

/** How long Google's answer is kept. */
const ANSWER_REMEMBERED_MS = 10 * 60 * 1000
/** How long a question that got no answer is kept: long enough not to ask at every click while offline. */
const FAILURE_REMEMBERED_MS = 30 * 1000

/**
 * Wraps `ask` so that Google is asked about one sign-in at most once per ten minutes, however often the setup
 * screen is opened. A question that got no answer ('unknown': offline at Windows sign-in, a timeout) is asked
 * again after 30 seconds. Questions that come while one is on its way share it. A new sign-in (another refresh
 * token) is asked about at once.
 */
export function rememberExpiry(ask: AskExpiry = askRefreshExpiry, now: () => number = Date.now): AskExpiry {
  type Entry = { key: string; at: number; answer: Promise<DriveLoginExpiry>; result?: DriveLoginExpiry }
  let last: Entry | undefined
  const kept = (e: Entry): number => (e.result?.kind === 'unknown' ? FAILURE_REMEMBERED_MS : ANSWER_REMEMBERED_MS)
  return (c) => {
    // A hash, so that no further copy of the token is kept.
    const key = createHash('sha256').update(`${c.clientId}\n${c.refreshToken}`).digest('hex')
    if (!last || last.key !== key || now() - last.at >= kept(last)) {
      const entry: Entry = { key, at: now(), answer: ask(c).catch((): DriveLoginExpiry => ({ kind: 'unknown' })) }
      // Only the entry itself is marked, so a late result can not shorten a newer question.
      void entry.answer.then((r) => (entry.result = r))
      last = entry
    }
    return last.answer
  }
}

const askRemembered = rememberExpiry()

function refreshTokenOf(token: string): string {
  try {
    const t = JSON.parse(token)
    return typeof t?.refresh_token === 'string' ? t.refresh_token : ''
  } catch {
    return ''
  }
}

/**
 * The Google connection for the setup screen. Only the masked client id leaves the main process; the secret and
 * the token are used here only to ask Google. rclone's shared client is not asked about: its secret is not in
 * the configuration.
 */
export async function driveConnection(
  dump: Dump,
  s: Settings,
  expiry: AskExpiry = askRemembered
): Promise<Pick<SetupStatus, 'driveClient' | 'driveClientMasked' | 'driveLoggedInAt' | 'driveLoginExpiry'>> {
  const d = dump[s.driveRemote]
  if (!d?.token) return {}
  if (!d.client_id) {
    return { driveClient: 'shared', driveLoggedInAt: s.driveLoggedInAt, driveLoginExpiry: { kind: 'unknown' } }
  }
  const refreshToken = refreshTokenOf(d.token)
  return {
    driveClient: 'own',
    driveClientMasked: maskClientId(d.client_id),
    driveLoggedInAt: s.driveLoggedInAt,
    driveLoginExpiry:
      d.client_secret && refreshToken
        ? await expiry({ clientId: d.client_id, clientSecret: d.client_secret, refreshToken })
        : { kind: 'unknown' }
  }
}

export async function createVault(
  rc: RcCaller,
  s: Settings,
  a: { password?: string; salt?: string }
): Promise<void> {
  const dump = await dumpConfig(rc)
  if (dump[s.vaultRemote]) {
    // Replacing the passwords would make everything already uploaded unreadable.
    throw new Error('암호화 보관함이 이미 있습니다. 기존 보관함의 비밀번호는 바꿀 수 없습니다.')
  }
  if (!dump[s.driveRemote]) throw new Error('먼저 Google 로그인을 완료하세요.')
  const custom = !!(a.password || a.salt)
  if (custom && (!a.password || !a.salt)) throw new Error('비밀번호와 보조 비밀번호(salt)를 모두 입력하세요.')
  if (custom && (a.password!.length < 12 || a.salt!.length < 12)) {
    throw new Error('비밀번호와 보조 비밀번호는 각각 12자 이상이어야 합니다.')
  }
  const password = a.password || randomBytes(32).toString('base64url')
  const password2 = a.salt || randomBytes(32).toString('base64url')
  await rc('config/create', {
    name: s.vaultRemote,
    type: 'crypt',
    parameters: {
      remote: `${s.driveRemote}:${s.vaultFolder}`,
      filename_encryption: 'standard',
      directory_name_encryption: 'true',
      password,
      password2
    },
    opt: { obscure: true }
  })
}

/**
 * True while nothing has been uploaded, i.e. while the vault passwords can still be changed.
 * Looks at the raw Google Drive folder, not through the crypt layer: with different
 * passwords the crypt view would hide files it can not decrypt and look empty.
 */
export async function vaultIsEmpty(rc: RcCaller, s: Settings): Promise<boolean> {
  try {
    const r = await rc<{ list: unknown[] }>('operations/list', { fs: `${s.driveRemote}:`, remote: s.vaultFolder })
    return (r.list ?? []).length === 0
  } catch (e: any) {
    // The folder is only created by the first upload.
    if (/directory not found/i.test(String(e?.message))) return true
    throw e
  }
}

/** Removes the vault definition so it can be created again. Only allowed while it is empty. */
export async function resetVault(rc: RcCaller, s: Settings): Promise<void> {
  const dump = await dumpConfig(rc)
  if (!dump[s.vaultRemote]) return
  let empty: boolean
  try {
    empty = await vaultIsEmpty(rc, s)
  } catch (e: any) {
    throw new Error(`보관함이 비어 있는지 확인하지 못해 다시 만들 수 없습니다: ${e?.message ?? e}`)
  }
  if (!empty) {
    throw new Error('보관함에 이미 파일이 있어 다시 만들 수 없습니다. 비밀번호를 바꾸면 그 파일들을 열 수 없게 됩니다.')
  }
  await rc('fscache/clear')
  await rc('config/delete', { name: s.vaultRemote })
}

/** Turns a value rclone stores obscured back into the original. The result must never be logged. */
export async function reveal(rclonePath: string, obscured: string): Promise<string> {
  // '--' matters: an obscured value can begin with '-' and would be read as a flag.
  return obscured ? (await run(rclonePath, ['reveal', '--', obscured], 15000)).trim() : ''
}

export async function recoveryKitText(rc: RcCaller, rclonePath: string, s: Settings): Promise<string> {
  const dump = await dumpConfig(rc)
  const v = dump[s.vaultRemote]
  if (!v) throw new Error('암호화 보관함이 아직 없습니다.')
  const password = await reveal(rclonePath, v.password)
  const salt = await reveal(rclonePath, v.password2)
  return [
    'CloudVault 복구 키트',
    `작성일: ${new Date().toISOString().slice(0, 10)}`,
    '',
    '이 두 값을 잃으면 보관함의 모든 파일을 영구히 열 수 없습니다.',
    '이 파일을 Google Drive 에 올리지 마세요. 비밀번호 관리자나 종이 등 2곳 이상에 보관하세요.',
    '',
    `비밀번호(password)      : ${password}`,
    `보조 비밀번호(password2) : ${salt}`,
    '',
    '보관함 설정',
    `  저장 위치            : Google Drive 의 "${v.remote}"`,
    `  파일명 암호화        : ${v.filename_encryption ?? 'standard'}`,
    `  폴더명 암호화        : ${v.directory_name_encryption ?? 'true'}`,
    `  파일명 인코딩        : ${v.filename_encoding ?? 'base32'}`,
    '',
    '이 앱 없이 복구하는 방법 (rclone 만 있으면 됩니다. https://rclone.org)',
    `  1) rclone config create ${s.driveRemote} drive scope=drive`,
    '     (브라우저가 열리면 같은 Google 계정으로 로그인)',
    `  2) rclone config create ${s.vaultRemote} crypt remote=${v.remote} filename_encryption=${v.filename_encryption ?? 'standard'} directory_name_encryption=${v.directory_name_encryption ?? 'true'} password=<비밀번호> password2=<보조 비밀번호> --obscure`,
    `  3) rclone copy ${s.vaultRemote}: D:\\복구폴더 -P`,
    ''
  ].join('\r\n')
}
