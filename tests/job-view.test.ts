import { describe, expect, it } from 'vitest'
import {
  CARD_TITLE,
  FOLDER_GONE_NOTE,
  JOB_MARK_LABEL,
  MOVE_SEEN_IN_TRANSFERS,
  clearPlan,
  finishedJobs,
  itemCount,
  jobActive,
  jobBar,
  jobNotes,
  jobPieces,
  jobRateText,
  jobStatusText,
  jobStopAriaLabel,
  jobStopButton,
  jobTitle,
  jobStopText,
  jobTone,
  jobWhere,
  jobsSplit,
  runningJob,
  stoppedChoiceLine,
  stoppedMoveLine
} from '../src/renderer/src/screens/jobView'
import { navNote } from '../src/renderer/src/screens/transferView'
import type { TransferState, VaultJob } from '../src/shared/types'

function job(over: Partial<VaultJob> = {}): VaultJob {
  return { id: 'move-1', kind: 'move', name: '여행', count: 1, target: '사진/2024', status: 'running', done: 0, moved: 0, startedAt: 1_000_000, ...over }
}

describe('v13.6 T2: the job row', () => {
  it('names one item by itself and more with the count of the others', () => {
    expect(jobTitle(job())).toBe('‘여행’')
    expect(jobTitle(job({ count: 4 }))).toBe('‘여행’ 외 3개')
    expect(jobTitle(job({ count: 1201 }))).toBe('‘여행’ 외 1,200개')
    expect(JOB_MARK_LABEL).toBe('보관함 안에서 옮기기')
  })

  it('writes the target as the vault screen writes a folder', () => {
    expect(jobWhere(job({ target: '' }))).toBe('보관함 맨 위')
    expect(jobWhere(job({ target: '사진/2024' }))).toBe('사진/2024')
  })

  it('says each status by kind, and "(이어서)" for a resumed one', () => {
    const t = (kind: VaultJob['kind'], status: VaultJob['status'], resumed?: true): string => jobStatusText({ kind, status, resumed })
    expect(t('move', 'running')).toBe('옮기는 중')
    expect(t('keepBoth', 'running')).toBe('옮기는 중')
    expect(t('merge', 'running')).toBe('합치는 중')
    for (const kind of ['move', 'keepBoth', 'merge'] as const) expect(t(kind, 'stopping')).toBe('멈추는 중…')
    expect(t('move', 'done')).toBe('옮김')
    expect(t('keepBoth', 'done')).toBe('옮김')
    expect(t('merge', 'done')).toBe('합침')
    expect(t('merge', 'stopped')).toBe('멈춤')
    expect(t('move', 'failed')).toBe('실패')
    expect(t('merge', 'running', true)).toBe('합치는 중 (이어서)')
    expect(t('move', 'done', true)).toBe('옮김 (이어서)')
  })

  it('tones as the batches: info going, ok done, danger failed, neutral stopped', () => {
    expect(jobTone({ status: 'running' })).toBe('info')
    expect(jobTone({ status: 'stopping' })).toBe('info')
    expect(jobTone({ status: 'done' })).toBe('ok')
    expect(jobTone({ status: 'failed' })).toBe('danger')
    expect(jobTone({ status: 'stopped' })).toBe('neutral')
  })

  it('a running job with several items: status, picked done, rate, the time so far', () => {
    const j = job({ count: 5, done: 2, moved: 2, rate: 3.4 })
    const p = jobPieces(j, 1_000_000 + 110_000)
    expect(p.map((x) => x.text)).toEqual(['옮기는 중', '2 / 5개', '초당 3.4개', '1분 50초째'])
    expect(p[0]?.tone).toBe('info')
  })

  it('"N개 옮김" when moved differs from done, and always for a merge; none when equal', () => {
    expect(jobPieces(job({ count: 2, done: 1, moved: 9 }), 1_000_000).map((x) => x.text)).toContain('9개 옮김')
    expect(jobPieces(job({ kind: 'merge', count: 1, done: 0, moved: 0 }), 1_000_000).map((x) => x.text)).toContain('0개 옮김')
    expect(jobPieces(job({ count: 3, done: 3, moved: 3 }), 1_000_000).map((x) => x.text)).not.toContain('3개 옮김')
  })

  it('a job of one item has no picked count; no rate piece without a rate', () => {
    expect(jobPieces(job(), 1_005_000).map((x) => x.key)).toEqual(['status', 'left'])
    expect(jobPieces(job(), 1_005_000).at(-1)?.text).toBe('5초째')
  })

  it('a finished job has the time taken, not the time so far; a clock before the start is 0', () => {
    const j = job({ status: 'done', count: 3, done: 3, moved: 3, endedAt: 1_012_000, rate: 0.2 })
    expect(jobPieces(j, 9_999_999).map((x) => x.text)).toEqual(['옮김', '3 / 3개', '초당 0.2개', '12초 걸림'])
    expect(jobPieces(job(), 0).at(-1)?.text).toBe('0초째')
    expect(jobPieces(job({ status: 'stopped' })).map((x) => x.key)).toEqual(['status'])
  })

  it('the stopping job still counts its time so far', () => {
    expect(jobPieces(job({ status: 'stopping' }), 1_003_000).map((x) => x.text)).toEqual(['멈추는 중…', '3초째'])
  })

  it('rate text keeps one decimal', () => {
    expect(jobRateText(3.4)).toBe('초당 3.4개')
    expect(jobRateText(12)).toBe('초당 12개')
  })

  it('bar: done / count for two or more, stripes while one goes, none once one has ended', () => {
    expect(jobBar({ count: 4, done: 1, status: 'running' })).toEqual({ value: 25, percent: '25%' })
    expect(jobBar({ count: 4, done: 4, status: 'done' })).toEqual({ value: 100, percent: '100%' })
    expect(jobBar({ count: 4, done: 9, status: 'failed' })?.value).toBe(100)
    expect(jobBar({ count: 1, done: 0, status: 'running' })).toEqual({ indeterminate: true })
    expect(jobBar({ count: 1, done: 0, status: 'stopping' })).toEqual({ indeterminate: true })
    for (const status of ['done', 'failed', 'stopped'] as const) expect(jobBar({ count: 1, done: 1, status })).toBeNull()
  })

  it('notes: where a failed job stopped, the folders it kept, what a stop leaves', () => {
    expect(jobNotes({ status: 'failed', failedName: 'Album/b.txt', error: '권한이 없습니다' })).toEqual(['‘Album/b.txt’에서 멈췄습니다: 권한이 없습니다'])
    expect(jobNotes({ status: 'failed', error: '옮기는 사이에 같은 이름이 생겼습니다' })).toEqual(['옮기는 사이에 같은 이름이 생겼습니다'])
    expect(jobNotes({ status: 'failed' })).toEqual([])
    expect(jobNotes({ status: 'done', kept: 2 })).toEqual(['비우지 못해 남겨 둔 폴더 2개'])
    expect(jobNotes({ status: 'done', kept: 0 })).toEqual([])
    expect(jobNotes({ status: 'stopped' })).toEqual(['멈추기 전에 옮긴 것은 그대로 있습니다.'])
    expect(jobNotes({ status: 'running', error: 'x' })).toEqual([])
  })

  it('[멈추기] while running, switched off while stopping, absent once ended', () => {
    expect(jobStopButton({ status: 'running' })).toEqual({ disabled: false })
    expect(jobStopButton({ status: 'stopping' })).toEqual({ disabled: true })
    for (const status of ['done', 'failed', 'stopped'] as const) expect(jobStopButton({ status })).toBeNull()
    expect(jobStopAriaLabel({ name: '여행', count: 3 })).toBe('‘여행’ 외 2개 멈추기')
  })

  it('splits active from finished keeping the order given', () => {
    const list = [job({ id: 'a', status: 'done' }), job({ id: 'b', status: 'stopping' }), job({ id: 'c' }), job({ id: 'd', status: 'failed' })]
    const { active, finished } = jobsSplit(list)
    expect(active.map((j) => j.id)).toEqual(['b', 'c'])
    expect(finished.map((j) => j.id)).toEqual(['a', 'd'])
    expect(jobActive(job({ status: 'stopping' }))).toBe(true)
    expect(finishedJobs(list)).toBe(2)
  })
})

describe('v13.6 T2: clearing and counting', () => {
  it('[끝난 항목 지우기] is on when the queue or the jobs have something finished, and clears only that', () => {
    const none = [job()]
    const some = [job(), job({ id: 'x', status: 'done' })]
    expect(clearPlan(false, none)).toEqual({ enabled: false, queue: false, jobs: false })
    expect(clearPlan(true, none)).toEqual({ enabled: true, queue: true, jobs: false })
    expect(clearPlan(false, some)).toEqual({ enabled: true, queue: false, jobs: true })
    expect(clearPlan(true, some)).toEqual({ enabled: true, queue: true, jobs: true })
    expect(clearPlan(false, [])).toEqual({ enabled: false, queue: false, jobs: false })
  })

  it('the count beside the heading holds both; the heading names moves', () => {
    expect(itemCount(3, 2)).toBe(5)
    expect(CARD_TITLE).toBe('앱으로 올리기·내려받기·옮기기')
  })
})

describe('v13.6 T2: the vault screen\'s words', () => {
  it('a stopped move says how many items went (a choice counts every item)', () => {
    expect(stoppedMoveLine({ moved: 3 })).toBe('멈췄습니다. 3개를 옮겼습니다.')
    expect(stoppedMoveLine({ moved: 1, done: { choice: 'merge', items: 1200, renamed: 0, merged: 2, kept: [] } })).toBe('멈췄습니다. 1,200개를 옮겼습니다.')
    expect(MOVE_SEEN_IN_TRANSFERS).toBe('전송 탭에서도 진행을 볼 수 있습니다.')
  })
})

describe('v13.6 T2: the menu note with jobs', () => {
  const state = (over: Partial<TransferState> = {}): TransferState => ({ batches: [], paused: false, blocked: {}, limits: {}, ...over })
  it('a running or stopping job counts like a running batch', () => {
    expect(navNote(state(), [{ status: 'running' }])).toEqual({ text: '진행 중', tone: 'info' })
    expect(navNote(state(), [{ status: 'stopping' }])).toEqual({ text: '진행 중', tone: 'info' })
    expect(navNote(null, [{ status: 'running' }])).toEqual({ text: '진행 중', tone: 'info' })
  })
  it('a finished job says nothing; what needs the user still comes first', () => {
    expect(navNote(state(), [{ status: 'done' }, { status: 'failed' }, { status: 'stopped' }])).toBeNull()
    expect(navNote(null, [])).toBeNull()
    expect(navNote(state({ paused: true }), [{ status: 'running' }])?.text).toBe('일시정지')
    expect(navNote(state({ blocked: { up: 'needs-login' } }), [{ status: 'running' }])?.text).toBe('로그인 필요')
  })
})

describe('v13.6 screen fixes 2: stopping from the dialog and the status line', () => {
  it('finds the move that goes now: running or being stopped, never a finished one', () => {
    expect(runningJob([job({ id: 'a', status: 'done' }), job({ id: 'b' })])?.id).toBe('b')
    expect(runningJob([job({ id: 'c', status: 'stopping' })])?.id).toBe('c')
    expect(runningJob([job({ status: 'done' }), job({ status: 'failed' })])).toBeNull()
    expect(runningJob(null)).toBeNull()
    expect(runningJob([])).toBeNull()
  })

  it('the stop button reads 멈추기, then 멈추는 중… once asked', () => {
    expect(jobStopText('running')).toBe('멈추기')
    expect(jobStopText('stopping')).toBe('멈추는 중…')
  })

  it('a stopped move with a choice says its count once', () => {
    expect(stoppedChoiceLine('‘a’ 폴더에 합침: 5개 옮김')).toBe('멈췄습니다. ‘a’ 폴더에 합침: 5개 옮김')
    expect(stoppedChoiceLine('‘a’ 폴더에 합침: 5개 옮김')).not.toContain('옮겼습니다')
  })
})

describe('v13.8 sandbox fix: 앱에서 열기 on a folder that is gone', () => {
  it('says once that the folder above is shown', () => {
    expect(FOLDER_GONE_NOTE).toBe('그 폴더가 지금은 없습니다. 위 폴더를 보여 드립니다.')
  })
})
