// v13.4 S2: the start marker and the safe-mode decision — three unclean starts in ten minutes, `--safe`, the start-up
// dialog; one good run ends the count; safe mode is for one run and can always be left.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  NORMAL_ARG,
  RunMarker,
  SAFE_ARG,
  SAFE_DIALOG_ARG,
  SAFE_WINDOW_MS,
  lastRunEnd,
  parseRunFile,
  relaunchArgv,
  restartArgs,
  safeModeFor,
  uncleanStarts,
  type RunEntry
} from '../src/main/safety/runMarker'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-run-'))
  dirs.push(d)
  return d
}

const now = 10_000_000_000
const run = (minutesAgo: number, ok: boolean, clean = ok): RunEntry => ({ at: now - minutesAgo * 60_000, ok, clean })

describe('the safe-mode decision', () => {
  it('three unclean starts within ten minutes put the next start in safe mode', () => {
    expect(safeModeFor({ runs: [run(8, false), run(5, false), run(1, false)], now, argv: [] })).toEqual({ on: true, reason: 'crashes' })
  })
  it('two are not enough, nor three spread over more than ten minutes', () => {
    expect(safeModeFor({ runs: [run(5, false), run(1, false)], now, argv: [] })).toEqual({ on: false })
    expect(safeModeFor({ runs: [run(30, false), run(5, false), run(1, false)], now, argv: [] })).toEqual({ on: false })
  })
  it('a run that became ok ends the count (the safe-mode run itself included): no safe mode one can not leave', () => {
    expect(uncleanStarts([run(9, false), run(8, false), run(7, false), run(6, true), run(1, false)], now)).toBe(1)
    expect(safeModeFor({ runs: [run(9, false), run(8, false), run(7, false), run(6, true)], now, argv: [] })).toEqual({ on: false })
  })
  it('a run that ran a while and then ended badly (ok, not clean) is no unclean start', () => {
    expect(uncleanStarts([run(3, true, false), run(2, true, false), run(1, true, false)], now)).toBe(0)
  })
  it('the arguments: --safe, the start-up dialog, and --normal which always wins', () => {
    expect(safeModeFor({ runs: [], now, argv: ['app.exe', SAFE_ARG] })).toEqual({ on: true, reason: 'arg' })
    expect(safeModeFor({ runs: [], now, argv: ['app.exe', SAFE_DIALOG_ARG] })).toEqual({ on: true, reason: 'dialog' })
    const crashes = [run(3, false), run(2, false), run(1, false)]
    expect(safeModeFor({ runs: crashes, now, argv: [NORMAL_ARG] })).toEqual({ on: false })
  })
  it('the window is ten minutes', () => {
    expect(SAFE_WINDOW_MS).toBe(600_000)
  })
})

describe('how the last run ended', () => {
  it('first, clean, unclean', () => {
    expect(lastRunEnd([])).toBe('first')
    expect(lastRunEnd([run(5, true, true)])).toBe('clean')
    expect(lastRunEnd([run(5, true, false)])).toBe('unclean')
    expect(lastRunEnd([run(5, false, false)])).toBe('unclean')
  })
})

describe('restart arguments', () => {
  it('only the safety argument of the mode; never --hidden or a right-click request', () => {
    expect(restartArgs('safe')).toEqual([SAFE_ARG])
    expect(restartArgs('normal')).toEqual([NORMAL_ARG])
    expect(restartArgs('dialog')).toEqual([SAFE_DIALOG_ARG])
    expect(restartArgs('plain')).toEqual([])
  })
})

describe('relaunch arguments (sandbox review FAIL 1)', () => {
  it('packaged: the original switches stay (another profile folder included); ours and the right-click request go', () => {
    const argv = ['C:\\Program Files\\CloudVault\\CloudVault.exe', '--user-data-dir=C:\\sb\\profile', '--hidden', '--safe', '--upload-list', 'C:\\inbox\\a.txt', '--lang=ko']
    expect(relaunchArgv(argv, true, [NORMAL_ARG])).toEqual(['--user-data-dir=C:\\sb\\profile', '--lang=ko', NORMAL_ARG])
    expect(relaunchArgv(['CloudVault.exe', '--upload-list=C:\\x.txt', '--safe-dialog', '--normal'], true, [])).toEqual([])
    expect(relaunchArgv(['CloudVault.exe'], true, [SAFE_ARG])).toEqual([SAFE_ARG])
  })
  it('a development run: Electron’s app folder stays first', () => {
    expect(relaunchArgv(['C:\\node_modules\\electron\\dist\\electron.exe', '.', '--user-data-dir=D:\\p', '--hidden'], false, [SAFE_DIALOG_ARG])).toEqual([
      '.',
      '--user-data-dir=D:\\p',
      SAFE_DIALOG_ARG
    ])
    expect(relaunchArgv(['electron.exe', 'D:\\CloudVault', '--upload-list', '--other'], false, [])).toEqual(['D:\\CloudVault', '--other'])
  })
  it('the switch names are matched without regard to case (Chromium lowercases them)', () => {
    expect(relaunchArgv(['a.exe', '--HIDDEN', '--Safe', '--Upload-List', 'f'], true, [])).toEqual([])
  })
})

describe('RunMarker', () => {
  it('writes the run down not ok, marks it ok after a healthy minute, clean at a clean quit; keeps 20 runs', () => {
    const dir = tmp()
    const m = new RunMarker(dir)
    expect(m.previous).toEqual([])
    m.begin({ now: 1, build: 'b1', safe: false })
    expect(new RunMarker(dir).previous).toEqual([{ at: 1, ok: false, clean: false }])
    m.healthy()
    expect(new RunMarker(dir).previous).toEqual([{ at: 1, ok: true, clean: false }])
    m.ended()
    const again = new RunMarker(dir)
    expect(again.previous).toEqual([{ at: 1, ok: true, clean: true }])
    expect(again.lastBuild).toBe('b1')
    for (let i = 2; i < 30; i++) new RunMarker(dir).begin({ now: i, build: 'b1', safe: i === 29 })
    const last = new RunMarker(dir)
    expect(last.previous).toHaveLength(20)
    expect(last.previous[19]).toEqual({ at: 29, ok: false, clean: false, safe: true })
  })
  it('three killed starts in a row: the fourth is in safe mode, and a healthy safe run ends it', () => {
    const dir = tmp()
    let t = now
    for (let i = 0; i < 3; i++) {
      new RunMarker(dir).begin({ now: t, build: 'b', safe: false })
      t += 30_000
    }
    const fourth = new RunMarker(dir)
    expect(safeModeFor({ runs: fourth.previous, now: t, argv: [] })).toEqual({ on: true, reason: 'crashes' })
    fourth.begin({ now: t, build: 'b', safe: true })
    fourth.ended() // [보통으로 다시 시작]
    const fifth = new RunMarker(dir)
    expect(safeModeFor({ runs: fifth.previous, now: t + 10_000, argv: [] })).toEqual({ on: false })
  })
  it('a broken run.json reads as no history (and remembers where rclone.conf is when told)', () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'run.json'), '{oops')
    const m = new RunMarker(dir)
    expect(m.previous).toEqual([])
    m.setRcloneConf('C:\\x\\rclone.conf')
    expect(new RunMarker(dir).rcloneConf).toBe('C:\\x\\rclone.conf')
    expect(parseRunFile({ runs: [{ at: 'x' }, { at: 5, ok: 1 }] }).runs).toEqual([{ at: 5, ok: false, clean: false }])
  })
})
