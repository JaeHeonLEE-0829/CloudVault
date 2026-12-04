// Texts of the drive-letter connection and the upload hint. Pure, so they can be tested without a window.
import { MENU_TEXT } from '../../../shared/shellContract'

export const MOUNTED_TEXT = '연결됨'
export const UNMOUNTED_TEXT = '연결 안 됨'

/** The label of the connect / disconnect button, with its busy texts. */
export function toggleLabel(mounted: boolean, busy: boolean): string {
  if (busy) return mounted ? '연결을 해제하는 중…' : '연결하는 중…'
  return mounted ? '연결 해제' : '드라이브로 연결'
}

export function mountExplain(m: { mounted: boolean; mountPoint: string }): string {
  return m.mounted
    ? `보관함이 ${m.mountPoint} 드라이브로 연결되어 있습니다. 파일 탐색기에서 일반 드라이브처럼 열고 저장할 수 있습니다.`
    : `연결하면 보관함이 파일 탐색기에 ${m.mountPoint} 드라이브로 나타나, 일반 폴더처럼 쓸 수 있습니다.`
}

/** The hint under the folder area, split so that the folder name can be drawn in <strong>. */
export function uploadHint(folderLabel: string): { before: string; folder: string; after: string } {
  return {
    before: '탐색기에서 파일과 폴더를 섞어 여러 개 골라 이 상자에 끌어다 놓으면 지금 보고 있는 폴더(',
    folder: folderLabel,
    after: `)에 암호화되어 올라갑니다. 탐색기에서 고른 뒤 마우스 오른쪽 단추의 ‘${MENU_TEXT}’ 로도 한 번에 올릴 수 있습니다.`
  }
}
