// The name rclone's local backend gives a vault item on a Windows disk, and the reverse. Two places of the app meet
// such names: what a download leaves on the PC (the folder a download went to, v13 A3), and the folder rclone keeps
// its cache of the drive in, which the look for files "being copied in" reads (v13 A1: that folder is a local folder,
// so its names follow this rule and not the one of the drive itself, `toXName`).
//
// Measured with rclone 1.76 on Windows (2026-12-08, a sandbox crypt remote): written by `operations/mkdir` and
// `operations/copyfile`, read back by `lsjson`, and seen in the cache folders of a mount.
//   vault name            on the disk
//   a?b|c*d:e<f>g"h       the same with each character in its fullwidth form (U+FF1F U+FF5C U+FF0A U+FF1A U+FF1C U+FF1E U+FF02)
//   bs\x                  bs + U+FF3C + x
//   sp<space>             sp + U+2420 (only a space that ends the name)
//   dot.                  dot + U+FF0E (only a period that ends the name)
//   raw<U+0001>           raw + U+2401 (a control character: its picture, U+2400 + code)
//   a name that already holds one of those forms keeps it behind the quote U+201B; the quote itself is doubled.
// The code points are worked out here, never written as characters: several look like the ASCII ones.

const QUOTE = 0x201b
/** `< > : " \ | ? *` and the fullwidth form the disk has for each. */
const WIN_FORMS: ReadonlyMap<number, number> = new Map([
  [0x3c, 0xff1c],
  [0x3e, 0xff1e],
  [0x3a, 0xff1a],
  [0x22, 0xff02],
  [0x5c, 0xff3c],
  [0x7c, 0xff5c],
  [0x3f, 0xff1f],
  [0x2a, 0xff0a]
])
const WIN_PLAIN: ReadonlyMap<number, number> = new Map([...WIN_FORMS].map(([plain, form]) => [form, plain]))
/** The picture of a space, and the fullwidth period: what a trailing space and a trailing '.' become. */
const SPACE_FORM = 0x2420
const PERIOD_FORM = 0xff0e
const DEL_FORM = 0x2421
const SLASH_FORM = 0xff0f
const isControlForm = (code: number): boolean => code >= 0x2400 && code <= 0x241f

const chr = String.fromCharCode

/**
 * The name on a Windows disk of one segment of a vault path, as rclone's local backend writes it (a download, the
 * cache of the drive).
 */
export function toLocalName(name: string): string {
  let out = ''
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i)
    const last = i === name.length - 1
    if (code === QUOTE) {
      const next = i + 1 < name.length ? name.charCodeAt(i + 1) : -1
      if (next === QUOTE) {
        // A quoted quote: one quote, which the disk doubles again.
        out += chr(QUOTE, QUOTE)
        i++
      } else if (isControlForm(next) || next === SLASH_FORM) {
        // A quoted picture is that picture itself, which the disk quotes too.
        out += chr(QUOTE, next)
        i++
      } else if (next === DEL_FORM) {
        out += chr(DEL_FORM)
        i++
      } else out += chr(QUOTE, QUOTE)
    } else if (code === DEL_FORM) out += chr(0x7f)
    else if (code < 0x20) out += chr(0x2400 + code)
    else if (WIN_FORMS.has(code)) out += chr(WIN_FORMS.get(code) as number)
    else if (WIN_PLAIN.has(code)) out += chr(QUOTE, code)
    else if (last && code === 0x20) out += chr(SPACE_FORM)
    else if (last && code === 0x2e) out += chr(PERIOD_FORM)
    else if (last && (code === SPACE_FORM || code === PERIOD_FORM)) out += chr(QUOTE, code)
    else out += name[i]
  }
  return out
}

/** The reverse: the vault name of a name read from a Windows disk that rclone's local backend wrote. */
export function fromLocalName(name: string): string {
  let out = ''
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i)
    const last = i === name.length - 1
    if (code === QUOTE) {
      const next = i + 1 < name.length ? name.charCodeAt(i + 1) : -1
      const nextLast = i + 1 === name.length - 1
      if (next === QUOTE) {
        out += chr(QUOTE, QUOTE)
        i++
      } else if (WIN_PLAIN.has(next)) {
        // A fullwidth form the vault name really has.
        out += chr(next)
        i++
      } else if (isControlForm(next) || next === SLASH_FORM) {
        out += chr(QUOTE, next)
        i++
      } else if (nextLast && (next === SPACE_FORM || next === PERIOD_FORM)) {
        out += chr(next)
        i++
      } else out += chr(QUOTE, QUOTE)
    } else if (WIN_PLAIN.has(code)) out += chr(WIN_PLAIN.get(code) as number)
    else if (code === 0x7f) out += chr(DEL_FORM)
    else if (code === DEL_FORM) out += chr(QUOTE, DEL_FORM)
    else if (last && code === SPACE_FORM) out += ' '
    else if (last && code === PERIOD_FORM) out += '.'
    else out += name[i]
  }
  return out
}

/** A '/' separated vault path as the segments rclone writes on a Windows disk (join them with the disk's separator). */
export function toLocalSegments(vaultPath: string): string[] {
  return vaultPath
    .split('/')
    .filter((s) => s !== '')
    .map(toLocalName)
}

/** The vault path of a '/' separated path read from a Windows disk that rclone wrote (the cache of the drive). */
export function fromLocalPath(relative: string): string {
  return relative
    .split('/')
    .filter((s) => s !== '')
    .map(fromLocalName)
    .join('/')
}
