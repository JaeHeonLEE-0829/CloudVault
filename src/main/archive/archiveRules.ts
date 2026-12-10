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
  /** The smallest encrypted file whose path names no wildcard (the entry a password is tried on), if any. */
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
      if (!e.isDir && !/[*?]/.test(e.path) && (probe === null || e.size < probe.size)) probe = e
    }
  }
  return { files, folders, bytes, encrypted, unsafe, probe: probe?.path ?? null }
}

/** `-mcp=` of the window's choice (zip only); null: 7-Zip's own. */
export function codepageOf(c: ExtractCodepage | undefined): number | null {
  return c === 'ko' ? 949 : c === 'ja' ? 932 : c === 'utf8' ? 65001 : null
}

/** The last `NN%` 7-Zip printed (`-bsp1`), or null when the text holds none. */
export function lastPercent(text: string): number | null {
  let last: number | null = null
  for (const m of text.matchAll(/(\d{1,3})%/g)) {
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
  if (o.password) text = text.split(o.password).join('…')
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

/** What the batches of a job mean, once none of them is under way (waiting, being checked, asking, sending). */
export type UploadOutcome =
  | { kind: 'going' }
  | { kind: 'done' }
  | { kind: 'failed'; why: 'failed' | 'cancelled' | 'skipped' | 'gone' }

const UNDER_WAY: readonly TransferBatch['status'][] = ['waiting', 'scanning', 'asking', 'running']

/** Whether a done batch left out files on the user's answer `skip` (files skipped as identical are fine). */
export function skippedByAnswer(b: Pick<TransferBatch, 'policy' | 'conflicts'>): boolean {
  return b.policy === 'skip' && (b.conflicts?.length ?? 0) > 0
}

/**
 * The job's batches as the queue holds them now (`found`: by id; undefined = no longer on the list) and the ones seen
 * done earlier (`seenDone`: their done was already judged). 'going' while any is under way; 'done' when every one is
 * done with nothing failed or skipped by the user's answer; else 'failed' with the first reason in the order failed,
 * cancelled, skipped, gone.
 */
export function uploadOutcome(ids: readonly string[], found: (id: string) => TransferBatch | undefined, seenDone: ReadonlySet<string>): UploadOutcome {
  const reasons = new Set<'failed' | 'cancelled' | 'skipped' | 'gone'>()
  for (const id of ids) {
    const b = found(id)
    if (!b) {
      if (!seenDone.has(id)) reasons.add('gone')
      continue
    }
    if (UNDER_WAY.includes(b.status)) return { kind: 'going' }
    if (b.status === 'failed' || (b.status === 'done' && b.failed > 0)) reasons.add('failed')
    else if (b.status === 'cancelled') reasons.add('cancelled')
    else if (b.status === 'done' && skippedByAnswer(b)) reasons.add('skipped')
  }
  for (const why of ['failed', 'cancelled', 'skipped', 'gone'] as const) if (reasons.has(why)) return { kind: 'failed', why }
  return { kind: 'done' }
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
  upload: {
    failed: '올리지 못한 파일이 있어 압축 파일은 그대로 두었습니다. 전송 목록에서 [다시 시도] 할 수 있습니다.',
    cancelled: '전송이 취소되어 압축 파일은 그대로 두었습니다.',
    skipped: '같은 이름이라 건너뛴 파일이 있어 압축 파일은 그대로 두었습니다.',
    gone: '전송 목록에서 사라진 묶음이 있어 압축 파일은 그대로 두었습니다.'
  }
} as const

/** The sentence of a job that went through: `풀었습니다 · 파일 N개` and what became of the archive. */
export function doneSummary(o: { files: number; trashed: boolean; kept?: string | null; warnings: boolean }): string {
  const parts = [`풀었습니다 · 파일 ${o.files}개`]
  if (o.trashed) parts.push('압축 파일은 휴지통으로')
  else if (o.kept) parts.push(`압축 파일은 그대로 두었습니다 (${o.kept})`)
  if (o.warnings) parts.push('경고가 있었습니다')
  return parts.join(' · ')
}
