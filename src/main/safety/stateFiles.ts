// The state files the app owns in its profile (v13.4 S1), enumerated from the code: what each is, whether this build
// reads it, how many things it holds (for "what differs from now"), and how it heals when it is found broken at start.
// Left out on purpose: index\names.jsonl (rebuilt from the vault; tens of MB), compared.bin (a cache of verdicts; a
// lost one only means comparing again), thumbs\ (pictures), logs\, transfer-tmp\ and inbox\ (passing files).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { versionOne } from '../jsonStore'

/**
 * How a file found broken at start heals (spec S1): 'auto' — its loss is harmless to redo, so it is put back from the
 * newest backup in which it read, with a notice; 'ask' — only after the user's click in the start check.
 */
export type HealClass = 'auto' | 'ask'

export type StateFile = {
  /** The file name in the profile. */
  name: string
  /** What the screen calls it. */
  label: string
  heal: HealClass
  /** Whether parsed content is a file this build reads as it is (the same rule as its loader). */
  valid: (raw: unknown) => boolean
  /** How many things it holds, for the restore list ('즐겨찾기 12 → 9개'); null: not counted ('다름' / '같음'). */
  count: ((raw: any) => number) | null
}

const isObject = (raw: unknown): raw is Record<string, unknown> => !!raw && typeof raw === 'object' && !Array.isArray(raw)
const arrayLength = (v: unknown): number => (Array.isArray(v) ? v.length : 0)

/** The files, in the order the screen lists them. */
export const STATE_FILES: readonly StateFile[] = [
  // Settings: index.ts / settingsFile.ts (an object). Put back by itself at start (controller's decision after the sandbox
  // run): the defaults would point the drive at X: and forget the remotes; without a copy the defaults stay in memory.
  { name: 'settings.json', label: '설정', heal: 'auto', valid: isObject, count: null },
  // transfers.json: transfer/state.ts loadTransferState (an object with a batches list).
  { name: 'transfers.json', label: '전송 목록', heal: 'ask', valid: (r) => isObject(r) && Array.isArray(r.batches), count: (r) => arrayLength(r.batches) },
  // favorites.json / downloads.json: jsonStore.ts (version 1 and its lists).
  {
    name: 'favorites.json',
    label: '즐겨찾기',
    heal: 'auto',
    valid: (r) => versionOne(r, ['folders', 'items']),
    count: (r) => arrayLength(r.items)
  },
  // hidden.json: jsonStore.ts too. Without it everything hidden shows, so a broken one is put back at once.
  { name: 'hidden.json', label: '숨긴 항목', heal: 'auto', valid: (r) => versionOne(r, ['items']), count: (r) => arrayLength(r.items) },
  { name: 'downloads.json', label: '받은 곳 기록', heal: 'auto', valid: (r) => versionOne(r, ['records']), count: (r) => arrayLength(r.records) },
  // deleted.json: vault/deletedLog.ts (lenient: anything that is not an object reads as empty, and is then saved over).
  { name: 'deleted.json', label: '지운 항목 기록', heal: 'auto', valid: isObject, count: (r) => arrayLength(r.items) },
  // xdrive.json: vault/xdrive.ts (lenient). Its count of files left waiting decides whether the drive connects at start:
  // an old copy put back by itself could connect it. So only on the user's click.
  { name: 'xdrive.json', label: '드라이브 기록', heal: 'ask', valid: isObject, count: (r) => arrayLength(r.interrupted) },
  // pace.json: transfer/paceStore.ts (lenient; learned numbers only).
  { name: 'pace.json', label: '남은 시간 학습 값', heal: 'auto', valid: isObject, count: null },
  // migration.json: migration/queue.ts (a broken one starts clean). An old copy could resume the migration: on click only.
  { name: 'migration.json', label: 'MEGA 옮기기 기록', heal: 'ask', valid: (r) => isObject(r) && Array.isArray(r.items), count: (r) => arrayLength(r.items) },
  // verify-reports.json: verify/report.ts (a list of results).
  { name: 'verify-reports.json', label: '검증 결과', heal: 'auto', valid: Array.isArray, count: (r) => arrayLength(r) },
  // v13.7 extract-jobs.json: archive/extractJobs.ts (version 1 and its jobs). An old copy could follow old batches to the
  // trash step: on the user's click only (and a work file: unticked, held after a restore).
  { name: 'extract-jobs.json', label: '압축 풀기 기록', heal: 'ask', valid: (r) => versionOne(r, ['jobs']), count: (r) => arrayLength(r.jobs) },
  // v13.7 archive-passwords.json: archive/passwords.ts (a list; every value encrypted for this Windows account). Kept in
  // the backups; never in the diagnostics file (index.ts leaves it out of the file list).
  {
    name: 'archive-passwords.json',
    label: '압축 파일 암호',
    heal: 'auto',
    valid: (r) =>
      Array.isArray(r) &&
      r.every((x) => isObject(x) && typeof x.id === 'string' && typeof x.label === 'string' && typeof x.secret === 'string' && typeof x.addedAt === 'number'),
    count: (r) => arrayLength(r)
  }
]

/**
 * Files of the profile that are NEVER put in a backup set, nor restored, nor listed in the diagnostics (v13.10 review
 * M1). recent-searches.json holds the text of the user's recent searches: when the user clears them or turns
 * recording off the file is deleted, and that must be the end of them — a copy in up to 14 backup sets would keep the
 * text for about two weeks and a restore would bring it back. Losing it costs nothing (it is only a convenience).
 */
export const NOT_BACKED_UP: readonly string[] = ['recent-searches.json']

export const RCLONE_CONF = 'rclone.conf'
export const RCLONE_CONF_LABEL = 'rclone 설정 (보관함 열쇠·로그인)'

export const stateFile = (name: string): StateFile | undefined => STATE_FILES.find((f) => f.name === name)

/**
 * What a file's bytes are: 'ok' when they parse and this build reads them; 'bad' when they do not parse at all (empty,
 * zero-filled, cut off — what a power cut leaves); 'other' when they parse but are not of this build's shape (another
 * build or version wrote it: it is left alone, as jsonStore.ts leaves it, and never healed over).
 */
export function judgeBytes(file: StateFile, bytes: Buffer): 'ok' | 'bad' | 'other' {
  let raw: unknown
  try {
    raw = JSON.parse(bytes.toString('utf8'))
  } catch {
    return 'bad'
  }
  return file.valid(raw) ? 'ok' : 'other'
}

/** How many things the bytes hold (null when not counted or not readable). */
export function countOf(file: StateFile, bytes: Buffer): number | null {
  if (!file.count) return null
  try {
    const raw = JSON.parse(bytes.toString('utf8'))
    return file.valid(raw) ? file.count(raw) : null
  } catch {
    return null
  }
}

/** The section names of an rclone.conf (`[name]` lines): the remotes, never a value. */
export function confRemotes(text: string): string[] {
  const names: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*\[([^\]\r\n]+)\]\s*$/.exec(line)
    if (m) names.push(m[1].trim())
  }
  return names
}

/** Whether rclone.conf bytes read as a config with at least one remote (an empty or zeroed file does not). */
export function judgeConf(bytes: Buffer): 'ok' | 'bad' {
  if (bytes.length === 0 || bytes.every((b) => b === 0)) return 'bad'
  return confRemotes(bytes.toString('utf8')).length > 0 ? 'ok' : 'bad'
}

/**
 * One file as found: 'missing' (not there — nothing was ever kept, which is not a fault), 'unreadable' (there, but it
 * does not open: another program holds it), 'bad' (it opens but does not parse), 'other' (it parses but is not this
 * build's shape: left alone), or 'ok'.
 */
export type FileScan = { name: string; state: 'ok' | 'missing' | 'unreadable' | 'bad' | 'other'; bytes: number }

/** Every state file of the profile `dir`, as found now. Reads each once; never throws. */
export function scanStateFiles(dir: string): FileScan[] {
  return STATE_FILES.map((f) => {
    let bytes: Buffer
    try {
      bytes = readFileSync(path.join(dir, f.name))
    } catch (e) {
      const missing = (e as NodeJS.ErrnoException | null)?.code === 'ENOENT'
      return { name: f.name, state: missing ? 'missing' : 'unreadable', bytes: 0 }
    }
    return { name: f.name, state: judgeBytes(f, bytes), bytes: bytes.length }
  })
}
