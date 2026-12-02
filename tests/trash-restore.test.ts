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
import { RESTORE_REFUSAL, TRASH_ERROR, TRASH_UNAVAILABLE } from '../src/main/vault/trash'
import type { RestoreRequest } from '../src/shared/types'

// Drive ids as Google gives them: long enough that restoreReason hides them.
const FILE = '1FileFileFileFileFileFile0001'
const DIR = '1DirDirDirDirDirDirDirDir0001'
const PARENT = '1ParentParentParentParent001'
const OTHER = '1OtherOtherOtherOtherOther01'
const COPY = '1CopyCopyCopyCopyCopyCopy001'
const SRC = { vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault' }
const trashedFs = (id: string) => `gcrypt,remote="gdrive,trashed_only,root_folder_id=${id}:":`
const RECURSIVE = { recurse: true, filesOnly: true, noMimeType: true, noModTime: true }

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
/** A folder restore: the trashed folder holds b.txt and twice 안쪽/c.txt; afterwards the vault has both. */
const dirRun = (over: Record<string, Answer> = {}): Record<string, Answer> => ({
  'operations/stat': () => nothing,
  'operations/list': (p) => (p.fs === trashedFs(DIR) ? listed('b.txt', '안쪽/c.txt', '안쪽/c.txt') : p.fs === 'gcrypt:' ? listed('폴더/b.txt', '폴더/안쪽/c.txt') : new Error('unexpected fs ' + p.fs)),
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
    ...deps
  })
  r.on('update', (e) => updates.push(structuredClone(e)))
  return { r, calls, timeline, forgot, logged, updates }
}

const paths = (calls: Call[]) => calls.map(([p]) => p)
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
    'operations/list': (p) =>
      p.fs === trashedFs(PARENT) ? { list: trashed } : p.fs === liveFs ? { list: live } : p.fs === trashedFs(DIR) ? listed('b.txt') : p.fs === 'gcrypt:' ? listed('폴더/b.txt') : new Error('unexpected fs ' + p.fs)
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
  const folder = make(dirRun({ 'operations/list': (p) => (p.fs === `gcrypt,remote="megadrive,trashed_only,root_folder_id=${DIR}:":` ? listed('b.txt') : new Error('unexpected fs ' + p.fs)) }), deps)
  expect((await failure(folder.r.restore(dirReq))).message).toBe(RESTORE_ERROR.badRequest)
  expect(paths(folder.calls)).not.toContain('sync/copy')
})

it('restores one file by its id: encode, look, copy, check, then tell everyone', async () => {
  const t = make(fileRun())
  expect(await t.r.restore({ id: FILE, isDir: false, name: 'a.txt', dir: '사진', size: 4 })).toEqual({ result: 'restored', path: '사진/a.txt', name: 'a.txt' })
  expect(paths(t.calls)).toEqual(['operations/stat', 'backend/command' /* encode */, 'operations/stat', 'backend/command' /* copyid */, 'job/status', 'operations/stat'])
  expect(t.calls.filter(([p]) => p === 'operations/stat').map(([, q]) => q)).toEqual([0, 1, 2].map(() => ({ fs: 'gcrypt:', remote: '사진/a.txt' })))
  expect(commandArgs(t.calls, 'encode')).toEqual(['사진/a.txt'])
  expect(copyidArgs(t.calls)).toEqual([FILE, 'gdrive:vault/ENC'])
  expect(t.calls[4]).toEqual(['job/status', { jobid: 7 }])
  expect([t.forgot, t.logged]).toEqual([['사진'], ['보관함 되살림: 사진/a.txt (파일)']])
  expect(t.updates).toEqual([{ running: { id: FILE, name: 'a.txt', isDir: false } }, { running: null }])
  expect(recentIds()).toEqual([DIR])
  // A copyid overwrites what is there: the look at the destination is the last thing awaited before it is sent.
  expect(t.timeline).toEqual(['refusal', 'source', 'operations/stat', 'protectedRemotes', 'backend/command encode', 'operations/stat', 'backend/command copyid', 'job/status', 'operations/stat', 'forget'])
})

it('never copies over a file that is there: it answers with a free name instead', async () => {
  const t = make({ ...fileRun({ 'operations/stat': () => statItem('사진/a.txt', { size: 9 }) }), 'operations/list': () => listed('사진/a.txt', '사진/a (되살림).txt') })
  expect(await t.r.restore({ id: FILE, isDir: false, name: 'a.txt', dir: '사진' })).toEqual({ result: 'exists', path: '사진/a.txt', suggested: 'a (되살림 2).txt' })
  expect(paths(t.calls)).not.toContain('backend/command')
  expect(t.calls).toEqual([
    ['operations/stat', { fs: 'gcrypt:', remote: '사진/a.txt' }],
    ['operations/list', { fs: 'gcrypt:', remote: '사진', opt: { noMimeType: true, noModTime: true } }]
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
      'operations/stat': (p) => (p.remote === '사진/a.txt' ? statItem('사진/a.txt', { size: 9 }) : p.remote === '사진/a (되살림).txt' && copied ? statItem('사진/a (되살림).txt') : nothing),
      'operations/list': () => listed('사진/a.txt'),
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
  expect(copyidArgs(t.calls)).toEqual([FILE, 'gdrive:vault/ENC2'])
  const sent = t.calls.findIndex(([p, q]) => p === 'backend/command' && q?.command === 'copyid')
  expect(t.calls[sent - 1]).toEqual(['operations/stat', { fs: 'gcrypt:', remote: '사진/a (되살림).txt' }])
  expect(asked).toEqual(['사진/a.txt', '사진/a (되살림).txt'])
  expect([pathWhileCopying, nameWhileCopying]).toEqual(['사진/a (되살림).txt', 'a (되살림).txt'])
  expect(t.updates).toEqual([{ running: { id: FILE, name: 'a.txt', isDir: false } }, { running: { id: FILE, name: 'a (되살림).txt', isDir: false } }, { running: null }])
  expect([t.forgot, t.logged]).toEqual([['사진'], ['보관함 되살림: 사진/a (되살림).txt (파일)']])
})

it('offers the next free name, from the original one, when the free name is taken by the last look', async () => {
  // Someone saves 'a (되살림).txt' in 사진 while the restore under that name is being prepared.
  let taken = false
  const t = make({
    'operations/stat': (p) => (p.remote === '사진/a.txt' || (p.remote === '사진/a (되살림).txt' && taken) ? statItem(p.remote, { size: 9 }) : nothing),
    'operations/list': () => (taken ? listed('사진/a.txt', '사진/a (되살림).txt') : listed('사진/a.txt')),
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
  expect(syncCopyParams(t.calls)).toMatchObject({ srcFs: `gdrive,trashed_only,server_side_across_configs,root_folder_id=${DIR}:`, dstFs: 'gdrive,server_side_across_configs:vault/ENC', _config: { IgnoreExisting: true } })
  expect(paths(t.calls)).toEqual(['operations/stat', 'operations/list', 'backend/command', 'sync/copy', 'job/status', 'core/stats', 'operations/list'])
  expect(t.calls[0]).toEqual(['operations/stat', { fs: 'gcrypt:', remote: '폴더' }])
  expect(t.calls[1]).toEqual(['operations/list', { fs: trashedFs(DIR), remote: '', opt: RECURSIVE }])
  expect(commandArgs(t.calls, 'encode')).toEqual(['폴더'])
  expect(t.calls.at(-1)).toEqual(['operations/list', { fs: 'gcrypt:', remote: '폴더', opt: RECURSIVE }])
  expect([t.forgot, t.logged]).toEqual([[''], ['보관함 되살림: 폴더 (폴더)']])
  expect(recentIds()).toEqual([FILE])
})

it('says partly when files are missing afterwards, and keeps the marker', async () => {
  // 안쪽/c.txt came back as c.txt one level up: it is not where it belongs.
  const t = make(dirRun({ 'operations/list': (p) => (p.fs === trashedFs(DIR) ? listed('b.txt', '안쪽/c.txt', '안쪽/c.txt') : listed('폴더/b.txt', '폴더/c.txt')) }))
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
  // The vault is not looked at after a failed copy.
  expect(paths(t.calls).filter((p) => p === 'operations/list')).toHaveLength(1)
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
      'operations/list': (p) => (p.fs === trashedFs(DIR) ? listed('b.txt') : p.fs === 'gcrypt:' && p.remote === '사진/옛 폴더' ? listed('사진/옛 폴더/b.txt') : new Error('unexpected list ' + p.fs + ' ' + p.remote)),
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
  const empty: Answer = (p) => (p.fs === trashedFs(DIR) ? { list: [] } : new Error('unexpected fs ' + p.fs))
  const t = make(dirRun({ 'operations/list': empty, 'operations/stat': inTurn(nothing, statItem('폴더', { isDir: true })), 'core/stats': () => stats(0) }))
  expect(await t.r.restore(dirReq)).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 0 })
  expect(paths(t.calls)).toEqual(['operations/stat', 'operations/list', 'backend/command', 'sync/copy', 'job/status', 'core/stats', 'operations/stat'])
  expect(syncCopyParams(t.calls)?.createEmptySrcDirs).toBe(true)
  expect(log.recent().restoring).toBeNull()
  // Not there afterwards: not called restored.
  recordDir()
  const u = make(dirRun({ 'operations/list': empty, 'operations/stat': () => nothing, 'core/stats': () => stats(0) }))
  await expect(u.r.restore(dirReq)).rejects.toThrow(new Error(RESTORE_ERROR.notVerified))
  expect(log.recent().restoring?.id).toBe(DIR)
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
  expect(paths(t.calls).filter((p) => p === 'operations/list')).toHaveLength(1)
  expect(t.updates.at(-1)).toEqual({ running: null })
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
      'operations/list': async () => {
        await listing
        return listed('b.txt')
      }
    })
  )
  const outcome = failure(t.r.restore(dirReq))
  await vi.waitFor(() => expect(paths(t.calls)).toContain('operations/list'))
  const stopping = t.r.stop()
  listedNow()
  await stopping
  expect((await outcome).message).toBe(RESTORE_ERROR.stopped)
  // Not even the encoding goes out.
  expect(paths(t.calls)).toEqual(['operations/stat', 'operations/list'])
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
  const refused = make(dirRun({ 'operations/list': () => listed('b.txt') }), {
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
  expect(paths(t.calls).slice(-2)).toEqual(['job/status', 'job/stop'])
  expect(t.calls.at(-1)).toEqual(['job/stop', { jobid: 9 }])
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
