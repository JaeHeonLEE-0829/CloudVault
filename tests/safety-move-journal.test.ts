// v13.4 S6: the journal of a move of several steps — its life cycle — and the re-run after a cut: the same request
// without what went (move.ts `resume`) finishes the move and runs again as a no-op. Against a real rclone (openVault).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { openVault, type VaultFixture } from './transfer-fixture'
import { moveVaultItems, type MoveDeps } from '../src/main/vault/move'
import type { ChangeContext } from '../src/main/vault/changeRules'
import { listFs } from '../src/main/vault/mount'
import type { RcCaller } from '../src/main/rclone/client'
import { JOURNAL_FILE, MoveJournalFile, needsJournal, noticeOf, parseJournal, remainingPaths } from '../src/main/safety/moveJournal'

const dirs: string[] = []
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-journal-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('the journal', () => {
  it('is kept for more than one item or a choice', () => {
    expect(needsJournal(1, undefined)).toBe(false)
    expect(needsJournal(2, undefined)).toBe(true)
    expect(needsJournal(1, 'merge')).toBe(true)
    expect(needsJournal(1, 'keepBoth')).toBe(true)
  })

  it('is written before the move, follows its steps (at most once a second), and goes at a clean end', async () => {
    const dir = tmp()
    let t = 1000
    const j = new MoveJournalFile(dir, { now: () => t, writeMs: 1000 })
    const run = j.begin({ paths: ['a/1', 'a/2', 'a/3'], target: 'b', choice: 'merge' })
    expect(j.read()).toMatchObject({ paths: ['a/1', 'a/2', 'a/3'], target: 'b', choice: 'merge', done: 0, moved: 0, startedAt: 1000 })
    t += 2000
    run.step(1, 4)
    expect(j.read()).toMatchObject({ done: 1, moved: 4 })
    t += 10
    run.step(2, 9)
    // Not yet written: within the second.
    expect(j.read()).toMatchObject({ done: 1, moved: 4 })
    await new Promise((r) => setTimeout(r, 1100))
    expect(j.read()).toMatchObject({ done: 2, moved: 9 })
    run.end({ keep: false })
    expect(fs.existsSync(path.join(dir, JOURNAL_FILE))).toBe(false)
    expect(j.read()).toBeNull()
  })

  it('is kept, marked, when rclone went away during the move; a step after the end changes nothing', () => {
    const dir = tmp()
    const j = new MoveJournalFile(dir, { writeMs: 0 })
    const run = j.begin({ paths: ['a/1', 'a/2'], target: '' })
    run.step(1, 1)
    run.end({ keep: true })
    run.step(2, 2)
    const kept = j.read()!
    expect(kept).toMatchObject({ done: 1, moved: 1, cut: 'rclone', choice: null, target: '' })
    expect(noticeOf(kept)).toMatchObject({ total: 2, done: 1, moved: 1, cut: 'rclone', choice: null })
    expect(remainingPaths(kept)).toEqual(['a/2'])
  })

  it('a journal found at start (the app ended during the move) is a crash cut; a broken one is none', () => {
    expect(noticeOf(parseJournal({ version: 1, startedAt: 5, paths: ['x/a', 'x/b'], target: 'y', choice: 'keepBoth', done: 9, moved: 3 })!)).toEqual({
      total: 2,
      done: 2,
      moved: 3,
      choice: 'keepBoth',
      target: 'y',
      startedAt: 5,
      cut: 'crash'
    })
    expect(parseJournal({ version: 1, paths: [], target: '' })).toBeNull()
    expect(parseJournal('garbage')).toBeNull()
  })
})

// ---- the re-run against a real rclone ----

let v: VaultFixture
beforeAll(async () => {
  v = await openVault('cloudvault-journal-')
}, 60_000)
afterAll(async () => {
  await v?.close()
})

const ctx: ChangeContext = { migrationBusy: false, verifyRunning: false, batches: [], xdrive: { mounted: false, letter: 'X:', queued: [], copying: [], leftover: 0 }, pendingDeletes: [] }
let n = 0
const deps = (rc: RcCaller): MoveDeps => ({
  rc,
  vaultRemote: 'gcrypt',
  fresh: { driveRemote: 'gdrive', vaultFolder: 'vault', nonce: `jr-${++n}` },
  protectedRemotes: [],
  group: `jrgroup-${n}`
})
const names = async (p: string): Promise<string[]> => (await listFs(v.daemon.rc, 'gcrypt:', p).catch(() => [])).map((e) => e.name).sort()

/**
 * An rc that is cut at the `at`-th move of a file: 'before' — the app ended before rclone moved it; 'after' — rclone
 * moved it and the app ended before it heard so.
 */
function cutAt(at: number, when: 'before' | 'after'): RcCaller {
  let moves = 0
  return (async (p: string, params?: Record<string, unknown>) => {
    if (p === 'operations/movefile' && ++moves === at) {
      if (when === 'after') await v.daemon.rc(p, params)
      throw new Error('cut')
    }
    return v.daemon.rc(p, params)
  }) as RcCaller
}

/** A first run cut off, with its journal as the app would have left it, then the resume (twice). */
async function cutThenResume(o: { paths: string[]; target: string; choice?: 'keepBoth' | 'merge'; rc: RcCaller }): Promise<{ first: unknown; second: unknown; third: unknown; journal: ReturnType<MoveJournalFile['read']> }> {
  const journal = new MoveJournalFile(tmp(), { writeMs: 0 })
  const run = journal.begin({ paths: o.paths, target: o.target, choice: o.choice })
  const first = await moveVaultItems({
    ...deps(o.rc),
    paths: o.paths,
    target: o.target,
    ctx,
    choice: o.choice,
    relistMs: 50,
    // As index.ts: the journal keeps `settled` (v13.6), the asked paths from the first that all went.
    onProgress: (done, _total, moved, settled) => run.step(settled ?? done, moved ?? done)
  })
  // The app ended here: no end(), the journal stays.
  const j = journal.read()!
  const again = { ...deps(v.daemon.rc), target: j.target, ctx, choice: j.choice ?? undefined, relistMs: 50, resume: true }
  const second = await moveVaultItems({ ...again, paths: remainingPaths(j) })
  const third = await moveVaultItems({ ...again, paths: remainingPaths(j) })
  return { first, second, third, journal: j }
}

describe('resuming a cut-off move', () => {
  it('several items: the one cut before it moved goes now, the ones that went are not moved again; a second run does nothing', async () => {
    for (const f of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) await v.inVault(`r1/src/${f}`, f)
    await v.inVault('r1/dst/k.txt', 'k')
    const r = await cutThenResume({ paths: ['a.txt', 'b.txt', 'c.txt', 'd.txt'].map((f) => `r1/src/${f}`), target: 'r1/dst', rc: cutAt(3, 'before') })
    // v13.6 M2: all four go at once; c.txt is cut, d.txt (under way beside it) went.
    expect(r.first).toMatchObject({ moved: 3, total: 4, failed: { name: 'c.txt' } })
    // The journal keeps a, b: d.txt went, but after c.txt that did not; the resume asks for both and leaves d.txt out.
    expect(r.journal).toMatchObject({ done: 2, moved: 3 })
    expect(r.second).toEqual({ moved: 1, total: 1, went: ['r1/src/c.txt'] })
    expect(r.third).toEqual({ moved: 0, total: 0, went: [] })
    expect(await names('r1/src')).toEqual([])
    expect(await names('r1/dst')).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'k.txt'])
  }, 60_000)

  it('the item under way when the app ended had already moved: it is left out, not moved twice nor refused', async () => {
    for (const f of ['a.txt', 'b.txt', 'c.txt']) await v.inVault(`r2/src/${f}`, f)
    await v.inVault('r2/dst/k.txt', 'k')
    const r = await cutThenResume({ paths: ['a.txt', 'b.txt', 'c.txt'].map((f) => `r2/src/${f}`), target: 'r2/dst', rc: cutAt(2, 'after') })
    expect(r.journal).toMatchObject({ done: 1 })
    // b.txt went in the cut run though the journal did not hear it, and c.txt went beside it (v13.6 M2: at once):
    // nothing is left to move.
    expect(r.second).toEqual({ moved: 0, total: 0, went: [] })
    expect(r.third).toEqual({ moved: 0, total: 0, went: [] })
    expect(await names('r2/dst')).toEqual(['a.txt', 'b.txt', 'c.txt', 'k.txt'])
  }, 60_000)

  it('keep both: what went keeps its numbered name and nothing gets a second number', async () => {
    for (const f of ['a.txt', 'b.txt', 'c.txt']) await v.inVault(`r3/src/${f}`, `new ${f}`)
    for (const f of ['a.txt', 'b.txt']) await v.inVault(`r3/dst/${f}`, `old ${f}`)
    const r = await cutThenResume({ paths: ['a.txt', 'b.txt', 'c.txt'].map((f) => `r3/src/${f}`), target: 'r3/dst', choice: 'keepBoth', rc: cutAt(2, 'after') })
    expect(r.third).toMatchObject({ moved: 0, total: 0 })
    expect(await names('r3/src')).toEqual([])
    expect(await names('r3/dst')).toEqual(['a (1).txt', 'a.txt', 'b (1).txt', 'b.txt', 'c.txt'])
  }, 60_000)

  it('merge: a folder cut half-way through is merged to its end and removed; nothing is doubled', async () => {
    for (const f of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) await v.inVault(`r4/src/S/${f}`, f)
    await v.inVault('r4/src/other.txt', 'o')
    await v.inVault('r4/dst/S/x.txt', 'x')
    const r = await cutThenResume({ paths: ['r4/src/S', 'r4/src/other.txt'], target: 'r4/dst', choice: 'merge', rc: cutAt(3, 'before') })
    // v13.6 M2: other.txt (a file) goes first; then S's four files at once: b.txt is cut, a, c and d went.
    expect(r.first).toMatchObject({ moved: 1, total: 2, failed: { name: 'S/b.txt' } })
    // S, asked first, did not go all the way: the journal keeps nothing as done, and counts the four that went.
    expect(r.journal).toMatchObject({ done: 0, moved: 4 })
    // The resume leaves other.txt out (gone) and merges what is left of S.
    expect(r.second).toMatchObject({ moved: 1, total: 1, went: ['r4/src/S'] })
    expect(r.third).toEqual({ moved: 0, total: 0, went: [] })
    expect(await names('r4/src')).toEqual([])
    expect(await names('r4/dst')).toEqual(['S', 'other.txt'])
    expect(await names('r4/dst/S')).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'x.txt'])
  }, 60_000)
})
