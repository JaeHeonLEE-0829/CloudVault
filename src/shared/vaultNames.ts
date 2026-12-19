// Name rules shared by the main process and the vault screen: which files are executable, which get thumbnails,
// and how a vault path maps to the X: drive (some names show up differently there, or Windows will not open them).

export const THUMB_SMALL_CSS = 32
export const THUMB_LARGE_CSS = 256

export const EXECUTABLE_EXTENSIONS: readonly string[] = [
  'exe', 'msi', 'msp', 'bat', 'cmd', 'com', 'scr', 'pif', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh',
  'hta', 'cpl', 'lnk', 'url', 'reg', 'jar', 'appref-ms', 'msix', 'msixbundle', 'appx', 'appxbundle', 'appinstaller', 'application',
  'chm', 'msc', 'diagcab'
]
/** avif (v13.2): Chromium decodes it, so its thumbnail is made in the app (thumbRules.ts DIRECT_EXTENSIONS). */
export const IMAGE_EXTENSIONS: readonly string[] = [
  'jpg', 'jpeg', 'jfif', 'jpe', 'jfi', 'pjpeg', 'pjp', 'png', 'apng', 'gif', 'bmp', 'webp', 'avif', 'ico', 'cur', 'tif', 'tiff', 'heic'
]
/**
 * v13.16: pictures Chromium does not decode but the shipped ffmpeg does (checked against `ffmpeg -decoders` of n8.1.4):
 * their thumbnail is made the way a video's is, from ranged reads. No camera RAW: ffmpeg has no decoder for those.
 */
export const FFMPEG_IMAGE_EXTENSIONS: readonly string[] = [
  'psd', 'tga', 'dds', 'exr', 'hdr', 'jp2', 'j2k', 'jpf', 'jpx', 'jxl', 'svg', 'qoi', 'pcx', 'pbm', 'pgm', 'ppm'
]
/** v13.16: every container the shipped ffmpeg reads ('ts' is left out: the same letters name source text). */
export const VIDEO_EXTENSIONS: readonly string[] = [
  'mp4', 'm4v', 'mkv', 'avi', 'mov', 'wmv', 'webm', 'flv', 'mpg', 'mpeg', 'mpe', 'm2v', 'm2ts', 'mts', '3gp', '3g2', 'ogv', 'ogm', 'vob',
  'rm', 'rmvb', 'asf', 'divx', 'xvid', 'f4v', 'mxf'
]
/** v13.18: music that may carry its cover (album art): ffmpeg reads that picture out, from ranged reads as for a video. */
export const COVER_AUDIO_EXTENSIONS: readonly string[] = [
  'mp3', 'm4a', 'm4b', 'flac', 'ogg', 'oga', 'opus', 'wma', 'aif', 'aiff', 'wav', 'ape', 'wv', 'dsf', 'tta', 'mka'
]

/** Lower-cased text after the last '.' ('' when there is none or it ends the name): 'a.JPG' → 'jpg', '.exe' → 'exe'. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

export function isExecutableName(name: string): boolean {
  return EXECUTABLE_EXTENSIONS.includes(extensionOf(name))
}

export function thumbKind(name: string): 'image' | 'video' | 'audio' | null {
  const ext = extensionOf(name)
  if (IMAGE_EXTENSIONS.includes(ext) || FFMPEG_IMAGE_EXTENSIONS.includes(ext)) return 'image'
  if (VIDEO_EXTENSIONS.includes(ext)) return 'video'
  if (COVER_AUDIO_EXTENSIONS.includes(ext)) return 'audio'
  return null
}

/** v13.16: the biggest file the hover preview plays (it is read whole, once, and looped from memory). */
export const MOTION_MAX_BYTES = 64 * 1024 * 1024

/**
 * v13.16: how the hover preview shows a file moving: a webm in a <video> (looping, silent), a gif in an <img>; null for
 * anything else, an empty file or one over MOTION_MAX_BYTES (those keep the still picture).
 * shortcut: webm and gif only, upgrade when moving webp / apng or short mp4 clips are asked for.
 */
export function motionKind(name: string, size: number): 'video' | 'image' | null {
  if (!(size > 0 && size <= MOTION_MAX_BYTES)) return null
  const ext = extensionOf(name)
  return ext === 'webm' ? 'video' : ext === 'gif' ? 'image' : null
}

/** A picture whose thumbnail only ffmpeg can make (FFMPEG_IMAGE_EXTENSIONS). */
export function ffmpegImage(name: string): boolean {
  return FFMPEG_IMAGE_EXTENSIONS.includes(extensionOf(name))
}

/**
 * The characters of a vault name that Windows forbids in a file name and the drive therefore shows as another one:
 * `< > : " | ? *` and U+0001–U+001F. The drive shows each as the private-use character U+F000 + its code ('|' is
 * U+F07C, '?' U+F03F). Measured on rclone 1.76 + WinFsp in a sandbox mount: `| ? * : < >` (2026-12-08, the ledger),
 * then `"` (U+F022) and the control characters (U+F001–U+F01F) for v13 — reading, writing and renaming through the
 * mapped name, and a Windows thumbnail of a picture inside a folder named so, all reach the item with the real name.
 * (The code points are worked out here, never written as characters: they are invisible in a source file.)
 */
const MAPPED_ASCII = '<>:"|?*'
const X_BASE = 0xf000
const BACKSLASH = 0x5c
const isMapped = (code: number): boolean => (code >= 0x01 && code <= 0x1f) || (code < 0x80 && MAPPED_ASCII.includes(String.fromCharCode(code)))
/** What the drive shows for a mapped character, and for '\' (U+F05C: read back, but never asked for by the app). */
const isXImage = (code: number): boolean => code > X_BASE && code < X_BASE + 0x80 && (isMapped(code - X_BASE) || code - X_BASE === BACKSLASH)
const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/**
 * The name the drive shows for one segment of a vault path: `< > : " | ? *` and U+0001–U+001F each replaced by
 * U+F000 + its code, everything else as it is. Null for a name the app does not follow onto the drive: an empty one,
 * one with '\', U+0000 or U+007F, one that already holds a character the drive uses for another (the drive would read
 * it back as that other), a trailing space or '.', or a device name (CON PRN AUX NUL COM1–COM9 LPT1–LPT9, with or
 * without an extension).
 */
export function toXName(name: string): string | null {
  if (name === '' || name.endsWith(' ') || name.endsWith('.')) return null
  if (DEVICE_NAME.test(name.split('.')[0])) return null
  let out = ''
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i)
    if (code === 0 || code === 0x7f || code === BACKSLASH || isXImage(code)) return null
    out += isMapped(code) ? String.fromCharCode(X_BASE + code) : name[i]
  }
  return out
}

/**
 * The reverse: the vault name of a name read from the drive (`toXName` undone; what the drive shows for '\' becomes
 * '\' too). A name without such characters is returned as it is.
 */
export function fromXName(name: string): string {
  let out = ''
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i)
    out += isXImage(code) ? String.fromCharCode(code - X_BASE) : name[i]
  }
  return out
}

/** A non-empty vault path whose every segment the drive shows under a name the app knows (`toXName`). */
export function showsOnX(vaultPath: string): boolean {
  if (vaultPath === '') return false
  return vaultPath.split('/').every((segment) => toXName(segment) !== null)
}

/**
 * A drive letter as the user knows it: 'x', 'x:' and 'X:\' all become 'X:'. Anything else loses only its trailing
 * separators. Every text that names the vault's drive is built with this letter (never a fixed 'X:').
 */
export function driveLetter(mountPoint: string): string {
  const p = mountPoint.trim().replace(/[\\/]+$/, '')
  return /^[a-z]:?$/i.test(p) ? `${p[0].toUpperCase()}:` : p
}

/**
 * '<letter>:\' + the path as the drive shows it (every segment by `toXName`, '\' between them); null when a segment
 * has no such name, the path is empty, or mountPoint is no drive letter ('x', 'x:', 'X:\' → 'X:').
 */
export function xPathOf(mountPoint: string, vaultPath: string): string | null {
  const drive = /^([A-Za-z]):?\\?$/.exec(mountPoint)
  if (!drive || vaultPath === '') return null
  const shown: string[] = []
  for (const segment of vaultPath.split('/')) {
    const x = toXName(segment)
    if (x === null) return null
    shown.push(x)
  }
  return `${drive[1].toUpperCase()}:\\${shown.join('\\')}`
}

/** The drive's top folder ('X:\') for a mount point that is a drive letter; null otherwise. */
export function xRootOf(mountPoint: string): string | null {
  const drive = /^([A-Za-z]):?\\?$/.exec(mountPoint)
  return drive ? `${drive[1].toUpperCase()}:\\` : null
}

/**
 * The vault path of a path read from the drive, relative to the drive's top ('\' or '/' between the segments): every
 * segment by `fromXName`, joined with '/'.
 */
export function fromXPath(relative: string): string {
  return relative
    .split(/[\\/]/)
    .filter((s) => s !== '')
    .map(fromXName)
    .join('/')
}
