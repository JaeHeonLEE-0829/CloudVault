// What the 숨김 파일 view says and which paths count as hidden. Pure rules; HiddenScreen.tsx and VaultScreen.tsx draw them.
import type { DirEntry, HiddenItem, HiddenState, HiddenUnlock, MenuChoice } from '../../../shared/types'
import { formatCount } from '../format'
import { sortEntries } from './sortView'

export const HIDDEN_TITLE = '숨김 파일'
export const HIDE = '숨기기'
export const UNHIDE = '숨김 해제'
export const UNHIDE_ALL = '모두 숨김 해제'
export const HIDDEN_LOCKED = '숨김 파일이 잠겨 있습니다'
export const HIDDEN_UNLOCK = '잠금 풀기'
export const HIDDEN_ASKING = 'Windows Hello 창에서 본인 확인을 해 주세요.'
export const HIDDEN_SETUP = 'Windows 설정 열기'
export const HIDDEN_EMPTY =
  '보관함에서 항목을 오른쪽 클릭해 숨길 수 있습니다. 같은 보관함을 쓰는 다른 PC의 CloudVault에서도 숨겨지고, 탐색기의 드라이브에는 그대로 보입니다.'
export const HIDDEN_NOTE = '같은 보관함을 쓰는 다른 PC의 CloudVault에서도 숨겨집니다. 탐색기의 드라이브에는 그대로 보입니다.'

export const HIDDEN_STATE_LOCKED: HiddenState = { unlocked: false, items: [] }

/** Under the locked screen's title: how the last ask for the user's identity ended (null: not asked, or it went well). */
export function unlockText(result: HiddenUnlock['result'] | null): string | null {
  switch (result) {
    case 'cancelled':
      return '본인 확인을 취소했습니다.'
    case 'failed':
      return '본인 확인을 하지 못했습니다. 다시 시도해 주세요.'
    case 'busy':
      return 'Windows Hello를 다른 곳에서 쓰고 있습니다. 잠시 뒤 다시 시도해 주세요.'
    case 'not-set-up':
      return '이 PC에 Windows Hello가 설정돼 있지 않습니다. PIN을 만들면 숨김 파일을 볼 수 있습니다.'
    case 'blocked':
      return '회사 정책 등으로 이 PC에서는 Windows Hello를 쓸 수 없어 숨김 파일을 열 수 없습니다.'
    default:
      return null
  }
}

/** Whether `path` is one of the hidden paths or lies inside one ('a/b' is inside 'a', 'ab' is not). */
export function underHidden(path: string, hidden: readonly string[]): boolean {
  return hidden.some((h) => path === h || path.startsWith(`${h}/`))
}

/** A line of the hidden list: a list entry with the folder it is in. */
export type HiddenRow = DirEntry & { folder: string }

/** The hidden items as lines: folders first, by name. */
export function hiddenRows(items: readonly HiddenItem[]): HiddenRow[] {
  const rows = items.map((i): HiddenRow => {
    const cut = i.path.lastIndexOf('/')
    return { name: i.path.slice(cut + 1), path: i.path, isDir: i.isDir, size: 0, modTime: '', folder: cut < 0 ? '' : i.path.slice(0, cut) }
  })
  return sortEntries(rows, { key: 'name', dir: 'asc' })
}

export type HiddenMenuId = 'open' | 'unhide' | 'unhideAll'

/** The menu over `picked` lines (0: empty space) of `count`. */
export function hiddenMenu(picked: number, count: number): MenuChoice[] {
  const all: MenuChoice = { id: 'unhideAll', label: UNHIDE_ALL, enabled: count > 0 }
  if (picked === 0) return [all]
  return [
    { id: 'open', label: '열기', enabled: picked === 1 },
    { id: 'unhide', label: UNHIDE, enabled: true },
    { id: '', label: '', enabled: false, separator: true },
    all
  ]
}

/** The line after 숨기기: there is no undo, showing the items again needs the user's identity. */
export function hidLine(count: number): string {
  return `${formatCount(count)}개를 숨겼습니다. ‘${HIDDEN_TITLE}’에서 볼 수 있습니다.`
}

export function unhidLine(count: number): string {
  return `${formatCount(count)}개의 숨김을 해제했습니다.`
}

export function unhideAllText(count: number): string {
  return `${formatCount(count)}개 항목이 원래 폴더에 다시 보입니다.`
}

/** What a delete question adds when the folders hold hidden items. */
export function hiddenInsideLine(count: number): string {
  return `안에 숨긴 항목 ${formatCount(count)}개도 함께 지워집니다.`
}
