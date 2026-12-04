// Restoring one file or folder out of the Drive trash. The fake rc records every call and answers by path (as
// trash.test.ts does); deleted.json is a real DeletedLog in a temporary folder.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RcCaller } from '../src/main/rclone/client'
import { ProtectedRemoteError } from '../src/main/rclone/commands'
import { DeletedLog } from '../src/main/vault/deletedLog'
import { RESTORE_ERROR, TrashError, TrashRestorer, dirExistsText, markerBusyText, restoreReason, screenError, type RestorerDeps } from '../src/main/vault/restore'
import { RESTORE_REFUSAL, TRASH_ERROR, TRASH_UNAVAILABLE, freshNonce } from '../src/main/vault/trash'
import type { RestoreRequest } from '../src/shared/types'

// Drive ids as Google gives them: long enough that restoreReason hides them.
const FILE = '1FileFileFileFileFileFile0001'
const DIR = '1DirDirDirDirDirDirDirDir0001'
const PARENT = '1ParentParentParentParent001'
const OTHER = '1OtherOtherOtherOtherOther01'
const COPY = '1CopyCopyCopyCopyCopyCopy001'
const SRC = { vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault' }
const trashedFs = (id: string) => `gcrypt,remote="gdrive,trashed_only,root_folder_id=${id}:":`
/** What is in a folder now, by its id: right after a delete it still shows what Google has not flagged as trashed yet. */
const liveViewFs = (id: string) => `gcrypt,remote="gdrive,root_folder_id=${id}:":`
/** A vault folder by a string rclone has not seen before (spec 2.1), written out by hand. */
const fresh = (dir: string, nonce: string) => `gcrypt,remote="gdrive,description=${nonce}:vault":${dir}`
/** The vault folder a fresh string names, whatever its nonce; null for any other string. */
const freshDir = (fs: unknown): string | null => /^gcrypt,remote="gdrive,description=[A-Za-z0-9-]+:vault":(.+)$/.exec(String(fs))?.[1] ?? null
/** The nonce of a fresh string or of a restore's destination string. */
const nonceIn = (fs: unknown): string | undefined => /description=([A-Za-z0-9-]+):/.exec(String(fs))?.[1]
const RECURSIVE = { recurse: true, filesOnly: true, noMimeType: true, noModTime: true }
/** What rclone answers for a folder a fresh string can not find (spec 2.1). */
const dirNotFound = () => new Error('directory not found')

type Params = Record<string, any>
type Call = [string, Params | undefined]
/** May return a promise; an Error, returned or thrown, fails the call. */
type Answer = (p: Params) => unknown

// What rclone answers, in the shapes it gives them.
const nothing = { item: null }
const statItem = (remote: string, o: { size?: number; isDir?: boolean } = {}) => ({
  item: { Path: remote, Name: remote.split('/').pop(), Size: o.isDir ? -1 : (o.size ?? 4), MimeType: o.isDir ? 'inode/directory' : 'text/plain', ModTime: '2026-12-02T07:13:59Z', IsDir: o.isDir === true, ID: COPY }
})
const listed = (...paths: string[]) => ({
  list: paths.map((p, i) => ({ Path: p, Name: p.split('/').pop(), Size: 4, IsDir: false, ID: `1ListedListedListedListed${String(i).padStart(3, '0')}` }))
})
const job = (o: { finished?: boolean; success?: boolean; error?: string } = {}) => ({
  id: 7, finished: true, success: true, error: '', duration: 0.1, startTime: '2026-12-02T07:14:00Z', endTime: '2026-12-02T07:14:01Z', executeId: 'exec', output: {}, ...o
})
const stats = (transfers: number) => ({
  bytes: transfers * 4, checks: 0, deletedDirs: 0, deletes: 0, elapsedTime: 1, errors: 0, eta: null, fatalError: false, renames: 0, retryError: false,
  serverSideCopies: transfers, serverSideCopyBytes: transfers * 4, serverSideMoves: 0, serverSideMoveBytes: 0, speed: 0, totalBytes: 8, totalChecks: 0, totalTransfers: 2, transferTime: 0.5, transfers
})
/** Answers one after the other, the last one again and again. */
const inTurn = (...answers: unknown[]): Answer => {
  let i = 0
  return () => answers[Math.min(i++, answers.length - 1)]
}

/** A file restore: nothing at the destination until the copy has run, then a 4-byte file. */
const fileRun = (over: Record<string, Answer> = {}): Record<string, Answer> => ({
  'operations/stat': inTurn(nothing, nothing, statItem('사진/a.txt')),
  'backend/command encode': () => ({ result: ['ENC'] }),
  'backend/command copyid': () => ({ jobid: 7 }),
  'job/status': () => job(),
  ...over
})
/** A folder's live view by id once Google has flagged everything in it as trashed. */
const settled: Answer = () => ({ list: [] })
/** Answers the live view of DIR with `live`, every other listing with `rest`. */
const withLive = (live: Answer, rest: Answer): Answer => (p) => (p.fs === liveViewFs(DIR) ? live(p) : rest(p))
/**
 * A folder restore: the trashed folder holds b.txt and twice 안쪽/c.txt, read the same before and after the copy; its live
 * view is empty (the delete has settled); afterwards the vault has both (paths relative to the folder).
 */
const dirRun = (over: Record<string, Answer> = {}): Record<string, Answer> => ({
  'operations/stat': () => nothing,
  'operations/list': withLive(settled, (p) =>
    p.fs === trashedFs(DIR) ? listed('b.txt', '안쪽/c.txt', '안쪽/c.txt') : freshDir(p.fs) === '폴더' && p.remote === '' ? listed('b.txt', '안쪽/c.txt') : new Error('unexpected fs ' + p.fs)
  ),
  'backend/command encode': () => ({ result: ['ENC'] }),
  'sync/copy': () => ({ jobid: 9 }),
  'job/status': () => job({}),
  'core/stats': () => stats(2),
  ...over
})

let tmp: string
let log: DeletedLog
let logs = 0
const emptyLog = () => new DeletedLog(path.join(tmp, `other-${++logs}.json`))
const recordFile = () => log.add({ id: FILE, path: '사진/a.txt', name: 'a.txt', isDir: false, size: 4 })
const recordDir = () => log.add({ id: DIR, path: '폴더', name: '폴더', isDir: true })
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'cv-restore-'))
  log = new DeletedLog(path.join(tmp, 'deleted.json'))
  // The app's own record vouches for both ids unless a test says otherwise.
  recordFile()
  recordDir()
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

function make(answers: Record<string, Answer>, deps: Partial<RestorerDeps> = {}) {
  // n1, n2, n3 for the first restore (looks before the copy, the copy, looks after it), n4 … for the next one.
  let nonces = 0
  const calls: Call[] = []
  /** Every rc call and every call to a dependency, in order. */
  const timeline: string[] = []
  const rc = (async (p: string, params?: Params) => {
    calls.push([p, params])
    const key = p === 'backend/command' ? `${p} ${params?.command}` : p
    timeline.push(key)
    const answer = answers[key]
    if (!answer) throw new Error('unexpected ' + key)
    const v = await answer(params ?? {})
    if (v instanceof Error) throw v
    return v
  }) as RcCaller
  const forgot: string[] = []
  const logged: string[] = []
  const updates: unknown[] = []
  const r = new TrashRestorer({
    rc: () => rc,
    source: async () => (timeline.push('source'), { ...SRC }),
    protectedRemotes: async () => (timeline.push('protectedRemotes'), ['mega']),
    refusal: () => (timeline.push('refusal'), null),
    log,
    forget: async (dir) => {
      timeline.push('forget')
      forgot.push(dir)
    },
    appLog: (line) => logged.push(line),
    now: () => 1000,
    pollMs: 1,
    settleMs: 0,
    nonce: () => `n${++nonces}`,
    ...deps
  })
  r.on('update', (e) => updates.push(structuredClone(e)))
  return { r, calls, timeline, forgot, logged, updates }
}

const paths = (calls: Call[]) => calls.map(([p]) => p)
/** The calls of the restore itself: without the tidying of a folder restore's stats group, which always comes last (D86). */
const work = (calls: Call[]) => calls.filter(([p]) => p !== 'core/stats-delete')
const commandArgs = (calls: Call[], command: string) => calls.find(([p, q]) => p === 'backend/command' && q?.command === command)?.[1]?.arg
const copyidArgs = (calls: Call[]) => commandArgs(calls, 'copyid')
const syncCopyParams = (calls: Call[]) => calls.find(([p]) => p === 'sync/copy')?.[1]
const recentIds = () => log.recent().items.map((i) => i.id)
/** The error a promise rejects with; fails when it resolves. */
const failure = (p: Promise<unknown>): Promise<Error> =>
  p.then(
    (v) => {
      throw new Error('expected a rejection, got ' + JSON.stringify(v))
    },
    (e: Error) => e
  )
const fileReq: RestoreRequest = { id: FILE, isDir: false, name: 'a.txt', dir: '사진', size: 4 }
const dirReq: RestoreRequest = { id: DIR, isDir: true, name: '폴더', dir: '' }

it('takes an id only when the app\'s own record or the trash listing vouches for it', async () => {
  // Not in the record and no folder to read: refused before rclone (or the config) is asked anything.
  const none = make(fileRun(), { log: emptyLog() })
  await expect(none.r.restore(fileReq)).rejects.toThrow(new Error(RESTORE_ERROR.badRequest))
  expect([none.calls, none.timeline]).toEqual([[], ['refusal']])
  // In the record, but as a folder.
  const asFolder = emptyLog()
  asFolder.add({ id: FILE, path: '사진/a.txt', name: 'a.txt', isDir: true })
  const kind = make(fileRun(), { log: asFolder })
  await expect(kind.r.restore(fileReq)).rejects.toThrow(new Error(RESTORE_ERROR.badRequest))
  expect(kind.calls).toEqual([])
  // The marker of a folder restore cut short vouches for that folder, and only as a folder.
  const marked = emptyLog()
  marked.setRestoring({ id: DIR, path: '폴더', name: '폴더', at: 5 })
  const asFile = make(fileRun(), { log: marked })
  await expect(asFile.r.restore({ ...fileReq, id: DIR })).rejects.toThrow(new Error(RESTORE_ERROR.badRequest))
  expect(asFile.calls).toEqual([])
  expect((await make(dirRun(), { log: marked }).r.restore(dirReq)).result).toBe('restored')

  // The trash listing of the folder the line was in, read again by its id.
  const liveFs = `gcrypt,remote="gdrive,root_folder_id=${PARENT}:":`
  const line = (id: string, isDir: boolean) => ({ Path: isDir ? '폴더' : 'a.txt', Name: isDir ? '폴더' : 'a.txt', Size: isDir ? -1 : 4, ModTime: '2026-12-01T00:00:00Z', IsDir: isDir, ID: id })
  const shows = (trashed: object[], live: object[] = []): Record<string, Answer> => ({
    'operations/list': withLive(settled, (p) =>
      p.fs === trashedFs(PARENT) ? { list: trashed } : p.fs === liveFs ? { list: live } : p.fs === trashedFs(DIR) ? listed('b.txt') : freshDir(p.fs) === '폴더' ? listed('b.txt') : new Error('unexpected fs ' + p.fs)
    )
  })
  const file = make({ ...fileRun(), ...shows([line(FILE, false)]) }, { log: emptyLog() })
  expect(await file.r.restore({ ...fileReq, parentId: PARENT })).toEqual({ result: 'restored', path: '사진/a.txt', name: 'a.txt' })
  // The two listings come first.
  expect(file.calls.slice(0, 2).map(([p, q]) => [p, q?.fs])).toEqual(expect.arrayContaining([['operations/list', trashedFs(PARENT)], ['operations/list', liveFs]]))
  expect(paths(file.calls).slice(2)).toEqual(['operations/stat', 'backend/command', 'operations/stat', 'backend/command', 'job/status', 'operations/stat'])
  const folder = make({ ...dirRun(), ...shows([line(DIR, true)]) }, { log: emptyLog() })
  expect(await folder.r.restore({ ...dirReq, parentId: PARENT })).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 1 })

  const refused: [RestoreRequest, object[], object[]][] = [
    [{ ...fileReq, parentId: PARENT }, [line(OTHER, false)], []], // no such id
    [{ ...fileReq, parentId: PARENT }, [line(FILE, true)], []], // that id is a folder there
    [{ ...dirReq, parentId: PARENT }, [line(DIR, true)], [line(DIR, true)]] // a folder that is live
  ]
  for (const [req, trashed, live] of refused) {
    const t = make({ ...dirRun(), ...fileRun(), ...shows(trashed, live) }, { log: emptyLog() })
    await expect(t.r.restore(req)).rejects.toThrow(new Error(RESTORE_ERROR.badRequest))
    // Nothing is encoded, nothing copied.
    expect(paths(t.calls)).toEqual(['operations/list', 'operations/list'])
  }
  // A folder id the builder turns down.
  const bad = make(fileRun(), { log: emptyLog() })
  await expect(bad.r.restore({ ...fileReq, parentId: 'a,b' })).rejects.toThrow(new Error(RESTORE_ERROR.badRequest))
  expect(bad.calls).toEqual([])
})

it('never lets a Drive id or an encrypted name reach the message', () => {
  expect(restoreReason('failed copyid "1AbCdEfGhIjKlMnOpQrStUvWxYz012345" to "gdrive:vault/0pfm97f651e0gmdm8533f5oh14/cbbg8rlhf80i01m0hei56u43j0": googleapi: Error 403: forbidden')).toBe('failed copyid "…" to "gdrive:vault/…/…": googleapi: Error 403: forbidden')
  expect(restoreReason("couldn't find id: googleapi: Error 404: File not found: 1AbC., notFound")).toBe(RESTORE_ERROR.gone)
  expect(restoreReason('googleapi: Error 403: The user\'s Drive storage quota has been exceeded., storageQuotaExceeded')).toBe(RESTORE_ERROR.noSpace)
  expect(restoreReason('googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded')).toBe(RESTORE_ERROR.dailyLimit)
  expect([restoreReason(''), restoreReason(undefined)]).toEqual([RESTORE_ERROR.noReason, RESTORE_ERROR.noReason])
  // The sentences, word for word (the spec's 4.3 and the plan).
  expect(RESTORE_ERROR).toEqual({
    gone: '휴지통에서 찾지 못했습니다 (30일이 지났거나 이미 비워졌습니다).',
    noSpace: 'Google Drive 저장 공간이 부족합니다.',
    dailyLimit: 'Google 의 하루 올리기·복사 한도에 걸렸습니다. 내일 다시 해 주세요.',
    notVerified: '되살린 것을 보관함에서 확인하지 못했습니다.',
    noReason: '되살리기가 실패했습니다 (rclone 이 사유를 알려 주지 않았습니다).',
    stopped: '되살리기를 멈췄습니다. 다시 누르면 이어서 합니다.',
    badRequest: '되살릴 항목이 올바르지 않습니다.'
  })
})

it('lets only its own sentences through to the screen and the log', () => {
  const own = new TrashError(dirExistsText('폴더'))
  expect(screenError(own)).toBe(own)
  for (const sentence of [TRASH_UNAVAILABLE.noTrash, TRASH_ERROR.folderGone, RESTORE_REFUSAL.busy]) {
    const e = new Error(sentence)
    expect(screenError(e)).toBe(e)
  }
  // The builders' refusals hold the refused value.
  expect(screenError(new ProtectedRemoteError(`not a Drive id: "${FILE},x"`)).message).toBe(RESTORE_ERROR.badRequest)
  expect(screenError(new Error(`${TRASH_ERROR.noRoot} ${FILE}`)).message).toBe(`${TRASH_ERROR.noRoot} …`)
  expect(screenError(new Error(`copy of ${FILE} failed`)).message).toBe('copy of … failed')
  expect([screenError(undefined).message, screenError({}).message]).toEqual([RESTORE_ERROR.noReason, RESTORE_ERROR.noReason])
})

it('turns a refusal of the command builders into its own sentence', async () => {
  // The drive remote the config names is a protected one: the builder refuses, naming it.
  const deps = { source: async () => ({ vaultRemote: 'gcrypt', driveRemote: 'megadrive', vaultFolder: 'vault' }), protectedRemotes: async () => ['megadrive'] }
  const file = make(fileRun(), deps)
  const e = await failure(file.r.restore(fileReq))
  expect(e.message).toBe(RESTORE_ERROR.badRequest)
  expect(e.message).not.toContain(FILE)
  expect(e.message).not.toContain('megadrive')
  expect(copyidArgs(file.calls)).toBeUndefined()
  const folder = make(
    dirRun({
      'operations/list': (p) =>
        p.fs === `gcrypt,remote="megadrive,root_folder_id=${DIR}:":` ? { list: [] } : p.fs === `gcrypt,remote="megadrive,trashed_only,root_folder_id=${DIR}:":` ? listed('b.txt') : new Error('unexpected fs ' + p.fs)
    }),
    deps
  )
  expect((await failure(folder.r.restore(dirReq))).message).toBe(RESTORE_ERROR.badRequest)
  expect(paths(folder.calls)).not.toContain('sync/copy')
})

it('restores one file by its id: encode, look, copy, check, then tell everyone', async () => {
  const t = make(fileRun())
  expect(await t.r.restore({ id: FILE, isDir: false, name: 'a.txt', dir: '사진', size: 4 })).toEqual({ result: 'restored', path: '사진/a.txt', name: 'a.txt' })
  expect(paths(t.calls)).toEqual(['operations/stat', 'backend/command' /* encode */, 'operations/stat', 'backend/command' /* copyid */, 'job/status', 'operations/stat'])
  // The looks reach the destination's folder by strings rclone has not seen: one for the looks before the copy, one for
  // the look after it.
  expect(t.calls.filter(([p]) => p === 'operations/stat').map(([, q]) => q)).toEqual([
    { fs: 'gcrypt,remote="gdrive,description=n1:vault":사진', remote: 'a.txt' },
    { fs: 'gcrypt,remote="gdrive,description=n1:vault":사진', remote: 'a.txt' },
    { fs: 'gcrypt,remote="gdrive,description=n3:vault":사진', remote: 'a.txt' }
  ])
  expect(commandArgs(t.calls, 'encode')).toEqual(['사진/a.txt'])
  expect(copyidArgs(t.calls)).toEqual([FILE, 'gdrive,server_side_across_configs,description=n2:vault/ENC'])
  expect(t.calls[4]).toEqual(['job/status', { jobid: 7 }])
  expect([t.forgot, t.logged]).toEqual([['사진'], ['보관함 되살림: 사진/a.txt (파일)']])
  expect(t.updates).toEqual([{ running: { id: FILE, name: 'a.txt', isDir: false } }, { running: null }])
  expect(recentIds()).toEqual([DIR])
  // A copyid overwrites what is there: the look at the destination is the last thing awaited before it is sent.
  expect(t.timeline).toEqual(['refusal', 'source', 'operations/stat', 'protectedRemotes', 'backend/command encode', 'operations/stat', 'backend/command copyid', 'job/status', 'operations/stat', 'forget'])
})

it('never copies over a file that is there: it answers with a free name instead', async () => {
  const t = make({ ...fileRun({ 'operations/stat': () => statItem('a.txt', { size: 9 }) }), 'operations/list': () => listed('a.txt', 'a (되살림).txt') })
  expect(await t.r.restore({ id: FILE, isDir: false, name: 'a.txt', dir: '사진' })).toEqual({ result: 'exists', path: '사진/a.txt', suggested: 'a (되살림 2).txt' })
  expect(paths(t.calls)).not.toContain('backend/command')
  expect(t.calls).toEqual([
    ['operations/stat', { fs: fresh('사진', 'n1'), remote: 'a.txt' }],
    ['operations/list', { fs: fresh('사진', 'n1'), remote: '', opt: { noMimeType: true, noModTime: true } }]
  ])
  expect([t.forgot, t.logged, recentIds()]).toEqual([[], [], [DIR, FILE]])
  expect(t.updates.at(-1)).toEqual({ running: null })
})

it('checks the destination again right before the copy', async () => {
  const t = make({ ...fileRun({ 'operations/stat': inTurn(nothing, statItem('사진/a.txt', { size: 9 })) }), 'operations/list': () => listed('사진/a.txt') })
  expect(await t.r.restore(fileReq)).toEqual({ result: 'exists', path: '사진/a.txt', suggested: 'a (되살림).txt' })
  expect(paths(t.calls)).toEqual(['operations/stat', 'backend/command', 'operations/stat', 'operations/list'])
  expect(copyidArgs(t.calls)).toBeUndefined()
  // A file that shows up while anything else before the copy is awaited is seen by that last look. The file shows up
  // when that step ENDS (a moment later), so a version that only starts the step before the look and awaits it after
  // the look sends the copyid onto the file.
  const later = () => new Promise((resolve) => setTimeout(resolve, 5))
  for (const showsUpIn of ['protectedRemotes', 'encode']) {
    let there = false
    const u = make(
      {
        ...fileRun({ 'operations/stat': () => (there ? statItem('사진/a.txt', { size: 9 }) : nothing) }),
        'backend/command encode': async () => {
          await later()
          if (showsUpIn === 'encode') there = true
          return { result: ['ENC'] }
        },
        'operations/list': () => listed('사진/a.txt')
      },
      {
        protectedRemotes: async () => {
          await later()
          if (showsUpIn === 'protectedRemotes') there = true
          return ['mega']
        }
      }
    )
    expect(await u.r.restore(fileReq)).toEqual({ result: 'exists', path: '사진/a.txt', suggested: 'a (되살림).txt' })
    expect(copyidArgs(u.calls)).toBeUndefined()
  }
})

it('counts anything at the destination as there, even without an id', async () => {
  const noId = (remote: string, isDir = false) => ({ item: { Path: remote, Name: remote.split('/').pop(), Size: isDir ? -1 : 9, IsDir: isDir } })
  // The first look.
  const first = make({ ...fileRun({ 'operations/stat': () => noId('사진/a.txt') }), 'operations/list': () => listed('사진/a.txt') })
  expect(await first.r.restore(fileReq)).toEqual({ result: 'exists', path: '사진/a.txt', suggested: 'a (되살림).txt' })
  expect(copyidArgs(first.calls)).toBeUndefined()
  // The last look before the copyid.
  const last = make({ ...fileRun({ 'operations/stat': inTurn(nothing, noId('사진/a.txt')) }), 'operations/list': () => listed('사진/a.txt') })
  expect(await last.r.restore(fileReq)).toEqual({ result: 'exists', path: '사진/a.txt', suggested: 'a (되살림).txt' })
  expect(copyidArgs(last.calls)).toBeUndefined()
  // The look for a folder of that name.
  const folder = make(dirRun({ 'operations/stat': () => noId('폴더', true) }))
  await expect(folder.r.restore(dirReq)).rejects.toThrow(new Error(dirExistsText('폴더')))
  expect(paths(folder.calls)).toEqual(['operations/stat'])
})

it('restores under the free name when asked to', async () => {
  let copied = false
  let pathWhileCopying: string | null = null
  let nameWhileCopying: string | undefined
  const asked: string[] = []
  const t = make(
    {
      'operations/stat': (p) => (p.remote === 'a.txt' ? statItem('a.txt', { size: 9 }) : p.remote === 'a (되살림).txt' && copied ? statItem('a (되살림).txt') : nothing),
      'operations/list': () => listed('a.txt'),
      'backend/command encode': (p) => ({ result: [p.arg[0] === '사진/a (되살림).txt' ? 'ENC2' : 'ENC'] }),
      'backend/command copyid': () => {
        copied = true
        pathWhileCopying = t.r.runningPath()
        nameWhileCopying = t.r.running()?.name
        return { jobid: 7 }
      },
      'job/status': () => job()
    },
    { refusal: (p) => (asked.push(p), null) }
  )
  expect(await t.r.restore({ ...fileReq, rename: true })).toEqual({ result: 'restored', path: '사진/a (되살림).txt', name: 'a (되살림).txt' })
  expect(commandArgs(t.calls, 'encode')).toEqual(['사진/a (되살림).txt'])
  expect(copyidArgs(t.calls)).toEqual([FILE, 'gdrive,server_side_across_configs,description=n2:vault/ENC2'])
  const sent = t.calls.findIndex(([p, q]) => p === 'backend/command' && q?.command === 'copyid')
  expect(t.calls[sent - 1]).toEqual(['operations/stat', { fs: fresh('사진', 'n1'), remote: 'a (되살림).txt' }])
  expect(asked).toEqual(['사진/a.txt', '사진/a (되살림).txt'])
  expect([pathWhileCopying, nameWhileCopying]).toEqual(['사진/a (되살림).txt', 'a (되살림).txt'])
  expect(t.updates).toEqual([{ running: { id: FILE, name: 'a.txt', isDir: false } }, { running: { id: FILE, name: 'a (되살림).txt', isDir: false } }, { running: null }])
  expect([t.forgot, t.logged]).toEqual([['사진'], ['보관함 되살림: 사진/a (되살림).txt (파일)']])
})

it('offers the next free name, from the original one, when the free name is taken by the last look', async () => {
  // Someone saves 'a (되살림).txt' in 사진 while the restore under that name is being prepared.
  let taken = false
  const t = make({
    'operations/stat': (p) => (p.remote === 'a.txt' || (p.remote === 'a (되살림).txt' && taken) ? statItem(p.remote, { size: 9 }) : nothing),
    'operations/list': () => (taken ? listed('a.txt', 'a (되살림).txt') : listed('a.txt')),
    'backend/command encode': () => {
      taken = true
      return { result: ['ENC2'] }
    }
  })
  expect(await t.r.restore({ ...fileReq, rename: true })).toEqual({ result: 'exists', path: '사진/a (되살림).txt', suggested: 'a (되살림 2).txt' })
  expect(copyidArgs(t.calls)).toBeUndefined()
})

it('fails when the copy can not be found afterwards, or has another size', async () => {
  for (const after of [nothing, statItem('사진/a.txt', { size: 5 }), statItem('사진/a.txt', { isDir: true })]) {
    const t = make(fileRun({ 'operations/stat': inTurn(nothing, nothing, after) }))
    await expect(t.r.restore(fileReq)).rejects.toThrow(new Error(RESTORE_ERROR.notVerified))
    expect(t.logged).toEqual([])
    expect(recentIds()).toContain(FILE)
    expect(t.r.running()).toBeNull()
    expect(t.updates.at(-1)).toEqual({ running: null })
  }
  // Without a size to compare, the file being there is enough.
  const t = make(fileRun({ 'operations/stat': inTurn(nothing, nothing, statItem('사진/a.txt', { size: 5 })) }))
  expect((await t.r.restore({ ...fileReq, size: undefined })).result).toBe('restored')
})

it('says so when the trash no longer has it', async () => {
  const file = make(fileRun({ 'job/status': () => job({ success: false, error: "couldn't find id: googleapi: Error 404: File not found: X., notFound" }) }))
  await expect(file.r.restore(fileReq)).rejects.toThrow(new Error(RESTORE_ERROR.gone))
  const folder = make(dirRun({ 'job/status': () => job({ success: false, error: "couldn't list directory: googleapi: Error 404: File not found: ., notFound" }) }))
  await expect(folder.r.restore(dirReq)).rejects.toThrow(new Error(RESTORE_ERROR.gone))
})

it('passes rclone\'s reason through restoreReason, whether the job failed or the call itself threw', async () => {
  const reason = `failed copyid "${FILE}" to "gdrive:vault/0pfm97f651e0gmdm8533f5oh14/cbbg8rlhf80i01m0hei56u43j0": googleapi: Error 403: forbidden`
  const screened = 'failed copyid "…" to "gdrive:vault/…/…": googleapi: Error 403: forbidden'
  const jobFailed = make(fileRun({ 'job/status': () => job({ success: false, error: reason }) }))
  expect((await failure(jobFailed.r.restore(fileReq))).message).toBe(screened)
  const sendFailed = make(fileRun({ 'backend/command copyid': () => new Error(reason) }))
  expect((await failure(sendFailed.r.restore(fileReq))).message).toBe(screened)
  const lookFailed = make(fileRun({ 'operations/stat': () => new Error('object not found: 0pfm97f651e0gmdm8533f5oh14') }))
  expect((await failure(lookFailed.r.restore(fileReq))).message).toBe('object not found: …')
  const silent = make(fileRun({ 'job/status': () => job({ success: false, error: '' }) }))
  expect((await failure(silent.r.restore(fileReq))).message).toBe(RESTORE_ERROR.noReason)
  const noPath = make(fileRun({ 'backend/command encode': () => ({ result: [] }) }))
  expect((await failure(noPath.r.restore(fileReq))).message).toBe(RESTORE_ERROR.noReason)
  expect(copyidArgs(noPath.calls)).toBeUndefined()
})

it('restores one thing at a time', async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => (finish = resolve))
  const t = make(
    fileRun({
      'operations/stat': inTurn(nothing, nothing, statItem('사진/a.txt'), nothing, nothing, statItem('사진/a.txt')),
      'job/status': async () => {
        await gate
        return job()
      }
    })
  )
  const first = t.r.restore(fileReq)
  await vi.waitFor(() => expect(paths(t.calls)).toContain('job/status'))
  const asked = t.calls.length
  await expect(t.r.restore(dirReq)).rejects.toThrow(new Error(RESTORE_REFUSAL.running))
  expect(t.calls).toHaveLength(asked)
  expect([t.r.running(), t.r.runningPath()]).toEqual([{ id: FILE, name: 'a.txt', isDir: false }, '사진/a.txt'])
  finish()
  expect((await first).result).toBe('restored')
  expect([t.r.running(), t.r.runningPath()]).toEqual([null, null])
  recordFile()
  expect((await t.r.restore(fileReq)).result).toBe('restored')
  // The config is read anew for every restore, once (the refused one read nothing).
  expect(t.timeline.filter((s) => s === 'source')).toHaveLength(2)

  // Two calls in the same tick: the second is refused.
  recordFile()
  const u = make(fileRun())
  const [a, b] = await Promise.allSettled([u.r.restore(fileReq), u.r.restore(dirReq)])
  expect(a).toEqual({ status: 'fulfilled', value: { result: 'restored', path: '사진/a.txt', name: 'a.txt' } })
  expect(b).toMatchObject({ status: 'rejected', reason: { message: RESTORE_REFUSAL.running } })
  expect(u.timeline.filter((s) => s === 'source')).toHaveLength(1)
})

it('asks the caller\'s rule before anything is sent, and again for the new name', async () => {
  const asked: string[] = []
  const now = make(fileRun(), { refusal: (p) => (asked.push(p), RESTORE_REFUSAL.transfer) })
  await expect(now.r.restore(fileReq)).rejects.toThrow(new Error(RESTORE_REFUSAL.transfer))
  expect([now.calls, now.updates, asked]).toEqual([[], [], ['사진/a.txt']])

  const seen: string[] = []
  const renamed = make(
    { ...fileRun({ 'operations/stat': () => statItem('사진/a.txt', { size: 9 }) }), 'operations/list': () => listed('사진/a.txt') },
    { refusal: (p) => (seen.push(p), p === '사진/a (되살림).txt' ? RESTORE_REFUSAL.pendingDelete : null) }
  )
  await expect(renamed.r.restore({ ...fileReq, rename: true })).rejects.toThrow(new Error(RESTORE_REFUSAL.pendingDelete))
  expect(seen).toEqual(['사진/a.txt', '사진/a (되살림).txt'])
  expect(paths(renamed.calls)).toEqual(['operations/stat', 'operations/list'])
})

it('refuses a request that is not a name inside the vault', async () => {
  const t = make(fileRun())
  const bad = [
    { ...fileReq, id: 'a,b' },
    { ...fileReq, id: 'short' },
    { ...fileReq, name: 'a/b' },
    { ...fileReq, name: 'a\\b' },
    { ...fileReq, name: '..' },
    { ...fileReq, name: '.' },
    { ...fileReq, name: '' },
    { ...fileReq, dir: 'a/../b' },
    { ...fileReq, dir: 'a\\b' },
    null
  ]
  for (const req of bad) await expect(t.r.restore(req as RestoreRequest)).rejects.toThrow(new Error(RESTORE_ERROR.badRequest))
  expect([t.calls, t.timeline, t.updates]).toEqual([[], [], []])
})

it('restores a folder: marker first, copy, then every file is looked for', async () => {
  let markerWhenCopyWasSent: unknown
  const t = make(
    dirRun({
      'sync/copy': () => {
        markerWhenCopyWasSent = log.recent().restoring
        return { jobid: 9 }
      }
    })
  )
  expect(await t.r.restore({ id: DIR, isDir: true, name: '폴더', dir: '' })).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 2 })
  expect(markerWhenCopyWasSent).toEqual({ id: DIR, path: '폴더', name: '폴더', at: 1000 })
  expect(log.recent().restoring).toBeNull()
  expect(syncCopyParams(t.calls)).toMatchObject({ srcFs: `gdrive,trashed_only,server_side_across_configs,root_folder_id=${DIR}:`, dstFs: 'gdrive,server_side_across_configs,description=n2:vault/ENC', _config: { IgnoreExisting: true } })
  // The look, the folder's live view (settled), the trash, the copy, the trash once more (nothing new), the vault.
  expect(paths(work(t.calls))).toEqual(['operations/stat', 'operations/list', 'operations/list', 'backend/command', 'sync/copy', 'job/status', 'core/stats', 'operations/list', 'operations/list'])
  // Then, last of all, the stats group the copy counted in is deleted.
  expect(t.calls.at(-1)).toEqual(['core/stats-delete', { group: syncCopyParams(t.calls)?._group }])
  expect(t.calls).toHaveLength(work(t.calls).length + 1)
  // The folder is at the top of the vault: it is looked for there by the plain string.
  expect(t.calls[0]).toEqual(['operations/stat', { fs: 'gcrypt:', remote: '폴더' }])
  expect(t.calls[1]).toEqual(['operations/list', { fs: liveViewFs(DIR), remote: '' }])
  expect(t.calls[2]).toEqual(['operations/list', { fs: trashedFs(DIR), remote: '', opt: RECURSIVE }])
  expect(t.calls[7]).toEqual(['operations/list', { fs: trashedFs(DIR), remote: '', opt: RECURSIVE }])
  expect(commandArgs(t.calls, 'encode')).toEqual(['폴더'])
  // Afterwards the folder itself is read, by a string of its own: each Path is relative to it.
  expect(work(t.calls).at(-1)).toEqual(['operations/list', { fs: 'gcrypt,remote="gdrive,description=n3:vault":폴더', remote: '', opt: RECURSIVE }])
  expect([t.forgot, t.logged]).toEqual([[''], ['보관함 되살림: 폴더 (폴더)']])
  expect(recentIds()).toEqual([FILE])
})

it('says partly when files are missing afterwards, and keeps the marker', async () => {
  // 안쪽/c.txt came back as c.txt one level up: it is not where it belongs.
  const t = make(dirRun({ 'operations/list': withLive(settled, (p) => (p.fs === trashedFs(DIR) ? listed('b.txt', '안쪽/c.txt', '안쪽/c.txt') : listed('b.txt', 'c.txt'))) }))
  expect(await t.r.restore(dirReq)).toEqual({ result: 'partial', path: '폴더', done: 1, total: 2 })
  expect(log.recent().restoring).toEqual({ id: DIR, path: '폴더', name: '폴더', at: 1000 })
  expect([t.forgot, t.logged]).toEqual([[''], []])
  expect(recentIds()).toContain(DIR)
  expect(t.updates.at(-1)).toEqual({ running: null })
})

it('keeps the marker when the copy fails', async () => {
  const t = make(dirRun({ 'job/status': () => job({ success: false, error: "googleapi: Error 403: The user's Drive storage quota has been exceeded., storageQuotaExceeded" }) }))
  await expect(t.r.restore(dirReq)).rejects.toThrow(new Error(RESTORE_ERROR.noSpace))
  expect(log.recent().restoring).toEqual({ id: DIR, path: '폴더', name: '폴더', at: 1000 })
  // Neither the trash nor the vault is read again after a failed copy.
  expect(t.calls.filter(([p]) => p === 'operations/list').map(([, q]) => q?.fs)).toEqual([liveViewFs(DIR), trashedFs(DIR)])
  expect([t.logged, t.r.running()]).toEqual([[], null])

  log.setRestoring(null)
  const u = make(dirRun({ 'sync/copy': () => new Error('rate: googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded') }))
  await expect(u.r.restore(dirReq)).rejects.toThrow(new Error(RESTORE_ERROR.dailyLimit))
  expect(log.recent().restoring?.id).toBe(DIR)
})

it('will not restore a folder over one that is in the vault, unless it is the restore that was cut short', async () => {
  expect(dirExistsText('폴더')).toBe('‘폴더’ 폴더가 이미 보관함에 있습니다. 폴더 안으로 들어가 필요한 파일을 되살려 주세요.')
  // A folder or a file of that name is there.
  for (const there of [statItem('폴더', { isDir: true }), statItem('폴더')]) {
    const t = make(dirRun({ 'operations/stat': () => there }))
    await expect(t.r.restore(dirReq)).rejects.toThrow(new Error(dirExistsText('폴더')))
    expect(paths(t.calls)).toEqual(['operations/stat'])
    expect(log.recent().restoring).toBeNull()
  }
  log.setRestoring({ id: DIR, path: '폴더', name: '폴더', at: 5 })
  const t = make(dirRun({ 'operations/stat': () => statItem('폴더', { isDir: true }) }))
  expect(await t.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 2 })
  expect(syncCopyParams(t.calls)?._config).toMatchObject({ IgnoreExisting: true })
  expect(log.recent().restoring).toBeNull()
})

it('goes on with the folder restore that was cut short where it went, and takes no other folder meanwhile', async () => {
  expect(markerBusyText('옛 폴더')).toBe('‘옛 폴더’ 폴더를 되살리다 멈춘 기록이 있습니다. 먼저 ‘이어서 되살리기’나 ‘그만두기’를 눌러 주세요.')
  const marker = { id: DIR, path: '사진/옛 폴더', name: '옛 폴더', at: 5 }
  // Another folder while the marker is there: refused before anything is asked or sent.
  log.setRestoring(marker)
  log.add({ id: OTHER, path: '다른', name: '다른', isDir: true })
  const other = make(dirRun())
  await expect(other.r.restore({ id: OTHER, isDir: true, name: '다른', dir: '' })).rejects.toThrow(new Error(markerBusyText('옛 폴더')))
  expect([other.timeline, other.updates, log.recent().restoring]).toEqual([[], [], marker])

  // A file is not held up by the marker.
  const file = make(fileRun())
  expect((await file.r.restore(fileReq)).result).toBe('restored')

  // The marked folder goes to the marker's place and name, whatever the request says.
  const asked: string[] = []
  let whileCopying: unknown
  const t = make(
    dirRun({
      'operations/list': withLive(settled, (p) =>
        p.fs === trashedFs(DIR) ? listed('b.txt') : freshDir(p.fs) === '사진/옛 폴더' && p.remote === '' ? listed('b.txt') : new Error('unexpected list ' + p.fs + ' ' + p.remote)
      ),
      'sync/copy': () => {
        whileCopying = [t.r.runningPath(), t.r.running()?.name, log.recent().restoring]
        return { jobid: 9 }
      }
    }),
    { refusal: (p) => (asked.push(p), null) }
  )
  expect(await t.r.restore({ id: DIR, isDir: true, name: '폴더', dir: '' })).toEqual({ result: 'restored', path: '사진/옛 폴더', name: '옛 폴더', files: 1 })
  expect(asked).toEqual(['사진/옛 폴더'])
  expect(commandArgs(t.calls, 'encode')).toEqual(['사진/옛 폴더'])
  expect(whileCopying).toEqual(['사진/옛 폴더', '옛 폴더', { id: DIR, path: '사진/옛 폴더', name: '옛 폴더', at: 1000 }])
  expect([t.forgot, t.logged, log.recent().restoring]).toEqual([['사진'], ['보관함 되살림: 사진/옛 폴더 (폴더)'], null])
})

it('restores an empty folder', async () => {
  const empty: Answer = withLive(settled, (p) => (p.fs === trashedFs(DIR) ? { list: [] } : new Error('unexpected fs ' + p.fs)))
  const t = make(dirRun({ 'operations/list': empty, 'operations/stat': inTurn(nothing, statItem('폴더', { isDir: true })), 'core/stats': () => stats(0) }))
  expect(await t.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 0 })
  expect(paths(work(t.calls))).toEqual(['operations/stat', 'operations/list', 'operations/list', 'backend/command', 'sync/copy', 'job/status', 'core/stats', 'operations/list', 'operations/stat'])
  expect(syncCopyParams(t.calls)?.createEmptySrcDirs).toBe(true)
  expect(log.recent().restoring).toBeNull()
  // Not there afterwards: not called restored.
  recordDir()
  const u = make(dirRun({ 'operations/list': empty, 'operations/stat': () => nothing, 'core/stats': () => stats(0) }))
  await expect(u.r.restore(dirReq)).rejects.toThrow(new Error(RESTORE_ERROR.notVerified))
  expect(log.recent().restoring?.id).toBe(DIR)
  // Below the top, the folder is looked for through its parent: before the copy by one fresh string, after it by another.
  const deep = emptyLog()
  deep.add({ id: DIR, path: '사진/빈', name: '빈', isDir: true })
  const v = make(dirRun({ 'operations/list': empty, 'operations/stat': inTurn(nothing, statItem('빈', { isDir: true })), 'core/stats': () => stats(0) }), { log: deep })
  expect(await v.r.restore({ ...dirReq, dir: '사진', name: '빈' })).toEqual({ result: 'restored', path: '사진/빈', name: '빈', files: 0 })
  expect(v.calls.filter(([p]) => p === 'operations/stat').map(([, q]) => q)).toEqual([
    { fs: 'gcrypt,remote="gdrive,description=n1:vault":사진', remote: '빈' },
    { fs: 'gcrypt,remote="gdrive,description=n3:vault":사진', remote: '빈' }
  ])
})

it('shows how many files of a folder are done while it runs', async () => {
  const t = make(dirRun({ 'job/status': inTurn(job({ finished: false, success: false }), job()), 'core/stats': inTurn(stats(1), stats(2)) }))
  await t.r.restore(dirReq)
  const group = syncCopyParams(t.calls)?._group
  expect(typeof group).toBe('string')
  expect(t.calls.filter(([p]) => p === 'core/stats').map(([, q]) => q)).toEqual([{ group }, { group }])
  const running = { id: DIR, name: '폴더', isDir: true }
  expect(t.updates).toEqual([
    { running },
    { running: { ...running, done: 0, total: 2 } },
    { running: { ...running, done: 1, total: 2 } },
    { running: { ...running, done: 2, total: 2 } },
    { running: null }
  ])
  // Another run counts in a group of its own; a count that can not be read leaves the number as it was.
  recordDir()
  const u = make(dirRun({ 'core/stats': () => new Error('stats unavailable') }))
  expect((await u.r.restore(dirReq)).result).toBe('restored')
  expect(syncCopyParams(u.calls)?._group).not.toBe(group)
  expect(u.updates).toEqual([{ running }, { running: { ...running, done: 0, total: 2 } }, { running: null }])
})

it('stops the job when the app quits, and the marker stays', async () => {
  let stopped = false
  const t = make(
    dirRun({
      'job/status': () => job({ finished: stopped, success: false, error: stopped ? 'context canceled' : '' }),
      'job/stop': () => {
        stopped = true
        return {}
      },
      'core/stats': () => stats(0)
    })
  )
  const outcome = failure(t.r.restore(dirReq))
  await vi.waitFor(() => expect(paths(t.calls)).toContain('job/status'))
  await t.r.stop()
  expect(t.r.running()).toBeNull()
  expect((await outcome).message).toBe(RESTORE_ERROR.stopped)
  expect(t.calls).toContainEqual(['job/stop', { jobid: 9 }])
  expect(log.recent().restoring).toEqual({ id: DIR, path: '폴더', name: '폴더', at: 1000 })
  // Neither the trash nor the vault is read again after a stopped copy.
  expect(t.calls.filter(([p]) => p === 'operations/list').map(([, q]) => q?.fs)).toEqual([liveViewFs(DIR), trashedFs(DIR)])
  expect(t.updates.at(-1)).toEqual({ running: null })
  // A stopped folder restore deletes its stats group as well; a file restore has none to delete.
  await vi.waitFor(() => expect(t.calls.at(-1)).toEqual(['core/stats-delete', { group: syncCopyParams(t.calls)?._group }]))
  // With nothing running, stop() does nothing.
  const asked = t.calls.length
  await t.r.stop()
  expect(t.calls).toHaveLength(asked)
})

it('sends nothing more once the app quits before the copy was sent, and leaves no marker', async () => {
  let listedNow!: () => void
  const listing = new Promise<void>((resolve) => (listedNow = resolve))
  const t = make(
    dirRun({
      // The trash listing is answered only once the stop was asked.
      'operations/list': withLive(settled, async () => {
        await listing
        return listed('b.txt')
      })
    })
  )
  const outcome = failure(t.r.restore(dirReq))
  await vi.waitFor(() => expect(t.calls.map(([, q]) => q?.fs)).toContain(trashedFs(DIR)))
  const stopping = t.r.stop()
  listedNow()
  await stopping
  expect((await outcome).message).toBe(RESTORE_ERROR.stopped)
  // Not even the encoding goes out.
  expect(paths(t.calls)).toEqual(['operations/stat', 'operations/list', 'operations/list'])
  expect([t.r.running(), log.recent().restoring]).toEqual([null, null])
  // A file restore stopped before its copy: nothing more is sent, and it is not looked for afterwards.
  let looked!: () => void
  const looking = new Promise<void>((resolve) => (looked = resolve))
  const f = make(
    fileRun({
      'operations/stat': async () => {
        await looking
        return nothing
      }
    })
  )
  const fileOutcome = failure(f.r.restore(fileReq))
  await vi.waitFor(() => expect(paths(f.calls)).toContain('operations/stat'))
  const fileStopping = f.r.stop()
  looked()
  await fileStopping
  expect((await fileOutcome).message).toBe(RESTORE_ERROR.stopped)
  expect(paths(f.calls)).toEqual(['operations/stat'])
})

it('leaves no marker for a folder copy that was never sent', async () => {
  // The builder refuses (a protected drive remote).
  const refused = make(dirRun({ 'operations/list': (p) => (p.fs === `gcrypt,remote="megadrive,root_folder_id=${DIR}:":` ? { list: [] } : listed('b.txt')) }), {
    source: async () => ({ vaultRemote: 'gcrypt', driveRemote: 'megadrive', vaultFolder: 'vault' }),
    protectedRemotes: async () => ['megadrive']
  })
  await expect(refused.r.restore(dirReq)).rejects.toThrow(new Error(RESTORE_ERROR.badRequest))
  expect(log.recent().restoring).toBeNull()
  // The encoding fails.
  const unencoded = make(dirRun({ 'backend/command encode': () => new Error('encode failed') }))
  await expect(unencoded.r.restore(dirReq)).rejects.toThrow(new Error('encode failed'))
  expect(log.recent().restoring).toBeNull()
  expect([paths(refused.calls), paths(unencoded.calls)].flat()).not.toContain('sync/copy')
})

it('finishes a file restore that the app stopped after its copy was made, and says stopped when it was not', async () => {
  // The copyid job is done, but the stop comes before the next poll: waitJob ends as stopped without reading it.
  for (const [after, size, outcome] of [
    [statItem('사진/a.txt'), 4, 'restored'],
    [statItem('사진/a.txt'), undefined, 'restored'],
    [nothing, 4, 'stopped'],
    [statItem('사진/a.txt', { size: 3 }), 4, 'stopped'],
    [new Error('rclone is gone'), 4, 'stopped']
  ] as const) {
    log.remove(FILE)
    recordFile()
    const t = make(
      fileRun({
        'operations/stat': inTurn(nothing, nothing, after),
        'job/status': () => job({ finished: false, success: false }),
        'job/stop': () => ({})
      })
    )
    const done = t.r.restore({ ...fileReq, size }).then((v) => v.result, (e: Error) => e.message)
    await vi.waitFor(() => expect(paths(t.calls)).toContain('job/status'))
    await t.r.stop()
    if (outcome === 'restored') {
      expect(await done).toBe('restored')
      expect([t.forgot, t.logged, recentIds()]).toEqual([['사진'], ['보관함 되살림: 사진/a.txt (파일)'], [DIR]])
    } else {
      expect(await done).toBe(RESTORE_ERROR.stopped)
      expect([t.logged, recentIds()]).toEqual([[], [FILE, DIR]])
    }
    expect(t.updates.at(-1)).toEqual({ running: null })
  }
})

it('stops as well when asked twice, or while the copy is being sent', async () => {
  // Twice.
  const twice = make(dirRun({ 'job/status': () => job({ finished: false, success: false }), 'job/stop': () => ({}), 'core/stats': () => stats(0) }))
  const first = failure(twice.r.restore(dirReq))
  await vi.waitFor(() => expect(paths(twice.calls)).toContain('job/status'))
  await Promise.all([twice.r.stop(), twice.r.stop()])
  expect((await first).message).toBe(RESTORE_ERROR.stopped)
  expect(twice.r.running()).toBeNull()

  // While the send is under way: the job it starts is stopped as soon as its number is known.
  let sendDone!: () => void
  const sending = new Promise<void>((resolve) => (sendDone = resolve))
  const inFlight = make(
    dirRun({
      'sync/copy': async () => {
        await sending
        return { jobid: 9 }
      },
      'job/status': () => job({ finished: false, success: false }),
      'job/stop': () => ({}),
      'core/stats': () => stats(0)
    })
  )
  const second = failure(inFlight.r.restore(dirReq))
  await vi.waitFor(() => expect(paths(inFlight.calls)).toContain('sync/copy'))
  const stopping = inFlight.r.stop()
  sendDone()
  await stopping
  expect((await second).message).toBe(RESTORE_ERROR.stopped)
  expect(inFlight.calls).toContainEqual(['job/stop', { jobid: 9 }])
  // The copy went out, so the marker stays for it.
  expect(log.recent().restoring?.id).toBe(DIR)
})

it('stops the job when its end can no longer be followed', async () => {
  const t = make(dirRun({ 'job/status': () => new Error(`connection refused while polling ${DIR}`), 'job/stop': () => ({}) }))
  expect((await failure(t.r.restore(dirReq))).message).toBe('connection refused while polling …')
  expect(paths(work(t.calls)).slice(-2)).toEqual(['job/status', 'job/stop'])
  expect(work(t.calls).at(-1)).toEqual(['job/stop', { jobid: 9 }])
  // A failed folder restore leaves no stats group behind either.
  expect(t.calls.at(-1)).toEqual(['core/stats-delete', { group: syncCopyParams(t.calls)?._group }])
  expect(t.r.running()).toBeNull()
  // The stop failing as well changes nothing about the answer.
  const u = make(fileRun({ 'job/status': () => new Error('connection refused'), 'job/stop': () => new Error('connection refused') }))
  expect((await failure(u.r.restore(fileReq))).message).toBe('connection refused')
  expect(u.calls.at(-1)).toEqual(['job/stop', { jobid: 7 }])
})

it('does not let telling others about a restore change its outcome', async () => {
  // A forget that fails, a log line that throws.
  const t = make(fileRun(), {
    forget: async () => {
      throw new Error('vfs/forget failed')
    },
    appLog: () => {
      throw new Error('disk full')
    }
  })
  expect(await t.r.restore(fileReq)).toEqual({ result: 'restored', path: '사진/a.txt', name: 'a.txt' })
  expect(recentIds()).toEqual([DIR])
  const d = make(dirRun(), {
    forget: async () => {
      throw new Error('vfs/forget failed')
    },
    appLog: () => {
      throw new Error('disk full')
    }
  })
  expect(await d.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 2 })
  expect(log.recent().restoring).toBeNull()

  // A listener that throws on every update: the outcome stands, and the others still hear.
  recordFile()
  const l = make(fileRun())
  l.r.prependListener('update', () => {
    throw new Error('window gone')
  })
  expect(await l.r.restore(fileReq)).toEqual({ result: 'restored', path: '사진/a.txt', name: 'a.txt' })
  expect(l.updates).toEqual([{ running: { id: FILE, name: 'a.txt', isDir: false } }, { running: null }])
  recordFile()
  const lf = make(fileRun({ 'operations/stat': inTurn(nothing, nothing, nothing) }))
  lf.r.prependListener('update', () => {
    throw new Error('window gone')
  })
  await expect(lf.r.restore(fileReq)).rejects.toThrow(new Error(RESTORE_ERROR.notVerified))
  expect([lf.r.running(), lf.updates.at(-1)]).toEqual([null, { running: null }])
})

it('hands out nonces of the rule, never the same one twice, and restoreReason hides one quoted in rclone\'s text', () => {
  const seen = new Set<string>()
  for (let i = 0; i < 1000; i++) {
    const n = freshNonce()
    expect(n).toMatch(/^[A-Za-z0-9-]{1,40}$/)
    seen.add(n)
  }
  expect(seen.size).toBe(1000)
  // rclone's texts can quote an fs string: the nonce there is a run that restoreReason hides.
  const n = freshNonce()
  const reason = restoreReason(`failed to make remote "gdrive,description=${n}:vault" to wrap: googleapi: Error 500: backendError`)
  expect(reason).toBe('failed to make remote "gdrive,description=…:vault" to wrap: googleapi: Error 500: backendError')
})

it('uses one new nonce for the looks before the copy, another for the copy, another for the look after it, and none in two restores', async () => {
  // The process's own nonces (no `nonce` dependency). Each restore finds a.txt taken and restores under a free name.
  const there = new Set(['a.txt'])
  const t = make(
    {
      'operations/stat': (p) => (there.has(p.remote) ? statItem(p.remote, { size: p.remote === 'a.txt' ? 9 : 4 }) : nothing),
      'operations/list': () => listed(...there),
      'backend/command encode': () => ({ result: ['ENC'] }),
      'backend/command copyid': () => {
        there.add(t.r.running()!.name)
        return { jobid: 7 }
      },
      'job/status': () => job()
    },
    { nonce: undefined }
  )
  const groups: { before: (string | undefined)[]; copy: string | undefined; after: string | undefined }[] = []
  for (const suggested of ['a (되살림).txt', 'a (되살림 2).txt']) {
    recordFile()
    const from = t.calls.length
    expect(await t.r.restore({ ...fileReq, rename: true })).toEqual({ result: 'restored', path: `사진/${suggested}`, name: suggested })
    const mine = t.calls.slice(from)
    // stat (taken), list (free name), encode, stat (the last look), copyid, job/status, stat (afterwards).
    expect(paths(mine)).toEqual(['operations/stat', 'operations/list', 'backend/command', 'operations/stat', 'backend/command', 'job/status', 'operations/stat'])
    const looks = mine.filter(([p]) => p === 'operations/stat' || p === 'operations/list').map(([, q]) => nonceIn(q?.fs))
    groups.push({ before: looks.slice(0, 3), copy: nonceIn(copyidArgs(mine)?.[1]), after: looks[3] })
  }
  for (const g of groups) {
    // Every look before the copy goes by the same string; the copy and the look after it each by one of their own.
    expect(new Set(g.before).size).toBe(1)
    expect(new Set([g.before[0], g.copy, g.after]).size).toBe(3)
  }
  const all = groups.flatMap((g) => [g.before[0], g.copy, g.after])
  expect(all.every((n) => typeof n === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(n))).toBe(true)
  expect(new Set(all).size).toBe(6)
})

it('looks at the destination by its own folder\'s fresh string as the last thing before the copyid is sent', async () => {
  const deep = emptyLog()
  deep.add({ id: FILE, path: '사진/여행/a.txt', name: 'a.txt', isDir: false, size: 4 })
  const t = make(fileRun(), { log: deep })
  expect(await t.r.restore({ ...fileReq, dir: '사진/여행' })).toEqual({ result: 'restored', path: '사진/여행/a.txt', name: 'a.txt' })
  // Nothing at all (no rclone call, no dependency) between the last look and the send.
  const sent = t.timeline.indexOf('backend/command copyid')
  expect(t.timeline.slice(sent - 2, sent + 1)).toEqual(['backend/command encode', 'operations/stat', 'backend/command copyid'])
  const at = t.calls.findIndex(([p, q]) => p === 'backend/command' && q?.command === 'copyid')
  expect(t.calls[at - 1]).toEqual(['operations/stat', { fs: 'gcrypt,remote="gdrive,description=n1:vault":사진/여행', remote: 'a.txt' }])
  expect(copyidArgs(t.calls)).toEqual([FILE, 'gdrive,server_side_across_configs,description=n2:vault/ENC'])
  expect(t.calls.at(-1)).toEqual(['operations/stat', { fs: 'gcrypt,remote="gdrive,description=n3:vault":사진/여행', remote: 'a.txt' }])
  expect(t.forgot).toEqual(['사진/여행'])
})

it('looks at a file at the top of the vault by the plain string', async () => {
  const top = emptyLog()
  top.add({ id: FILE, path: 'a.txt', name: 'a.txt', isDir: false, size: 4 })
  const taken = make({ ...fileRun({ 'operations/stat': () => statItem('a.txt', { size: 9 }) }), 'operations/list': () => listed('a.txt') }, { log: top })
  expect(await taken.r.restore({ ...fileReq, dir: '' })).toEqual({ result: 'exists', path: 'a.txt', suggested: 'a (되살림).txt' })
  expect(taken.calls).toEqual([
    ['operations/stat', { fs: 'gcrypt:', remote: 'a.txt' }],
    ['operations/list', { fs: 'gcrypt:', remote: '', opt: { noMimeType: true, noModTime: true } }]
  ])
  const t = make(fileRun(), { log: top })
  expect(await t.r.restore({ ...fileReq, dir: '' })).toEqual({ result: 'restored', path: 'a.txt', name: 'a.txt' })
  expect(t.calls.filter(([p]) => p === 'operations/stat').map(([, q]) => q)).toEqual([0, 1, 2].map(() => ({ fs: 'gcrypt:', remote: 'a.txt' })))
  // The copy's destination is new all the same.
  expect(copyidArgs(t.calls)).toEqual([FILE, 'gdrive,server_side_across_configs,description=n2:vault/ENC'])
  expect(t.forgot).toEqual([''])
})

it('offers the plain free name when the folder can not be listed because it is not in the vault', async () => {
  const t = make({ ...fileRun({ 'operations/stat': () => statItem('a.txt', { size: 9 }) }), 'operations/list': dirNotFound })
  expect(await t.r.restore(fileReq)).toEqual({ result: 'exists', path: '사진/a.txt', suggested: 'a (되살림).txt' })
  // Any other failure of that listing is a failure.
  const u = make({ ...fileRun({ 'operations/stat': () => statItem('a.txt', { size: 9 }) }), 'operations/list': () => new Error('connection refused') })
  expect((await failure(u.r.restore(fileReq))).message).toBe('connection refused')
})

it('says it could not check a folder restore when the folder is not in the vault afterwards, and keeps the marker', async () => {
  const t = make(dirRun({ 'operations/list': withLive(settled, (p) => (p.fs === trashedFs(DIR) ? listed('b.txt') : dirNotFound())) }))
  await expect(t.r.restore(dirReq)).rejects.toThrow(new Error(RESTORE_ERROR.notVerified))
  expect(work(t.calls).at(-1)).toEqual(['operations/list', { fs: fresh('폴더', 'n3'), remote: '', opt: RECURSIVE }])
  expect(log.recent().restoring).toEqual({ id: DIR, path: '폴더', name: '폴더', at: 1000 })
  expect([t.logged, recentIds()]).toEqual([[], [DIR, FILE]])
  expect(t.updates.at(-1)).toEqual({ running: null })
})

it('restores a recorded id to the recorded place, whatever place and name the request carries', async () => {
  // A file: recorded at 사진/a.txt, asked for as 다른/b.txt.
  const asked: string[] = []
  const t = make(fileRun(), { refusal: (p) => (asked.push(p), null) })
  expect(await t.r.restore({ ...fileReq, dir: '다른', name: 'b.txt' })).toEqual({ result: 'restored', path: '사진/a.txt', name: 'a.txt' })
  expect(asked).toEqual(['사진/a.txt'])
  expect(t.updates[0]).toEqual({ running: { id: FILE, name: 'a.txt', isDir: false } })
  expect(t.calls.filter(([p]) => p === 'operations/stat').map(([, q]) => q)).toEqual([
    { fs: fresh('사진', 'n1'), remote: 'a.txt' },
    { fs: fresh('사진', 'n1'), remote: 'a.txt' },
    { fs: fresh('사진', 'n3'), remote: 'a.txt' }
  ])
  expect(commandArgs(t.calls, 'encode')).toEqual(['사진/a.txt'])
  expect([t.forgot, t.logged]).toEqual([['사진'], ['보관함 되살림: 사진/a.txt (파일)']])
  // Taken there: the free name is made from the recorded name, in the recorded folder.
  recordFile()
  const u = make({ ...fileRun({ 'operations/stat': () => statItem('a.txt', { size: 9 }) }), 'operations/list': () => listed('a.txt') })
  expect(await u.r.restore({ ...fileReq, dir: '다른', name: 'b.txt' })).toEqual({ result: 'exists', path: '사진/a.txt', suggested: 'a (되살림).txt' })
  expect(u.calls[1]).toEqual(['operations/list', { fs: fresh('사진', 'n1'), remote: '', opt: { noMimeType: true, noModTime: true } }])
  // A folder: recorded at 폴더, asked for as 사진/다른.
  const d = make(dirRun())
  expect(await d.r.restore({ ...dirReq, dir: '사진', name: '다른' })).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 2 })
  expect(d.calls[0]).toEqual(['operations/stat', { fs: 'gcrypt:', remote: '폴더' }])
  expect(commandArgs(d.calls, 'encode')).toEqual(['폴더'])
  // A record whose path is not a place inside the vault: refused before anything is asked.
  for (const bad of ['', 'a/../b', '/a', 'a\\b']) {
    const odd = emptyLog()
    odd.add({ id: FILE, path: bad, name: 'b', isDir: false })
    const v = make(fileRun(), { log: odd })
    await expect(v.r.restore(fileReq)).rejects.toThrow(new Error(RESTORE_ERROR.badRequest))
    expect([v.calls, v.timeline, v.updates]).toEqual([[], [], []])
  }
})

it('counts what an earlier run brought back when a folder restore goes on from its marker', async () => {
  log.setRestoring({ id: DIR, path: '폴더', name: '폴더', at: 5 })
  const t = make(
    dirRun({
      'operations/list': withLive(settled, (p) =>
        p.fs === trashedFs(DIR)
          ? listed('b.txt', '안쪽/c.txt', 'd.txt')
          : p.fs === fresh('폴더', 'n1')
            ? listed('b.txt', 'other.txt') // b.txt came back before; other.txt is none of the folder's
            : p.fs === fresh('폴더', 'n3')
              ? listed('b.txt', '안쪽/c.txt', 'd.txt', 'other.txt')
              : new Error('unexpected fs ' + p.fs)
      ),
      'job/status': inTurn(job({ finished: false, success: false }), job()),
      'core/stats': inTurn(stats(1), stats(2))
    })
  )
  expect(await t.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 3 })
  const running = { id: DIR, name: '폴더', isDir: true }
  expect(t.updates).toEqual([
    { running },
    { running: { ...running, done: 1, total: 3 } },
    { running: { ...running, done: 2, total: 3 } },
    { running: { ...running, done: 3, total: 3 } },
    { running: null }
  ])
  // Read before the copy (after the wait and the trash), by the folder's own string of the looks before it.
  expect(t.calls.filter(([p]) => p === 'operations/list').map(([, q]) => q)).toEqual([
    { fs: liveViewFs(DIR), remote: '' },
    { fs: trashedFs(DIR), remote: '', opt: RECURSIVE },
    { fs: fresh('폴더', 'n1'), remote: '', opt: RECURSIVE },
    { fs: trashedFs(DIR), remote: '', opt: RECURSIVE },
    { fs: fresh('폴더', 'n3'), remote: '', opt: RECURSIVE }
  ])
  expect(t.calls.findIndex(([, q]) => q?.fs === fresh('폴더', 'n1'))).toBeLessThan(paths(t.calls).indexOf('sync/copy'))
  // A folder that is not in the vault yet holds none of them.
  recordDir()
  log.setRestoring({ id: DIR, path: '폴더', name: '폴더', at: 5 })
  const u = make(dirRun({ 'operations/list': withLive(settled, (p) => (p.fs === trashedFs(DIR) ? listed('b.txt') : p.fs === fresh('폴더', 'n1') ? dirNotFound() : listed('b.txt'))) }))
  expect(await u.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 1 })
  expect(u.updates[1]).toEqual({ running: { ...running, done: 0, total: 1 } })
})

// A folder restored right after it was deleted (spec 2.1, 4.3): Google flags the files inside as trashed only gradually,
// while the folder's live view by id still shows the ones it has not flagged yet.

/** A live view with `n` entries not flagged as trashed yet. */
const unflagged = (n: number) => listed(...Array.from({ length: n }, (_, i) => `x${i}.txt`))
/** Every listing of the default folder restore but the live view. */
const dirLists: Answer = (p) => dirRun()['operations/list'](p)
/** `n` files of a trashed folder, f0.txt … */
const files = (n: number) => Array.from({ length: n }, (_, i) => `f${i}.txt`)
/** What the calls were, by path and the command (or fs, or destination) they reached. */
const reached = (calls: Call[]) => calls.map(([p, q]) => [p, q?.command ?? q?.fs ?? q?.dstFs])

it('waits until the live view of the folder is empty, settleMs apart, before it reads the trash', async () => {
  const t = make(dirRun({ 'operations/list': withLive(inTurn(unflagged(1), unflagged(1), { list: [] }), dirLists) }), { settleMs: 30 })
  const started = Date.now()
  expect(await t.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 2 })
  // Two waits between three looks.
  expect(Date.now() - started).toBeGreaterThanOrEqual(55)
  expect(reached(t.calls).slice(0, 7)).toEqual([
    ['operations/stat', 'gcrypt:'],
    ['operations/list', liveViewFs(DIR)],
    ['operations/list', liveViewFs(DIR)],
    ['operations/list', liveViewFs(DIR)],
    ['operations/list', trashedFs(DIR)],
    ['backend/command', 'encode'],
    ['sync/copy', 'gdrive,server_side_across_configs,description=n2:vault/ENC']
  ])
  // The top level only: by id, not recursive.
  expect(t.calls[1]).toEqual(['operations/list', { fs: liveViewFs(DIR), remote: '' }])
})

it('goes on after ten looks at a live view that does not empty', async () => {
  const t = make(dirRun({ 'operations/list': withLive(() => unflagged(1), dirLists) }))
  expect(await t.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 2 })
  const lists = t.calls.filter(([p]) => p === 'operations/list').map(([, q]) => q?.fs)
  expect(lists.slice(0, 11)).toEqual([...Array<string>(10).fill(liveViewFs(DIR)), trashedFs(DIR)])
  expect(lists.filter((fs) => fs === liveViewFs(DIR))).toHaveLength(10)
})

it('does not wait, and does not fail, when the live view can not be read', async () => {
  const t = make(dirRun({ 'operations/list': withLive(() => new Error('connection refused'), dirLists) }))
  expect(await t.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 2 })
  expect(t.calls.filter(([p]) => p === 'operations/list').map(([, q]) => q?.fs).slice(0, 2)).toEqual([liveViewFs(DIR), trashedFs(DIR)])
})

it('reads the trash again after the copy, copies again what came since, and checks the vault against the last list', async () => {
  const twoThenThree = (): Answer => inTurn(listed('b.txt', 'c.txt'), listed('b.txt', 'c.txt', 'd.txt'))
  const trash = twoThenThree()
  const t = make(
    dirRun({
      'operations/list': withLive(settled, (p) => (p.fs === trashedFs(DIR) ? trash(p) : freshDir(p.fs) === '폴더' ? listed('b.txt', 'c.txt', 'd.txt') : new Error('unexpected fs ' + p.fs))),
      'core/stats': inTurn(stats(2), stats(3))
    })
  )
  expect(await t.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 3 })
  expect(paths(work(t.calls))).toEqual([
    'operations/stat',
    'operations/list', // the live view
    'operations/list', // the trash: 2 files
    'backend/command', // encode
    'sync/copy',
    'job/status',
    'core/stats',
    'operations/list', // the trash again: 3 files
    'sync/copy',
    'job/status',
    'core/stats',
    'operations/list', // the trash again: nothing new
    'operations/list' // the vault
  ])
  // The same copy both times: this attempt's destination string and its stats group, so the count goes on.
  const copies = t.calls.filter(([p]) => p === 'sync/copy').map(([, q]) => q)
  expect(copies[1]).toEqual(copies[0])
  expect(copies[0]).toMatchObject({ dstFs: 'gdrive,server_side_across_configs,description=n2:vault/ENC', _group: expect.any(String) })
  const running = { id: DIR, name: '폴더', isDir: true }
  expect(t.updates).toEqual([
    { running },
    { running: { ...running, done: 0, total: 2 } },
    { running: { ...running, done: 2, total: 2 } },
    { running: { ...running, done: 2, total: 3 } },
    { running: { ...running, done: 3, total: 3 } },
    { running: null }
  ])
  expect(log.recent().restoring).toBeNull()
  // All three must be in the vault: without d.txt it is partly.
  recordDir()
  const again = twoThenThree()
  const u = make(dirRun({ 'operations/list': withLive(settled, (p) => (p.fs === trashedFs(DIR) ? again(p) : listed('b.txt', 'c.txt'))) }))
  expect(await u.r.restore(dirReq)).toEqual({ result: 'partial', path: '폴더', done: 2, total: 3 })
  expect(log.recent().restoring?.id).toBe(DIR)
})

it('says partly, and keeps the marker, when the trash still grows after the fifth copy', async () => {
  let reads = 0
  const t = make(
    dirRun({
      'operations/list': withLive(settled, (p) => (p.fs === trashedFs(DIR) ? listed(...files(++reads)) : listed(...files(5)))),
      'core/stats': () => stats(0)
    })
  )
  expect(await t.r.restore(dirReq)).toEqual({ result: 'partial', path: '폴더', done: 5, total: 6 })
  expect(paths(t.calls).filter((p) => p === 'sync/copy')).toHaveLength(5)
  // Read once before the first copy and once after each; the total shown grew with every reading.
  expect(reads).toBe(6)
  const running = { id: DIR, name: '폴더', isDir: true }
  expect(t.updates).toEqual([{ running }, ...[1, 2, 3, 4, 5, 6].map((total) => ({ running: { ...running, done: 0, total } })), { running: null }])
  expect(log.recent().restoring).toEqual({ id: DIR, path: '폴더', name: '폴더', at: 1000 })
  expect([t.logged, recentIds()]).toEqual([[], [DIR, FILE]])
  // Even with every known file in the vault: the folder is not known to be whole.
  reads = 0
  const u = make(dirRun({ 'operations/list': withLive(settled, (p) => (p.fs === trashedFs(DIR) ? listed(...files(++reads)) : listed(...files(6)))) }))
  expect(await u.r.restore(dirReq)).toEqual({ result: 'partial', path: '폴더', done: 6, total: 6 })
  expect([u.logged, log.recent().restoring?.id]).toEqual([[], DIR])
})

it('writes the marker once, right before the first copy, however many rounds follow', async () => {
  const writes: [unknown, number][] = []
  const setRestoring = log.setRestoring.bind(log)
  log.setRestoring = (m) => {
    writes.push([m, paths(t.calls).filter((p) => p === 'sync/copy').length])
    setRestoring(m)
  }
  let reads = 0
  const t = make(dirRun({ 'operations/list': withLive(settled, (p) => (p.fs === trashedFs(DIR) ? listed(...files(Math.min(++reads, 3))) : listed(...files(3)))) }))
  expect(await t.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 3 })
  expect(paths(t.calls).filter((p) => p === 'sync/copy')).toHaveLength(3)
  expect(writes).toEqual([
    [{ id: DIR, path: '폴더', name: '폴더', at: 1000 }, 0],
    [null, 3]
  ])
})

it('stops while it waits for the live view: nothing is sent and no marker is left', async () => {
  // A long wait: stop() must not have to sit it out.
  const t = make(dirRun({ 'operations/list': withLive(() => unflagged(1), dirLists) }), { settleMs: 60_000 })
  const outcome = failure(t.r.restore(dirReq))
  await vi.waitFor(() => expect(t.calls.map(([, q]) => q?.fs)).toContain(liveViewFs(DIR)))
  await new Promise((resolve) => setTimeout(resolve, 20))
  await t.r.stop()
  expect((await outcome).message).toBe(RESTORE_ERROR.stopped)
  expect(paths(t.calls)).toEqual(['operations/stat', 'operations/list'])
  expect([t.r.running(), log.recent().restoring]).toEqual([null, null])
})
