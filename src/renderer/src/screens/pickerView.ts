// What the upload picker window says (its fixed sentences and text builders). Pure functions, so they can be tested
// without a window; PickerWindow.tsx draws them.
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
