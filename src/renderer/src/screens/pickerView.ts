// What the upload picker window says (its fixed sentences and text builders) and when it lets the user upload. Pure
// functions, so they can be tested without a window; PickerWindow.tsx draws them.
import type { UploadView } from '../../../shared/types'
import { formatBytes } from '../format'

export const PICKER_TITLE = '올릴 곳 고르기'
export const ROOT_LABEL = '보관함 맨 위'
export const STARTING = '준비 중…'
export const NO_SUBFOLDERS = '하위 폴더 없음'
export const COUNTING = '계산 중…'
export const START_FOLDER_MISSING = '지난번에 올린 폴더를 찾지 못해 맨 위에서 시작합니다.'
export const FOLDER_EXISTS = '같은 이름의 폴더가 이미 있습니다.'

export type UploadSize = { files: number; bytes: number } | 'counting' | null
export type UploadProblem = 'no-vault' | 'no-drive' | 'login-expired'

/** `올릴 것: <first name> 외 n개 (size)`; the bracket is left out when the size is unknown. */
export function itemsLine(names: string[], count: number, size: UploadSize): string {
  const what = names.length === 0 ? `${count}개` : count > 1 ? `${names[0]} 외 ${count - 1}개` : names[0]
  const sizeText = size === 'counting' ? COUNTING : size ? formatBytes(size.bytes) : null
  return `올릴 것: ${what}${sizeText === null ? '' : ` (${sizeText})`}`
}

export function targetLine(folder: string, count: number): string {
  return `‘${folder === '' ? ROOT_LABEL : folder}’에 ${count}개를 올립니다.`
}

export function problemText(p: UploadProblem): string {
  switch (p) {
    case 'login-expired':
      return 'Google 로그인이 만료되었습니다 — ‘연결 설정’에서 다시 로그인한 뒤 [다시 시도]를 누르세요.'
    case 'no-vault':
      return '보관함이 아직 없습니다 — ‘연결 설정’에서 만든 뒤 [다시 시도]를 누르세요.'
    case 'no-drive':
      return 'Google Drive 가 연결되어 있지 않습니다 — ‘연결 설정’에서 연결한 뒤 [다시 시도]를 누르세요.'
  }
}

/** The folders to open, in order, to reach `folder`: the top ('') and every folder above it. */
export function ancestorsOf(folder: string): string[] {
  if (folder === '') return []
  const parts = folder.split('/')
  const out = ['']
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/'))
  return out
}

/**
 * Whether the window lists folders, counts the size and offers [여기에 올리기]: the app is ready, nothing keeps the
 * upload from working, and something is left to upload (when nothing is, the window only says why: spec 4).
 */
export function usableView(view: Pick<UploadView, 'phase' | 'problem' | 'count'> | null): boolean {
  return view !== null && view.phase === 'ready' && !view.problem && view.count > 0
}

/**
 * Whether [여기에 올리기] can be pressed: the window is usable and the folder it names is settled — the walk down to
 * the folder used last time has ended (each level is a Drive listing; until then the target line names the top), or
 * the user has chosen a folder.
 */
export function mayConfirm(o: { usable: boolean; startSettled: boolean; userPicked: boolean }): boolean {
  return o.usable && (o.startSettled || o.userPicked)
}

/**
 * What the end of the walk down to the folder used last time does: choose it when it was `found` ('select'), else say
 * that it was not ('missing'); nothing ('none') once the user has chosen a folder meanwhile (a row, the keyboard or
 * a new folder).
 */
export function startWalkEnd(found: boolean, userPicked: boolean): 'select' | 'missing' | 'none' {
  if (userPicked) return 'none'
  return found ? 'select' : 'missing'
}
