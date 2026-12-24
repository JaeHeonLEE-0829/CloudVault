// Backup sets of the app's own state files and of rclone.conf (v13.4 S1): `<profile>\backups\<stamp>_<reason>\`, each
// with a manifest (app version and build, reason, per file: size, sha256, whether it read). Sets stay inside the profile
// and are never part of the diagnostics file. A set is written into `<id>.partial` and renamed when complete, so a set
// cut short by a crash is never taken for one; such a folder is removed by the next prune.
//
// Copy-then-verify: a file is read twice and kept only when both reads agree (every store writes by tmp + rename, so a
// read sees the old file or the new one; twice the same means no write fell in between), and the copy is read back and
// hashed. A restore is never applied while the app runs: it is written down (pending-restore.json) and applied at the
// next start, before anything reads the files; the files as they are then are saved as a set of their own first.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { UNTICKED_FILES, type BackupFileView, type BackupInfo, type BackupReason, type BackupSetView } from '../../shared/safety'
import { mergeHidden, parseHidden } from '../../shared/hidden'
import { blockFor, readJson, writeFlushed, writeJsonAtomic } from './files'
import { NOT_BACKED_UP, RCLONE_CONF, RCLONE_CONF_LABEL, STATE_FILES, confRemotes, countOf, judgeBytes, judgeConf, stateFile } from './stateFiles'

/** Sets kept: the newest 14, and never fewer than the 3 newest in which every file read. */
export const KEEP_NEWEST = 14
export const KEEP_GOOD = 3
/** All sets together are kept under this (the newest set and the protected good ones stay even so). */
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024
/** A file bigger than this is not copied (it is named in the log); the state files are a few hundred KB. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024
/** A set is made at start when the newest is older than this. */
export const DAILY_MS = 24 * 60 * 60 * 1000
/** No set is made with less free room than this on the profile's drive. */
export const MIN_FREE_BYTES = 32 * 1024 * 1024

const REASONS: readonly BackupReason[] = ['daily', 'new-build', 'before-restore', 'manual']
export const REASON_TEXT: Record<BackupReason, string> = {
  daily: '하루 한 번',
  'new-build': '새 판으로 처음 시작',
  'before-restore': '되돌리기 전',
  manual: '직접 만듦'
}

export type ManifestFile = {
  name: string
  bytes: number
  sha256: string
  /** The copy reads as a file this build understands. A copy that does not is never restored. */
  parsed: boolean
  /** rclone.conf only: where it was copied from (inside the profile; never in the diagnostics). */
  origin?: string
}
export type Manifest = { version: 1; at: number; reason: BackupReason; app: string; build: string; files: ManifestFile[] }

const two = (n: number): string => String(n).padStart(2, '0')

/** `2026-12-10_05-00-03_daily` (local time), as the quarantine folders of X: are named. */
export function setIdOf(at: Date, reason: BackupReason): string {
  return (
    `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}_` +
    `${two(at.getHours())}-${two(at.getMinutes())}-${two(at.getSeconds())}_${reason}`
  )
}

const SET_ID = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_(daily|new-build|before-restore|manual)(-\d+)?$/
export const isSetId = (id: unknown): id is string => typeof id === 'string' && SET_ID.test(id)

export type SetInfo = { id: string; at: number; allParsed: boolean; bytes: number }

/**
 * Which sets stay. Newest first: the newest KEEP_NEWEST, and also the KEEP_GOOD newest in which every file read
 * (however old), and every `pinned` set (the source of a restore). Then, while all kept sets pass `maxBytes`, the
 * oldest go — but never the newest set, a protected good one or a pinned one.
 */
export function setsToKeep(
  sets: readonly SetInfo[],
  o: { newest?: number; good?: number; maxBytes?: number; pinned?: readonly string[] } = {}
): { keep: string[]; drop: string[] } {
  const sorted = [...sets].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
  const newest = o.newest ?? KEEP_NEWEST
  const goodN = o.good ?? KEEP_GOOD
  const maxBytes = o.maxBytes ?? MAX_TOTAL_BYTES
  const protectedIds = new Set<string>(sorted.filter((s) => s.allParsed).slice(0, goodN).map((s) => s.id))
  if (sorted.length) protectedIds.add(sorted[0].id)
  // The source of a restore asked for or under way (review M1) is never dropped.
  for (const id of o.pinned ?? []) protectedIds.add(id)
  const kept = sorted.filter((s, i) => i < newest || protectedIds.has(s.id))
  let total = kept.reduce((n, s) => n + s.bytes, 0)
  for (let i = kept.length - 1; i >= 0 && total > maxBytes; i--) {
    const s = kept[i]
    if (protectedIds.has(s.id)) continue
    total -= s.bytes
    kept.splice(i, 1)
  }
  const keepIds = new Set(kept.map((s) => s.id))
  return { keep: kept.map((s) => s.id), drop: sorted.filter((s) => !keepIds.has(s.id)).map((s) => s.id) }
}

/**
 * Whether a set is to be made at start, and why: the first start of another build (or of the first build that keeps
 * sets), else when the newest set is older than a day — or more than an hour in the future (the clock was set back).
 */
export function backupDue(o: { newestAt: number | null; now: number; build: string; lastBuild: string | null }): BackupReason | null {
  if (o.lastBuild !== o.build) return 'new-build'
  if (o.newestAt === null) return 'daily'
  if (o.now - o.newestAt >= DAILY_MS || o.newestAt - o.now > 60 * 60 * 1000) return 'daily'
  return null
}

/**
 * What a restore puts back. `files` absent: every state file of the set but the ones not ticked by default (the work
 * files and the drive's record: UNTICKED_FILES); rclone.conf only when asked for by itself.
 */
export type RestoreAsk = { files?: readonly string[]; rcloneConf?: boolean }
export type RestorePlan = { put: string[]; skipped: { name: string; why: 'bad' | 'absent' | 'unknown' }[] }

/**
 * Which files of a set a restore replaces: only copies that read (a broken copy never replaces anything), only files
 * the set holds (a file it does not hold is left as it is now, never removed), rclone.conf only when asked for.
 */
export function restorePlan(manifest: Pick<Manifest, 'files'>, ask: RestoreAsk): RestorePlan {
  const put: string[] = []
  const skipped: RestorePlan['skipped'] = []
  const wanted = (ask.files === undefined ? STATE_FILES.map((f) => f.name).filter((n) => !UNTICKED_FILES.includes(n)) : [...new Set(ask.files)]).filter(
    // v13.10 review M1: a file kept out of the backups is never put back either.
    (n) => !NOT_BACKED_UP.includes(n)
  )
  if (ask.rcloneConf === true && !wanted.includes(RCLONE_CONF)) wanted.push(RCLONE_CONF)
  for (const name of wanted) {
    if (name === RCLONE_CONF && ask.rcloneConf !== true) continue
    if (name !== RCLONE_CONF && !stateFile(name)) {
      skipped.push({ name, why: 'unknown' })
      continue
    }
    const f = manifest.files.find((m) => m.name === name)
    if (!f) {
      // Asked for by name: said; part of "everything": simply not in this set.
      if (ask.files !== undefined || name === RCLONE_CONF) skipped.push({ name, why: 'absent' })
      continue
    }
    if (!f.parsed) {
      skipped.push({ name, why: 'bad' })
      continue
    }
    put.push(name)
  }
  return { put, skipped }
}

/**
 * The plain words for one file of a set against the file now: '같음', '지금 12 → 되돌리면 9개' style counts
 * (`now → then`), '다름', '지금은 없음', '읽을 수 없는 사본'.
 */
export function changeOf(o: { parsed: boolean; same: boolean; nowPresent: boolean; nowCount: number | null; thenCount: number | null; unit?: string }): string {
  if (!o.parsed) return '읽을 수 없는 사본'
  if (o.same) return '같음'
  if (!o.nowPresent) return '지금은 없음'
  if (o.nowCount !== null && o.thenCount !== null && o.nowCount !== o.thenCount) return `${o.nowCount} → ${o.thenCount}${o.unit ?? '개'}`
  return '다름'
}

export const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

/** A file read twice with the same bytes (null: not there; undefined: it would not hold still or not open). */
export function readStable(file: string, tries = 4, waitMs = 50): Buffer | null | undefined {
  let last: Buffer | undefined
  for (let i = 0; i < tries; i++) {
    let now: Buffer
    try {
      now = readFileSync(file)
    } catch (e) {
      if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null
      blockFor(waitMs)
      continue
    }
    if (last !== undefined && last.equals(now)) return now
    last = now
    if (i > 0) blockFor(waitMs)
  }
  return undefined
}

export type StoredSet = { id: string; manifest: Manifest; bytes: number }

export type BackupDeps = {
  /** The profile (userData). Sets go to `<profile>\backups`. */
  profile: string
  /** Where rclone.conf is now; null when not known. */
  rcloneConf: () => string | null
  app: string
  build: string
  now?: () => number
  /** A line for app.log: never a path or a name. */
  log?: (line: string) => void
  /** Free bytes of the profile's drive (tests); default statfs. */
  freeBytes?: (dir: string) => number | null
  /** Sets a prune must keep whatever their age (the source of a restore asked for). */
  pinned?: () => readonly string[]
}

/** Whether bytes of `name` read as this build's file (a copy is judged by this build, not by the build that made it). */
function readsNow(name: string, bytes: Buffer): boolean {
  if (name === RCLONE_CONF) return judgeConf(bytes) === 'ok'
  const sf = stateFile(name)
  return !!sf && judgeBytes(sf, bytes) === 'ok'
}

function parseManifest(raw: unknown): Manifest | null {
  const m = raw as Manifest | null
  if (!m || typeof m !== 'object' || m.version !== 1 || typeof m.at !== 'number' || !REASONS.includes(m.reason) || !Array.isArray(m.files)) return null
  const files = m.files.filter(
    (f) => !!f && typeof f.name === 'string' && typeof f.sha256 === 'string' && typeof f.bytes === 'number' && typeof f.parsed === 'boolean'
  )
  return { version: 1, at: m.at, reason: m.reason, app: String(m.app ?? ''), build: String(m.build ?? ''), files }
}

export class BackupStore {
  readonly root: string
  private readonly now: () => number

  constructor(private readonly deps: BackupDeps) {
    this.root = path.join(deps.profile, 'backups')
    this.now = deps.now ?? Date.now
  }

  private log(line: string): void {
    try {
      this.deps.log?.(line)
    } catch {
      /* logging never stops a backup */
    }
  }

  /** The complete sets, newest first. A folder without a readable manifest is not a set (and is never removed here). */
  list(): StoredSet[] {
    let names: string[]
    try {
      names = readdirSync(this.root)
    } catch {
      return []
    }
    const sets: StoredSet[] = []
    for (const id of names) {
      if (!isSetId(id)) continue
      const manifest = parseManifest(readJson(path.join(this.root, id, 'manifest.json')))
      if (!manifest) continue
      sets.push({ id, manifest, bytes: manifest.files.reduce((n, f) => n + f.bytes, 0) })
    }
    return sets.sort((a, b) => b.manifest.at - a.manifest.at || (a.id < b.id ? 1 : -1))
  }

  manifestOf(id: string): Manifest | null {
    if (!isSetId(id)) return null
    return parseManifest(readJson(path.join(this.root, id, 'manifest.json')))
  }

  info(): BackupInfo {
    const sets = this.list()
    const good = sets.find((s) => s.manifest.files.every((f) => f.parsed))
    return {
      count: sets.length,
      newestAt: sets[0]?.manifest.at ?? null,
      newestGoodAt: good?.manifest.at ?? null,
      rcloneConfCopies: sets.filter((s) => s.manifest.files.some((f) => f.name === RCLONE_CONF && f.parsed)).length
    }
  }

  /** A file of a set, only when its bytes still match the manifest. */
  read(id: string, name: string): Buffer | null {
    const m = this.manifestOf(id)
    const f = m?.files.find((x) => x.name === name)
    if (!m || !f) return null
    try {
      const bytes = readFileSync(path.join(this.root, id, name))
      return sha256(bytes) === f.sha256 ? bytes : null
    } catch {
      return null
    }
  }

  /**
   * The newest set in which `name` read (and still matches its manifest), judged again by this build's rule: a copy
   * another build marked readable may be of a shape this build does not read (review S2).
   */
  newestGood(name: string): { id: string; at: number; bytes: Buffer } | null {
    for (const s of this.list()) {
      const f = s.manifest.files.find((x) => x.name === name)
      if (!f?.parsed) continue
      const bytes = this.read(s.id, name)
      if (bytes && readsNow(name, bytes)) return { id: s.id, at: s.manifest.at, bytes }
    }
    return null
  }

  /**
   * Makes a set now. Each file is copied only when two reads agree and the copy reads back the same; a file that is not
   * there is left out. Null when nothing could be kept (or the drive is too full). Prunes afterwards.
   */
  make(reason: BackupReason, o: { pinned?: readonly string[] } = {}): StoredSet | null {
    const free = (this.deps.freeBytes ?? freeOn)(this.deps.profile)
    if (free !== null && free < MIN_FREE_BYTES) {
      this.log('백업 건너뜀: 디스크 공간이 거의 없음')
      return null
    }
    const at = this.now()
    let id = setIdOf(new Date(at), reason)
    for (let n = 2; existsSync(path.join(this.root, id)) || existsSync(path.join(this.root, `${id}.partial`)); n++) {
      id = `${setIdOf(new Date(at), reason)}-${n}`
    }
    const partial = path.join(this.root, `${id}.partial`)
    const files: ManifestFile[] = []
    try {
      mkdirSync(partial, { recursive: true })
      // v13.10 review M1: never the files kept out of backups on purpose (recent searches), even if one were listed.
      const sources: { name: string; from: string; judge: (b: Buffer) => 'ok' | 'bad' | 'other'; origin?: string }[] = STATE_FILES.filter((f) => !NOT_BACKED_UP.includes(f.name)).map((f) => ({
        name: f.name,
        from: path.join(this.deps.profile, f.name),
        judge: (b: Buffer) => judgeBytes(f, b)
      }))
      const conf = this.deps.rcloneConf()
      if (conf) sources.push({ name: RCLONE_CONF, from: conf, judge: judgeConf, origin: conf })
      let skipped = 0
      for (const s of sources) {
        const bytes = readStable(s.from)
        if (bytes === null) continue
        if (bytes === undefined || bytes.length > MAX_FILE_BYTES) {
          skipped++
          continue
        }
        const to = path.join(partial, s.name)
        writeFileSync(to, bytes)
        const sum = sha256(bytes)
        if (sha256(readFileSync(to)) !== sum) {
          skipped++
          continue
        }
        files.push({ name: s.name, bytes: bytes.length, sha256: sum, parsed: s.judge(bytes) === 'ok', ...(s.origin ? { origin: s.origin } : {}) })
      }
      if (files.length === 0) {
        rmSync(partial, { recursive: true, force: true })
        return null
      }
      const manifest: Manifest = { version: 1, at, reason, app: this.deps.app, build: this.deps.build, files }
      writeJsonAtomic(path.join(partial, 'manifest.json'), manifest)
      renameSync(partial, path.join(this.root, id))
      const bad = files.filter((f) => !f.parsed).length
      this.log(`백업 만듦 (${REASON_TEXT[reason]}): 파일 ${files.length}개${bad ? `, 읽을 수 없는 것 ${bad}개` : ''}${skipped ? `, 건너뜀 ${skipped}개` : ''}`)
      this.prune(o.pinned)
      return { id, manifest, bytes: files.reduce((n, f) => n + f.bytes, 0) }
    } catch (e) {
      // The code only: the text names the folder.
      this.log(`백업 실패: ${String((e as NodeJS.ErrnoException | null)?.code ?? 'error')}`)
      try {
        rmSync(partial, { recursive: true, force: true })
      } catch {
        /* the next prune removes it */
      }
      return null
    }
  }

  /**
   * Removes the sets setsToKeep drops — never `pinned` ones nor those deps.pinned names (the source of a restore) — and
   * folders of sets cut short (`.partial`) older than a minute.
   */
  prune(pinned: readonly string[] = []): void {
    const sets = this.list()
    let alsoPinned: readonly string[] = []
    try {
      alsoPinned = this.deps.pinned?.() ?? []
    } catch {
      alsoPinned = []
    }
    const { drop } = setsToKeep(
      sets.map((s) => ({ id: s.id, at: s.manifest.at, allParsed: s.manifest.files.every((f) => f.parsed), bytes: s.bytes })),
      { pinned: [...pinned, ...alsoPinned] }
    )
    for (const id of drop) {
      try {
        rmSync(path.join(this.root, id), { recursive: true, force: true })
      } catch {
        /* held open for a moment: the next prune */
      }
    }
    let names: string[] = []
    try {
      names = readdirSync(this.root)
    } catch {
      return
    }
    for (const n of names) {
      if (!n.endsWith('.partial')) continue
      try {
        const p = path.join(this.root, n)
        // The file clock, not `now`: a set being written by this process right now is younger than a minute.
        if (Date.now() - statSync(p).mtimeMs > 60_000) rmSync(p, { recursive: true, force: true })
      } catch {
        /* the next prune */
      }
    }
  }

  /** Every set as the restore list shows it, each file against the file now (`confNow`: where rclone.conf is now). */
  views(confNow: string | null): BackupSetView[] {
    // Each file now is read, hashed and counted once for all sets (review N7: a big transfers.json parsed per set).
    const nowOf = new Map<string, { bytes: Buffer; sha: string; count: number | null } | null>()
    const current = (name: string): { bytes: Buffer; sha: string; count: number | null } | null => {
      if (!nowOf.has(name)) {
        const from = name === RCLONE_CONF ? confNow : path.join(this.deps.profile, name)
        let b: Buffer | null = null
        try {
          b = from ? readFileSync(from) : null
        } catch {
          b = null
        }
        const sf = stateFile(name)
        nowOf.set(
          name,
          b === null
            ? null
            : { bytes: b, sha: sha256(b), count: name === RCLONE_CONF ? confRemotes(b.toString('utf8')).length : sf ? countOf(sf, b) : null }
        )
      }
      return nowOf.get(name) ?? null
    }
    return this.list().map((s) => {
      const files: BackupFileView[] = []
      const changes: string[] = []
      const order = [...STATE_FILES.map((f) => f.name), RCLONE_CONF]
      for (const name of order) {
        const f = s.manifest.files.find((x) => x.name === name)
        if (!f) continue
        const now = current(name)
        const same = now !== null && now.sha === f.sha256
        let change: string | null
        let label: string
        if (name === RCLONE_CONF) {
          label = RCLONE_CONF_LABEL
          const then = same ? null : this.read(s.id, name)
          change = changeOf({
            parsed: f.parsed,
            same,
            nowPresent: now !== null,
            nowCount: now?.count ?? null,
            thenCount: then ? confRemotes(then.toString('utf8')).length : null,
            unit: '개 리모트'
          })
        } else {
          const sf = stateFile(name)!
          label = sf.label
          const then = sf.count && !same ? this.read(s.id, name) : null
          change = changeOf({
            parsed: f.parsed,
            same,
            nowPresent: now !== null,
            nowCount: now?.count ?? null,
            thenCount: then ? countOf(sf, then) : null
          })
        }
        files.push({ name, label, parsed: f.parsed, change, ...(name === RCLONE_CONF ? { rcloneConf: true as const } : {}) })
        if (change !== '같음') changes.push(`${label}: ${change}`)
      }
      return {
        id: s.id,
        at: s.manifest.at,
        reason: s.manifest.reason,
        reasonText: REASON_TEXT[s.manifest.reason],
        allParsed: s.manifest.files.every((x) => x.parsed),
        bytes: s.bytes,
        files,
        changes
      }
    })
  }
}

/** Free bytes of the drive holding `dir`, null when it can not be asked. */
export function freeOn(dir: string): number | null {
  try {
    const st = statfsSync(dir)
    return Number(st.bavail) * Number(st.bsize)
  } catch {
    return null
  }
}

// ---- restore, applied at the next start ----

export const PENDING_RESTORE = 'pending-restore.json'
export type PendingRestore = { version: 1; set: string; files?: string[]; rcloneConf: boolean; at: number }

export function parsePending(raw: unknown): PendingRestore | null {
  const p = raw as PendingRestore | null
  if (!p || typeof p !== 'object' || p.version !== 1 || !isSetId(p.set) || typeof p.at !== 'number') return null
  const files = Array.isArray(p.files) ? p.files.filter((f): f is string => typeof f === 'string') : undefined
  return { version: 1, set: p.set, rcloneConf: p.rcloneConf === true, at: p.at, ...(files ? { files } : {}) }
}

/**
 * `put`: replaced. `failed`: its copy could not be read or written. `notSaved`: left as it is, because the set made
 * first does not hold its current bytes (held by another program, or too big): replacing it would lose them (review S1).
 */
export type RestoreOutcome = {
  set: string
  at: number | null
  put: string[]
  failed: string[]
  notSaved: string[]
  before: string | null
  refused?: 'no-set' | 'no-before'
}

/**
 * Applies a restore that was asked for. The planned copies are read and verified first, before anything is written or
 * pruned (the set may be the oldest, which the next set would push out: review M1; it is also pinned). Then the files
 * as they are now become a 'before-restore' set (without it, nothing is replaced). Then each planned file is written
 * over its place (flushed, tmp + rename) — only when its current bytes are in that set, or it is not there now.
 * `confNow`: where rclone.conf goes (rclone's config path as last known), else the place it was copied from.
 */
export function applyRestore(store: BackupStore, pending: PendingRestore, o: { profile: string; confNow: string | null }): RestoreOutcome {
  const manifest = store.manifestOf(pending.set)
  const empty = { put: [] as string[], failed: [] as string[], notSaved: [] as string[] }
  if (!manifest) return { set: pending.set, at: null, ...empty, before: null, refused: 'no-set' }
  const plan = restorePlan(manifest, { files: pending.files, rcloneConf: pending.rcloneConf })
  const copies = new Map<string, Buffer>()
  const failed: string[] = []
  for (const name of plan.put) {
    const bytes = store.read(pending.set, name)
    if (bytes && readsNow(name, bytes)) copies.set(name, bytes)
    else failed.push(name)
  }
  const before = store.make('before-restore', { pinned: [pending.set] })
  if (!before) return { set: pending.set, at: manifest.at, ...empty, failed: plan.put, before: null, refused: 'no-before' }
  const put: string[] = []
  const notSaved: string[] = []
  for (const [name, bytes] of copies) {
    const to =
      name === RCLONE_CONF ? (o.confNow ?? manifest.files.find((f) => f.name === RCLONE_CONF)?.origin ?? null) : path.join(o.profile, name)
    if (!to) {
      failed.push(name)
      continue
    }
    const now = readStable(to)
    if (now === undefined) {
      notSaved.push(name)
      continue
    }
    if (now !== null) {
      const saved = before.manifest.files.find((f) => f.name === name)
      if (!saved || saved.sha256 !== sha256(now)) {
        notSaved.push(name)
        continue
      }
    }
    try {
      // Never the older list alone: what was hidden since then would show.
      const merge = name === 'hidden.json' && now !== null && readsNow(name, now)
      const out = merge ? Buffer.from(JSON.stringify(mergeHidden(parseHidden(JSON.parse(bytes.toString('utf8'))), parseHidden(JSON.parse(now.toString('utf8')))))) : bytes
      writeFlushed(to, out, '.restore-tmp')
      put.push(name)
    } catch {
      failed.push(name)
    }
  }
  return { set: pending.set, at: manifest.at, put, failed, notSaved, before: before.id }
}
