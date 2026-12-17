// Masking of the log lines that go into the diagnostics file (v13.4 S4): no secret, no path of this PC or the vault, no
// file or folder name. Conservative on purpose — a masked word too many costs a little diagnosis, a name too few is the
// harm the user was promised would not happen.
//
// In order, per line:
//  1. names the app's stores hold (`names`), wherever they appear;
//  2. the app's own log lines that carry a name (templates: 보관함 삭제 / 새 폴더 / 이름 바꿈 / 옮김, 우클릭 올리기 확인,
//     the refusals that name an item);
//  3. secrets: `pass =`, `token:` … to the end of the line, `Bearer` / `Basic` values, Google tokens, JWTs, long ids;
//  4. addresses (scheme://…, e-mail);
//  5. quoted text ("…", '…', ‘…’, “…”, 「…」);
//  6. the app's own install path (kept as <앱> so that a stack still shows the app's file and line);
//  7. paths of this PC (C:\…, \\server\…) and rclone paths (`<remote>:…`) to the end of the line; then rclone-style
//     error lines (review S7): after `ERROR : ` or a failed operation the whole rest goes, and in `<path>: <message>`
//     the path goes whatever words it holds;
//  8. any other word holding / or \ (a vault path), any word with a file extension;
//  9. letters that are no word of the app: a Hangul word is kept only when the app's own text has it (`vocab`, taken from
//     the app's bundle), any other non-ASCII word is masked;
// 10. the words around a masked name or path that are not the app's own join it (a name with spaces goes whole).
// ASCII words are kept (rclone's and Node's error text is English); an ASCII name in free text that none of the rules
// above catches is the remaining risk, which is why the app's name-bearing lines are matched by template (2) and the
// stores' names by value (1).
//
// `keepNames` (rclone.log, which the user ticked knowing it holds file names): only 3, 4, 6 and 7's PC paths, and the
// names of pictures (imageLog.ts).

import { hideImages } from './imageLog'

export const NAME = '<이름>'
export const PATH = '<경로>'
export const ADDRESS = '<주소>'
export const SECRET = '<숨김>'
export const ID = '<id>'
export const APP = '<앱>'
const PLACEHOLDER = /<(?:이름|경로|주소|숨김|id|앱)>/

export type MaskOptions = {
  /** Hangul words of the app's own text: kept. Any other Hangul word counts as a name. */
  vocab?: ReadonlySet<string>
  /** rclone remote names: `name:` and what follows is a path. */
  remotes?: readonly string[]
  /** Words kept as they are (IPC channel names such as 'vault:move'). */
  keep?: readonly string[]
  /** Names the stores hold (3 characters or more): masked wherever they appear. */
  names?: readonly string[]
  /** rclone.log: names stay; secrets, addresses and PC paths still go. */
  keepNames?: boolean
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every Hangul word of `text` (the app's bundle): the words a log line of the app may hold. */
export function vocabFrom(text: string): Set<string> {
  const out = new Set<string>()
  // A bundle may hold its strings as \uXXXX escapes.
  const plain = text.replace(/\\u([0-9a-fA-F]{4})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
  for (const m of plain.matchAll(/[\uAC00-\uD7A3]+/g)) out.add(m[0])
  return out
}

/** 2. The app's own lines that name vault items (index.ts appLog, changeRules texts). */
const TEMPLATES: [RegExp, string][] = [
  [/(보관함 삭제: ).+( \((?:폴더|파일)\))$/, `$1${NAME}$2`],
  [/(보관함 삭제: )(?!<이름> \((?:폴더|파일)\)$).+$/, `$1${NAME}`],
  [/(보관함 새 폴더: ).+$/, `$1${NAME}`],
  [/(보관함 이름 바꿈: ).+( → ).+$/, `$1${NAME}$2${NAME}`],
  [/(보관함 옮김: \d+개 → ).+?(, \d+개에서 멈춤.*| \((?:합치기|둘 다 두기): .*)?$/, `$1${NAME}$2`],
  [/(우클릭 올리기 확인: ).+?( 외 \d+개)?$/, `$1${NAME}$2`],
  [/(같은 이름이 (?:이미 )?있습니다: ).+?(?=$| — )/g, `$1${NAME}`],
  [/(옮길 곳에 같은 이름이 있습니다: ).+?(?=$| — )/g, `$1${NAME}`],
  [/((?:옮길|지울) 수 없는 항목: ).+?(?= — |$)/g, `$1${NAME}`],
  [/(전송 묶음 )‘[^’]*’/g, `$1‘${NAME}’`]
]

/** 3. Secrets. */
function maskSecrets(line: string): string {
  return line
    .replace(/\b(Bearer|Basic)\s+[^\s"',]+/gi, `$1 ${SECRET}`)
    .replace(
      /(["']?)\b(pass(?:word)?2?|password|token|access_token|refresh_token|id_token|client_secret|client_id|secret|api[_-]?key|authorization|cookie|salt|private_key)\1\s*[:=]\s*.*$/i,
      `$2 = ${SECRET}`
    )
    .replace(/\bya29\.[\w.-]+/g, SECRET)
    .replace(/\b1\/\/[\w-]{10,}/g, SECRET)
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/g, SECRET)
    .replace(/(?<![\w<])[A-Za-z0-9_-]{32,}(?![\w>])/g, ID)
}

/** 4. Addresses. */
function maskAddresses(line: string): string {
  return line.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, ADDRESS).replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, ADDRESS)
}

/** 5. Quoted text. An apostrophe inside a word ("couldn't") opens nothing. */
function maskQuotes(line: string): string {
  return line
    .replace(/"[^"\n]*"/g, `"${NAME}"`)
    .replace(/‘[^’\n]*’/g, `‘${NAME}’`)
    .replace(/“[^”\n]*”/g, `“${NAME}”`)
    .replace(/「[^」\n]*」/g, `「${NAME}」`)
    .replace(/(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu, `'${NAME}'`)
}

/** 6. The app's own install or build folder: the part before app.asar or out\main (…) goes. */
function maskAppPath(line: string): string {
  return line
    .replace(/(?:[A-Za-z]:|\\\\)[^\s"'()<>]*?app\.asar(?=[\\/])/g, APP)
    .replace(/(?:[A-Za-z]:|\\\\)[^\s"'()<>]*?(?=[\\/]out[\\/](?:main|preload|renderer)[\\/])/g, APP)
}

/** 7. Paths of this PC (and \\?\ long ones, UNC), to the end of the line: a name with spaces leaves nothing behind. */
function maskPcPaths(line: string): string {
  return line
    .replace(/(?:\\\\\?\\)?(?<![\w<])[A-Za-z]:[\\/](?=[^\s]).*$/, PATH)
    .replace(/\\\\[^\\\s]+\\.*$/, PATH)
}

/** 7. rclone paths of the remotes named (connection strings with options too), to the end of the line. */
function maskRemotePaths(line: string, remotes: readonly string[]): string {
  let out = line
  for (const r of remotes) {
    if (!r) continue
    out = out.replace(new RegExp(`(?<![\\w-])${escape(r)}(?:,\\S*?)?:(?=\\S).*$`), `${r}:${PATH}`)
  }
  return out
}

/** What follows `<path>: ` in rclone's (and the OS's) error text. */
const RCLONE_MESSAGE =
  /^(?:error reading (?:source|destination) directory|directory not found|object not found|is a directory|not a directory|file name too long|permission denied|access is denied|the system cannot find|no such file or directory|corrupted on transfer|not deleting|is not a regular file|failed to |couldn't |could not |can't |cannot |unable to |error )/i

/** Whether a piece of a line is the app's own text: placeholders, kept words, numbers, a time, the app's Hangul words. */
function appText(seg: string, vocab: ReadonlySet<string> | undefined): boolean {
  const tokens = seg.trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true
  return tokens.every((raw) => {
    const t = raw.replace(/^[([{"'‘“「]+|[)\]}"'’”」,.;!?]+$/g, '')
    if (t === '' || PLACEHOLDER.test(t) || /^\u0000\d+\u0000$/.test(t)) return true
    if (/^\d+(ms|s|개|번째)?$/.test(t) || /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(t)) return true
    const hangul = t.replace(/\d+/g, '')
    return /^[가-힣]+$/.test(hangul) && vocab?.has(hangul) === true
  })
}

/**
 * 7b. rclone-style error lines (review S7): after a log level (`ERROR : `) or a failed operation (`Failed to copy: `)
 * the whole rest of the line goes; and in `<path>: <rclone message>` the path goes, whatever words it has (an ASCII name
 * without a slash or an extension would pass rule 8).
 */
function maskRcloneLines(line: string, vocab: ReadonlySet<string> | undefined): string {
  const out = line
    .replace(/(\b(?:ERROR|NOTICE|WARNING|DEBUG|INFO)\s*:\s+)\S.*$/, `$1${PATH}`)
    .replace(
      /(\b(?:failed to|couldn't|could not|can't|cannot|unable to) (?:copy|move|delete|purge|mkdir|rmdir|list(?: directory)?|open(?: source object)?|read|stat|update|rename|set modification time|find|create)\b)(:\s+|\s+)\S.*$/i,
      `$1$2${PATH}`
    )
  const parts = out.split(': ')
  for (let i = 1; i < parts.length; i++) {
    if (!RCLONE_MESSAGE.test(parts[i])) continue
    const seg = parts[i - 1]
    if (RCLONE_MESSAGE.test(seg.trim()) || appText(seg, vocab)) continue
    if (i - 1 === 0) {
      // The head may start with the log's time: that stays.
      const time = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+/.exec(seg)?.[0] ?? ''
      const rest = seg.slice(time.length)
      parts[0] = appText(rest, vocab) ? seg : `${time}${PATH}`
    } else {
      parts[i - 1] = PATH
    }
  }
  return parts.join(': ')
}

const LEAD = /^[([{"'‘“「]+/
const TRAIL = /[)\]}"'’”」,.;:!?]+$/

/** 8. Words holding a slash or a backslash (vault paths), and words with a file extension. */
function maskWords(line: string): string {
  return line.replace(/\S+/g, (token) => {
    if (PLACEHOLDER.test(token) && !/[\\/]/.test(token.replace(PLACEHOLDER, ''))) return token
    const lead = LEAD.exec(token)?.[0] ?? ''
    const rest = token.slice(lead.length)
    const trail = TRAIL.exec(rest)?.[0] ?? ''
    const inner = rest.slice(0, rest.length - trail.length)
    if (inner === '') return token
    if (/[\\/]/.test(inner)) {
      // Kept: a slash alone ('3 / 5'), fractions and dates (3/5), Node's and Electron's own modules, the app's own files.
      if (/^[\\/]+$/.test(inner) || /^\d+([/\\]\d+)+$/.test(inner) || /^(node:|electron\/|<앱>)/.test(inner)) return token
      return `${lead}${PATH}${trail}`
    }
    if (/^.+\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(inner) && !/^\d+(\.\d+)*$/.test(inner)) return `${lead}${NAME}${trail}`
    return token
  })
}

/** 9. Letters that are no word of the app. */
function maskLetters(line: string, vocab: ReadonlySet<string> | undefined): string {
  return line.replace(/<(?:이름|경로|주소|숨김|id|앱)>|[\p{L}\p{M}]+/gu, (run) => {
    if (run.startsWith('<')) return run
    if (/^[\x00-\x7F]+$/.test(run)) return run
    // Hangul syllables only: one of the app's own words, or a name.
    if (/^[\uAC00-\uD7A3]+$/.test(run)) return vocab?.has(run) ? run : NAME
    // Hangul next to ASCII letters (e.g. 'X드라이브'): the Hangul part decides.
    const hangul = run.replace(/[A-Za-z]+/g, '')
    if (/^[\uAC00-\uD7A3]+$/.test(hangul) && vocab?.has(hangul)) return run
    return NAME
  })
}

/**
 * 10. A name with spaces (sandbox review FAIL 3: `ZZNAMEZZ 파일.txt` came out as `ZZNAMEZZ <이름>`). Within each
 * `: `-separated part, a run of words around a masked name or path that are not the app's own words (nor its
 * separators, nor another placeholder) becomes one placeholder: the words beside a masked piece are taken for the rest
 * of the same name. Plain English words next to a name go with it — a little less to read, nothing of the name left.
 */
function mergeNames(line: string, vocab: ReadonlySet<string> | undefined): string {
  return line
    .split(': ')
    .map((part) => mergePart(part, vocab))
    .join(': ')
}

type Kind = 'name' | 'free' | 'stop'

function kindOf(token: string, vocab: ReadonlySet<string> | undefined): Kind {
  if (token.includes(NAME) || token.includes(PATH)) return 'name'
  const core = token.replace(/^[([{"'‘“「]+|[)\]}"'’”」,.;:!?]+$/g, '')
  if (core === '' || !/[\p{L}\p{N}]/u.test(core)) return 'stop'
  if (PLACEHOLDER.test(core) || /\u0000\d+\u0000/.test(core)) return 'stop'
  // A bare number may be part of a name ('Trip 2024'); one with a unit, a time or a word of the app is not.
  if (/^\d+$/.test(core)) return 'free'
  return appText(core, vocab) ? 'stop' : 'free'
}

function mergePart(part: string, vocab: ReadonlySet<string> | undefined): string {
  if (!part.includes(NAME) && !part.includes(PATH)) return part
  const pieces = part.split(/(\s+)/)
  const kinds = pieces.map((p, i) => (i % 2 === 1 || p === '' ? null : kindOf(p, vocab)))
  const out: string[] = []
  let i = 0
  while (i < pieces.length) {
    const k = kinds[i]
    if (k === 'name' || k === 'free') {
      // The run of name and free words from here (spaces between them included).
      let j = i
      let hasName = false
      let last = i
      while (j < pieces.length) {
        const kj = kinds[j]
        if (j % 2 === 1 || pieces[j] === '') {
          j++
          continue
        }
        if (kj !== 'name' && kj !== 'free') break
        if (kj === 'name') hasName = true
        last = j
        j++
      }
      if (hasName && last > i) {
        const run = pieces.slice(i, last + 1).join('')
        const lead = /^[([{"'‘“「]+/.exec(pieces[i])?.[0] ?? ''
        const trail = /[)\]}"'’”」,.;:!?]+$/.exec(pieces[last])?.[0] ?? ''
        // Brackets that open or close inside the run belong to the name: only what stands outside it is kept.
        const placeholder = run.includes(PATH) ? PATH : NAME
        out.push(`${lead.replace(/[([{]/g, '')}${placeholder}${trail.replace(/[)\]}]/g, '')}`)
        i = last + 1
        continue
      }
      out.push(...pieces.slice(i, last + 1))
      i = last + 1
      continue
    }
    out.push(pieces[i])
    i++
  }
  return out.join('')
}

/** One line, masked as the head of this file says. */
export function maskLine(line: string, o: MaskOptions = {}): string {
  // Words kept as they are (IPC channel names) are set aside first, so no rule touches them.
  const kept: string[] = []
  let out = o.keepNames ? hideImages(line) : line
  for (const k of o.keep ?? []) {
    if (!k || !out.includes(k)) continue
    out = out.split(k).join(`\u0000${kept.length}\u0000`)
    kept.push(k)
  }
  if (!o.keepNames) {
    const names = [...(o.names ?? [])].filter((n) => n.length >= 3).sort((a, b) => b.length - a.length)
    for (const n of names) if (out.includes(n)) out = out.split(n).join(NAME)
    for (const [re, to] of TEMPLATES) out = out.replace(re, to)
  }
  out = maskSecrets(out)
  out = maskAddresses(out)
  if (!o.keepNames) out = maskQuotes(out)
  out = maskAppPath(out)
  out = maskPcPaths(out)
  if (!o.keepNames) {
    out = maskRemotePaths(out, o.remotes ?? [])
    out = maskRcloneLines(out, o.vocab)
    out = maskWords(out)
    out = maskLetters(out, o.vocab)
    out = mergeNames(out, o.vocab)
  }
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)] ?? '')
}

export function maskText(text: string, o: MaskOptions = {}): string {
  return text
    .split(/\r?\n/)
    .map((l) => maskLine(l, o))
    .join('\n')
}
