// The start marker and the safe-mode decision (v13.4 S2). Each run is written down when it starts (`ok: false`) and
// marked `ok` after 60 s of healthy running or at a clean quit; `clean` only at a clean quit (or the end of the Windows
// session). A start that never became ok is an unclean start. Three unclean starts within ten minutes — counted only
// after the last run that became ok, so that one good run (the safe-mode one included) ends the count — put the next
// start in safe mode. `--safe` (the start-up dialog adds `--safe-dialog`) does too; `--normal` never. Safe mode is for
// one run: nothing of it is kept but this history.
import path from 'node:path'
import type { SafeMode } from '../../shared/safety'
import { readJson, writeJsonAtomic } from './files'

export const SAFE_AFTER = 3
export const SAFE_WINDOW_MS = 10 * 60 * 1000
export const HEALTHY_MS = 60 * 1000
const KEEP_RUNS = 20

export const SAFE_ARG = '--safe'
export const SAFE_DIALOG_ARG = '--safe-dialog'
export const NORMAL_ARG = '--normal'
/**
 * v13.32: turns every picture of the vault off (thumbnails, folder pictures, the hover preview) and keeps it so: before
 * the window of a first start, at once in the instance that runs already. PC방 세팅 starts the app with it.
 */
export const PREVIEWS_OFF_ARG = '--previews-off'
/** On the start elevation.ts makes: still elevated then (UAC is off, or Explorer is elevated too), it runs as it is. */
export const LOWERED_ARG = '--lowered'

/** `at`: when it started. `ok`: it ran 60 s or quit cleanly. `clean`: it quit cleanly. `safe`: it ran in safe mode. */
export type RunEntry = { at: number; ok: boolean; clean: boolean; safe?: true }
/**
 * run.json. `build`: the build of the last run (a set is made at the first start of another). `rcloneConf`: where rclone
 * said its config was (a restore at start needs it before rclone runs). `runs`: newest last.
 */
export type RunFile = { version: 1; runs: RunEntry[]; build?: string; rcloneConf?: string }

export function parseRunFile(raw: unknown): RunFile {
  const r = raw as RunFile | null
  const runs = Array.isArray(r?.runs)
    ? r.runs
        .filter((x) => !!x && typeof x.at === 'number' && Number.isFinite(x.at))
        .map((x) => ({ at: x.at, ok: x.ok === true, clean: x.clean === true, ...(x.safe === true ? { safe: true as const } : {}) }))
    : []
  return {
    version: 1,
    runs,
    ...(typeof r?.build === 'string' ? { build: r.build } : {}),
    ...(typeof r?.rcloneConf === 'string' ? { rcloneConf: r.rcloneConf } : {})
  }
}

/** The unclean starts that count now: after the last run that became ok, and within the window. */
export function uncleanStarts(runs: readonly RunEntry[], now: number): number {
  let n = 0
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i]
    if (r.ok) break
    if (now - r.at <= SAFE_WINDOW_MS) n++
  }
  return n
}

/** Whether this start is in safe mode, from the arguments and the runs before it (this one not yet written). */
export function safeModeFor(o: { runs: readonly RunEntry[]; now: number; argv: readonly string[] }): SafeMode {
  if (o.argv.includes(NORMAL_ARG)) return { on: false }
  if (o.argv.includes(SAFE_DIALOG_ARG)) return { on: true, reason: 'dialog' }
  if (o.argv.includes(SAFE_ARG)) return { on: true, reason: 'arg' }
  if (uncleanStarts(o.runs, o.now) >= SAFE_AFTER) return { on: true, reason: 'crashes' }
  return { on: false }
}

/** How the run before this one ended: 'first' when there was none. */
export function lastRunEnd(runs: readonly RunEntry[]): 'clean' | 'unclean' | 'first' {
  const last = runs[runs.length - 1]
  return last === undefined ? 'first' : last.clean ? 'clean' : 'unclean'
}

/** The safety argument of a restart's `mode` ('plain': none — the history decides, as at any start). */
export function restartArgs(mode: 'safe' | 'normal' | 'dialog' | 'plain'): string[] {
  if (mode === 'safe') return [SAFE_ARG]
  if (mode === 'dialog') return [SAFE_DIALOG_ARG]
  if (mode === 'normal') return [NORMAL_ARG]
  return []
}

/** Switches this app owns at start: never carried into a restart (a restart the user asked for shows the window). */
const OWN_SWITCHES = [SAFE_ARG, SAFE_DIALOG_ARG, NORMAL_ARG, '--hidden', LOWERED_ARG, PREVIEWS_OFF_ARG]
/** The right-click request's switch (shellContract UPLOAD_LIST_SWITCH): a one-time request, taken already. */
const UPLOAD_LIST = '--upload-list'

/**
 * The arguments `app.relaunch` gets for a restart the user asked for (sandbox review FAIL 1): the ones this process was
 * started with — Chromium's and Electron's own (`--user-data-dir=…` and the like) are kept, else the new instance would
 * open another profile — without the ones this app owns (`--safe`, `--safe-dialog`, `--normal`, `--hidden`, the
 * right-click `--upload-list <file>`), then the new ones. `argv` is process.argv: `[exe, …]` packaged,
 * `[electron, <app folder>, …]` in a development run (the app folder stays first).
 */
export function relaunchArgv(argv: readonly string[], packaged: boolean, extra: readonly string[]): string[] {
  const rest = argv.slice(1)
  const head: string[] = []
  // A development run: Electron's first argument is the app (a folder or a file), not a switch.
  if (!packaged && rest.length > 0 && !rest[0].startsWith('-')) head.push(rest.shift()!)
  const kept: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    const lower = a.toLowerCase()
    if (OWN_SWITCHES.includes(lower)) continue
    if (lower === UPLOAD_LIST) {
      // Its value follows unless it is another switch.
      if (rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) i++
      continue
    }
    if (lower.startsWith(`${UPLOAD_LIST}=`)) continue
    kept.push(a)
  }
  return [...head, ...kept, ...extra]
}

/** run.json in `<profile>\safety`: begin() at start, healthy() after 60 s, ended() at a clean quit. Never throws. */
export class RunMarker {
  private readonly file: string
  private data: RunFile
  private entry: RunEntry | null = null

  constructor(dir: string) {
    this.file = path.join(dir, 'run.json')
    this.data = parseRunFile(readJson(this.file))
  }

  /** The runs before this one (newest last). */
  get previous(): readonly RunEntry[] {
    return this.entry ? this.data.runs.slice(0, -1) : this.data.runs
  }

  /** Every run kept, this one included (newest last). */
  get runs(): readonly RunEntry[] {
    return this.data.runs
  }

  get lastBuild(): string | null {
    return this.data.build ?? null
  }

  get rcloneConf(): string | null {
    return this.data.rcloneConf ?? null
  }

  /** Writes this run down as not yet ok. */
  begin(o: { now: number; build: string; safe: boolean }): void {
    this.entry = { at: o.now, ok: false, clean: false, ...(o.safe ? { safe: true as const } : {}) }
    this.data = { ...this.data, build: o.build, runs: [...this.data.runs, this.entry].slice(-KEEP_RUNS) }
    this.save()
  }

  /** 60 s of healthy running: this start was not an unclean one. */
  healthy(): void {
    if (!this.entry || this.entry.ok) return
    this.entry.ok = true
    this.save()
  }

  /** A clean quit (or the end of the Windows session). */
  ended(): void {
    if (!this.entry) return
    this.entry.ok = true
    this.entry.clean = true
    this.save()
  }

  setRcloneConf(p: string): void {
    if (this.data.rcloneConf === p) return
    this.data = { ...this.data, rcloneConf: p }
    this.save()
  }

  private save(): void {
    try {
      writeJsonAtomic(this.file, this.data)
    } catch {
      /* the marker is only a hint: a run that can not be written counts as nothing */
    }
  }
}
