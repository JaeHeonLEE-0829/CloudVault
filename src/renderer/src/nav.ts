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

/** The MEGA migration screens, folded into one group. */
export const MIGRATION_SCREENS: Entry[] = [
  { id: 'mega', label: 'MEGA 로그인', hint: '옮겨 올 MEGA 계정' },
  { id: 'migration', label: '옮기기 (이전)', hint: 'MEGA에서 Google Drive로' },
  { id: 'verify', label: '옮긴 것 확인 (검증)', hint: '빠짐없이 옮겨졌는지 확인' }
]

export const MIGRATION_GROUP = {
  title: 'MEGA에서 옮겨 오기',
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

export function groupOpenByDefault(m: MigrationState | null): boolean {
  return migrationBadge(m)?.text !== '끝남'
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
