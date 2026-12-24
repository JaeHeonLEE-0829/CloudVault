import type { MigrationState, SetupStatus } from '../../shared/types'

export type ScreenId = 'vault' | 'transfers' | 'setup' | 'mega' | 'migration' | 'verify' | 'settings'
type Entry = { id: ScreenId; label: string; hint: string }
export type Tone = 'ok' | 'warn' | 'info' | 'neutral'

/** Everyday screens, always on top of the side menu. */
export const MAIN_SCREENS: Entry[] = [
  { id: 'vault', label: '보관함', hint: '암호화 보관함 사용' },
  { id: 'transfers', label: '전송', hint: '올리기 · 내려받기 목록' },
  { id: 'setup', label: '연결 설정', hint: 'Google 로그인 · 보관함 · 복구 키트' },
  { id: 'settings', label: '설정', hint: '연결 · 화면 · 보관함 · 내려받기 · 전송' }
]

/** What the vault screen shows: its folders, or one of the views listed under it in the side menu. */
export type VaultView = 'files' | 'favorites' | 'hidden' | 'bin'

/**
 * The entries under '보관함' in the side menu: views of the vault screen itself (v13). Each is one line here; the
 * vault screen shows the view when asked and reports the one on display.
 */
export const VAULT_CHILDREN: { view: Exclude<VaultView, 'files'>; label: string; hint: string }[] = [
  { view: 'favorites', label: '즐겨찾기', hint: '이 PC에만 저장되는 바로 가기 (보관함의 파일은 바뀌지 않습니다)' },
  { view: 'hidden', label: '숨김 파일', hint: '이 PC의 화면에서 숨긴 것 — Windows Hello로 본인 확인을 한 뒤에 보입니다' },
  { view: 'bin', label: '휴지통', hint: '보관함에서 지운 것 — 복원하거나 완전히 삭제' }
]

/** What the settings pane shows: the settings themselves, or the troubleshooting part (v13.4). */
export type SettingsPart = 'main' | 'troubleshoot'

/** The entry under '설정' in the side menu: the troubleshooting part of the settings. */
export const SETTINGS_CHILD = { part: 'troubleshoot' as const, label: '문제 해결', hint: '점검 결과 · 백업에서 되돌리기 · 진단 파일' }

/** Which line is marked while the settings pane is on display: '설정' for its own part, the child for the other. */
export function settingsMarked(screen: ScreenId, part: SettingsPart, line: SettingsPart): boolean {
  return screen === 'settings' && part === line
}

/**
 * Which line of the side menu is marked: a screen's own, or on the vault screen the child whose view is on display
 * (then '보관함' itself is not marked).
 */
export function navMarked(screen: ScreenId, vaultView: VaultView, line: { screen: ScreenId; view?: VaultView }): boolean {
  if (line.screen !== screen) return false
  if (screen !== 'vault') return true
  return (line.view ?? 'files') === vaultView
}

/** The MEGA migration screens, folded into one group. */
export const MIGRATION_SCREENS: Entry[] = [
  { id: 'mega', label: 'MEGA 로그인', hint: '옮겨 올 MEGA 계정' },
  { id: 'migration', label: '옮기기 (이전)', hint: 'MEGA에서 Google Drive로' },
  { id: 'verify', label: '옮긴 것 확인 (검증)', hint: '빠짐없이 옮겨졌는지 확인' }
]

export const MIGRATION_GROUP = {
  title: 'MEGA 가져오기',
  lead: 'MEGA에 있던 자료를 이 보관함으로 옮길 때만 쓰는 기능입니다.'
} as const

/** Every item is done (and there is at least one). */
function allDone(m: MigrationState | null): m is MigrationState {
  return !!m && m.items.length > 0 && m.items.every((i) => i.status === 'done')
}

export function migrationBadge(m: MigrationState | null): { text: string; tone: Tone } | null {
  if (!m) return null
  if (m.phase === 'running') return { text: '진행 중', tone: 'info' }
  if (m.phase === 'waiting-quota') return { text: '한도 대기', tone: 'warn' }
  if (m.phase === 'paused') return { text: '일시정지', tone: 'neutral' }
  if (m.items.some((i) => i.status === 'error')) return { text: '실패 있음', tone: 'warn' }
  if (allDone(m)) return { text: '끝남', tone: 'ok' }
  return { text: '시작 전', tone: 'neutral' }
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** Local 'YYYY-MM-DD' of the latest finish, once everything is done. */
export function migrationFinishedOn(m: MigrationState | null): string | null {
  if (!allDone(m)) return null
  const last = Math.max(...m.items.map((i) => i.finishedAt ?? 0))
  if (last <= 0) return null
  const d = new Date(last)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Whether the migration group starts open when the user never chose: open unless the migration is finished. Folded
 * while the migration's state is not known yet (null), so that a finished one does not open and fold again at start.
 */
export function groupOpenByDefault(m: MigrationState | null): boolean {
  if (m === null) return false
  return migrationBadge(m)?.text !== '끝남'
}

/** The id of the group's list of screens, for the head button's `aria-controls`. */
export const MIGRATION_GROUP_ID = 'nav-migration-group'
export const GROUP_LOCKED_TITLE = '이 묶음의 화면을 보고 있어 접을 수 없습니다'

/**
 * How the group's head button shows. Standing on one of the group's screens keeps the group open whatever was chosen,
 * and the button then shows as one that cannot be pressed (`locked`, with a tooltip saying why). `controls` names the
 * list only while it is drawn: a folded group has no element with that id.
 */
export function groupHead(o: { inGroup: boolean; choice: boolean | null; migration: MigrationState | null }): {
  open: boolean
  locked: boolean
  title?: string
  controls?: string
} {
  const open = o.inGroup || (o.choice ?? groupOpenByDefault(o.migration))
  return {
    open,
    locked: o.inGroup,
    ...(o.inGroup ? { title: GROUP_LOCKED_TITLE } : {}),
    ...(open ? { controls: MIGRATION_GROUP_ID } : {})
  }
}

/** Google login / vault / recovery kit. MEGA is not part of the everyday setup. */
export function dailySetupSteps(s: SetupStatus): boolean[] {
  return [s.hasDrive, s.hasVault, s.recoveryKitSaved]
}

export function openingScreen(s: SetupStatus, m: MigrationState | null): ScreenId {
  if (!dailySetupSteps(s).every(Boolean)) return 'setup'
  if (m && (m.phase === 'running' || m.phase === 'waiting-quota' || m.phase === 'paused' || m.items.some((i) => i.status !== 'done'))) {
    return 'migration'
  }
  return 'vault'
}
