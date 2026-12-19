// Pure rules of the v13.2 thumbnails (no Electron, no I/O): which pictures one read of a file makes and which of them
// answers a request (T2), the key a picture is kept under, which files are read straight through rclone's --rc-serve
// and the URL that reads one (T1), what a refusal by Google looks like, and a picture's pixel size from its first bytes.
import type { Picture } from '../../shared/thumbContract'
import type { ThumbItem } from '../../shared/types'
import { BIG_PREVIEW_PX, previewBucket, previewNeedPx } from '../../shared/uiPrefs'
import { IMAGE_EXTENSIONS, extensionOf } from '../../shared/vaultNames'

/**
 * The long sides of the pictures every read of a file makes (T2): 64 for the list rows, 256 for tiles (a tile with the
 * master would hold four times the pixels in the window), 512 (the master) for big tiles and previews up to 512 css px.
 * A picture is never scaled up: a file smaller than a size gives a picture of its own size there.
 */
export const RENDITIONS: readonly number[] = [64, 256, 512]
export const MASTER_PX = 512
/**
 * v13.3 P1: the big picture, long side ≤ 1024 (never scaled up), made in the same read as the others while the preview
 * setting needs more than the master (bigNeeded), and by any hover that needs it and has to read the file.
 */
export const BIG_PX = BIG_PREVIEW_PX
/** WebP quality of every stored picture (0…1). */
export const WEBP_QUALITY = 0.8

/**
 * What a picture is kept as: `r<px>` one of RENDITIONS or the big one (`r1024`); `l<px>` a big preview v13.2 made at its
 * own size (still read: a file previewed in v13.2 shows sharp at once).
 */
export type RenditionName = `r${number}` | `l${number}`
export const renditionName = (px: number): RenditionName => `r${px}`
export const largeName = (px: number): RenditionName => `l${px}`

/** The sizes one read makes: the renditions, and the big one when `big`. */
export const sizesOf = (big: boolean): number[] => (big ? [...RENDITIONS, BIG_PX] : [...RENDITIONS])

/** Whether the preview setting (`css`, 0 = off) on a display of `scale` needs more than the master: then every read makes the big one too. */
export const bigNeeded = (css: number, scale: number): boolean => previewNeedPx(css, scale) > MASTER_PX

/**
 * What answers a hover preview of `css` css px on a display of `scale` (v13.3 P1): the smallest rendition of at least
 * the pixels it needs, or the big one above the master (768 and 1024 css; 512 css on a scaled display too). `legacy`:
 * the name v13.2 kept such a preview under (`l<px>`), looked at when the big one is not stored.
 */
export function previewRendition(css: number, scale: number): { px: number; legacy: RenditionName | null } {
  const need = previewNeedPx(css, scale)
  if (need <= MASTER_PX) return { px: renditionFor(need), legacy: null }
  // v13.2 read a preview above 512 css again at bucket × scale (≤ 1024) and kept it as l<px>.
  return { px: BIG_PX, legacy: previewBucket(css) > MASTER_PX ? largeName(need) : null }
}

/**
 * The stored pictures that are sharp for a preview of rendition `px` (review N2): that one, else the smallest bigger
 * one (a 256 preview is sharp from the 512 too); for the big one, also v13.2's picture of that preview (`legacy`).
 */
export function sharpNames(px: number, legacy: RenditionName | null): RenditionName[] {
  if (px === BIG_PX) return [renditionName(BIG_PX), ...(legacy ? [legacy] : [])]
  return [...RENDITIONS.filter((r) => r >= px), BIG_PX].map(renditionName)
}

/**
 * The stored pictures a preview may show at once while the sharp one comes, best first (review M2): the sharp ones
 * (sharpNames), then the largest smaller one first.
 */
export function previewFallbacks(px: number, legacy: RenditionName | null): RenditionName[] {
  const out = sharpNames(px, legacy)
  for (const r of [...RENDITIONS].reverse()) if (r < px) out.push(renditionName(r))
  return out
}

/** The smallest rendition whose long side is at least `px`; the master for anything bigger. */
export function renditionFor(px: number): number {
  return RENDITIONS.find((r) => r >= px) ?? MASTER_PX
}

/** Of the pictures one read made, the one made for `px`; else the smallest made for more, else the biggest. */
export function pictureFor(pictures: readonly Picture[], px: number): Picture | null {
  const exact = pictures.find((p) => p.px === px)
  if (exact) return exact
  const sorted = [...pictures].sort((a, b) => a.px - b.px)
  return sorted.find((p) => p.px >= px) ?? sorted[sorted.length - 1] ?? null
}

const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:([Zz])|([+-])(\d{2}):?(\d{2}))$/
/** Times worked out before (a whole folder's list comes again and again), up to SECONDS_MAX. */
const SECONDS = new Map<string, string>()
const SECONDS_MAX = 50_000

/**
 * A modified time floored to the whole second, as UTC `YYYY-MM-DDTHH:MM:SSZ`: the time rclone lists for a vault file
 * and the time of the PC copy it was uploaded from (more or fewer fraction digits, another zone) give the same text.
 * Text that is no RFC 3339 time is kept as it is.
 */
export function modSecond(modTime: string): string {
  const known = SECONDS.get(modTime)
  if (known !== undefined) return known
  const m = RFC3339.exec(modTime.trim())
  let out = modTime
  if (m) {
    const [, y, mo, d, h, mi, s, z, sign, oh, om] = m
    let ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s))
    if (!z) ms -= (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om)) * 60_000
    if (Number.isFinite(ms)) out = new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  }
  if (SECONDS.size >= SECONDS_MAX) SECONDS.clear()
  SECONDS.set(modTime, out)
  return out
}

/** One file as the listing gives it: path, size and modified time to the second. Every picture of it hangs on this. */
export const fileKey = (item: ThumbItem): string => `${item.path}|${item.size}|${modSecond(item.modTime)}`

/** The kinds Chromium decodes itself (checked against IMAGE_EXTENSIONS); the rest go the Windows way. */
export const DIRECT_EXTENSIONS: readonly string[] = ['jpg', 'jpeg', 'jfif', 'jpe', 'jfi', 'pjpeg', 'pjp', 'png', 'apng', 'gif', 'bmp', 'webp', 'avif', 'ico', 'cur'].filter((e) =>
  IMAGE_EXTENSIONS.includes(e)
)
/** A file bigger than this is never read whole for a thumbnail. */
export const DIRECT_MAX_BYTES = 48 * 1024 * 1024
/** A picture of more pixels than this is not decoded in the app (it would take hundreds of MB): the Windows way then. */
export const DECODE_MAX_PIXELS = 100_000_000

const MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  jpe: 'image/jpeg',
  jfi: 'image/jpeg',
  pjpeg: 'image/jpeg',
  pjp: 'image/jpeg',
  png: 'image/png',
  apng: 'image/apng',
  ico: 'image/x-icon',
  cur: 'image/x-icon',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
  avif: 'image/avif'
}
export const mimeOf = (name: string): string => MIME[extensionOf(name)] ?? 'application/octet-stream'

/** Whether a file of `name` and `size` bytes is read straight from the vault and decoded in the app. */
export function directKind(name: string, size: number): boolean {
  return DIRECT_EXTENSIONS.includes(extensionOf(name)) && Number.isFinite(size) && size >= 0 && size <= DIRECT_MAX_BYTES
}

/**
 * The path of the --rc-serve URL that reads `vaultPath` of the remote `fs` ('gcrypt:'): `/[gcrypt:]/a/b.jpg`, every
 * segment percent-encoded (names may hold `[ ] # % ? & +` and spaces; tested on rclone 1.76).
 */
export function servePath(fs: string, vaultPath: string): string {
  return `/[${encodeURIComponent(fs)}]/${vaultPath.split('/').map(encodeURIComponent).join('/')}`
}

/** Google's refusals as rclone passes them on (the same words the 12-09 measurement counted in rclone's log). */
export const REFUSAL_TEXT = /rate.?limit|quota exceeded|too many requests|error 403|error 429/i

/**
 * Whether an answer of --rc-serve looks like Google refusing: 403 or 429, or an error answer (5xx, or the 404 rclone gives
 * when its lookup of the file gave up) whose text names a rate limit. Timeouts count too; the caller adds those.
 */
export function looksRefused(status: number, body: string): boolean {
  if (status === 403 || status === 429) return true
  return (status >= 500 || status === 404) && REFUSAL_TEXT.test(body)
}

/**
 * Whether what --rc-serve sent is the file the listing named: its length is the listed size, and its Last-Modified
 * (whole seconds) is the listed time to within a second. A file changed since the listing is not made under its old key.
 */
export function servedMatches(item: ThumbItem, length: number | null, lastModified: string | null): boolean {
  if (length !== null && length !== item.size) return false
  if (lastModified === null) return true
  const served = Date.parse(lastModified)
  const listed = Date.parse(modSecond(item.modTime))
  if (!Number.isFinite(served) || !Number.isFinite(listed)) return true
  return Math.abs(served - listed) <= 1000
}

/** A picture's pixel size from its first bytes (PNG, GIF, BMP, WebP, JPEG); null when it can not be told. */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const at = (i: number): number => (i < b.length ? b[i] : -1)
  const be16 = (i: number): number => (at(i) << 8) | at(i + 1)
  const le16 = (i: number): number => at(i) | (at(i + 1) << 8)
  const le24 = (i: number): number => at(i) | (at(i + 1) << 8) | (at(i + 2) << 16)
  const be32 = (i: number): number => ((at(i) << 24) | (at(i + 1) << 16) | (at(i + 2) << 8) | at(i + 3)) >>> 0
  const le32 = (i: number): number => (at(i) | (at(i + 1) << 8) | (at(i + 2) << 16) | (at(i + 3) << 24)) | 0
  const ascii = (i: number, n: number): string => String.fromCharCode(...Array.from(b.subarray(i, i + n)))
  const ok = (width: number, height: number): { width: number; height: number } | null =>
    width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height) ? { width, height } : null
  if (b.length >= 24 && be32(0) === 0x89504e47 && ascii(12, 4) === 'IHDR') return ok(be32(16), be32(20))
  if (b.length >= 10 && ascii(0, 4) === 'GIF8') return gifSize(b, le16) ?? ok(le16(6), le16(8))
  // AVIF / HEIF (review S6): the biggest `ispe` (image spatial extent) box near the start - a grid's whole size.
  if (b.length >= 12 && ascii(4, 4) === 'ftyp') {
    let best: { width: number; height: number } | null = null
    // The box's type at i, its width and height in the 8 bytes from i + 8.
    const end = Math.min(b.length - 15, 1 << 16)
    for (let i = 8; i < end; i++) {
      if (b[i] !== 0x69 || b[i + 1] !== 0x73 || b[i + 2] !== 0x70 || b[i + 3] !== 0x65) continue
      const s = ok(be32(i + 8), be32(i + 12))
      if (s && (best === null || s.width * s.height > best.width * best.height)) best = s
    }
    return best
  }
  if (b.length >= 26 && ascii(0, 2) === 'BM') return ok(Math.abs(le32(18)), Math.abs(le32(22)))
  if (b.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const chunk = ascii(12, 4)
    if (chunk === 'VP8 ') return ok(le16(26) & 0x3fff, le16(28) & 0x3fff)
    if (chunk === 'VP8L') {
      const b1 = at(22), b2 = at(23), b3 = at(24)
      return ok(1 + (((b1 & 0x3f) << 8) | at(21)), 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)))
    }
    if (chunk === 'VP8X') return ok(1 + le24(24), 1 + le24(27))
    return null
  }
  if (b.length >= 4 && at(0) === 0xff && at(1) === 0xd8) {
    let i = 2
    while (i + 9 < b.length) {
      if (at(i) !== 0xff) return null
      const marker = at(i + 1)
      if (marker === 0xff) {
        i++
        continue
      }
      // SOF0…SOF15 (not DHT C4, JPG C8, DAC CC) hold the frame's size.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return ok(be16(i + 7), be16(i + 5))
      if (marker === 0xda || marker === 0xd9) return null
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2
        continue
      }
      i += 2 + be16(i + 2)
    }
  }
  return null
}

/**
 * A GIF's size as Chromium draws it (review S6): the logical screen, grown to hold the first image when that is
 * bigger. Null when the first image descriptor is not reached.
 */
function gifSize(b: Uint8Array, le16: (i: number) => number): { width: number; height: number } | null {
  const screenW = le16(6)
  const screenH = le16(8)
  const flags = b[10] ?? 0
  let i = 13 + (flags & 0x80 ? 3 * (1 << ((flags & 7) + 1)) : 0)
  while (i < b.length) {
    const block = b[i]
    if (block === 0x2c) {
      if (i + 9 > b.length) return null
      const w = Math.max(screenW, le16(i + 1) + le16(i + 5))
      const h = Math.max(screenH, le16(i + 3) + le16(i + 7))
      return w > 0 && h > 0 ? { width: w, height: h } : null
    }
    if (block !== 0x21) return null
    // An extension: its label, then sub-blocks of a length byte each, up to an empty one.
    i += 2
    while (i < b.length && b[i] !== 0) i += b[i] + 1
    i++
  }
  return null
}

/** Whether the app decodes a picture of these first bytes itself: its size is unknown, or at most DECODE_MAX_PIXELS. */
export function decodable(b: Uint8Array): boolean {
  const s = imageSize(b)
  return s === null || s.width * s.height <= DECODE_MAX_PIXELS
}

/** The kind of a stored picture by its first bytes (the store keeps WebP; PNG / JPEG are read too). */
export function pictureMime(b: Uint8Array): string | null {
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  return null
}

/** A data URL of a picture's bytes; null when they are no picture this app stores. */
export function pictureUrl(b: Uint8Array): string | null {
  const mime = pictureMime(b)
  if (mime === null) return null
  return `data:${mime};base64,${Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64')}`
}
