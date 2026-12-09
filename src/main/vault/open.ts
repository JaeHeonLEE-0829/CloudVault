// Opening a vault file from the vault screen, and showing a vault item in Explorer: through the X: drive, by the name
// the drive shows for it (`xPathOf`). A file is opened with the Windows default app, never an executable.
import { driveLetter, isExecutableName, xPathOf, xRootOf } from '../../shared/vaultNames'

/** Why a file is not opened; each takes the drive letter as the user knows it ('X:'). */
export const OPEN_TEXT = {
  executable: (letter: string): string => `실행 파일은 앱에서 열지 않습니다. 내려받거나 탐색기의 ${letter} 에서 열어 주세요.`,
  notConnected: (letter: string): string =>
    `${letter} 가 연결되어 있지 않아 열 수 없습니다. 내려받기를 쓰거나 위에서 ${letter} 를 연결해 주세요.`,
  /** Only for the names the app still does not follow onto the drive (a trailing space or '.', a device name, '\'). */
  nameDiffers: (letter: string): string => `이 이름은 ${letter} 에서 다르게 보여 앱에서 열 수 없습니다. 내려받기를 써 주세요.`,
  /** The drive is connected and the name has a place there, but nothing is at that place (v13). */
  notFound: (letter: string): string => `${letter} 에서 이 항목을 찾지 못했습니다. 새로 고친 뒤 다시 해 보거나 내려받기를 써 주세요.`
} as const

export const openFailed = (why: string): string => `열지 못했습니다: ${why}`

/** In this order: an executable name, X: not this app's mount, a name the app does not follow onto X:; else its X: path. */
export function openTarget(o: { path: string; mounted: boolean; mountPoint: string }): { xPath: string } | { refused: string } {
  const letter = driveLetter(o.mountPoint)
  const name = o.path.split('/').pop() ?? ''
  if (isExecutableName(name)) return { refused: OPEN_TEXT.executable(letter) }
  if (!o.mounted) return { refused: OPEN_TEXT.notConnected(letter) }
  const xPath = xPathOf(o.mountPoint, o.path)
  if (xPath === null) return { refused: OPEN_TEXT.nameDiffers(letter) }
  return { xPath }
}

/**
 * `openTarget`, then a look at the drive: nothing is handed to Windows unless the mapped path is there (`exists`).
 * A missing one is told as such, instead of the error Windows would give for a path the user never saw.
 */
export async function openTargetChecked(
  o: { path: string; mounted: boolean; mountPoint: string },
  exists: (xPath: string) => Promise<boolean>
): Promise<{ xPath: string } | { refused: string }> {
  const target = openTarget(o)
  if ('refused' in target) return target
  return (await exists(target.xPath)) ? target : { refused: OPEN_TEXT.notFound(driveLetter(o.mountPoint)) }
}

/**
 * What 'show in Explorer' does for a vault path (v13 A2): `select` the item in its folder, or `open` a folder itself
 * (the top of the vault, or a folder asked to be opened: `openFolder`). Needs this app's mount; an executable is shown
 * like anything else (it is only pointed at, never run). The same look at the drive as for opening.
 */
export async function revealTarget(
  o: { path: string; openFolder: boolean; mounted: boolean; mountPoint: string },
  exists: (xPath: string) => Promise<boolean>
): Promise<{ select: string } | { open: string } | { refused: string }> {
  const letter = driveLetter(o.mountPoint)
  if (!o.mounted) return { refused: OPEN_TEXT.notConnected(letter) }
  const xPath = o.path === '' ? xRootOf(o.mountPoint) : xPathOf(o.mountPoint, o.path)
  if (xPath === null) return { refused: OPEN_TEXT.nameDiffers(letter) }
  if (!(await exists(xPath))) return { refused: OPEN_TEXT.notFound(letter) }
  return o.path === '' || o.openFolder ? { open: xPath } : { select: xPath }
}
