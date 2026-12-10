import { describe, expect, it } from 'vitest'
import type { BackupSetView, CheckLine, CheckReport, SafetyNotice, SafetyState } from '../src/shared/safety'
import { SETTINGS_CHILD, settingsMarked } from '../src/renderer/src/nav'
import {
  HEAL_CONFIRM,
  RCLONE_CONF_WARNING,
  RESTORE_CONFIRM,
  canRestore,
  checkBanner,
  checkSummary,
  defaultPick,
  canRunWait,
  hasWorkFile,
  RESTORE_WORK_NOTE,
  disabledReason,
  formatWhen,
  navNote,
  orderedLines,
  pickBanner,
  repairPlan,
  restoreArgs,
  resumeResult,
  setSummary,
  setTitle,
  verdictTone
} from '../src/renderer/src/screens/safetyView'

const line = (id: string, verdict: CheckLine['verdict'], extra: Partial<CheckLine> = {}): CheckLine => ({ id, verdict, text: `${id} 문장`, ...extra })
const report = (lines: CheckLine[], at = 1000): CheckReport => ({
  at,
  lines,
  worst: lines.some((l) => l.verdict === 'problem') ? 'problem' : lines.some((l) => l.verdict === 'warn') ? 'warn' : 'ok',
  withDrive: false
})
const state = (o: Partial<SafetyState> = {}): SafetyState => ({
  safeMode: { on: false },
  held: [],
  startScreen: null,
  check: null,
  disk: { level: 'ok', drive: 'C:', freeBytes: 50e9 },
  move: null,
  notices: [],
  backups: { count: 2, newestAt: new Date(2026, 11, 10, 9, 5).getTime(), newestGoodAt: null, rcloneConfCopies: 2 },
  unexpected: null,
  ...o
})
const notice = (kind: SafetyNotice['kind'], at = 1, id = `${kind}-${at}`): SafetyNotice => ({ id, kind, text: `${kind} 문장`, at })
const move = { total: 5, done: 2, moved: 2, choice: null, target: '사진/여행', startedAt: 7, cut: 'crash' as const }

describe('check lines', () => {
  it('words and tones of the verdicts', () => {
    expect(verdictTone('ok')).toBe('ok')
    expect(verdictTone('warn')).toBe('warn')
    expect(verdictTone('problem')).toBe('danger')
  })

  it('lists problems first, then cautions, then what is fine, each in main order', () => {
    const lines = [line('a', 'ok'), line('b', 'warn'), line('c', 'problem'), line('d', 'ok'), line('e', 'problem'), line('f', 'warn')]
    expect(orderedLines(lines).map((l) => l.id)).toEqual(['c', 'e', 'b', 'f', 'a', 'd'])
  })

  it('summarises the list', () => {
    expect(checkSummary(null)).toEqual({ text: '아직 점검하지 않았습니다.', tone: 'neutral' })
    expect(checkSummary(report([line('a', 'ok')]))).toEqual({ text: '모두 정상입니다.', tone: 'ok' })
    expect(checkSummary(report([line('a', 'warn')]))).toEqual({ text: '주의 1건', tone: 'warn' })
    expect(checkSummary(report([line('a', 'warn'), line('b', 'problem'), line('c', 'problem')]))).toEqual({ text: '문제 2건 · 주의 1건', tone: 'danger' })
  })

  it('formats a time in local words', () => {
    expect(formatWhen(new Date(2026, 0, 5, 3, 7).getTime())).toBe('2026-01-05 03:07')
  })

  it('side menu note only when something needs a look', () => {
    expect(navNote(null)).toBeNull()
    expect(navNote(state())).toBeNull()
    expect(navNote(state({ check: report([line('a', 'warn')]) }))).toBeNull()
    expect(navNote(state({ check: report([line('a', 'problem'), line('b', 'problem')]) }))).toEqual({ text: '문제 2', tone: 'warn' })
    expect(navNote(state({ safeMode: { on: true, reason: 'arg' } }))).toEqual({ text: '안전 모드', tone: 'warn' })
    expect(navNote(state({ disk: { level: 'critical', drive: 'C:', freeBytes: 1e9 } }))?.text).toBe('공간 부족')
  })
})

describe('repair buttons', () => {
  it('asks once before what restarts or replaces, and names the busy rule', () => {
    expect(repairPlan({ id: 'heal-file', label: '되살리기', file: 'settings.json' })).toMatchObject({ kind: 'heal', confirm: HEAL_CONFIRM, guard: 'restore' })
    expect(repairPlan({ id: 'reconnect-drive', label: 'x' })).toMatchObject({ kind: 'reconnect', guard: 'reconnect-drive' })
    expect(repairPlan({ id: 'restart-rclone', label: 'x' })).toMatchObject({ kind: 'restart-rclone', guard: 'restart-rclone' })
    expect(repairPlan({ id: 'restart-normal', label: 'x' })).toMatchObject({ kind: 'restart-normal', guard: 'restart-app' })
    expect(repairPlan({ id: 'restart-normal', label: 'x' }).confirm).not.toBeNull()
  })

  it('goes straight (no question, no rule) where nothing is cut', () => {
    for (const id of ['open-restore', 'backup-now', 'show-interrupted', 'export-recovery-kit', 'open-bin', 'start-held'] as const) {
      expect(repairPlan({ id, label: 'x' })).toMatchObject({ confirm: null, guard: null })
    }
    expect(repairPlan({ id: 'resume-move', label: 'x' })).toMatchObject({ confirm: null, guard: 'resume-move' })
  })

  it('shows main\'s reason, and nothing while main has not answered or allows it', () => {
    const map = { 'restart-app': { ok: false, reason: '전송이 진행 중입니다.' }, restore: { ok: true } }
    expect(disabledReason(map, 'restart-app')).toBe('전송이 진행 중입니다.')
    expect(disabledReason(map, 'restore')).toBeNull()
    expect(disabledReason(map, 'reconnect-drive')).toBeNull()
    expect(disabledReason(map, null)).toBeNull()
    expect(disabledReason({ restore: { ok: false } }, 'restore')).toBe('지금은 할 수 없습니다.')
  })
})

describe('which banner wins', () => {
  const o = { onScreen: false, laterOf: null }
  const problem = report([line('p', 'problem', { text: '설정 파일이 깨졌습니다.' })], 55)

  it('shows nothing for a clean state', () => {
    expect(pickBanner(null, o)).toBeNull()
    expect(pickBanner(state(), o)).toBeNull()
    expect(pickBanner(state({ check: report([line('a', 'warn'), line('b', 'ok')]) }), o)).toBeNull()
  })

  it('safe mode first, with its reason and the way out', () => {
    const b = pickBanner(state({ safeMode: { on: true, reason: 'crashes' }, move, check: problem, disk: { level: 'critical', drive: 'C:', freeBytes: 1 } }), o)
    expect(b?.title).toBe('안전 모드로 열렸습니다')
    expect(b?.body[0]).toContain('세 번')
    expect(b?.actions.map((a) => a.id)).toEqual(['restart-normal', 'open-screen'])
  })

  it('then a cut-off move, in the words of the spec, with both choices', () => {
    const b = pickBanner(state({ move, check: problem, disk: { level: 'critical', drive: 'C:', freeBytes: 1 } }), o)
    expect(b?.title).toBe('지난번 옮기기가 도중에 끊겼습니다: 5개 중 2개 완료')
    expect(b?.actions.map((a) => a.label)).toEqual(['이어서 하기', '그대로 두기'])
    expect(b?.body.join(' ')).toContain('원래 자리에 그대로')
  })

  it('then the standing disk banner (no buttons), only while critical', () => {
    const b = pickBanner(state({ check: problem, disk: { level: 'critical', drive: 'C:', freeBytes: 1.5e9 } }), o)
    expect(b?.key).toBe('disk-critical')
    expect(b?.title).toContain('C: 드라이브')
    expect(b?.body[0]).toContain('1.4')
    expect(b?.actions).toEqual([])
    expect(pickBanner(state({ disk: { level: 'low', drive: 'C:', freeBytes: 4e9 } }), o)).toBeNull()
  })

  it('then the start-check problems, leading to the screen; [나중에] holds it off until a newer check', () => {
    const b = pickBanner(state({ check: problem }), o)
    expect(b?.title).toBe('점검에서 문제 1건을 찾았습니다')
    expect(b?.body[0]).toBe('설정 파일이 깨졌습니다.')
    expect(b?.actions.map((a) => a.id)).toEqual(['open-screen', 'later'])
    expect(pickBanner(state({ check: problem }), { onScreen: false, laterOf: 55 })).toBeNull()
    expect(pickBanner(state({ check: { ...problem, at: 56 } }), { onScreen: false, laterOf: 55 })).not.toBeNull()
  })

  it('names a file that needs the user\'s click to restore', () => {
    const c = report([line('f', 'problem', { repair: { id: 'heal-file', label: '되살리기', file: 'settings.json' } })])
    expect(checkBanner(c)?.body[0]).toContain('되살려야 하는 파일')
    expect(checkBanner(report([line('a', 'warn')]))).toBeNull()
  })

  it('then notices, the ones needing a look before the quiet ones; a quiet one is one line with [닫기]', () => {
    const s = state({ notices: [notice('healed', 5), notice('unexpected', 1), notice('restored', 9)] })
    const b = pickBanner(s, o)
    expect(b?.noticeId).toBe('unexpected-1')
    expect(b?.actions.map((a) => a.id)).toEqual(['open-screen', 'dismiss-notice'])
    const q = pickBanner(state({ notices: [notice('healed', 5), notice('restored', 9)] }), o)
    expect(q?.quiet).toBe(true)
    expect(q?.noticeId).toBe('healed-5')
    expect(q?.actions.map((a) => a.id)).toEqual(['dismiss-notice'])
    expect(pickBanner(state({ notices: [notice('disk-low')] }), o)?.tone).toBe('warn')
  })

  it('is one banner at a time: a dismissed notice brings the next', () => {
    const two = state({ notices: [notice('unexpected', 1), notice('disk-low', 2)] })
    expect(pickBanner(two, o)?.noticeId).toBe('unexpected-1')
    expect(pickBanner(state({ notices: [notice('disk-low', 2)] }), o)?.noticeId).toBe('disk-low-2')
  })

  it('on the troubleshooting screen leaves out what only leads there', () => {
    expect(pickBanner(state({ safeMode: { on: true, reason: 'arg' } }), { onScreen: true, laterOf: null })).toBeNull()
    expect(pickBanner(state({ check: problem }), { onScreen: true, laterOf: null })).toBeNull()
    const b = pickBanner(state({ notices: [notice('unexpected')] }), { onScreen: true, laterOf: null })
    expect(b?.actions.map((a) => a.id)).toEqual(['dismiss-notice'])
    // what has a decision of its own stays
    expect(pickBanner(state({ move }), { onScreen: true, laterOf: null })?.key).toBe('move:7')
    expect(pickBanner(state({ disk: { level: 'critical', drive: null, freeBytes: null } }), { onScreen: true, laterOf: null })?.title).toContain('저장 공간')
  })
})

describe('a resumed move', () => {
  it('says what it did', () => {
    expect(resumeResult({ moved: 3, total: 3 }, '').text).toBe('이어서 옮겼습니다: 3개 중 3개 완료')
    expect(resumeResult({ moved: 0, total: 0 }, '').tone).toBe('info')
    const failed = resumeResult({ moved: 1, total: 3, failed: { name: '가.txt', error: '거절됨' } }, '')
    expect(failed.tone).toBe('warn')
    expect(failed.text).toContain('가.txt')
    expect(failed.text).toContain('원래 자리')
  })

  it('a resumed move the user stopped says so, as the vault screen does, and is not called finished', () => {
    const r = resumeResult({ moved: 2, total: 5, stopped: true }, 'a')
    expect(r.text).toBe('멈췄습니다. 2개를 옮겼습니다.')
    expect(r.tone).toBe('info')
    expect(r.text).not.toContain('이어서 옮겼습니다')
    // Stopped before anything went: still a stop, not 'nothing left'.
    expect(resumeResult({ moved: 0, total: 5, stopped: true }, '').text).toBe('멈췄습니다. 0개를 옮겼습니다.')
  })
})

describe('the list of backups', () => {
  const set = (o: Partial<BackupSetView> = {}): BackupSetView => ({
    id: '2026-12-09_10-00-00_daily',
    at: new Date(2026, 11, 9, 10, 0).getTime(),
    reason: 'daily',
    reasonText: '하루 한 번',
    allParsed: true,
    bytes: 1000,
    changes: ['즐겨찾기 12 → 9개'],
    files: [
      { name: 'settings.json', label: '설정', parsed: true, change: '같음' },
      { name: 'favorites.json', label: '즐겨찾기', parsed: true, change: '12 → 9개' },
      { name: 'transfers.json', label: '전송 목록', parsed: false, change: '읽을 수 없는 사본' },
      { name: 'pace.json', label: '남은 시간 학습 값', parsed: true, change: '지금은 없음' },
      { name: 'rclone.conf', label: 'rclone 설정', parsed: true, change: '같음', rcloneConf: true }
    ],
    ...o
  })

  it('titles a set with date and reason, and says what differs in plain words', () => {
    expect(setTitle(set())).toBe('2026-12-09 10:00 · 하루 한 번')
    expect(setSummary(set())).toBe('즐겨찾기 12 → 9개')
    expect(setSummary(set({ changes: [] }))).toBe('지금과 같습니다.')
    expect(setSummary(set({ allParsed: false }))).toContain('읽을 수 없는 사본이 있습니다')
  })

  it('ticks what differs and can be read, never rclone.conf', () => {
    expect(defaultPick(set())).toEqual(['favorites.json', 'pace.json'])
    expect(defaultPick(set({ files: set().files.map((f) => ({ ...f, change: '같음' })) }))).toEqual([])
  })

  it('asks main what it would refuse at most once every 2 s (review S5)', () => {
    expect(canRunWait(0, 100_000)).toBe(300)
    expect(canRunWait(100_000, 100_500)).toBe(1500)
    expect(canRunWait(100_000, 101_990)).toBe(300)
  })

  it('never ticks the work files nor the drive record by default, and says what restoring them does (review M2)', () => {
    const work = set({
      files: [
        { name: 'favorites.json', label: '즐겨찾기', parsed: true, change: '12 → 9개' },
        { name: 'transfers.json', label: '전송 목록', parsed: true, change: '2 → 6개' },
        { name: 'migration.json', label: 'MEGA 옮기기 기록', parsed: true, change: '다름' },
        { name: 'xdrive.json', label: '드라이브 기록', parsed: true, change: '다름' }
      ]
    })
    expect(defaultPick(work)).toEqual(['favorites.json'])
    expect(hasWorkFile(work)).toBe(true)
    expect(hasWorkFile(set())).toBe(false)
    expect(RESTORE_WORK_NOTE).toContain('저절로 시작하지 않고')
  })

  it('sends only readable files, and rclone.conf only when its own box is ticked', () => {
    const s = set()
    expect(restoreArgs(s, ['favorites.json', 'transfers.json'], false)).toEqual({ id: s.id, files: ['favorites.json'] })
    expect(restoreArgs(s, ['favorites.json'], true)).toEqual({ id: s.id, files: ['favorites.json'], rcloneConf: true })
    expect(restoreArgs(s, [], true)).toEqual({ id: s.id, files: [], rcloneConf: true })
    const unreadable = set({ files: s.files.map((f) => (f.rcloneConf ? { ...f, parsed: false } : f)) })
    expect(restoreArgs(unreadable, [], true).rcloneConf).toBeUndefined()
    const noConf = set({ files: s.files.filter((f) => !f.rcloneConf) })
    expect(restoreArgs(noConf, ['pace.json'], true)).toEqual({ id: s.id, files: ['pace.json'] })
  })

  it('needs something chosen; the questions are one line each and the warning says what rclone.conf holds', () => {
    expect(canRestore([], false)).toBe(false)
    expect(canRestore(['a'], false)).toBe(true)
    expect(canRestore([], true)).toBe(true)
    expect(RESTORE_CONFIRM).not.toContain('\n')
    expect(RCLONE_CONF_WARNING).toContain('열쇠')
    expect(RCLONE_CONF_WARNING).toContain('로그인')
  })
})

describe('the settings area', () => {
  it('lists 문제 해결 under 설정 and marks one line at a time', () => {
    expect(SETTINGS_CHILD.label).toBe('문제 해결')
    expect(settingsMarked('settings', 'main', 'main')).toBe(true)
    expect(settingsMarked('settings', 'main', 'troubleshoot')).toBe(false)
    expect(settingsMarked('settings', 'troubleshoot', 'main')).toBe(false)
    expect(settingsMarked('settings', 'troubleshoot', 'troubleshoot')).toBe(true)
    expect(settingsMarked('vault', 'troubleshoot', 'troubleshoot')).toBe(false)
  })
})

describe('wording', () => {
  it('avoids the words the app does not use for its user', async () => {
    const mod = await import('../src/renderer/src/screens/safetyView')
    const texts = JSON.stringify(mod, (_k, v) => (typeof v === 'function' ? undefined : v))
    expect(texts).not.toMatch(/프로세스|렌더러/)
  })
})
