// Opening a vault file from the vault screen: through the X: drive and the Windows default app, never an executable.
import { isExecutableName, xPathOf } from '../../shared/vaultNames'

export const OPEN_TEXT = {
  executable: '실행 파일은 앱에서 열지 않습니다. 내려받거나 탐색기의 X: 에서 열어 주세요.',
  notConnected: 'X: 가 연결되어 있지 않아 열 수 없습니다. 내려받기를 쓰거나 위에서 X: 를 연결해 주세요.',
  nameDiffers: '이 이름은 X: 에서 다르게 보여 앱에서 열 수 없습니다. 내려받기를 써 주세요.'
} as const

export const openFailed = (why: string): string => `열지 못했습니다: ${why}`

/** In this order: an executable name, X: not this app's mount, a path X: shows differently; else its X: path. */
export function openTarget(o: { path: string; mounted: boolean; mountPoint: string }): { xPath: string } | { refused: string } {
  const name = o.path.split('/').pop() ?? ''
  if (isExecutableName(name)) return { refused: OPEN_TEXT.executable }
  if (!o.mounted) return { refused: OPEN_TEXT.notConnected }
  const xPath = xPathOf(o.mountPoint, o.path)
  if (xPath === null) return { refused: OPEN_TEXT.nameDiffers }
  return { xPath }
}
