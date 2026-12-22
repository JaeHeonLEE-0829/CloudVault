// v13.7: the pure rules of extracting an archive (no process, no file): reading 7-Zip's listing, the entries that would
// leave the target folder, the shape of what came out, the room it needs, 7-Zip's reason without paths of this PC, the
// sentences a job ends with, and what the transfer batches of a job mean for the archive.
import type { ExtractCodepage, TransferBatch } from '../../shared/types'

/** One entry of `7z l -slt -ba`: its path as 7-Zip lists it ('\' separated), whether it is a folder, its size, encrypted. */
export type ArchiveEntry = { path: string; isDir: boolean; size: number; encrypted: boolean }

/**
 * Reads `7z l -slt -ba -sccUTF-8`: blocks of `Key = Value` lines, one block per entry, apart by an empty line. A block
 * without `Path` (a prompt line, a summary) is no entry. A folder: `Folder = +` (zip, rar), or a `D` in the Windows part
 * of `Attributes` when there is no Folder line (7z).
 */
export function parseSlt(text: string): ArchiveEntry[] {
  const out: ArchiveEntry[] = []
  let block: Map<string, string> = new Map()
  const flush = (): void => {
    const p = block.get('Path')
    if (p !== undefined && p !== '') {
      const folder = block.get('Folder')
      const attrs = (block.get('Attributes') ?? '').split(' ')[0]
      const isDir = folder !== undefined ? folder === '+' : /D/.test(attrs)
      const size = Number(block.get('Size') ?? '0')
      out.push({ path: p, isDir, size: Number.isFinite(size) && size > 0 ? size : 0, encrypted: block.get('Encrypted') === '+' })
    }
    block = new Map()
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\r$/, '')
    if (line.trim() === '') {
      flush()
      continue
    }
    const i = line.indexOf(' = ')
    if (i > 0) {
      const k = line.slice(0, i)
      // The first value of a key counts (a block never repeats one; a later one would be another entry's).
      if (!block.has(k)) block.set(k, line.slice(i + 3))
    } else if (/^[A-Za-z ]+ =$/.test(line)) {
      // `Key =` with nothing after it (an empty value written without its space).
      const k = line.slice(0, -2)
      if (!block.has(k)) block.set(k, '')
    }
  }
  flush()
  return out
}

/**
 * Whether an entry would leave the target folder: a `..` piece, a start with `\` or `/`, or a drive letter (`C:`) at the
 * start of any piece. 7-Zip itself keeps such entries inside the folder by renaming them; the app refuses the archive.
 */
export function unsafeEntry(p: string): boolean {
  if (p.startsWith('\\') || p.startsWith('/')) return true
  for (const piece of p.split(/[\\/]/)) {
    if (piece === '..') return true
    if (/^[A-Za-z]:/.test(piece)) return true
  }
  return false
}

export const unsafeText = (n: number): string => `폴더 밖으로 나가려는 경로가 있어 풀지 않았습니다 (${n}개).`

/** What the listing tells about the archive: files and folders, unpacked bytes, encryption, the entries that leave it. */
export function listFacts(entries: readonly ArchiveEntry[]): {
  files: number
  folders: number
  bytes: number
  encrypted: boolean
  unsafe: number
  /**
   * The smallest encrypted file that holds something and whose path names no wildcard (the entry a password is tried
   * on), if any. Never an empty one: a ZipCrypto entry without data has only a one-byte check, which about 1 in 256
   * wrong passwords pass.
   */
  probe: string | null
} {
  let files = 0
  let folders = 0
  let bytes = 0
  let encrypted = false
  let unsafe = 0
  let probe: ArchiveEntry | null = null
  for (const e of entries) {
    if (unsafeEntry(e.path)) unsafe++
    if (e.isDir) folders++
    else files++
    bytes += e.size
    if (e.encrypted) {
      encrypted = true
      if (!e.isDir && e.size > 0 && !/[*?]/.test(e.path) && (probe === null || e.size < probe.size)) probe = e
    }
  }
  return { files, folders, bytes, encrypted, unsafe, probe: probe?.path ?? null }
}

// ---- review M1: what 7-Zip writes on Windows, and what must have landed ----

/** Device names Windows reserves (any case, with or without an extension): 7-Zip 26.06 puts `_` before them. */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i

/**
 * The name 7-Zip 26.06 writes on Windows for one piece of an entry's path (measured on this PC, 2026-12-10): `<>:"|?*`
 * and control characters become `_`; every `.` or space at the end becomes `_`; a reserved device name gets `_` before
 * it. (CONIN$ and the like are not renamed: 7-Zip then fails, and so does the job.)
 */
export function windowsPiece(piece: string): string {
  // eslint-disable-next-line no-control-regex
  let s = piece.replace(/[<>:"|?*\u0000-\u001f]/g, '_')
  s = s.replace(/[. ]+$/, (m) => '_'.repeat(m.length))
  return RESERVED_NAME.test(s) ? `_${s}` : s
}

/** The pieces of the path 7-Zip writes an entry to (`\` and `/` both separate). */
export function writtenPieces(p: string): string[] {
  return p
    .split(/[\\/]/)
    .filter((x) => x !== '')
    .map(windowsPiece)
}

/**
 * How a name meets another one on its way into the vault: on this PC by letter case (NTFS), and in the vault by NFC and
 * letter case (the queue's pairing rule, pairKey). Review pass 2 (N1): the union of both rules, so that NFC/NFD twins
 * (a macOS-made archive with names added on Windows) are refused too — the queue would take one twin for the other.
 */
const winKey = (pieces: readonly string[]): string => pieces.join('\\').normalize('NFC').toLowerCase()

export const collisionText = (n: number): string => `이 PC 에서는 이름이 겹치는 파일이 압축 안에 있어 풀지 않았습니다 (${n}쌍).`

/**
 * Pairs of listed entries that would land on one place on Windows or in the vault, read from the LISTING before
 * anything is extracted: two files whose written paths are the same but for letter case (`a.h` and `A.h` from a Linux
 * archive) or Unicode form (NFC/NFD), a path listed twice, names 7-Zip turns into one (`a:b` and `a_b`), or a file where
 * a folder goes. Folders meeting folders are not counted (they simply merge). 7-Zip would write the second over the
 * first without an error, and the queue would take one twin for the other.
 */
export function collisionPairs(entries: readonly ArchiveEntry[]): number {
  const files = new Map<string, number>()
  const dirs = new Set<string>()
  for (const e of entries) {
    const pieces = writtenPieces(e.path)
    if (pieces.length === 0) continue
    for (let i = 1; i < pieces.length; i++) dirs.add(winKey(pieces.slice(0, i)))
    if (e.isDir) dirs.add(winKey(pieces))
    else files.set(winKey(pieces), (files.get(winKey(pieces)) ?? 0) + 1)
  }
  let pairs = 0
  for (const [key, n] of files) pairs += n - 1 + (dirs.has(key) ? 1 : 0)
  return pairs
}

/** A file found in the output folder: its path pieces exactly as the folder listings name them, and its size. */
export type LandedFile = { pieces: string[]; size: number }

/**
 * How many listed files did not land: each listed file must be in the output under the path 7-Zip writes it to, with
 * its listed size, and one landed file answers for one listed file only. The file's own name is compared exactly as the
 * folder lists it (never through the file system, which would answer for another letter case); a folder whose name
 * differs in letter case only is the same folder on Windows (two listed folders `A` and `a` merge harmlessly).
 */
export function notLanded(entries: readonly ArchiveEntry[], landed: readonly LandedFile[]): number {
  return landedCheck(entries, landed).missing
}

/**
 * notLanded with what fell short: `missing` counts every listed file that did not land as listed; `wrongSize` are the
 * landed files found at a listed file's place with another size (review pass 2, N4: such a file — the cut-off last file
 * of an extraction ended from outside — is never uploaded under its real name).
 */
export function landedCheck(entries: readonly ArchiveEntry[], landed: readonly LandedFile[]): { missing: number; wrongSize: LandedFile[] } {
  type Slot = { file: LandedFile; claimed: boolean }
  type Node = { dirs: Map<string, Node>; files: Map<string, Slot> }
  const node = (): Node => ({ dirs: new Map(), files: new Map() })
  const root = node()
  for (const f of landed) {
    let at = root
    for (const d of f.pieces.slice(0, -1)) {
      let next = at.dirs.get(d)
      if (!next) at.dirs.set(d, (next = node()))
      at = next
    }
    at.files.set(f.pieces[f.pieces.length - 1], { file: f, claimed: false })
  }
  let missing = 0
  const wrongSize = new Set<LandedFile>()
  for (const e of entries) {
    if (e.isDir) continue
    const pieces = writtenPieces(e.path)
    let at: Node | undefined = root
    for (const d of pieces.slice(0, -1)) {
      if (!at) break
      const exact: Node | undefined = at.dirs.get(d)
      at = exact ?? [...at.dirs.entries()].find(([name]) => name.toLowerCase() === d.toLowerCase())?.[1]
    }
    const slot = at?.files.get(pieces[pieces.length - 1])
    if (!slot || slot.claimed || slot.file.size !== e.size) {
      missing++
      if (slot && !slot.claimed && slot.file.size !== e.size) wrongSize.add(slot.file)
      continue
    }
    slot.claimed = true
  }
  // A file another listed entry of its size answered for after all is not one of them.
  return { missing, wrongSize: [...wrongSize].filter((f) => !isClaimed(root, f)) }

  function isClaimed(r: Node, f: LandedFile): boolean {
    let at: Node | undefined = r
    for (const d of f.pieces.slice(0, -1)) at = at?.dirs.get(d)
    return at?.files.get(f.pieces[f.pieces.length - 1])?.claimed === true
  }
}

/** `-mcp=` of the window's choice (zip only); null: 7-Zip's own. */
export function codepageOf(c: ExtractCodepage | undefined): number | null {
  return c === 'ko' ? 949 : c === 'ja' ? 932 : c === 'utf8' ? 65001 : null
}

/** The last `NN%` 7-Zip printed at the start of a progress line (`-bsp1`; an entry's name follows it and may hold a `%` too), or null. */
export function lastPercent(text: string): number | null {
  let last: number | null = null
  for (const m of text.matchAll(/(?:^|[\r\n\b])\s*(\d{1,3})%/g)) {
    const n = Number(m[1])
    if (n >= 0 && n <= 100) last = n
  }
  return last
}

/** Whether 7-Zip's error text says the password did not fit (or that one is needed to open the archive). */
export function saysWrongPassword(stderr: string): boolean {
  return /Wrong password|Cannot open encrypted archive/i.test(stderr)
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What a word of a reason that holds the password becomes (always the same, whatever the word). */
export const HIDDEN = '<가림>'

/**
 * 7-Zip's reason for a failure as a row may show it: its `ERROR:` lines (or the line after `System ERROR:`; two at most),
 * without the given folders of this PC (`hide`: the job's temp folder, the profile; longest first), with the temp names
 * of the volumes put back (`rename`), and never with the password in it.
 */
export function sevenZipReason(
  stderr: string,
  o: { code: number; hide: readonly string[]; rename?: readonly [string, string][]; password?: string }
): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
  const errors: string[] = []
  for (let i = 0; i < lines.length && errors.length < 2; i++) {
    const l = lines[i]
    if (/^System ERROR:$/i.test(l)) {
      const next = lines[i + 1]
      if (next !== undefined && !errors.includes(next)) errors.push(next)
      i++
    } else if (/^ERROR:/i.test(l)) {
      const text = l.replace(/^ERROR:\s*/i, '')
      if (text !== '' && !errors.includes(text)) errors.push(text)
    }
  }
  let text = errors.join(' / ')
  for (const dir of [...o.hide].filter((d) => !!d).sort((a, b) => b.length - a.length)) {
    for (const f of [dir, dir.replace(/\\/g, '/')]) text = text.replace(new RegExp(`${escapeRe(f)}[\\\\/]?`, 'gi'), '')
  }
  // A temp name only where it stands as a whole name (`a.7z` is also the end of `data.7z`).
  for (const [from, to] of o.rename ?? []) {
    if (from) text = text.replace(new RegExp(`(^|[\\s\\\\/])${escapeRe(from)}(?=$|[\\s:])`, 'gi'), (_m, lead: string) => `${lead}${to}`)
  }
  // 7-Zip never echoes a password (it reads it with the echo off; its messages name entries and reasons only, and the
  // reason is built from its ERROR lines, never from the prompt on stdout). So the password can only appear here by
  // chance, inside a word of the text. Review note 5: such a word goes as a whole, as one fixed token, so nothing of the
  // password's shape or length shows; a password under four characters is not searched for at all (the token would
  // then mark where a common short string stands).
  if (o.password && [...o.password].length >= 4) {
    // The whole run around each occurrence, from the space before it to the space after it (a password may hold spaces).
    for (let at = text.indexOf(o.password); at >= 0; ) {
      let start = at
      while (start > 0 && !/\s/.test(text[start - 1])) start--
      let end = at + o.password.length
      while (end < text.length && !/\s/.test(text[end])) end++
      text = `${text.slice(0, start)}${HIDDEN}${text.slice(end)}`
      at = text.indexOf(o.password, start + HIDDEN.length)
    }
  }
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length > 300) text = `${text.slice(0, 300)}…`
  if (o.code === 8) return '메모리가 부족해 풀지 못했습니다.'
  if (o.code === 7) return '7-Zip 이 명령을 받아들이지 않았습니다 (7).'
  return text === '' ? `압축을 풀지 못했습니다 (7-Zip ${o.code}).` : `압축을 풀지 못했습니다: ${text}`
}

const GiB = 1024 ** 3

/** Bytes as the screens write them: `1.2GB`, `350MB`. */
export function sizeText(n: number): string {
  return n >= GiB ? `${(n / GiB).toFixed(1)}GB` : `${Math.max(1, Math.round(n / 1024 ** 2))}MB`
}

/**
 * Why `need` bytes (plus the disk guard's stop margin) do not fit on `drive` now, or null. Only when the free space is
 * known: nothing is refused on a guess. `verb`: '받지' (before the download) or '풀지' (before extracting).
 */
export function roomText(o: { need: number; margin: number; free: number | null; drive: string; verb: '받지' | '풀지' }): string | null {
  if (o.free === null || !Number.isFinite(o.free)) return null
  const need = Math.max(0, o.need) + Math.max(0, o.margin)
  if (o.free >= need) return null
  return `${o.drive} 드라이브에 빈 공간이 부족해 ${o.verb} 않았습니다 (필요 ${sizeText(need)}, 남은 공간 ${sizeText(o.free)}).`
}

/**
 * Why `archives` of one request can not be received now, or null. They go one after another and each downloaded copy is
 * removed before the next one starts, so each needs room for itself, not for all of them together. What it unpacks to is
 * known only once it is here: the job looks at the room again then.
 */
export function receiveRoomText(
  archives: readonly { name: string; bytes: number }[],
  o: { margin: number; free: number | null; drive: string }
): string | null {
  const short = archives.filter((a) => roomText({ ...o, need: a.bytes, verb: '받지' }) !== null)
  if (short.length === 0) return null
  if (archives.length === 1) return roomText({ ...o, need: short[0].bytes, verb: '받지' })
  const named = short.slice(0, 3).map((a) => `‘${a.name}’ (필요 ${sizeText(a.bytes + o.margin)})`)
  const more = short.length > named.length ? ` 외 ${short.length - named.length}개` : ''
  return `${o.drive} 드라이브에 빈 공간이 부족해 받을 수 없는 압축 파일이 있습니다: ${named.join(', ')}${more}. 남은 공간 ${sizeText(o.free ?? 0)}.`
}

/** Review note 8: the sentence of an extraction stopped because the temp drive fell under the disk guard's stop margin. */
export function diskLowText(o: { drive: string; margin: number; free: number }): string {
  return `${o.drive} 드라이브의 빈 공간이 ${sizeText(o.margin)} 아래로 줄어 푸는 것을 멈췄습니다 (남은 공간 ${sizeText(o.free)}).`
}

/** The shape of what came out (the top entries of the output folder): one folder alone, nothing, or anything else. */
export function topShape(top: readonly { name: string; isDir: boolean }[]): 'folder' | 'empty' | 'many' {
  if (top.length === 0) return 'empty'
  if (top.length === 1 && top[0].isDir) return 'folder'
  return 'many'
}

/** A job id: six lower-case letters and digits (the temp folder `extract-tmp\<id>` is named by it). */
export function newJobId(random: () => number = Math.random): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let id = ''
  for (let i = 0; i < 6; i++) id += chars[Math.floor(random() * chars.length) % chars.length]
  return id
}

export const JOB_ID = /^[a-z0-9]{6}$/

/** The local name of a volume in the job's temp folder: `a` and the volume's own suffix (`a.part01.rar`, `a.7z.002`). */
export function localVolumeName(suffix: string): string {
  return `a${suffix}`
}

const UNDER_WAY: readonly TransferBatch['status'][] = ['waiting', 'scanning', 'asking', 'running']

/**
 * Why files of a done batch are not confirmed in the vault (review M2), in this order: 'skipped' — skipped on the
 * user's answer `skip`; 'assumed' — taken for the same without a comparison (the date-only rule said 'same');
 * 'unsent' — not sent for any other reason. Files sent, and files skipped as identical (same size and time, or found the
 * same by comparing content), count as arrived.
 */
export type Short = 'skipped' | 'assumed' | 'unsent'

/** What one batch of a job came to, judged when it is seen ended (kept by the job: a batch may leave the list later). */
export type BatchVerdict = { status: 'done' | 'failed' | 'cancelled'; planned: number; short: Short | null }

/** A batch's verdict, or null while it is under way. */
export function batchVerdict(b: TransferBatch): BatchVerdict | null {
  if (UNDER_WAY.includes(b.status)) return null
  if (b.status === 'cancelled') return { status: 'cancelled', planned: b.plannedFiles, short: null }
  if (b.status !== 'done' || b.failed > 0) return { status: 'failed', planned: b.plannedFiles, short: null }
  const byAnswer = b.policy === 'skip' ? (b.conflicts?.length ?? 0) : 0
  const assumed = Math.max(0, b.assumedSame ?? 0)
  const arrived = b.doneFiles + Math.max(0, b.skipped - byAnswer - assumed)
  // Review pass 2 (N2): the answer 'same' to the date-only question is itself the mark (whatever run it applied to).
  const guessed = assumed > 0 || b.dateOnlyAnswer === 'same'
  const short: Short | null = byAnswer > 0 ? 'skipped' : guessed ? 'assumed' : arrived < b.plannedFiles ? 'unsent' : null
  return { status: 'done', planned: b.plannedFiles, short }
}

/** What the batches of a job mean, once none of them is under way (waiting, being checked, asking, sending). */
export type UploadOutcome =
  | { kind: 'going' }
  /** Every batch done: `planned` files in all; `short`: why some of them are not confirmed in the vault (null: none). */
  | { kind: 'done'; planned: number; short: Short | null }
  | { kind: 'failed'; why: 'failed' | 'cancelled' | 'gone' }

/**
 * The job's batches as the queue holds them now (`found`: by id; undefined = no longer on the list), with the verdicts
 * the job kept of them (`seen`; one that left the list after it was seen ended is judged by that). 'going' while any is
 * under way; 'failed' (failed, cancelled, gone without being seen ended — in that order) when any did not get through;
 * else 'done' with what fell short, if anything (skipped, assumed, unsent — in that order). No batch at all is 'gone'.
 */
export function uploadOutcome(ids: readonly string[], found: (id: string) => TransferBatch | undefined, seen: Readonly<Record<string, BatchVerdict>>): UploadOutcome {
  if (ids.length === 0) return { kind: 'failed', why: 'gone' }
  const failed = new Set<'failed' | 'cancelled' | 'gone'>()
  const shorts = new Set<Short>()
  let planned = 0
  for (const id of ids) {
    const b = found(id)
    const v = b ? batchVerdict(b) : (Object.hasOwn(seen, id) ? seen[id] : undefined)
    if (b && v === null) return { kind: 'going' }
    if (!v) {
      failed.add('gone')
      continue
    }
    if (v.status !== 'done') failed.add(v.status)
    else {
      planned += v.planned
      if (v.short) shorts.add(v.short)
    }
  }
  for (const why of ['failed', 'cancelled', 'gone'] as const) if (failed.has(why)) return { kind: 'failed', why }
  return { kind: 'done', planned, short: (['skipped', 'assumed', 'unsent'] as const).find((s) => shorts.has(s)) ?? null }
}

/** Whether a batch of an ended job may still need the temp folder: it is under way, or failed (it can be tried again). */
export function needsTemp(b: TransferBatch | undefined): boolean {
  return !!b && (UNDER_WAY.includes(b.status) || b.status === 'failed')
}

// ---- the sentences a job ends with ----

export const SUMMARY = {
  interrupted: '앱이 꺼져 중단되었습니다. 다시 시도해 주세요.',
  skipped: '암호를 넣지 않아 건너뛰었습니다. 압축 파일은 그대로입니다.',
  stopped: '멈췄습니다. 압축 파일은 그대로입니다.',
  stoppedArrived: '멈췄습니다. 이미 올라간 것은 보관함에 남아 있고, 압축 파일은 그대로입니다.',
  wrongPassword: '암호가 맞지 않아 풀지 못했습니다. 압축 파일은 그대로입니다.',
  empty: '압축 안에 풀 것이 없었습니다. 압축 파일은 그대로입니다.',
  // Review note 12: [멈추기] removes the temp folder, so a batch of the job that had failed can no longer be tried again.
  stoppedDeadBatch: ' 실패한 전송 묶음은 임시 파일이 지워져 다시 시도할 수 없습니다.',
  upload: {
    failed: '올리지 못한 파일이 있어 압축 파일은 그대로 두었습니다. 전송 목록에서 [다시 시도] 할 수 있습니다.',
    cancelled: '전송이 취소되어 압축 파일은 그대로 두었습니다.',
    gone: '전송 목록에서 사라진 묶음이 있어 압축 파일은 그대로 두었습니다.',
    // What 'failed' becomes once its temp folder is gone: there is nothing left to try again.
    retried: '다시 시도해 모두 올렸습니다. 압축 파일은 그대로 두었습니다.',
    left: '올리지 못한 파일이 있어 압축 파일은 그대로 두었습니다.'
  }
} as const

/**
 * Why an archive that went through is left where it is (status 'kept'), as the first half of `… 압축 파일을 남겨
 * 두었습니다`. The trash step's own reasons (index.ts) have the same form (`휴지통을 쓰지 않는 보관함이라`).
 */
export const KEPT = {
  incomplete: '압축 안의 일부를 풀지 못해',
  skipped: '같은 이름이라 건너뛴 파일이 있어',
  assumed: '날짜만 다른 파일을 내용 비교 없이 같은 것으로 보고 건너뛰어',
  unsent: '올라가지 않은 파일이 있어',
  changed: '압축 파일이 그사이 바뀌어',
  record: '작업 기록을 확인할 수 없어'
} as const

/** A job that went through, every file confirmed: `풀었습니다 · 파일 N개` (+ the archive's delete, which is only scheduled here: it can still be taken back, and quitting drops it). */
export function doneSummary(o: { files: number; trashed: boolean }): string {
  return `풀었습니다 · 파일 ${o.files}개${o.trashed ? ' · 압축 파일은 휴지통으로 보내도록 예약했습니다 (되돌리거나 그 전에 앱을 끄면 남습니다)' : ''}`
}

/**
 * A job that went through but left its archive (status 'kept'): `풀었습니다 · 파일 N개 · <why> 압축 파일을 남겨 두었습니다`,
 * and (review pass 2, N4) ` · 크기가 맞지 않는 파일 M개는 올리지 않았습니다` when such files were left out.
 */
export function keptSummary(o: { files: number; why: string; dropped?: number }): string {
  const dropped = o.dropped && o.dropped > 0 ? ` · 크기가 맞지 않는 파일 ${o.dropped}개는 올리지 않았습니다` : ''
  return `풀었습니다 · 파일 ${o.files}개 · ${o.why} 압축 파일을 남겨 두었습니다${dropped}`
}

/** Review pass 2 (N4): an extraction that 7-Zip did not end itself (exit 1 without any warning of its own). */
export const CUT_OFF = '7-Zip 이 끝까지 풀지 못하고 멈췄습니다 (밖에서 끝난 것 같습니다). 압축 파일은 그대로입니다.'

/**
 * Review pass 2 (N4), measured with 7-Zip 26.06: a process ended from outside (taskkill, Task Manager, a guard program)
 * exits with 1 and has written no warning, while 7-Zip's own warnings (`WARNINGS:` / `WARNING:`) are printed — to stdout
 * with `-bso1` (e.g. `There are data after the end of archive`, with exit 0) or to stderr. 'warnings': 7-Zip told of
 * something (the job keeps the archive); 'cut': exit 1 with nothing told (the job fails); 'clean': exit 0, nothing told.
 */
export function extractEnd(code: 0 | 1, stdoutTail: string, stderr: string): 'clean' | 'warnings' | 'cut' {
  // Review pass 3: only 7-Zip's own lines count (`WARNINGS:` / `WARNING: …` at the start of a line, or its summary
  // `Warnings: N`). The progress lines (`-bsp1`) carry the current entry's path after the percent, so a file named
  // `warning.txt` must not be read as a warning — it would keep the archive for no reason, or hide an outside kill.
  const told = (text: string): boolean =>
    text.split(/[\r\n\b]+/).some((line) => /^\s*(WARNINGS?:|Warnings:\s*[1-9])/.test(line))
  if (told(stdoutTail) || told(stderr)) return 'warnings'
  return code === 0 ? 'clean' : 'cut'
}
