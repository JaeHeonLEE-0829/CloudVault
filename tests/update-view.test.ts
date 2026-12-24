// v13.20: the 업데이트 card's wording and state picks (updateView.ts).
import { describe, expect, it } from 'vitest'
import type { UpdateState } from '../src/shared/update'
import {
  UPDATE_AUTO_HELP,
  UPDATE_AUTO_LABEL,
  UPDATE_CHECK_BUTTON,
  UPDATE_CURRENT_LABEL,
  UPDATE_DOWNLOAD_BUTTON,
  UPDATE_RESTART_BUTTON,
  UPDATE_RETRY_BUTTON,
  UPDATE_TITLE,
  formatPercent,
  hasNewer,
  lastCheckedLine,
  lastCommit,
  pickNotes,
  pinnedLine,
  primaryAction,
  primaryLabel,
  progressLine,
  releaseMeta,
  updateBadge,
  updateLine,
  versionLine
} from '../src/renderer/src/screens/updateView'

const release = (version: string) => ({
  tag: `v${version}`,
  version,
  prerelease: false,
  title: `CloudVault v${version}`,
  notes: '',
  publishedAt: '',
  pageUrl: '',
  asset: { id: 1, name: `CloudVault-Setup-v${version}.exe`, apiUrl: 'https://api.github.com/x', url: 'https://github.com/x', size: 100, digest: null }
})

const state = (patch: Partial<UpdateState>): UpdateState => ({
  phase: 'idle',
  currentVersion: '13.19.0',
  autoUpdate: true,
  hasToken: false,
  channel: 'stable',
  pinned: null,
  picked: false,
  latest: null,
  progress: null,
  error: null,
  checkedAt: null,
  ...patch
})

describe('update card', () => {
  it('has the headings and buttons', () => {
    expect(UPDATE_TITLE).toBe('업데이트')
    expect(UPDATE_CURRENT_LABEL).toBe('지금 버전')
    expect(UPDATE_AUTO_LABEL).toBe('자동 업데이트')
    expect(UPDATE_AUTO_HELP).toContain('6시간마다')
    expect(UPDATE_CHECK_BUTTON).toBe('업데이트 확인')
    expect(UPDATE_DOWNLOAD_BUTTON).toBe('지금 업데이트')
    expect(UPDATE_RESTART_BUTTON).toBe('지금 다시 시작해 업데이트')
    expect(UPDATE_RETRY_BUTTON).toBe('다시 시도')
  })

  it('shows the current version with a v', () => {
    expect(versionLine('13.19.0')).toBe('v13.19.0')
    expect(versionLine('v0.1.0')).toBe('v0.1.0')
    expect(versionLine('')).toBe('')
  })

  it('formats download progress', () => {
    expect(formatPercent(null)).toBeNull()
    expect(formatPercent({ done: 10, total: 0 })).toBeNull()
    expect(formatPercent({ done: 50, total: 100 })).toBe(50)
    expect(formatPercent({ done: 200, total: 100 })).toBe(100)
    expect(progressLine(null)).toBe('')
    expect(progressLine({ done: 0, total: 0 })).toBe('')
    expect(progressLine({ done: 74 * 1024 * 1024, total: 165 * 1024 * 1024 })).toContain('44%')
    expect(progressLine({ done: 74 * 1024 * 1024, total: 165 * 1024 * 1024 })).toContain('MB')
  })

  it('says one line per phase', () => {
    expect(updateLine(null)).toBe('불러오는 중…')
    expect(updateLine(state({ phase: 'idle' }))).toBe('아직 확인하지 않았습니다.')
    expect(updateLine(state({ phase: 'checking' }))).toContain('확인하는 중')
    expect(updateLine(state({ phase: 'up-to-date', latest: release('13.19.0') }))).toContain('최신 버전')
    expect(updateLine(state({ phase: 'up-to-date', latest: release('13.19.0') }))).toContain('v13.19.0')
    expect(updateLine(state({ phase: 'available', latest: release('13.20.0') }))).toContain('v13.20.0')
    expect(updateLine(state({ phase: 'downloading', latest: release('13.20.0') }))).toContain('내려받는 중')
    expect(updateLine(state({ phase: 'ready', latest: release('13.20.0') }))).toContain('앱을 끄면 설치')
    expect(updateLine(state({ phase: 'installing' }))).toContain('설치하는 중')
    expect(updateLine(state({ phase: 'auth' }))).toContain('토큰')
    expect(updateLine(state({ phase: 'error' }))).toContain('확인에 문제')
    // The check went well: what failed is getting the new version.
    expect(updateLine(state({ phase: 'error', latest: release('13.20.0') }))).toBe('새 버전(v13.20.0)을 준비하지 못했습니다.')
  })

  it('picks the button: 확인 / 지금 업데이트 / 지금 다시 시작해 업데이트 / 없음', () => {
    expect(primaryAction(null)).toBe('none')
    expect(primaryAction(state({ phase: 'idle' }))).toBe('check')
    expect(primaryAction(state({ phase: 'up-to-date' }))).toBe('check')
    expect(primaryAction(state({ phase: 'auth' }))).toBe('check')
    expect(primaryAction(state({ phase: 'checking' }))).toBe('none')
    expect(primaryAction(state({ phase: 'downloading' }))).toBe('none')
    expect(primaryAction(state({ phase: 'installing' }))).toBe('none')
    expect(primaryAction(state({ phase: 'available', latest: release('13.20.0') }))).toBe('download')
    expect(primaryAction(state({ phase: 'ready', latest: release('13.20.0') }))).toBe('install')
    // After a download error the newer release is still known: try the download again.
    expect(primaryAction(state({ phase: 'error', latest: release('13.20.0') }))).toBe('download')
    // After a check error there is nothing newer known: check again.
    expect(primaryAction(state({ phase: 'error' }))).toBe('check')

    expect(primaryLabel('check', 'idle')).toBe(UPDATE_CHECK_BUTTON)
    expect(primaryLabel('check', 'error')).toBe(UPDATE_RETRY_BUTTON)
    expect(primaryLabel('check', 'auth')).toBe(UPDATE_RETRY_BUTTON)
    expect(primaryLabel('download', 'available')).toBe(UPDATE_DOWNLOAD_BUTTON)
    expect(primaryLabel('download', 'error')).toBe(UPDATE_RETRY_BUTTON)
    expect(primaryLabel('install', 'ready')).toBe(UPDATE_RESTART_BUTTON)
    expect(primaryLabel('none', 'idle')).toBe('')
  })

  it('knows a newer release by number, not by string', () => {
    expect(hasNewer(state({ latest: release('13.20.0') }))).toBe(true)
    expect(hasNewer(state({ latest: release('13.19.0') }))).toBe(false)
    expect(hasNewer(state({ currentVersion: '13.9.0', latest: release('13.10.0') }))).toBe(true)
    expect(hasNewer(null)).toBe(false)
  })

  it('a picked version, lower or not, is the thing to download and is named as picked', () => {
    const s = state({ phase: 'error', picked: true, latest: release('13.18.0') })
    expect(primaryAction(s)).toBe('download')
    expect(updateLine(s)).toBe('고른 버전(v13.18.0)을 준비하지 못했습니다.')
    const test = { ...release('13.30.5'), tag: 'test-13.30.5', prerelease: true, publishedAt: '2026-12-25T00:00:00Z' }
    expect(updateLine(state({ phase: 'ready', latest: test }))).toContain('새 버전 v13.30.5 시험판을 받았습니다')
    expect(releaseMeta(test)).toMatch(/^시험판 · 2026-12-2\d .* · /)
    expect(updateLine(state({ phase: 'up-to-date', currentVersion: '13.30.5', latest: release('13.30.0') }))).toContain('보다 새 버전')
  })

  it('names the commit a test build was made of, the newest first', () => {
    const notes = 'v13.30 뒤에 바뀐 내용\n\n- 새 커밋\n- 옛 커밋\n'
    expect(lastCommit({ notes, prerelease: true })).toBe('새 커밋')
    expect(lastCommit({ notes, prerelease: false })).toBeNull()
    expect(lastCommit({ notes: '', prerelease: true })).toBeNull()
  })

  it('says what a pick means, and that the app stays there', () => {
    expect(pickNotes('13.30.5', '13.30.0')).toHaveLength(1)
    const old = pickNotes('13.28.0', '13.31.0').join('\n')
    expect(old).toContain('옛 버전에는 그 뒤에 생긴 기능이 없습니다')
    expect(old).toContain('숨긴 파일이 화면에 보입니다')
    expect(old).toContain('옛 버전의 설정에서 자동 업데이트를 켜')
    expect(old).toContain('백업하지 못하면 설치하지 않습니다')
    expect(pickNotes('13.29.0', '13.31.0').join('\n')).not.toContain('숨긴 파일')
    expect(pickNotes('13.30.5', '13.31.0').join('\n')).toContain('[최신 버전 따라가기]')

    expect(pinnedLine(state({}))).toBe('')
    expect(pinnedLine(state({ pinned: '13.19.0' }))).toContain('머무는 중')
    expect(pinnedLine(state({ pinned: '13.18.0' }))).toContain('v13.18.0을 고른 뒤로')
  })

  it('has a small badge per phase and a last-checked line', () => {
    expect(updateBadge(null)).toBeNull()
    expect(updateBadge(state({ phase: 'idle' }))).toBeNull()
    expect(updateBadge(state({ phase: 'up-to-date' }))).toEqual({ text: '최신', tone: 'ok' })
    expect(updateBadge(state({ phase: 'ready' }))).toEqual({ text: '설치 준비됨', tone: 'ok' })
    expect(updateBadge(state({ phase: 'downloading' }))).toMatchObject({ tone: 'info' })
    expect(updateBadge(state({ phase: 'auth' }))).toMatchObject({ tone: 'warn' })
    expect(updateBadge(state({ phase: 'error' }))).toMatchObject({ tone: 'danger' })
    expect(lastCheckedLine(null)).toBe('')
    expect(lastCheckedLine(0)).toBe('')
    expect(lastCheckedLine(new Date(2026, 11, 21, 9, 5).getTime())).toBe('마지막 확인 12월 21일 09:05')
  })
})
