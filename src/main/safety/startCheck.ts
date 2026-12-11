// The start check (v13.4 S3): cheap, local facts gathered at every start and on demand (index.ts gatherFacts), turned
// here into lines of 정상 / 주의 / 문제, each with one sentence and, where there is one, its repair. Google Drive is asked
// only on demand (`reach`). Only a 문제 raises the main window's banner; a clean check shows nothing.
import type { BackupInfo, CheckLine, DiskState, HeldWork, MoveNotice, SafeMode, Verdict } from '../../shared/safety'
import type { HealChoice } from './selfHeal'
import type { FileScan } from './stateFiles'
import { stateFile } from './stateFiles'

export type CheckFacts = {
  /** rclone's version when it answers, else null. */
  rclone: { version: string | null }
  /** rclone.conf: whether rclone told where it is, whether it is there, its remotes (names only). */
  conf: { known: boolean; present: boolean; remotes: string[] }
  /** Whether a backed-up copy of rclone.conf holds the vault's remote. */
  confCopyHasVault: boolean
  wants: { vault: string; drive: string }
  files: readonly FileScan[]
  /** At start: what to do about each broken file. On demand: the same from a fresh look. */
  heal: readonly HealChoice[]
  /** Put back by themselves at this start (from the set made at `at`). */
  healed: readonly { name: string; at: number }[]
  winfsp: boolean
  /** `mounted` null: rclone could not be asked (the letter is then not called taken). */
  drive: { letter: string; mounted: boolean | null; exists: boolean }
  writable: { profile: boolean; cache: boolean | null }
  /** v13.9: the playback cache's saved place could not be used at this start (the default is used for this run). */
  cacheFellBack?: boolean
  disk: DiskState
  lastRun: 'clean' | 'unclean' | 'first'
  safeMode: SafeMode
  held: readonly HeldWork[]
  heldTransfers: number
  /** The MEGA migration would have resumed by itself and is held (safe mode, or a restore of its file). */
  heldMigration: boolean
  move: MoveNotice | null
  interrupted: number
  /** Batches a restart cut off (running or being checked when the last run ended). */
  transfersCut: number
  binCut: 'restore' | 'delete' | 'empty' | null
  updateLeftover: boolean
  recoveryKitSaved: boolean
  backups: BackupInfo
  /** Only on demand: one cheap call to Google Drive. */
  reach?: 'yes' | 'no' | 'login' | 'error'
}

const two = (n: number): string => String(n).padStart(2, '0')
/** '12월 10일 05:03' (local time). */
export function shortDate(at: number): string {
  const d = new Date(at)
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** '3.4GB' / '512MB'. */
export function sizeText(bytes: number | null): string {
  if (bytes === null) return '알 수 없음'
  const GiB = 1024 ** 3
  return bytes >= GiB ? `${(bytes / GiB).toFixed(1)}GB` : `${Math.round(bytes / 1024 ** 2)}MB`
}

const SAFE_REASON: Record<'arg' | 'crashes' | 'dialog', string> = {
  arg: '직접 요청',
  crashes: '10분 안에 세 번 제대로 시작하지 못함',
  dialog: '시작 중 문제가 생겨 선택함'
}

/** What a broken file meant for this start, by file. */
const STARTED_WITH: Record<string, string> = {
  'settings.json': '기본 설정으로 시작했습니다',
  'transfers.json': '빈 전송 목록으로 시작했습니다'
}

export function verdicts(f: CheckFacts): CheckLine[] {
  const lines: CheckLine[] = []
  const add = (l: CheckLine): void => void lines.push(l)
  const letter = f.drive.letter

  // Safe mode first: it explains what else is not running.
  if (f.safeMode.on) {
    add({
      id: 'safe-mode',
      verdict: 'warn',
      text: `안전 모드로 시작했습니다 (${SAFE_REASON[f.safeMode.reason]}). 드라이브 자동 연결, 전송 이어 하기, 썸네일 미리 만들기, 색인 새로 고침을 하지 않았습니다.`,
      repair: { id: 'restart-normal', label: '보통으로 다시 시작' }
    })
  }
  // Held transfers: by safe mode, or because a restore put back the transfer list or the migration (review M2).
  if (f.held.includes('transfers') && (f.heldTransfers > 0 || f.heldMigration)) {
    const why = f.safeMode.on ? '안전 모드라' : '백업에서 되돌린 기록이라'
    const what = [f.heldTransfers > 0 ? `전송 ${f.heldTransfers}개` : '', f.heldMigration ? 'MEGA 옮기기' : ''].filter(Boolean).join('와 ')
    add({
      id: 'held:transfers',
      verdict: 'warn',
      text: `${why} ${what}를 저절로 이어 하지 않았습니다.`,
      repair: { id: 'start-held', what: 'transfers', label: '전송 이어 하기' }
    })
  }
  if (f.safeMode.on) {
    if (f.held.includes('drive')) {
      add({ id: 'held:drive', verdict: 'warn', text: `안전 모드라 ${letter} 를 자동으로 연결하지 않았습니다.`, repair: { id: 'start-held', what: 'drive', label: '드라이브 연결' } })
    }
    if (f.held.includes('index')) {
      add({ id: 'held:index', verdict: 'warn', text: '안전 모드라 검색 색인을 불러오지 않았습니다.', repair: { id: 'start-held', what: 'index', label: '색인 불러오기' } })
    }
    if (f.held.includes('thumbs')) {
      add({ id: 'held:thumbs', verdict: 'warn', text: '안전 모드라 썸네일을 미리 만들지 않습니다 (보이는 것은 만듭니다).', repair: { id: 'start-held', what: 'thumbs', label: '미리 만들기 켜기' } })
    }
  }

  // rclone and its config.
  if (f.rclone.version !== null) add({ id: 'rclone', verdict: 'ok', text: `rclone ${f.rclone.version} 이 실행 중입니다.` })
  else add({ id: 'rclone', verdict: 'problem', text: 'rclone 이 응답하지 않습니다.', repair: { id: 'restart-rclone', label: 'rclone 다시 시작' } })

  const hasVault = f.conf.remotes.includes(f.wants.vault)
  const hasDrive = f.conf.remotes.includes(f.wants.drive)
  if (!f.conf.known) {
    add({ id: 'conf', verdict: 'warn', text: 'rclone 설정 파일의 위치를 rclone 에게서 듣지 못했습니다.' })
  } else if (!f.conf.present && f.backups.rcloneConfCopies === 0 && !f.recoveryKitSaved) {
    // A fresh profile (review N3): no vault was ever made here, nothing is lost.
    add({ id: 'conf', verdict: 'warn', text: 'rclone 설정 파일이 아직 없습니다. ‘연결 설정’ 에서 보관함을 만들면 생깁니다.' })
  } else if (!f.conf.present) {
    add({
      id: 'conf',
      verdict: 'problem',
      text: `rclone 설정 파일(보관함 열쇠)이 없습니다.${f.backups.rcloneConfCopies > 0 ? ' 백업에서 되돌릴 수 있습니다.' : ' 복구 키트로 다시 만들 수 있습니다.'}`,
      ...(f.backups.rcloneConfCopies > 0 ? { repair: { id: 'open-restore' as const, label: '백업에서 되돌리기' } } : {})
    })
  } else if (!hasVault) {
    add(
      f.confCopyHasVault
        ? {
            id: 'conf',
            verdict: 'problem',
            text: `rclone 설정에 보관함(${f.wants.vault}) 연결이 없습니다. 백업한 설정에는 있습니다.`,
            repair: { id: 'open-restore', label: '백업에서 되돌리기' }
          }
        : { id: 'conf', verdict: 'warn', text: '보관함 연결이 아직 없습니다. ‘연결 설정’ 에서 만들 수 있습니다.' }
    )
  } else if (!hasDrive) {
    add({ id: 'conf', verdict: 'warn', text: 'Google Drive 연결이 없습니다. ‘연결 설정’ 에서 다시 로그인해 주세요.' })
  } else {
    add({ id: 'conf', verdict: 'ok', text: 'rclone 설정에 보관함과 Google Drive 연결이 있습니다.' })
  }

  // The state files.
  let fileTrouble = false
  for (const s of f.files) {
    const sf = stateFile(s.name)
    if (!sf) continue
    const label = sf.label
    if (s.state === 'unreadable') {
      fileTrouble = true
      add({ id: `file:${s.name}`, verdict: 'warn', text: `${label} 파일을 다른 프로그램이 잡고 있어 읽지 못했습니다. 잠시 뒤 다시 읽습니다.` })
      continue
    }
    if (s.state === 'other') {
      // Another build's file (review S2): left as it is, never healed over.
      fileTrouble = true
      add({ id: `file:${s.name}`, verdict: 'warn', text: `${label} 파일은 다른 판의 형식이라 이 판은 읽지 않습니다. 파일은 그대로 두었습니다.` })
      continue
    }
    if (s.state !== 'bad') continue
    fileTrouble = true
    const healed = f.healed.find((h) => h.name === s.name)
    if (healed) {
      add({ id: `file:${s.name}`, verdict: 'warn', text: `${label} 파일이 깨져 있어 ${shortDate(healed.at)} 백업에서 되살렸습니다. 깨진 파일은 옆에 남겨 두었습니다.` })
      continue
    }
    const choice = f.heal.find((h) => h.name === s.name)
    const started = STARTED_WITH[s.name] ?? '빈 기록으로 시작했습니다'
    if (choice?.from) {
      add({
        id: `file:${s.name}`,
        verdict: 'problem',
        text: `${label} 파일이 깨져 있어 ${started}. ${shortDate(choice.from.at)} 백업에서 되살릴 수 있습니다 (앱이 다시 시작됩니다).`,
        repair: { id: 'heal-file', file: s.name, label: '되살리기' }
      })
    } else if (s.name === 'settings.json') {
      // No copy (sandbox review FAIL 2): the defaults run in memory and the file is left as it is until a setting changes.
      add({
        id: `file:${s.name}`,
        verdict: choice?.repeat ? 'warn' : 'problem',
        text:
          '설정 파일이 깨져 있고 되살릴 백업이 없어 기본 설정으로 동작합니다. 파일은 바꾸지 않았습니다. ' +
          '설정 화면과 ‘연결 설정’ 에서 드라이브 문자와 보관함을 확인해 다시 정하면 그때 새로 저장됩니다.'
      })
    } else {
      // Without a way back the banner is raised once: met again (the same bytes), it is a 주의 (review N2).
      add({
        id: `file:${s.name}`,
        verdict: sf.heal === 'ask' && !choice?.repeat ? 'problem' : 'warn',
        text: `${label} 파일이 깨져 있어 ${started}. 되살릴 백업이 없습니다. 깨진 파일은 옆에 남겨 두었습니다.`
      })
    }
  }
  if (!fileTrouble) add({ id: 'files', verdict: 'ok', text: '앱의 기록 파일을 모두 읽었습니다.' })

  // The drive letter.
  if (!f.winfsp) {
    add({ id: 'winfsp', verdict: 'problem', text: `WinFsp 가 설치되어 있지 않아 ${letter} 를 연결할 수 없습니다. ‘winget install WinFsp.WinFsp’ 로 설치할 수 있습니다.` })
  } else {
    add({ id: 'winfsp', verdict: 'ok', text: 'WinFsp 가 설치되어 있습니다.' })
  }
  if (f.drive.mounted) add({ id: 'drive', verdict: 'ok', text: `${letter} 가 연결되어 있습니다.` })
  else if (f.drive.mounted === null)
    // rclone did not answer: whether the letter is ours can not be told (review N3).
    add({ id: 'drive', verdict: 'warn', text: `${letter} 의 상태를 rclone 에게 묻지 못했습니다.` })
  else if (f.drive.exists)
    // No button: an rclone left from a run that ended badly may still be writing through it (it is never stopped here).
    add({
      id: 'drive',
      verdict: 'problem',
      text: `${letter} 를 다른 프로그램(또는 지난번에 남은 rclone)이 쓰고 있어 연결할 수 없습니다. PC 를 다시 시작하면 풀립니다.`
    })
  else add({ id: 'drive', verdict: 'ok', text: `${letter} 는 비어 있어 연결할 수 있습니다.` })

  // Folders and room.
  if (!f.writable.profile) add({ id: 'writable', verdict: 'problem', text: '앱의 데이터 폴더에 쓸 수 없습니다. 설정과 기록이 저장되지 않습니다.' })
  else if (f.writable.cache === false) add({ id: 'writable', verdict: 'problem', text: `rclone 의 임시 보관 폴더에 쓸 수 없습니다. ${letter} 로 복사할 수 없습니다.` })
  else add({ id: 'writable', verdict: 'ok', text: '데이터 폴더와 임시 보관 폴더에 쓸 수 있습니다.' })
  if (f.cacheFellBack === true)
    add({ id: 'cache-place', verdict: 'warn', text: '고른 재생 캐시 위치를 쓸 수 없어 이번에는 기본 위치를 씁니다. 설정 › 재생 캐시에서 확인할 수 있습니다.' })

  const where = f.disk.drive ?? '디스크'
  if (f.disk.level === 'critical') {
    add({
      id: 'disk',
      verdict: 'problem',
      text: `${where} 의 빈 공간이 ${sizeText(f.disk.freeBytes)} 뿐입니다. 썸네일을 저장하지 않고, 공간이 모자란 받기는 시작하지 않습니다.`
    })
  } else if (f.disk.level === 'low') {
    add({ id: 'disk', verdict: 'warn', text: `${where} 의 빈 공간이 ${sizeText(f.disk.freeBytes)} 남았습니다. 썸네일을 미리 만들지 않고 더 저장하지 않습니다.` })
  } else {
    add({ id: 'disk', verdict: 'ok', text: f.disk.freeBytes === null ? '빈 공간을 확인했습니다.' : `빈 공간이 충분합니다 (${where} ${sizeText(f.disk.freeBytes)}).` })
  }

  // How the last run ended, and what it left.
  if (f.lastRun === 'unclean') add({ id: 'last-run', verdict: 'warn', text: '지난번에 앱이 정상적으로 끝나지 않았습니다 (멈췄거나 PC 가 꺼졌을 수 있습니다).' })
  else add({ id: 'last-run', verdict: 'ok', text: f.lastRun === 'first' ? '이 판으로 처음 시작했습니다.' : '지난번에 정상적으로 종료했습니다.' })

  if (f.move) {
    add({
      id: 'move',
      verdict: 'warn',
      text: `지난번 옮기기가 도중에 끊겼습니다: ${f.move.total}개 중 ${f.move.done}개 완료.`,
      repair: { id: 'resume-move', label: '이어서 하기' }
    })
  }
  if (f.transfersCut > 0) {
    add({
      id: 'transfers-cut',
      verdict: f.safeMode.on ? 'warn' : 'ok',
      text: f.safeMode.on ? `지난번에 끊긴 전송이 ${f.transfersCut}개 있습니다.` : `지난번에 끊긴 전송 ${f.transfersCut}개를 이어서 보냅니다.`
    })
  }
  if (f.binCut) {
    add({
      id: 'bin-cut',
      verdict: 'warn',
      text:
        f.binCut === 'restore'
          ? '휴지통에서 복원하기가 끝나지 않았습니다 — 휴지통에서 다시 누르면 이어집니다.'
          : '휴지통 비우기가 끝나지 않았습니다 — 휴지통에서 다시 누르면 이어집니다.',
      repair: { id: 'open-bin', label: '휴지통 열기' }
    })
  }
  if (f.interrupted > 0) {
    add({
      id: 'interrupted',
      verdict: 'warn',
      text: `${letter} 로 복사하다 끊긴 파일 ${f.interrupted}개를 올리지 않고 따로 보관해 두었습니다.`,
      repair: { id: 'show-interrupted', label: '목록 보기' }
    })
  }
  if (f.updateLeftover) add({ id: 'update', verdict: 'warn', text: '끝나지 않은 업데이트 파일이 남아 있습니다.' })

  // The ways back.
  if (f.backups.count === 0) {
    add({ id: 'backups', verdict: 'warn', text: '아직 백업이 없습니다.', repair: { id: 'backup-now', label: '지금 백업' } })
  } else if (f.conf.present && f.backups.rcloneConfCopies === 0) {
    add({ id: 'backups', verdict: 'warn', text: 'rclone 설정(보관함 열쇠)의 사본이 아직 없습니다.', repair: { id: 'backup-now', label: '지금 백업' } })
  } else {
    add({ id: 'backups', verdict: 'ok', text: `백업 ${f.backups.count}개가 있습니다 (마지막 ${shortDate(f.backups.newestAt ?? 0)}).` })
  }
  if (hasVault && !f.recoveryKitSaved) {
    add({
      id: 'recovery-kit',
      verdict: 'warn',
      text: '복구 키트를 아직 저장하지 않았습니다. 이 PC 가 고장 나면 보관함을 열 수 없습니다.',
      repair: { id: 'export-recovery-kit', label: '복구 키트 저장' }
    })
  }

  if (f.reach !== undefined) {
    const text: Record<NonNullable<CheckFacts['reach']>, [Verdict, string]> = {
      yes: ['ok', 'Google Drive 에 닿습니다.'],
      no: ['problem', 'Google Drive 에 닿지 않습니다. 인터넷 연결을 확인해 주세요.'],
      login: ['problem', 'Google 로그인이 만료되었습니다. ‘연결 설정’ 에서 다시 로그인해 주세요.'],
      error: ['warn', 'Google Drive 에 물어보지 못했습니다.']
    }
    const [verdict, t] = text[f.reach]
    add({ id: 'reach', verdict, text: t })
  }
  return lines
}

export function worstOf(lines: readonly CheckLine[]): Verdict {
  if (lines.some((l) => l.verdict === 'problem')) return 'problem'
  if (lines.some((l) => l.verdict === 'warn')) return 'warn'
  return 'ok'
}
