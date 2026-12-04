// Name rules shared by the main process and the vault screen: which files are executable, which get thumbnails,
// and how a vault path maps to the X: drive (some names show up differently there, or Windows will not open them).

export const THUMB_SMALL_CSS = 32
export const THUMB_LARGE_CSS = 256

export const EXECUTABLE_EXTENSIONS: readonly string[] = [
  'exe', 'msi', 'msp', 'bat', 'cmd', 'com', 'scr', 'pif', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh',
  'hta', 'cpl', 'lnk', 'url', 'reg', 'jar', 'appref-ms', 'msix', 'msixbundle', 'appx', 'appxbundle', 'appinstaller', 'application',
  'chm', 'msc', 'diagcab'
]
export const IMAGE_EXTENSIONS: readonly string[] = ['jpg', 'jpeg', 'jfif', 'png', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'heic']
export const VIDEO_EXTENSIONS: readonly string[] = ['mp4', 'm4v', 'mkv', 'avi', 'mov', 'wmv', 'webm']

/** Lower-cased text after the last '.' ('' when there is none or it ends the name): 'a.JPG' → 'jpg', '.exe' → 'exe'. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

export function isExecutableName(name: string): boolean {
  return EXECUTABLE_EXTENSIONS.includes(extensionOf(name))
}

export function thumbKind(name: string): 'image' | 'video' | null {
  const ext = extensionOf(name)
  if (IMAGE_EXTENSIONS.includes(ext)) return 'image'
  if (VIDEO_EXTENSIONS.includes(ext)) return 'video'
  return null
}

const FORBIDDEN_CHARS = /[<>:"|?*\\\u0000-\u001f\u007f]/
const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** A segment X: shows under another name or Windows will not open: < > : " | ? * \, U+0000–U+001F or U+007F, a trailing
 *  space or '.', or a device name (CON PRN AUX NUL COM1–COM9 LPT1–LPT9, with or without an extension). */
export function changesOnX(name: string): boolean {
  if (FORBIDDEN_CHARS.test(name)) return true
  if (name.endsWith(' ') || name.endsWith('.')) return true
  return DEVICE_NAME.test(name.split('.')[0])
}

/** A non-empty vault path whose every segment shows on X: as it is. */
export function showsOnX(vaultPath: string): boolean {
  if (vaultPath === '') return false
  return vaultPath.split('/').every((segment) => segment !== '' && !changesOnX(segment))
}

/**
 * A drive letter as the user knows it: 'x', 'x:' and 'X:\' all become 'X:'. Anything else loses only its trailing
 * separators. Every text that names the vault's drive is built with this letter (never a fixed 'X:').
 */
export function driveLetter(mountPoint: string): string {
  const p = mountPoint.trim().replace(/[\\/]+$/, '')
  return /^[a-z]:?$/i.test(p) ? `${p[0].toUpperCase()}:` : p
}

/** '<letter>:\' + the path with '/' → '\'; null when !showsOnX or mountPoint is no drive letter ('x', 'x:', 'X:\' → 'X:'). */
export function xPathOf(mountPoint: string, vaultPath: string): string | null {
  const drive = /^([A-Za-z]):?\\?$/.exec(mountPoint)
  if (!drive || !showsOnX(vaultPath)) return null
  return `${drive[1].toUpperCase()}:\\${vaultPath.replace(/\//g, '\\')}`
}
