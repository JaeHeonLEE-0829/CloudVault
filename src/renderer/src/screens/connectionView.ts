// Texts of the drive-letter connection and the upload hint. Pure, so they can be tested without a window.
import { MENU_TEXT } from '../../../shared/shellContract'

export const MOUNTED_TEXT = '연결됨'
export const UNMOUNTED_TEXT = '연결 안 됨'

/** The label of the connect / disconnect button, with its busy texts. */
export function toggleLabel(mounted: boolean, busy: boolean): string {
  if (busy) return mounted ? '연결을 해제하는 중…' : '연결하는 중…'
  return mounted ? '연결 해제' : '드라이브로 연결'
}

/** The connection on the vault screen's command row, in one piece: 'X: 연결됨' / 'X: 연결 안 됨'. */
export function connectionText(m: { mounted: boolean; mountPoint: string }): string {
  return `${m.mountPoint} ${m.mounted ? MOUNTED_TEXT : UNMOUNTED_TEXT}`
}

/** The small button beside it; its full name (toggleLabel) is the button's accessible name and tooltip. */
export function toggleShort(mounted: boolean): string {
  return mounted ? '연결 해제' : '연결'
}

/**
 * What the drive letter does not do: a file put on it with Explorer is sent again even when the vault holds the same
 * one (rclone's mount can not skip it), while every upload through the app skips what is already there.
 */
function sentAgain(mountPoint: string): string {
  return `탐색기로 ${mountPoint} 에 넣은 파일은 같은 것이 보관함에 있어도 다시 올립니다.`
}

/** The tooltip of 'X: 연결됨' on the vault screen; none while the drive is not connected. */
export function connectionNote(m: { mounted: boolean; mountPoint: string }): string | undefined {
  if (!m.mounted) return undefined
  return `${sentAgain(m.mountPoint)} 많은 파일은 [올리기]나 이 창에 끌어다 놓기를 쓰면 이미 있는 것을 건너뜁니다.`
}

export function mountExplain(m: { mounted: boolean; mountPoint: string }): string {
  return m.mounted
    ? `보관함이 ${m.mountPoint} 드라이브로 연결되어 있습니다. 파일 탐색기에서 일반 드라이브처럼 열고 저장할 수 있습니다. ${sentAgain(m.mountPoint)} 많은 파일은 ‘보관함’ 화면의 [올리기]나 끌어다 놓기를 쓰면 이미 있는 것을 건너뜁니다.`
    : `연결하면 보관함이 파일 탐색기에 ${m.mountPoint} 드라이브로 나타나, 일반 폴더처럼 쓸 수 있습니다.`
}

/**
 * Shown where the drive cannot be connected because WinFsp is missing. One sentence for both places; only the words
 * that say where uploading still works differ: on the vault screen it is right below the line, in the settings it is
 * on another screen.
 */
export function winfspMissingText(place: 'vault' | 'settings'): string {
  const where = place === 'vault' ? '아래의' : '‘보관함’ 화면의'
  return `이 기능에는 WinFsp라는 프로그램이 필요한데, 이 PC에 설치되어 있지 않습니다. 설치한 뒤 앱을 다시 켜 주세요. ${where} 올리기·내려받기는 WinFsp 없이도 쓸 수 있습니다.`
}

/** The upload hint in full, split so that the folder name can be told apart. */
export function uploadHint(folderLabel: string): { before: string; folder: string; after: string } {
  return {
    before: '탐색기에서 파일과 폴더를 섞어 여러 개 골라 이 상자에 끌어다 놓으면 지금 보고 있는 폴더(',
    folder: folderLabel,
    after: `)에 암호화되어 올라갑니다. 탐색기에서 고른 뒤 마우스 오른쪽 단추의 ‘${MENU_TEXT}’ 로도 한 번에 올릴 수 있습니다. 어느 쪽이든 이미 보관함에 있는 같은 파일은 건너뜁니다.`
  }
}

/** The full hint as one sentence: the tooltip of the status line's short hint. */
export function uploadHintText(folderLabel: string): string {
  const h = uploadHint(folderLabel)
  return h.before + h.folder + h.after
}

/** The one-line hint on the status line under the list (cut with an ellipsis when the line is too narrow). */
export const UPLOAD_HINT_SHORT = `탐색기에서 끌어다 놓으면 지금 폴더에 올라갑니다 (이미 있는 파일은 건너뜀) · 우클릭 ‘${MENU_TEXT}’ 도 됩니다`

/** Over the list while files are dragged above the window. */
export function dropText(folderLabel: string): string {
  return `여기에 놓으면 ‘${folderLabel}’에 올라갑니다`
}
