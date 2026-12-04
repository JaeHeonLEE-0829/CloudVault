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

export function mountExplain(m: { mounted: boolean; mountPoint: string }): string {
  return m.mounted
    ? `보관함이 ${m.mountPoint} 드라이브로 연결되어 있습니다. 파일 탐색기에서 일반 드라이브처럼 열고 저장할 수 있습니다.`
    : `연결하면 보관함이 파일 탐색기에 ${m.mountPoint} 드라이브로 나타나, 일반 폴더처럼 쓸 수 있습니다.`
}

/** The upload hint in full, split so that the folder name can be told apart. */
export function uploadHint(folderLabel: string): { before: string; folder: string; after: string } {
  return {
    before: '탐색기에서 파일과 폴더를 섞어 여러 개 골라 이 상자에 끌어다 놓으면 지금 보고 있는 폴더(',
    folder: folderLabel,
    after: `)에 암호화되어 올라갑니다. 탐색기에서 고른 뒤 마우스 오른쪽 단추의 ‘${MENU_TEXT}’ 로도 한 번에 올릴 수 있습니다.`
  }
}

/** The full hint as one sentence: the tooltip of the status line's short hint. */
export function uploadHintText(folderLabel: string): string {
  const h = uploadHint(folderLabel)
  return h.before + h.folder + h.after
}

/** The one-line hint on the status line under the list (cut with an ellipsis when the line is too narrow). */
export const UPLOAD_HINT_SHORT = `탐색기에서 파일·폴더를 이 창에 끌어다 놓으면 지금 폴더에 올라갑니다 · 탐색기 우클릭 ‘${MENU_TEXT}’ 도 됩니다`

/** Over the list while files are dragged above the window. */
export function dropText(folderLabel: string): string {
  return `여기에 놓으면 ‘${folderLabel}’에 올라갑니다`
}
