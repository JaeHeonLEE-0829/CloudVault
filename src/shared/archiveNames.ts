// v13.7: which vault files are archives the app extracts (zip, 7z, rar), and how the volumes of a split set are named.
// Pure, shared by the main process (the job's volumes) and the window (the menu line `압축 풀기…`). By the name only:
// the inside of an archive is not known before it is downloaded.
//
// Sets: `x.part1.rar` / `x.part01.rar` / `x.part001.rar` … (RAR new numbering), `x.7z.001` …, `x.zip.001` …, and the
// old RAR numbering `x.rar`, `x.r00` … `x.r99`. A set is extracted from its first volume; a later volume picked alone is
// refused with LATER_VOLUME. Names are compared as the vault compares them (NFC, case-insensitive).

export type ArchiveKind = 'zip' | '7z' | 'rar'

/**
 * `base`: the name without the volume suffix (`x` of `x.part1.rar`); `suffix`: the rest as written (`.part1.rar`).
 * `style`: 'single' (x.zip, x.7z, x.rar — an old-numbering set's first volume too), 'part' (x.partN.rar), 'split'
 * (x.7z.NNN, x.zip.NNN), 'old' (x.rNN). `index`: 1 for a first volume; x.r00 is 2.
 */
export type ArchiveName = {
  kind: ArchiveKind
  base: string
  suffix: string
  style: 'single' | 'part' | 'split' | 'old'
  index: number
}

export const LATER_VOLUME = '분할 압축은 첫 번째 파일(.part1.rar, .7z.001, .zip.001 처럼)을 골라 풀어 주세요.'
export const NOT_ARCHIVE = '압축 파일(zip, 7z, rar)만 풀 수 있습니다.'
export const MANY_FOLDERS = '한 폴더 안의 압축 파일만 함께 풀 수 있습니다.'

const PART = /^(.+)(\.part(\d{1,4})\.rar)$/i
const SPLIT = /^(.+)(\.(7z|zip)\.(\d{3,4}))$/i
// Only `.rNN`: a set of more than 101 volumes (`.s00` on) is not taken, since `.sNN` names other kinds of files too.
const OLD = /^(.+)(\.(r)(\d\d))$/i
const SINGLE = /^(.+)(\.(zip|7z|rar))$/i

/** The archive a file name is, or null when the app does not extract it. */
export function archiveName(name: string): ArchiveName | null {
  if (typeof name !== 'string' || name === '') return null
  let m = PART.exec(name)
  if (m) {
    const index = Number(m[3])
    return index >= 1 ? { kind: 'rar', base: m[1], suffix: m[2], style: 'part', index } : null
  }
  m = SPLIT.exec(name)
  if (m) {
    const index = Number(m[4])
    return index >= 1 ? { kind: m[3].toLowerCase() as ArchiveKind, base: m[1], suffix: m[2], style: 'split', index } : null
  }
  m = OLD.exec(name)
  if (m) return { kind: 'rar', base: m[1], suffix: m[2], style: 'old', index: 2 + Number(m[4]) }
  m = SINGLE.exec(name)
  if (m) return { kind: m[3].toLowerCase() as ArchiveKind, base: m[1], suffix: m[2], style: 'single', index: 1 }
  return null
}

/** Names as the vault compares them (the pairing rule of the transfer queue). */
const key = (s: string): string => s.normalize('NFC').toLowerCase()

/** Which numbering a name belongs to, for telling the volumes of one set from those of another. */
function family(a: ArchiveName): string {
  if (a.style === 'part') return 'part'
  if (a.style === 'split') return `split-${a.kind}`
  // x.rar and x.r00 … are one set.
  if (a.kind === 'rar' && (a.style === 'single' || a.style === 'old')) return 'old'
  return `single-${a.kind}`
}

/** Whether `a` and `b` are volumes of one set (the same base and numbering). */
export function sameSet(a: ArchiveName, b: ArchiveName): boolean {
  return key(a.base) === key(b.base) && family(a) === family(b)
}

/** The name the n-th volume of `first`'s set has when it is numbered like `like` (a volume of the set). */
function volumeName(first: ArchiveName, n: number, like: ArchiveName): string {
  const width = (s: string): number => (/(\d+)(?:\.rar)?$/i.exec(s)?.[1].length ?? 1)
  const pad = (v: number, w: number): string => String(v).padStart(w, '0')
  if (first.style === 'part') return `${first.base}.part${pad(n, width(like.suffix))}.rar`
  if (first.style === 'split') return `${first.base}.${first.kind}.${pad(n, width(like.suffix))}`
  // Old numbering: 2 → .r00 … 101 → .r99.
  if (n === 1) return `${first.base}${first.suffix}`
  return `${first.base}.r${pad(n - 2, 2)}`
}

/**
 * The volumes of the set whose first volume is `first`, from the names of its folder (`names`, the first included), in
 * order. `missing`: the first volume that is not there although a later one is (the set can not be extracted), or null.
 * A single archive is a set of one. The last volume of a set is not known by its name: a set cut short after its last
 * listed volume is found out by 7-Zip.
 */
export function volumesOf(first: string, names: readonly string[]): { volumes: string[]; missing: string | null } {
  const a = archiveName(first)
  if (!a || a.index !== 1) return { volumes: [first], missing: null }
  if (a.style === 'single' && a.kind !== 'rar') return { volumes: [first], missing: null }
  const byIndex = new Map<number, string>()
  for (const name of names) {
    const b = archiveName(name)
    if (!b || !sameSet(a, b) || byIndex.has(b.index)) continue
    // The first volume is the one asked for, whatever its neighbours are called.
    if (b.index === 1 && name !== first) continue
    byIndex.set(b.index, name)
  }
  byIndex.set(1, first)
  const last = Math.max(...byIndex.keys())
  const volumes: string[] = []
  for (let n = 1; n <= last; n++) {
    const name = byIndex.get(n)
    if (name === undefined) {
      const like = byIndex.get(last) as string
      return { volumes, missing: volumeName(a, n, archiveName(like) as ArchiveName) }
    }
    volumes.push(name)
  }
  return { volumes, missing: null }
}

/** The name of the folder `압축 파일 이름으로 폴더를 만들어 풀기` makes: the archive's name without its suffix. */
export function wrapNameOf(name: string): string {
  const a = archiveName(name)
  const base = a ? a.base : name
  return base.trim() === '' ? name : base
}

/** The sentences of wrapNameProblem (the first, second and last as the vault's own folder names say them). */
export const WRAP_NAME_TEXT = {
  empty: '폴더 이름을 입력해 주세요.',
  bad: '폴더 이름에 / 나 \\ 는 쓸 수 없고, . 이나 .. 만으로는 만들 수 없습니다.',
  windows: '폴더 이름에 : * ? " < > | 는 쓸 수 없고, 마침표나 빈칸으로 끝나거나 con, nul, com1 같은 장치 이름일 수 없습니다.',
  long: '폴더 이름은 200자를 넘을 수 없습니다.'
} as const

/** Device names Windows reserves, with or without an extension (`con`, `nul.txt`, `com1`, `lpt9.tar.gz`, `conin$`). */
const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)(\..*)?$/i

/**
 * Review pass 2: the one rule for the folder name typed in `이름을 정해 폴더를 만들어 풀기`, used by the window and by the
 * main process. The name is checked as it will be used: trimmed. It must be able to exist as a folder on this PC's
 * drive letter too: not empty, not `.` / `..`, none of `\ / : * ? " < > |` nor a control character, no dot or space at
 * its end, no reserved device name, at most 200 characters. null: usable; else the sentence for the window.
 */
export function wrapNameProblem(name: unknown): string | null {
  const n = typeof name === 'string' ? name.trim() : ''
  if (n === '') return WRAP_NAME_TEXT.empty
  // eslint-disable-next-line no-control-regex
  if (/[\\/\u0000-\u001f\u007f]/.test(n) || n === '.' || n === '..') return WRAP_NAME_TEXT.bad
  if (/[:*?"<>|]/.test(n) || /[. ]$/.test(n) || DEVICE_NAME.test(n)) return WRAP_NAME_TEXT.windows
  if ([...n].length > 200) return WRAP_NAME_TEXT.long
  return null
}

const lastPiece = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const parentOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/**
 * The picked items as archives to extract: every one a file of one folder that is an archive by its name; a later
 * volume whose set's first volume is picked too is dropped (it is extracted with that set), a later volume alone is
 * refused, and a set picked twice counts once. `archives`: the vault paths of the first volumes, in the picked order.
 */
export function pickedArchives(items: readonly { path: string; isDir: boolean }[]): { archives: string[]; refusal: string | null } {
  if (items.length === 0 || items.some((i) => i.isDir || archiveName(lastPiece(i.path)) === null)) return { archives: [], refusal: NOT_ARCHIVE }
  const folder = parentOf(items[0].path)
  if (items.some((i) => parentOf(i.path) !== folder)) return { archives: [], refusal: MANY_FOLDERS }
  const firsts: { path: string; a: ArchiveName }[] = []
  for (const i of items) {
    const a = archiveName(lastPiece(i.path)) as ArchiveName
    if (a.index === 1 && !firsts.some((f) => sameSet(f.a, a))) firsts.push({ path: i.path, a })
  }
  for (const i of items) {
    const a = archiveName(lastPiece(i.path)) as ArchiveName
    if (a.index !== 1 && !firsts.some((f) => sameSet(f.a, a))) return { archives: [], refusal: LATER_VOLUME }
  }
  return { archives: firsts.map((f) => f.path), refusal: null }
}

/**
 * The vault context menu's line `압축 풀기…` (above `속성`) for a selection: shown when every picked item is an archive
 * file of one folder (a later volume included); disabled, with the reason, when it can not be extracted as picked.
 */
export function extractMenu(items: readonly { path: string; isDir: boolean }[]): { show: boolean; enabled: boolean; reason?: string } {
  if (items.length === 0 || items.some((i) => i.isDir || archiveName(lastPiece(i.path)) === null)) return { show: false, enabled: false }
  const r = pickedArchives(items)
  return r.refusal === null ? { show: true, enabled: true } : { show: true, enabled: false, reason: r.refusal }
}
