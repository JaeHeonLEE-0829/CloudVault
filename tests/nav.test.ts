import { describe, expect, it } from 'vitest'
import type { MigrationItem, MigrationState, SetupStatus } from '../src/shared/types'
import {
  GROUP_LOCKED_TITLE,
  MAIN_SCREENS,
  MIGRATION_GROUP,
  MIGRATION_GROUP_ID,
  MIGRATION_SCREENS,
  dailySetupSteps,
  groupHead,
  groupOpenByDefault,
  migrationBadge,
  migrationFinishedOn,
  openingScreen
} from '../src/renderer/src/nav'

const item = (status: MigrationItem['status'], finishedAt?: number): MigrationItem => ({
  id: String(Math.random()),
  src: 'x',
  rootFilesOnly: false,
  status,
  attempts: 1,
  finishedAt
})
const mig = (phase: MigrationState['phase'], items: MigrationItem[]): MigrationState => ({ phase, items })
const status = (o: Partial<SetupStatus> = {}): SetupStatus => ({
  rclonePath: '',
  rcloneVersion: '',
  remotes: [],
  hasSource: true,
  hasDrive: true,
  hasVault: true,
  driveSharedClient: false,
  vaultResettable: false,
  recoveryKitSaved: true,
  winfspInstalled: true,
  protectedRemotes: [],
  ...o
})

describe('side menu grouping', () => {
  it('keeps the everyday screens and the migration screens in two lists', () => {
    expect(MAIN_SCREENS.map((s) => s.id)).toEqual(['vault', 'transfers', 'setup', 'settings'])
    expect(MIGRATION_SCREENS.map((s) => [s.id, s.label])).toEqual([
      ['mega', 'MEGA 로그인'],
      ['migration', '옮기기 (이전)'],
      ['verify', '옮긴 것 확인 (검증)']
    ])
    expect(MIGRATION_GROUP.title).toBe('MEGA 가져오기')
    expect(MAIN_SCREENS.at(-1)).toMatchObject({ id: 'settings', label: '설정', hint: '연결 · 화면 · 보관함 · 내려받기 · 전송' })
  })
  it('labels the group by the state of the migration', () => {
    expect(migrationBadge(null)).toBeNull()
    expect(migrationBadge(mig('running', [item('running')]))).toEqual({ text: '진행 중', tone: 'info' })
    expect(migrationBadge(mig('waiting-quota', [item('pending')]))).toEqual({ text: '한도 대기', tone: 'warn' })
    expect(migrationBadge(mig('paused', [item('pending')]))).toEqual({ text: '일시정지', tone: 'neutral' })
    expect(migrationBadge(mig('idle', [item('done'), item('error')]))).toEqual({ text: '실패 있음', tone: 'warn' })
    expect(migrationBadge(mig('finished', [item('done'), item('done')]))).toEqual({ text: '끝남', tone: 'ok' })
    expect(migrationBadge(mig('idle', []))).toEqual({ text: '시작 전', tone: 'neutral' })
  })
  it('knows the day the migration finished, and folds the group only then', () => {
    const done = mig('finished', [
      item('done', new Date(2026, 10, 27, 14).getTime()),
      item('done', new Date(2026, 10, 30, 6, 17).getTime())
    ])
    expect(migrationFinishedOn(done)).toBe('2026-11-30')
    expect(migrationFinishedOn(mig('paused', [item('done', 5), item('pending')]))).toBeNull()
    // v12 (D56): before the migration's state is known the group is folded, so a finished one never opens and folds.
    expect([groupOpenByDefault(done), groupOpenByDefault(mig('idle', [])), groupOpenByDefault(null)]).toEqual([
      false,
      true,
      false
    ])
  })
  // v12 (D57, D58): on a screen of the group its head shows as not pressable; `aria-controls` only names a drawn list.
  it('shows the head of the group as locked while one of its screens is on display', () => {
    const done = mig('finished', [item('done', 1)])
    expect(groupHead({ inGroup: true, choice: false, migration: done })).toEqual({
      open: true,
      locked: true,
      title: '이 묶음의 화면을 보고 있어 접을 수 없습니다',
      controls: 'nav-migration-group'
    })
    expect(GROUP_LOCKED_TITLE).toBe('이 묶음의 화면을 보고 있어 접을 수 없습니다')
    expect(MIGRATION_GROUP_ID).toBe('nav-migration-group')
  })
  it('names the list it controls only while the group is open', () => {
    const done = mig('finished', [item('done', 1)])
    expect(groupHead({ inGroup: false, choice: null, migration: done })).toEqual({ open: false, locked: false })
    expect(groupHead({ inGroup: false, choice: null, migration: null })).toEqual({ open: false, locked: false })
    expect(groupHead({ inGroup: false, choice: true, migration: done })).toEqual({ open: true, locked: false, controls: 'nav-migration-group' })
    expect(groupHead({ inGroup: false, choice: null, migration: mig('idle', []) })).toEqual({ open: true, locked: false, controls: 'nav-migration-group' })
    expect(groupHead({ inGroup: false, choice: false, migration: mig('idle', []) })).toEqual({ open: false, locked: false })
  })
  it('counts three everyday steps and opens on the screen that needs attention', () => {
    expect(dailySetupSteps(status({ hasSource: false }))).toEqual([true, true, true])
    const done = mig('finished', [item('done', 1)])
    expect(openingScreen(status({ recoveryKitSaved: false }), done)).toBe('setup')
    expect(openingScreen(status({ hasSource: false }), done)).toBe('vault')
    expect(openingScreen(status(), mig('paused', [item('pending')]))).toBe('migration')
    expect(openingScreen(status(), null)).toBe('vault')
  })
})

describe('the views under 보관함 (v13)', async () => {
  const { VAULT_CHILDREN, navMarked } = await import('../src/renderer/src/nav')

  it('lists the favourites under the vault, and says they are kept on this PC', () => {
    expect(VAULT_CHILDREN.map((c) => [c.view, c.label])).toEqual([
      ['favorites', '즐겨찾기'],
      ['hidden', '숨김 파일'],
      ['bin', '휴지통']
    ])
    expect(VAULT_CHILDREN[0].hint).toContain('이 PC에만')
  })

  it('marks the vault line for its folders and the child line for its view', () => {
    expect(navMarked('vault', 'files', { screen: 'vault' })).toBe(true)
    expect(navMarked('vault', 'files', { screen: 'vault', view: 'favorites' })).toBe(false)
    expect(navMarked('vault', 'favorites', { screen: 'vault' })).toBe(false)
    expect(navMarked('vault', 'favorites', { screen: 'vault', view: 'favorites' })).toBe(true)
    expect(navMarked('vault', 'hidden', { screen: 'vault', view: 'hidden' })).toBe(true)
    expect(navMarked('vault', 'hidden', { screen: 'vault' })).toBe(false)
  })

  it('marks no line of the vault while another screen is shown, and other screens as before', () => {
    expect(navMarked('transfers', 'favorites', { screen: 'vault', view: 'favorites' })).toBe(false)
    expect(navMarked('transfers', 'favorites', { screen: 'transfers' })).toBe(true)
    expect(navMarked('settings', 'files', { screen: 'transfers' })).toBe(false)
  })
})
