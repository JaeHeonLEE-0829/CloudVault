// The bin's engine (v13 bundle C) against the in-memory Drive of helpers/fakeDrive.ts: what it lists, and that it never
// changes or deletes anything but a trashed item of the vault that was asked for.
import { describe, expect, it } from 'vitest'
import { DRIVE_TEXT, DriveApi } from '../src/main/drive/api'
import { BIN_ERROR, RecycleBin, binScreenError, type RecycleBinDeps } from '../src/main/vault/recycleBin'
import { encryptedSize } from '../src/main/transfer/counting'
import type { BinRunning } from '../src/shared/recycleBin'
import { CLIENT_SECRET, CREDS, FOLDER, FakeDrive, REFRESH_TOKEN, did, enc, fakeCrypt } from './helpers/fakeDrive'

const ROOT = did('MYDRIVE')
const VAULT = did('VAULT')
const OTHER = did('OTHER')
const PHOTOS = did('PHOTOS')
/** The fake Drive's clock: when its `trash()` says an item went. */
const T0 = Date.UTC(2026, 11, 8, 3, 0, 0)

/** My Drive with the vault folder (holding 사진/), and a folder that is not the vault's. */
function world(over: Partial<RecycleBinDeps> = {}) {
  const drive = new FakeDrive()
  drive.myDriveRoot = ROOT
  drive.folder(ROOT, 'My Drive')
  drive.folder(VAULT, 'vault', ROOT)
  drive.folder(OTHER, 'other', ROOT)
  drive.folder(PHOTOS, enc('사진'), VAULT)
  const t = { now: 5_000_000 }
  const apiLog: string[] = []
  const api = new DriveApi({
    creds: async () => CREDS,
    fetch: drive.fetch,
    now: () => t.now,
    sleep: async (ms) => {
      t.now += ms
    },
    random: () => 1,
    log: (l) => apiLog.push(l)
  })
  const crypt = fakeCrypt()
  const appLog: string[] = []
  const restored: { id: string; path: string }[] = []
  const deleted: string[] = []
  const asked: string[] = []
  const state = { refuse: null as string | null }
  const bin = new RecycleBin({
    api,
    rc: () => crypt.rc,
    vault: async () => ({ vaultRemote: 'gcrypt', rootId: VAULT }),
    refusal: (path, what) => {
      asked.push(`${what} ${path}`)
      return state.refuse
    },
    onRestored: (r) => void restored.push({ id: r.id, path: r.path }),
    onDeleted: (r) => void deleted.push(r.id),
    appLog: (l) => appLog.push(l),
    sleep: async () => undefined,
    ...over
  })
  /** A vault file (stored name and size as the vault stores them). */
  const file = (label: string, name: string, parent: string, size = 10) => drive.file(did(label), enc(name), parent, encryptedSize(size)).id
  const folder = (label: string, name: string, parent: string) => drive.folder(did(label), enc(name), parent).id
  const live = (id: string): boolean => drive.files.get(id)?.trashed === false
  const liveNames = (parent: string): string[] =>
    [...drive.files.values()].filter((f) => f.parents[0] === parent && !f.trashed).map((f) => Buffer.from(f.name.slice(2), 'hex').toString('utf8')).sort()
  return { drive, api, bin, crypt, t, apiLog, appLog, restored, deleted, asked, state, file, folder, live, liveNames }
}

const failure = async (p: Promise<unknown>): Promise<Error> => {
  try {
    await p
  } catch (e) {
    return e as Error
  }
  throw new Error('did not fail')
}

describe('list', () => {
  it('a deleted file is a line with its name, the folder it was in, and its own size', async () => {
    const w = world()
    const a = w.file('A', '여름.jpg', PHOTOS, 70000)
    w.drive.trash(a)
    const r = await w.bin.list()
    expect(r.lines).toEqual([{ id: a, name: '여름.jpg', isDir: false, folder: '사진', deletedAt: T0, size: 70000, nested: 0 }])
  })

  it('a deleted folder at the top is one line without a size; what was in it is not listed', async () => {
    const w = world()
    const d = w.folder('D', '여행', VAULT)
    w.file('D1', 'a.jpg', d)
    w.drive.trash(d)
    expect((await w.bin.list()).lines).toEqual([{ id: d, name: '여행', isDir: true, folder: '', deletedAt: T0, size: null, nested: 0 }])
  })

  it('a folder deleted the way Explorer does it — every file, each folder, then itself — is ONE line that counts them', async () => {
    const w = world()
    const tree = w.folder('T', 'tree', PHOTOS)
    const sub = w.folder('TS', 'sub', tree)
    const inner = w.folder('TI', 'inner', sub)
    const files = [w.file('T1', '1.txt', tree), w.file('T2', '2.txt', sub), w.file('T3', '3.txt', inner)]
    for (const id of [...files, inner, sub, tree]) w.drive.trash(id)
    const r = await w.bin.list()
    expect(r.lines.map((l) => [l.id, l.nested])).toEqual([[tree, 5]])
  })

  it('something deleted separately under a folder that Google has only flagged as trashed belongs to the top-most trashed folder', async () => {
    const w = world()
    const top = w.folder('P', 'top', VAULT)
    const mid = w.folder('PM', 'mid', top)
    const x = w.file('PX', 'x.txt', mid)
    w.drive.trash(x)
    w.drive.trash(top)
    expect((await w.bin.list()).lines.map((l) => [l.id, l.nested])).toEqual([[top, 1]])
    // Not flagged yet: the folder between still reads live.
    w.drive.lag.set(mid, { value: false, left: 99 })
    expect((await w.bin.list()).lines.map((l) => [l.id, l.nested])).toEqual([[top, 1]])
  })

  it('leaves out what is not the vault’s: outside it, the vault folder itself, a name or a folder that does not decrypt', async () => {
    const w = world()
    const out = w.drive.file(did('OUT'), enc('out.txt'), OTHER).id
    const plain = w.drive.file(did('PLAIN'), 'desktop.ini', VAULT).id
    const odd = w.drive.folder(did('ODD'), 'New folder', VAULT).id
    const inOdd = w.file('INODD', 'x.txt', odd)
    const nameless = w.drive.file(did('EMPTY'), '', VAULT).id
    const good = w.file('GOOD', 'good.txt', VAULT)
    for (const id of [out, plain, inOdd, nameless, good]) w.drive.trash(id)
    expect((await w.bin.list()).lines.map((l) => l.id)).toEqual([good])
    w.drive.trash(VAULT)
    expect((await failure(w.bin.list())).message).toBe(BIN_ERROR.noVault)
  })

  it('one name that does not decrypt does not take the others of its batch with it', async () => {
    const w = world()
    const ids: string[] = []
    for (let i = 0; i < 40; i++) ids.push(w.file(`G${i}`, `g${String(i).padStart(2, '0')}.txt`, VAULT))
    const bad = w.drive.file(did('BAD'), 'not-encrypted', VAULT).id
    for (const id of [...ids, bad]) w.drive.trash(id)
    const r = await w.bin.list()
    expect(r.lines.length).toBe(40)
    // Halved until the bad one stands alone: far fewer calls than one per name.
    const decodes = w.crypt.calls.filter((c) => c.command === 'decode').length
    expect(decodes).toBeGreaterThan(1)
    expect(decodes).toBeLessThan(20)
  })

  it('the time of a delete: Google’s where it gives one, else the app’s own record, else none', async () => {
    const w = world({ deletedAt: (id) => (id === did('B') ? 1_765_000_000_000 : undefined) })
    const a = w.file('A', 'a.txt', VAULT)
    const b = w.file('B', 'b.txt', VAULT)
    const c = w.file('C', 'c.txt', VAULT)
    w.drive.trash(a, Date.UTC(2026, 11, 1))
    w.drive.trash(b)
    w.drive.trash(c)
    delete w.drive.files.get(b)!.trashedTime
    delete w.drive.files.get(c)!.trashedTime
    const at = new Map((await w.bin.list()).lines.map((l) => [l.id, l.deletedAt]))
    expect([at.get(a), at.get(b), at.get(c)]).toEqual([Date.UTC(2026, 11, 1), 1_765_000_000_000, null])
  })

  it('reads page after page and tells how far it is', async () => {
    const w = world()
    for (let i = 0; i < 7; i++) w.drive.trash(w.file(`F${i}`, `f${i}.txt`, PHOTOS))
    w.drive.pageMax = 3
    const seen: number[] = []
    const r = await w.bin.list({ onProgress: (p) => seen.push(p.scanned) })
    expect(r.lines.length).toBe(7)
    expect(r.scanned).toBe(7)
    expect(r.pages).toBe(3)
    expect(seen).toEqual([3, 6, 7])
  })

  it('asks Google only for what was put in the trash itself, and reads the whole trash when Google refuses that term', async () => {
    const w = world()
    const d = w.folder('D', 'd', VAULT)
    for (let i = 0; i < 5; i++) w.file(`I${i}`, `i${i}.txt`, d)
    w.drive.trash(d)
    expect((await w.bin.list()).scanned).toBe(1)
    w.drive.explicitTerm = false
    const r = await w.bin.list()
    expect(r.lines.map((l) => l.id)).toEqual([d])
    expect(r.scanned).toBe(6)
  })

  it('looks up a few unknown folders one by one, many in one pass over all folders', async () => {
    const few = world()
    const a = few.folder('FA', 'a', PHOTOS)
    few.drive.trash(few.file('X', 'x.txt', a))
    expect((await few.bin.list()).lines[0].folder).toBe('사진/a')
    expect(few.drive.requests.some((r) => (r.query.q ?? '').includes('mimeType'))).toBe(false)

    const many = world({ lookupLimit: 4 })
    for (let i = 0; i < 12; i++) many.drive.trash(many.file(`X${i}`, 'x.txt', many.folder(`M${i}`, `m${i}`, PHOTOS)))
    const r = await many.bin.list()
    expect(r.lines.map((l) => l.folder).sort()).toEqual(Array.from({ length: 12 }, (_, i) => `사진/m${i}`).sort())
    expect(many.drive.requests.filter((q) => (q.query.q ?? '') === `mimeType = '${FOLDER}'`).length).toBe(1)
    expect(many.drive.requests.filter((q) => q.method === 'GET' && q.id !== undefined).length).toBeLessThan(10)
  })

  it('stops reading when its signal aborts', async () => {
    const w = world()
    for (let i = 0; i < 6; i++) w.drive.trash(w.file(`F${i}`, `f${i}.txt`, PHOTOS))
    w.drive.pageMax = 2
    const stop = new AbortController()
    const e = await failure(w.bin.list({ signal: stop.signal, onProgress: () => stop.abort() }))
    expect(e.message).toBe(DRIVE_TEXT.stopped)
    expect(w.drive.requests.filter((r) => r.path === '/drive/v3/files' && r.id === undefined).length).toBe(1)
  })
})

/** Item 12: a folder deleted, made again under the same name, deleted again, made a third time. */
function doubled(w: ReturnType<typeof world>) {
  const first = w.folder('S1', 'same', PHOTOS)
  const f1 = w.file('S1F', 'one.txt', first)
  w.drive.trash(first)
  const second = w.folder('S2', 'same', PHOTOS)
  const f2 = w.file('S2F', 'two.txt', second)
  w.drive.trash(second)
  const third = w.folder('S3', 'same', PHOTOS)
  const f3 = w.file('S3F', 'three.txt', third)
  return { first, f1, second, f2, third, f3 }
}

describe('delete for good', () => {
  it('item 12: of two trashed folders of one name beside a live third, exactly the chosen one goes', async () => {
    const w = world()
    const d = doubled(w)
    expect((await w.bin.list()).lines.map((l) => l.name)).toEqual(['same', 'same'])
    const r = await w.bin.deleteForGood([d.first])
    expect(r).toEqual({ requested: 1, doneIds: [d.first], goneIds: [], failed: 0, stopped: 0 })
    expect([d.first, d.f1].some((id) => w.drive.files.has(id))).toBe(false)
    expect([d.second, d.f2, d.third, d.f3].every((id) => w.drive.files.has(id))).toBe(true)
    expect(w.live(d.third) && w.live(d.f3)).toBe(true)
    expect(w.drive.writes().map((q) => [q.method, q.id])).toEqual([['DELETE', d.first]])
    await w.bin.deleteForGood([d.second])
    expect(w.live(d.third) && w.live(d.f3)).toBe(true)
    expect(w.deleted).toEqual([d.first, d.second])
  })

  it('never anything live, outside the vault, the vault folder or what is above it — and nothing is sent for them', async () => {
    const w = world()
    const liveFile = w.file('LIVE', 'live.txt', PHOTOS)
    const outside = w.drive.file(did('OUT'), enc('out.txt'), OTHER).id
    w.drive.trash(outside)
    for (const [id, why] of [
      [liveFile, BIN_ERROR.notTrashed],
      [PHOTOS, BIN_ERROR.notTrashed],
      [outside, BIN_ERROR.outside],
      [OTHER, BIN_ERROR.outside],
      [VAULT, BIN_ERROR.outside],
      [ROOT, BIN_ERROR.outside]
    ] as const) {
      for (const run of [() => w.bin.deleteForGood([id]), () => w.bin.empty([id]), () => w.bin.restore([id])]) {
        const r = await run()
        expect(r.failed).toBe(1)
        expect(r.reason).toBe(why)
      }
    }
    expect(w.drive.writes()).toEqual([])
    expect(w.drive.files.size).toBe(6)
    expect(w.deleted).toEqual([])
    expect(w.restored).toEqual([])
  })

  it('never the vault folder even when it is in the trash itself', async () => {
    const w = world()
    w.drive.trash(VAULT)
    const e = await failure(w.bin.deleteForGood([VAULT]))
    expect(e.message).toBe(BIN_ERROR.noVault)
    expect(w.drive.writes()).toEqual([])
  })

  it('an id that is already gone is told apart, and an id that is no id is refused whole', async () => {
    const w = world()
    const a = w.file('A', 'a.txt', PHOTOS)
    w.drive.trash(a)
    const r = await w.bin.deleteForGood([did('NOPE'), a])
    expect(r).toMatchObject({ doneIds: [a], goneIds: [did('NOPE')], failed: 0 })
    for (const bad of [['trash'], [], [a, a], ['root']]) expect((await failure(w.bin.deleteForGood(bad))).message).toBe(BIN_ERROR.badRequest)
    expect(w.drive.emptyTrashCalls).toBe(0)
  })

  it('asks the caller’s rule with the item’s vault path before it deletes, and keeps to its answer', async () => {
    const w = world()
    const a = w.file('A', 'a.txt', PHOTOS)
    w.drive.trash(a)
    w.state.refuse = '전송 중인 항목과 겹칩니다.'
    const r = await w.bin.deleteForGood([a])
    expect(r).toMatchObject({ failed: 1, reason: '전송 중인 항목과 겹칩니다.' })
    expect(w.asked).toEqual(['delete 사진/a.txt'])
    expect(w.drive.files.has(a)).toBe(true)
  })

  it('does not call it deleted when Drive still has it afterwards', async () => {
    const w = world()
    const a = w.file('A', 'a.txt', PHOTOS)
    w.drive.trash(a)
    let sent = false
    w.drive.onRequest = (q) => {
      // The delete "succeeds" but the item is there when looked at afterwards.
      if (q.method === 'DELETE') sent = true
      else if (sent && q.id === a) w.drive.file(a, enc('a.txt'), PHOTOS)
    }
    const r = await w.bin.deleteForGood([a])
    expect(r).toMatchObject({ doneIds: [], failed: 1, reason: BIN_ERROR.notVerified })
  })

  it('review S2: what Google only flags under a folder that came back is not deleted for good — the item itself must be in the trash', async () => {
    const w = world()
    const top = w.folder('P', 'top', PHOTOS)
    const x = w.file('PX', 'x.txt', top)
    w.drive.trash(top)
    await w.bin.restore([top])
    // Google has not reached it yet: a look at the item still says "in the trash".
    w.drive.lag.set(x, { value: true, left: 99 })
    for (const kind of ['deleteForGood', 'empty'] as const) {
      expect(await w.bin[kind]([x])).toMatchObject({ doneIds: [], goneIds: [], failed: 1, reason: BIN_ERROR.settling })
    }
    expect(w.drive.files.has(x)).toBe(true)
    expect(w.drive.writes().map((q) => q.method)).toEqual(['PATCH'])
  })

  it('review S2: a folder restore that ran out of looks — what was deleted separately under it is not deleted for good in the doubt period', async () => {
    const t = { now: 1_000_000 }
    // No look brings them back and the bin does not get to do it itself: left over, still flagged by themselves.
    const w = world({ now: () => t.now, settleTries: 0 })
    const tree = w.folder('T', 'tree', PHOTOS)
    const sub = w.folder('TS', 'sub', tree)
    const files = [w.file('T1', '1.txt', tree), w.file('T2', '2.txt', sub)]
    for (const id of [...files, sub, tree]) w.drive.trash(id)
    const r = await w.bin.restore([tree])
    expect(r.restored[0]).toMatchObject({ id: tree, came: 0, left: 3 })
    // They are lines of their own now (their folder is live) — and may not be deleted.
    expect((await w.bin.list()).lines.map((l) => l.id).sort()).toEqual([files[0], sub].sort())
    const d = await w.bin.empty([files[0], sub])
    expect(d).toMatchObject({ doneIds: [], failed: 2, reason: BIN_ERROR.settling })
    expect([...files, sub].every((id) => w.drive.files.has(id))).toBe(true)
    expect(w.drive.writes().every((q) => q.method === 'PATCH')).toBe(true)
    // They can still be restored, and once the doubt period is over what is really left can be deleted.
    expect((await w.bin.restore([files[0]])).restored.length).toBe(1)
    t.now += 3 * 60 * 1000 + 1
    expect((await w.bin.deleteForGood([sub])).doneIds).toEqual([sub])
  })

  it('review S2: the same after a restore that was stopped', async () => {
    let stopping: Promise<void> | undefined
    const w = world({ sleep: async () => void (stopping ??= w.bin.stop()) })
    const tree = w.folder('T', 'tree', PHOTOS)
    const a = w.file('T1', '1.txt', tree)
    for (const id of [a, tree]) w.drive.trash(id)
    const r = await w.bin.restore([tree])
    await stopping
    expect(r.restored[0]).toMatchObject({ came: 0, left: 1 })
    expect(await w.bin.deleteForGood([a])).toMatchObject({ doneIds: [], failed: 1, reason: BIN_ERROR.settling })
    expect(w.drive.files.has(a)).toBe(true)
  })

  it('a stop while what is under a restored folder is looked at asks Drive for no further item', async () => {
    let stopping: Promise<void> | undefined
    const w = world()
    const tree = w.folder('T', 'tree', PHOTOS)
    const files: string[] = []
    for (let i = 0; i < 30; i++) files.push(w.file(`N${i}`, `n${i}.txt`, tree))
    for (const id of [...files, tree]) w.drive.trash(id)
    // The first of them that is settled asks for the stop.
    w.bin.on('update', (e: { running: BinRunning | null }) => {
      if (e.running && e.running.done >= 1 && !stopping) stopping = w.bin.stop()
    })
    const r = await w.bin.restore([tree])
    await stopping
    const line = r.restored[0]
    expect(line.came).toBeGreaterThan(0)
    expect(line.came).toBeLessThan(6)
    expect(line.came + line.left).toBe(30)
  })

  it('review S2 and item 12: after a restore beside them, each of two trashed folders of one name can still be deleted, the live third stays', async () => {
    const w = world()
    const d = doubled(w)
    const other = w.folder('O', 'other', PHOTOS)
    w.drive.trash(other)
    await w.bin.restore([other])
    expect((await w.bin.empty([d.first, d.second])).doneIds).toEqual([d.first, d.second])
    expect([d.first, d.f1, d.second, d.f2].some((id) => w.drive.files.has(id))).toBe(false)
    expect(w.live(d.third) && w.live(d.f3) && w.live(other)).toBe(true)
  })

  it('one run at a time', async () => {
    const w = world()
    const a = w.file('A', 'a.txt', PHOTOS)
    const b = w.file('B', 'b.txt', PHOTOS)
    w.drive.trash(a)
    w.drive.trash(b)
    const first = w.bin.deleteForGood([a])
    for (const second of [w.bin.deleteForGood([b]), w.bin.restore([b]), w.bin.empty([b])]) expect((await failure(second)).message).toBe(BIN_ERROR.running)
    await first
    expect(w.drive.files.has(b)).toBe(true)
    expect((await w.bin.restore([b])).restored.length).toBe(1)
  })
})

describe('empty', () => {
  it('deletes the lines it is given one by one, tells how far it is, and never empties Drive’s whole trash', async () => {
    const w = world()
    const ids: string[] = []
    for (let i = 0; i < 5; i++) ids.push(w.file(`E${i}`, `e${i}.txt`, PHOTOS))
    for (const id of ids) w.drive.trash(id)
    const stays = w.drive.file(did('OUT'), enc('out.txt'), OTHER).id
    w.drive.trash(stays)
    const seen: (BinRunning | null)[] = []
    w.bin.on('update', (e: { running: BinRunning | null }) => seen.push(e.running))
    const r = await w.bin.empty(ids)
    expect(r.doneIds.sort()).toEqual([...ids].sort())
    expect(w.drive.files.has(stays)).toBe(true)
    expect(seen[0]).toEqual({ kind: 'empty', done: 0, total: 5 })
    expect(seen[seen.length - 2]).toEqual({ kind: 'empty', done: 5, total: 5 })
    expect(seen[seen.length - 1]).toBeNull()
    expect(w.drive.emptyTrashCalls).toBe(0)
    expect(w.drive.writes().every((q) => q.method === 'DELETE' && ids.includes(q.id ?? ''))).toBe(true)
  })

  it('a stop lets the items under way end and takes no further one', async () => {
    const w = world()
    const ids: string[] = []
    for (let i = 0; i < 12; i++) ids.push(w.file(`E${i}`, `e${i}.txt`, PHOTOS))
    for (const id of ids) w.drive.trash(id)
    let stopping: Promise<void> | undefined
    w.bin.on('update', (e: { running: BinRunning | null }) => {
      if (e.running && e.running.done >= 2 && !stopping) stopping = w.bin.stop()
    })
    const r = await w.bin.empty(ids)
    await stopping
    expect(r.stopped).toBeGreaterThan(0)
    expect(r.doneIds.length + r.stopped).toBe(12)
    expect(r.failed).toBe(0)
    // What was not started is untouched, what was started is gone.
    expect(ids.filter((id) => w.drive.files.has(id)).length).toBe(r.stopped)
    expect(w.bin.running()).toBeNull()
  })
})

describe('restore', () => {
  it('takes a file out of the trash where it was', async () => {
    const w = world()
    const a = w.file('A', '여름.jpg', PHOTOS)
    w.drive.trash(a)
    const r = await w.bin.restore([a])
    expect(r).toEqual({ requested: 1, restored: [{ id: a, name: '여름.jpg', path: '사진/여름.jpg', isDir: false, renamed: false, came: 0, left: 0, renamedUnder: 0 }], failed: 0, stopped: 0 })
    expect(w.live(a)).toBe(true)
    expect(w.restored).toEqual([{ id: a, path: '사진/여름.jpg' }])
    expect(w.asked).toEqual(['restore 사진/여름.jpg'])
  })

  it('a taken name: restored as (복원), the next time as (복원 2) — never two live items of one name', async () => {
    const w = world()
    const old1 = w.file('T1', 'Taken.txt', PHOTOS)
    w.drive.trash(old1)
    const old2 = w.file('T2', 'taken.txt', PHOTOS)
    w.drive.trash(old2)
    w.file('T3', 'taken.txt', PHOTOS)
    const r1 = await w.bin.restore([old1])
    expect(r1.restored[0]).toMatchObject({ name: 'Taken (복원).txt', path: '사진/Taken (복원).txt', renamed: true })
    const r2 = await w.bin.restore([old2])
    expect(r2.restored[0]).toMatchObject({ name: 'taken (복원 2).txt', renamed: true })
    expect(w.liveNames(PHOTOS)).toEqual(['Taken (복원).txt', 'taken (복원 2).txt', 'taken.txt'])
    // The rule is asked about the new place too.
    expect(w.asked).toContain('restore 사진/Taken (복원).txt')
  })

  it('a folder above that went to the trash since the list was read: refused with the sentence, nothing sent, nothing moved', async () => {
    const w = world()
    const sub = w.folder('SUB', 'sub', PHOTOS)
    const inner = w.file('IN', 'inner.txt', sub)
    w.drive.trash(inner)
    await w.bin.list()
    w.drive.trash(sub)
    const r = await w.bin.restore([inner])
    expect(BIN_ERROR.parentTrashed).toBe('원래 폴더가 휴지통에 있습니다. 그 폴더를 먼저 복원해 주세요.')
    expect(r).toMatchObject({ failed: 1, reason: BIN_ERROR.parentTrashed })
    expect(w.drive.writes()).toEqual([])
    expect(w.drive.files.get(inner)?.parents).toEqual([sub])
  })

  it('a folder comes back with what was deleted separately under it, parents first', async () => {
    const w = world()
    const tree = w.folder('T', 'tree', PHOTOS)
    const sub = w.folder('TS', 'sub', tree)
    const kept = w.file('TK', 'kept.txt', tree)
    const files = [w.file('T1', '1.txt', tree), w.file('T2', '2.txt', sub), w.file('T3', '3.txt', sub)]
    for (const id of [...files, sub, tree]) w.drive.trash(id)
    await w.bin.list()
    const r = await w.bin.restore([tree])
    expect(r.restored[0]).toMatchObject({ id: tree, isDir: true, came: 4, left: 0 })
    expect([tree, sub, kept, ...files].every(w.live)).toBe(true)
    const order = w.drive.writes().map((q) => q.id)
    expect(order[0]).toBe(tree)
    expect(order.indexOf(sub)).toBeLessThan(order.indexOf(files[1]))
    // Nothing was moved out of its folder.
    expect(w.drive.files.get(files[1])?.parents).toEqual([sub])
  })

  it('Drive itself brings back everything under a restored folder (measured): counted as back, nothing sent for it, nothing renamed', async () => {
    const w = world()
    w.drive.folderRestoreTakesAll = true
    const tree = w.folder('T', 'tree', PHOTOS)
    const sub = w.folder('TS', 'sub', tree)
    const files = [w.file('T1', '1.txt', tree), w.file('T2', '2.txt', sub), w.file('T3', 'old.txt', sub)]
    for (const id of [...files, sub, tree]) w.drive.trash(id)
    const r = await w.bin.restore([tree])
    expect(r.restored[0]).toMatchObject({ came: 4, left: 0 })
    expect(w.drive.writes().map((q) => q.id)).toEqual([tree])
    expect(w.liveNames(sub)).toEqual(['2.txt', 'old.txt'])
  })

  it('a listing that still shows the item itself as live does not make it take another name', async () => {
    const w = world()
    const a = w.file('A', 'a.txt', PHOTOS)
    w.drive.trash(a)
    w.drive.listSays.set(a, { trashed: false, explicitlyTrashed: false })
    expect((await w.bin.restore([a])).restored[0]).toMatchObject({ name: 'a.txt', renamed: false })
  })

  it('a listing that lags behind is not believed about what this bin has just changed', async () => {
    const w = world()
    const a = w.file('A', 'a.txt', PHOTOS)
    const b = w.file('B', 'b.txt', PHOTOS)
    const c = w.file('C', 'c.txt', PHOTOS)
    for (const id of [a, b, c]) w.drive.trash(id)
    await w.bin.restore([a])
    await w.bin.deleteForGood([b])
    w.drive.listSays.set(a, { trashed: true, explicitlyTrashed: true })
    expect((await w.bin.list()).lines.map((l) => l.id)).toEqual([c])
    // Deleted again: it is a line again.
    w.drive.listSays.delete(a)
    w.drive.trash(a)
    expect((await w.bin.list()).lines.map((l) => l.id).sort()).toEqual([a, c].sort())
  })

  it('finds what belongs to a folder by itself when the bin was not listed first', async () => {
    const w = world()
    const tree = w.folder('T', 'tree', PHOTOS)
    const f = w.file('T1', '1.txt', tree)
    w.drive.trash(f)
    w.drive.trash(tree)
    expect((await w.bin.restore([tree])).restored[0]).toMatchObject({ came: 1 })
    expect(w.live(f)).toBe(true)
  })

  it('two live items of one name left in a folder by Drive: the one that came back takes the (복원) name', async () => {
    const w = world()
    w.drive.folderRestoreTakesAll = true
    const dir = w.folder('D', 'dir', PHOTOS)
    const old = w.file('A1', 'a.txt', dir)
    w.drive.trash(old)
    const kept = w.file('A2', 'a.txt', dir)
    const older = w.file('B1', 'b.txt', dir)
    const newer = w.file('B2', 'b.txt', dir)
    for (const id of [older, newer, dir]) w.drive.trash(id)
    const r = await w.bin.restore([dir])
    expect(r.restored[0]).toMatchObject({ came: 3, left: 0, renamedUnder: 2 })
    expect(w.liveNames(dir)).toEqual(['a (복원).txt', 'a.txt', 'b (복원).txt', 'b.txt'])
    // The one that was never in the trash keeps its name; only names were changed.
    expect(w.drive.files.get(kept)?.name).toBe(enc('a.txt'))
    expect(w.drive.files.get(old)?.name).toBe(enc('a (복원).txt'))
    expect(w.drive.writes().filter((q) => q.id !== dir).every((q) => q.method === 'PATCH' && q.body.trashed === undefined && typeof q.body.name === 'string')).toBe(true)
    expect(w.asked).toContain('restore 사진/dir/a (복원).txt')
  })

  it('names that clash among what comes back are told apart the same way', async () => {
    const w = world()
    const dir = w.folder('D', 'dir', PHOTOS)
    const older = w.file('A1', 'a.txt', dir)
    w.drive.trash(older)
    const older2 = w.file('A2', 'a.txt', dir)
    w.drive.trash(older2)
    w.file('A3', 'a.txt', dir)
    w.drive.trash(dir)
    const r = await w.bin.restore([dir])
    expect(r.restored[0]).toMatchObject({ came: 2 })
    expect(w.liveNames(dir)).toEqual(['a (복원 2).txt', 'a (복원).txt', 'a.txt'])
    // One look at the folder's children for the names in use (and one afterwards for doubled names), not one per item.
    expect(w.drive.requests.filter((q) => (q.query.q ?? '') === `'${dir}' in parents`).length).toBe(2)
  })

  it('waits while Google is still taking the folders between out of the trash', async () => {
    const w = world()
    const top = w.folder('P', 'top', PHOTOS)
    const mid = w.folder('PM', 'mid', top)
    const x = w.file('PX', 'x.txt', mid)
    w.drive.trash(x)
    w.drive.trash(top)
    await w.bin.list()
    w.drive.onRequest = (q) => {
      if (q.method === 'PATCH' && q.id === top) w.drive.lag.set(mid, { value: true, left: 2 })
    }
    const r = await w.bin.restore([top])
    expect(r.restored[0]).toMatchObject({ came: 1, left: 0 })
    expect(w.live(x)).toBe(true)
    expect(w.drive.files.get(x)?.parents).toEqual([mid])
  })

  it('when a folder above goes to the trash in the very moment, the item Drive moved away is put back as it was', async () => {
    const w = world()
    const sub = w.folder('SUB', 'sub', PHOTOS)
    const inner = w.file('IN', 'inner.txt', sub)
    w.drive.trash(inner)
    w.drive.onRequest = (q) => {
      if (q.method === 'PATCH' && q.id === inner && q.body?.trashed === false) w.drive.trash(sub)
    }
    const r = await w.bin.restore([inner])
    expect(r).toMatchObject({ failed: 1, reason: BIN_ERROR.parentTrashed })
    expect(w.drive.files.get(inner)).toMatchObject({ parents: [sub], explicitlyTrashed: true, trashed: true })
    expect(w.restored).toEqual([])
  })

  it('review N7: an answer to the restore that names no folder is settled by a look at the item, not called "moved away"', async () => {
    const w = world()
    const a = w.file('A', 'a.txt', PHOTOS)
    w.drive.trash(a)
    const update = w.api.update.bind(w.api)
    w.api.update = async (...args) => ({ ...(await update(...args)), parents: [] })
    const r = await w.bin.restore([a])
    expect(r).toMatchObject({ failed: 0, restored: [{ id: a, path: '사진/a.txt' }] })
    expect(w.live(a)).toBe(true)
    expect(w.drive.writes().length).toBe(1)
  })

  it('review N4: more lines than one run takes are refused with a sentence that says so, and nothing is sent', async () => {
    const w = world()
    const ids = Array.from({ length: 20001 }, (_, i) => did(`M${i}`))
    for (const run of [w.bin.empty(ids), w.bin.deleteForGood(ids), w.bin.restore(ids)]) {
      expect((await failure(run)).message).toBe(BIN_ERROR.tooMany)
    }
    expect(BIN_ERROR.tooMany).toContain('20,000')
    expect(w.drive.requests.length).toBe(0)
  })

  it('the caller’s rule keeps a restore from starting', async () => {
    const w = world()
    const a = w.file('A', 'a.txt', PHOTOS)
    w.drive.trash(a)
    w.state.refuse = '이전이나 검증이 도는 동안에는 되살릴 수 없습니다.'
    expect(await w.bin.restore([a])).toMatchObject({ failed: 1, reason: '이전이나 검증이 도는 동안에는 되살릴 수 없습니다.' })
    expect(w.drive.writes()).toEqual([])
  })
})

describe('secrets and logs', () => {
  it('no token, secret, id or name reaches a log line or an error, whatever fails', async () => {
    const w = world()
    const ids: string[] = []
    for (let i = 0; i < 4; i++) ids.push(w.file(`SECRETNAME${i}`, `비밀이름${i}.txt`, PHOTOS))
    for (const id of ids) w.drive.trash(id)
    const said: string[] = []
    const note = (r: { reason?: string }): void => void said.push(r.reason ?? '')
    await w.bin.list()
    w.drive.fail({ status: 403, reason: 'insufficientFilePermissions' }, 1, (q) => q.method === 'DELETE')
    note(await w.bin.deleteForGood([ids[0]]))
    w.drive.fail({ status: 429 }, 100, (q) => q.method === 'PATCH')
    note(await w.bin.restore([ids[1]]))
    w.drive.fail({ network: true }, 100, (q) => q.id === ids[2])
    note(await w.bin.empty([ids[2]]))
    note(await w.bin.restore([ids[3]]))
    w.drive.expireToken()
    w.drive.tokenError = 'invalid_grant'
    said.push((await failure(w.bin.list())).message)
    said.push(binScreenError(new Error(`rclone said ${ids[0]} ${w.drive.issued[0]}`)).message)
    expect(said.slice(0, 3)).toEqual([DRIVE_TEXT.forbidden, DRIVE_TEXT.rate, DRIVE_TEXT.network])
    expect(said[5]).toBe(BIN_ERROR.failed)
    const all = [...said, ...w.appLog, ...w.apiLog].join('\n')
    expect(w.appLog.length).toBeGreaterThan(3)
    for (const secret of [...w.drive.issued, CLIENT_SECRET, REFRESH_TOKEN, 'ya29', ...ids, PHOTOS, '비밀이름', enc('비밀이름0.txt'), '사진']) expect(all).not.toContain(secret)
  })
})
