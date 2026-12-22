import { describe, expect, it } from 'vitest'
import {
  CHOICES_KEY,
  DEFAULT_CHOICES,
  PASSWORD_WRONG,
  addReady,
  archivesLine,
  buildRequest,
  clearPlanAll,
  effectiveWrap,
  extractActive,
  extractBar,
  extractButtons,
  extractNoteState,
  extractPieces,
  extractStatusText,
  extractStopAriaLabel,
  extractTone,
  extractWhere,
  finishedJobRows,
  itemCountAll,
  menuLabel,
  newlyAskingJob,
  parseChoices,
  passwordAnswer,
  passwordChecking,
  passwordOutcome,
  saveNoteText,
  passwordReady,
  removeQuestion,
  savedLine,
  serializeChoices,
  skipAnswer,
  startState,
  tempLine,
  topJobRows,
  uploadPercent,
  whereText,
  wrapChoices,
  wrapNameError
} from '../src/renderer/src/screens/extractView'
import { menuFor } from '../src/renderer/src/screens/browserMenu'
import { navNote } from '../src/renderer/src/screens/transferView'
import type { ExtractCheck, ExtractJob, TransferBatch, TransferState, VaultJob } from '../src/shared/types'

function job(over: Partial<ExtractJob> = {}): ExtractJob {
  return { id: 'x1', name: '사진.zip', path: '여행/사진.zip', folder: '여행', volumes: 1, bytes: 1000, afterwards: 'keep', status: 'running', phase: 'receive', createdAt: 1, ...over }
}
function move(over: Partial<VaultJob> = {}): VaultJob {
  return { id: 'move-1', kind: 'move', name: 'a', count: 1, target: '', status: 'running', done: 0, moved: 0, startedAt: 10, ...over }
}
function check(over: Partial<ExtractCheck> = {}): ExtractCheck {
  return { folder: '여행', archives: [{ path: '여행/사진.zip', name: '사진.zip', volumes: 1, bytes: 1024 }], bytes: 1024, temp: { drive: 'C:', free: 5 * 1024 ** 3 }, refusal: null, canSave: true, ...over }
}
const batch = (id: string, percent: number): TransferBatch =>
  ({ id, direction: 'up', sources: [], target: '', name: id, status: 'running', plannedFiles: 10, plannedBytes: 100, doneFiles: 0, doneBytes: percent, skipped: 0, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 1, scannedAt: 1 }) as TransferBatch

describe('v13.7: the window 압축 풀기', () => {
  it('says where it extracts and the sizes', () => {
    expect(whereText('여행/2024')).toBe('이 폴더에 풉니다: 여행/2024')
    expect(whereText('')).toBe('이 폴더에 풉니다: 보관함 맨 위')
    expect(archivesLine(check())).toBe('압축 파일 1개 · 합계 1.00 KB')
    expect(tempLine({ drive: 'C:', free: 2 * 1024 ** 3 })).toBe('임시 공간 C: 남은 공간 2.00 GB')
    expect(tempLine({ drive: 'C:', free: null })).toBe('임시 공간 C:')
  })

  it('offers the typed folder name only for one archive', () => {
    expect(wrapChoices(1).map((c) => c.value)).toEqual(['archive', 'typed', 'none'])
    expect(wrapChoices(3).map((c) => c.value)).toEqual(['archive', 'none'])
    expect(effectiveWrap('typed', 2)).toBe('archive')
    expect(effectiveWrap('typed', 1)).toBe('typed')
    expect(effectiveWrap('none', 2)).toBe('none')
  })

  it('names the choices of several archives: a folder each, or all into one folder', () => {
    expect(wrapChoices(2).map((c) => c.label)).toEqual(['각자 폴더에 풀기 (압축 파일마다 그 이름으로)', '모두 같은 폴더에 풀기 (이 폴더에 바로)'])
  })

  it('a job that waits for room says so instead of its step', () => {
    expect(extractStatusText({ status: 'running', phase: 'receive', waitsRoom: true })).toContain('빈 공간을 기다리는 중')
  })

  it('checks a typed folder name like a new folder name', () => {
    expect(wrapNameError('')).toBe('폴더 이름을 입력해 주세요.')
    expect(wrapNameError('   ')).toBe('폴더 이름을 입력해 주세요.')
    for (const bad of ['a/b', 'a\\b', '.', '..', 'a\u0001b']) expect(wrapNameError(bad), bad).toContain('쓸 수 없')
    for (const bad of ['a:b', 'what?', 'a*', '"q"', 'a<b', 'a|b', '끝.', 'con', 'NUL.txt', 'com1']) {
      expect(wrapNameError(bad), bad).toContain('쓸 수 없')
    }
    expect(wrapNameError('가'.repeat(201))).toBe('폴더 이름은 200자를 넘을 수 없습니다.')
    expect(wrapNameError('가'.repeat(200))).toBeNull()
    expect(wrapNameError(' 여행 사진 ')).toBeNull()
  })

  it('[풀기] is off until the check came, while main refuses, and while a typed name is bad', () => {
    const c = { ...DEFAULT_CHOICES }
    expect(startState(null, c, '')).toEqual({ enabled: false, reason: null })
    expect(startState(check(), c, '')).toEqual({ enabled: true, reason: null })
    expect(startState(check({ refusal: '안전 모드입니다.' }), c, '')).toEqual({ enabled: false, reason: '안전 모드입니다.' })
    expect(startState(check(), { ...c, wrap: 'typed' }, '').enabled).toBe(false)
    expect(startState(check(), { ...c, wrap: 'typed' }, 'x/y').reason).toContain('쓸 수 없')
    expect(startState(check(), { ...c, wrap: 'typed' }, '새 이름').enabled).toBe(true)
    // Two archives: the typed choice does not apply, so a bad name does not block.
    const two = check({ archives: [check().archives[0], { ...check().archives[0], path: 'a.7z', name: 'a.7z' }] })
    expect(startState(two, { ...c, wrap: 'typed' }, '').enabled).toBe(true)
  })

  it('builds the request: the picked items, the choices, the typed name only when it is used', () => {
    const items = [{ path: '여행/사진.zip', isDir: false }]
    expect(buildRequest(items, DEFAULT_CHOICES, '쓰이지 않음', 1)).toEqual({ items, afterwards: 'keep', wrap: 'archive', codepage: 'auto' })
    expect(buildRequest(items, { afterwards: 'trash', wrap: 'typed', codepage: 'ko' }, '  새 폴더 ', 1)).toEqual({
      items,
      afterwards: 'trash',
      wrap: 'typed',
      wrapName: '새 폴더',
      codepage: 'ko'
    })
    const r = buildRequest(items, { afterwards: 'keep', wrap: 'typed', codepage: 'utf8' }, 'x', 2)
    expect(r.wrap).toBe('archive')
    expect('wrapName' in r).toBe(false)
  })

  it('remembers the three choices and nothing else; damaged storage is the default', () => {
    const c = { afterwards: 'keep', wrap: 'none', codepage: 'ja' } as const
    expect(parseChoices(serializeChoices(c))).toEqual(c)
    expect(Object.keys(JSON.parse(serializeChoices({ ...c, afterwards: 'trash' }))).sort()).toEqual(['codepage', 'wrap'])
    expect(parseChoices(null)).toEqual(DEFAULT_CHOICES)
    expect(parseChoices('{not json')).toEqual(DEFAULT_CHOICES)
    expect(parseChoices('{"wrap":"none"}')).toEqual({ afterwards: 'keep', wrap: 'none', codepage: 'auto' })
    expect(CHOICES_KEY).not.toMatch(/pass/i)
  })

  it('휴지통으로 보내기 is never a remembered default: a stored one (older content) is ignored, and not written back', () => {
    const old = '{"afterwards":"trash","wrap":"none","codepage":"ko"}'
    expect(parseChoices(old)).toEqual({ afterwards: 'keep', wrap: 'none', codepage: 'ko' })
    expect(serializeChoices(parseChoices(old))).toBe('{"wrap":"none","codepage":"ko"}')
    expect(serializeChoices({ afterwards: 'trash', wrap: 'archive', codepage: 'auto' })).not.toContain('afterwards')
  })

  it('the menu line says why a selection of archives can not be extracted', () => {
    expect(menuLabel(true)).toBe('압축 풀기…')
    expect(menuLabel(false, '분할 압축은 첫 번째 파일을 골라')).toContain('첫 번째 파일')
    expect(menuLabel(false, '한 폴더 안의 압축 파일만')).toContain('한 폴더')
  })

  it('the context menu has the line above 속성 only over archives', () => {
    const ctx = { mounted: true, received: false, starred: 'none' as const, targets: [] }
    const ids = (picked: { name: string; isDir: boolean; path?: string }[]): string[] => menuFor(picked, ctx).map((m) => m.id)
    expect(ids([{ name: 'a.zip', isDir: false, path: 'd/a.zip' }])).toContain('extract')
    const one = menuFor([{ name: 'a.7z', isDir: false, path: 'd/a.7z' }], ctx)
    expect(one.at(-1)?.id).toBe('properties')
    expect(one.at(-2)?.id).toBe('extract')
    expect(one.at(-2)?.enabled).toBe(true)
    expect(ids([{ name: 'a.jpg', isDir: false, path: 'd/a.jpg' }])).not.toContain('extract')
    expect(ids([{ name: 'a.zip', isDir: false, path: 'd/a.zip' }, { name: 'b.txt', isDir: false, path: 'd/b.txt' }])).not.toContain('extract')
    expect(ids([{ name: 'f', isDir: true, path: 'd/f' }])).not.toContain('extract')
    const many = menuFor([{ name: 'a.zip', isDir: false, path: 'd/a.zip' }, { name: 'b.rar', isDir: false, path: 'd/b.rar' }], ctx)
    expect(many.find((m) => m.id === 'extract')?.enabled).toBe(true)
    // A later volume alone: the line is there, switched off, with the reason in its label.
    const later = menuFor([{ name: 'a.part2.rar', isDir: false, path: 'd/a.part2.rar' }], ctx).find((m) => m.id === 'extract')
    expect(later?.enabled).toBe(false)
    expect(later?.label).toContain('첫 번째 파일')
    // Two folders: off.
    const mixed = menuFor([{ name: 'a.zip', isDir: false, path: 'x/a.zip' }, { name: 'b.zip', isDir: false, path: 'y/b.zip' }], ctx).find((m) => m.id === 'extract')
    expect(mixed?.enabled).toBe(false)
  })
})

describe('v13.7: the rows of the extract jobs', () => {
  it('one status text and tone per step', () => {
    const t = (over: Partial<ExtractJob>): string => extractStatusText(job(over))
    expect(t({ status: 'waiting' })).toBe('기다리는 중')
    expect(t({ phase: 'receive' })).toBe('받는 중')
    expect(t({ phase: 'check' })).toBe('확인 중')
    expect(t({ phase: 'password' })).toBe('암호 확인 중')
    expect(t({ status: 'asking', phase: 'password' })).toBe('암호가 필요합니다')
    expect(t({ phase: 'extract' })).toBe('푸는 중')
    expect(t({ phase: 'tidy' })).toBe('정리하는 중')
    expect(t({ phase: 'upload' })).toBe('올리는 중')
    expect(t({ status: 'stopping' })).toBe('멈추는 중…')
    expect(extractTone({ status: 'waiting' })).toBe('neutral')
    expect(extractTone({ status: 'running' })).toBe('info')
    expect(extractTone({ status: 'stopping' })).toBe('info')
    expect(extractTone({ status: 'asking' })).toBe('warn')
    expect(extractTone({ status: 'done' })).toBe('ok')
    expect(extractTone({ status: 'kept' })).toBe('warn')
    expect(extractTone({ status: 'failed' })).toBe('danger')
    expect(extractTone({ status: 'stopped' })).toBe('neutral')
  })

  it('an ended job says the sentence main wrote, as it is; without one the plain word', () => {
    expect(extractStatusText(job({ status: 'done', phase: 'upload', summary: '풀었습니다 · 파일 12개 · 압축 파일은 휴지통으로' }))).toBe('풀었습니다 · 파일 12개 · 압축 파일은 휴지통으로')
    expect(extractStatusText(job({ status: 'failed', summary: '압축 풀기 도구가 바뀌어 실행하지 않았습니다.' }))).toBe('압축 풀기 도구가 바뀌어 실행하지 않았습니다.')
    expect(extractStatusText(job({ status: 'stopped', summary: '멈췄습니다. 압축 파일은 그대로입니다.' }))).toContain('멈췄습니다')
    expect(extractStatusText(job({ status: 'done' }))).toBe('풀었습니다')
    expect(extractStatusText(job({ status: 'failed' }))).toBe('실패')
    expect(extractStatusText(job({ status: 'stopped' }))).toBe('멈췄습니다')
  })

  it('a job that went through but kept the archive says its reason, in the warn tone, and is an ended row', () => {
    const summary = '풀었습니다 · 파일 3개 · 올라가지 않은 파일이 있어 압축 파일을 남겨 두었습니다'
    const kept = job({ status: 'kept', phase: 'upload', summary, startedAt: 1000, endedAt: 4000 })
    expect(extractStatusText(kept)).toBe(summary)
    expect(extractStatusText(job({ status: 'kept' }))).toContain('남겨 두었습니다')
    expect(extractActive(kept)).toBe(false)
    expect(extractButtons(kept)).toEqual({ stop: null, password: false })
    expect(extractBar(kept)).toBeNull()
    expect(extractPieces(kept).map((p) => p.text)).toEqual([summary, '3초 걸림'])
    expect(finishedJobRows([], [kept]).map((r) => r.job.id)).toEqual(['x1'])
    expect(clearPlanAll(false, [], [kept])).toEqual({ enabled: true, queue: false, moves: false, extracts: true })
    expect(navNote({ batches: [], paused: false, blocked: {}, limits: {} }, [], [kept])).toBeNull()
  })

  it('the bar follows the step\'s own progress, stripes where there is none, none when waiting, asking or ended', () => {
    expect(extractBar(job({ received: 250, bytes: 1000 }))).toEqual({ value: 25, percent: '25%' })
    expect(extractBar(job({ received: 5000, bytes: 1000 }))?.value).toBe(100)
    expect(extractBar(job({ received: undefined }))).toEqual({ indeterminate: true })
    expect(extractBar(job({ phase: 'check' }))).toEqual({ indeterminate: true })
    expect(extractBar(job({ phase: 'extract', percent: 62.5 }))).toEqual({ value: 62.5, percent: '62%' })
    expect(extractBar(job({ phase: 'extract' }))).toEqual({ indeterminate: true })
    expect(extractBar(job({ phase: 'tidy' }))).toEqual({ indeterminate: true })
    expect(extractBar(job({ status: 'stopping', phase: 'extract', percent: 10 }))?.value).toBe(10)
    for (const status of ['waiting', 'asking', 'done', 'failed', 'stopped'] as const) expect(extractBar(job({ status }))).toBeNull()
  })

  it('an upload follows the mean of its batches; stripes while none is in the list', () => {
    const j = job({ phase: 'upload', batches: ['a', 'b'] })
    expect(uploadPercent(j, [batch('a', 20), batch('b', 60)])).toBe(40)
    expect(uploadPercent(j, [batch('b', 60)])).toBe(60)
    expect(uploadPercent(j, [])).toBeNull()
    expect(extractBar(j, [batch('a', 20), batch('b', 60)])).toEqual({ value: 40, percent: '40%' })
    expect(extractBar(j, [])).toEqual({ indeterminate: true })
  })

  it('the muted pieces: bytes and speed while receiving, files after the check, parts, time', () => {
    const rx = extractPieces(job({ received: 400, bytes: 1000, speed: 2048, startedAt: 1000 }), 1000 + 65_000)
    expect(rx.map((p) => p.key)).toEqual(['status', 'bytes', 'speed', 'left'])
    expect(rx[1]?.text).toBe('400 B / 1000 B')
    expect(rx.at(-1)?.text).toBe('1분 5초째')
    const ex = extractPieces(job({ phase: 'extract', files: 1200, volumes: 3, startedAt: 0 }), 5000)
    expect(ex.map((p) => p.text)).toEqual(['푸는 중', '파일 1,200개', '3개로 나뉜 압축', '5초째'])
    expect(extractPieces(job({ status: 'waiting' })).map((p) => p.key)).toEqual(['status'])
    const done = extractPieces(job({ status: 'done', startedAt: 1000, endedAt: 13_000, summary: '풀었습니다 · 파일 3개' }))
    expect(done.map((p) => p.text)).toEqual(['풀었습니다 · 파일 3개', '12초 걸림'])
    expect(done[0]?.tone).toBe('ok')
  })

  it('the buttons: [멈추기] while it waits, goes or asks (off while stopping), [암호 입력] only while it asks', () => {
    expect(extractButtons({ status: 'waiting' })).toEqual({ stop: { disabled: false }, password: false })
    expect(extractButtons({ status: 'running' })).toEqual({ stop: { disabled: false }, password: false })
    expect(extractButtons({ status: 'asking' })).toEqual({ stop: { disabled: false }, password: true })
    expect(extractButtons({ status: 'stopping' })).toEqual({ stop: { disabled: true }, password: false })
    for (const status of ['done', 'failed', 'stopped'] as const) expect(extractButtons({ status })).toEqual({ stop: null, password: false })
    expect(extractStopAriaLabel({ name: '사진.zip' })).toBe('‘사진.zip’ 멈추기')
    expect(extractWhere({ folder: '' })).toBe('보관함 맨 위')
    expect(extractWhere({ folder: '여행' })).toBe('여행')
    expect(['waiting', 'running', 'asking', 'stopping'].every((status) => extractActive({ status } as ExtractJob))).toBe(true)
    expect(extractActive({ status: 'done' })).toBe(false)
  })

  it('brings a job that starts to ask into view once', () => {
    const asking = job({ id: 'a', status: 'asking' })
    const first = newlyAskingJob(new Set(), [job({ id: 'b' }), asking])
    expect(first.show).toBe('a')
    expect(newlyAskingJob(first.asking, [asking]).show).toBeNull()
    expect(newlyAskingJob(first.asking, [job({ id: 'a' })]).show).toBeNull()
  })
})

describe('v13.7: the list with moves and batches', () => {
  it('on top: extract jobs that ask, other extract jobs not over, then the moves that go; ended ones stay below', () => {
    const ex = [job({ id: 'w', status: 'waiting' }), job({ id: 'r' }), job({ id: 'q', status: 'asking' }), job({ id: 'd', status: 'done', endedAt: 50 })]
    const mv = [move({ id: 'm1' }), move({ id: 'm2', status: 'stopping' }), move({ id: 'm3', status: 'done', endedAt: 40 })]
    expect(topJobRows(mv, ex).map((r) => r.job.id)).toEqual(['q', 'w', 'r', 'm1', 'm2'])
  })

  it('the ended ones, moves and extract jobs together, the newest end first, ties in the given order', () => {
    const ex = [job({ id: 'e1', status: 'done', endedAt: 50 }), job({ id: 'e2', status: 'failed', endedAt: 20 })]
    const mv = [move({ id: 'm1', status: 'done', endedAt: 40 }), move({ id: 'm2', status: 'stopped', endedAt: 20 })]
    expect(finishedJobRows(mv, ex).map((r) => r.job.id)).toEqual(['e1', 'm1', 'm2', 'e2'])
    expect(finishedJobRows([], [job({ status: 'running' })])).toEqual([])
  })

  it('[끝난 항목 지우기] is on for any ended item and clears only the lists that have some', () => {
    const run = [job()]
    const ended = [job({ status: 'done' })]
    expect(clearPlanAll(false, [], run)).toEqual({ enabled: false, queue: false, moves: false, extracts: false })
    expect(clearPlanAll(false, [], ended)).toEqual({ enabled: true, queue: false, moves: false, extracts: true })
    expect(clearPlanAll(false, [move({ status: 'done' })], run)).toEqual({ enabled: true, queue: false, moves: true, extracts: false })
    expect(clearPlanAll(true, [move()], ended)).toEqual({ enabled: true, queue: true, moves: false, extracts: true })
  })

  it('counts every kind of row beside the heading', () => {
    expect(itemCountAll(3, 2, 4)).toBe(9)
    expect(extractNoteState([job({ status: 'asking' }), job({ status: 'done' })])).toEqual({ asking: true, going: true })
    expect(extractNoteState([job({ status: 'done' })])).toEqual({ asking: false, going: false })
  })

  it('the menu note counts a waiting, going or stopping extract job like a running batch, and a password question first', () => {
    const state = (over: Partial<TransferState> = {}): TransferState => ({ batches: [], paused: false, blocked: {}, limits: {}, ...over })
    for (const status of ['waiting', 'running', 'stopping'] as const) expect(navNote(state(), [], [{ status }])).toEqual({ text: '진행 중', tone: 'info' })
    expect(navNote(null, [], [{ status: 'running' }])).toEqual({ text: '진행 중', tone: 'info' })
    expect(navNote(state(), [], [{ status: 'asking' }])).toEqual({ text: '답 필요', tone: 'warn' })
    expect(navNote(null, [], [{ status: 'asking' }])).toEqual({ text: '답 필요', tone: 'warn' })
    expect(navNote(state(), [], [{ status: 'done' }, { status: 'failed' }, { status: 'stopped' }])).toBeNull()
    expect(navNote(state({ paused: true }), [], [{ status: 'running' }])?.text).toBe('일시정지')
  })
})

describe('v13.7: the password window', () => {
  it('builds the answer: the label only with a saved password, and never an empty label', () => {
    expect(passwordAnswer('x1', 'pw', false, '회사')).toEqual({ id: 'x1', password: 'pw' })
    expect(passwordAnswer('x1', 'pw', true, '  회사  ')).toEqual({ id: 'x1', password: 'pw', save: true, label: '회사' })
    expect(passwordAnswer('x1', 'pw', true, '   ')).toEqual({ id: 'x1', password: 'pw', save: true })
    expect(skipAnswer('x1')).toEqual({ id: 'x1', skip: true })
  })

  it('a wrong answer keeps the window and says so; the others close it', () => {
    expect(passwordOutcome({ ok: false, reason: 'wrong' })).toEqual({ close: false, error: '암호가 맞지 않습니다.' })
    expect(PASSWORD_WRONG).toBe('암호가 맞지 않습니다.')
    expect(passwordOutcome({ ok: true })).toEqual({ close: true, error: null })
    expect(passwordOutcome({ ok: true, skipped: true })).toEqual({ close: true, error: null })
    expect(passwordOutcome({ ok: true, saveNote: 'full' })).toEqual({ close: true, error: null })
    expect(passwordOutcome({ ok: false, reason: 'gone' })).toEqual({ close: true, error: null })
    // A password of this job is being tried already: the window stays and says nothing.
    expect(passwordOutcome({ ok: false, reason: 'busy' })).toEqual({ close: false, error: null })
    expect(passwordReady('')).toBe(false)
    expect(passwordReady(' ')).toBe(true)
  })

  it('the window shows 확인 중… while its own call is pending or main says the job checks', () => {
    expect(passwordChecking(true, undefined)).toBe(true)
    expect(passwordChecking(false, { wrong: false, canSave: true })).toBe(false)
    expect(passwordChecking(false, { wrong: false, canSave: true, checking: true })).toBe(true)
    expect(passwordChecking(false, { wrong: true, canSave: false })).toBe(false)
  })

  it('says what became of `이 암호 저장`, and nothing when it was not asked', () => {
    expect(saveNoteText('saved')).toBe('암호를 저장했습니다')
    expect(saveNoteText('alreadySaved')).toBe('이미 저장된 암호입니다')
    expect(saveNoteText('full')).toContain('50개')
    expect(saveNoteText('unavailable')).toContain('저장할 수 없어')
    expect(saveNoteText(undefined)).toBeNull()
  })

  it('the password is in no text the screens build', () => {
    const secret = 'S3cr3t-암호'
    const texts = [
      extractStatusText(job({ status: 'asking' })),
      PASSWORD_WRONG,
      JSON.stringify(parseChoices(serializeChoices(DEFAULT_CHOICES))),
      passwordOutcome({ ok: false, reason: 'wrong' }).error ?? ''
    ]
    for (const t of texts) expect(t).not.toContain(secret)
  })
})

describe('v13.7: the saved passwords', () => {
  it('lists a label with its dates and never a value', () => {
    const line = savedLine({ label: '회사', addedAt: new Date(2026, 11, 10, 16, 12).getTime() })
    expect(line).toBe('회사 · 2026-12-10 16:12 추가')
    expect(savedLine({ label: '회사', addedAt: new Date(2026, 11, 10, 16, 12).getTime(), usedAt: new Date(2026, 11, 11, 9, 0).getTime() })).toBe(
      '회사 · 2026-12-10 16:12 추가 · 2026-12-11 09:00 사용'
    )
    expect(removeQuestion('회사')).toContain('‘회사’')
    expect(addReady('')).toBe(false)
    expect(addReady('x')).toBe(true)
  })
})
