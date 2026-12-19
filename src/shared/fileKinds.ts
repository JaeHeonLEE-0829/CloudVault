// What kind of file a name stands for, by its extension: the icon a list shows for it (v13 A4). `thumbKind`
// (vaultNames.ts) still decides which files get a thumbnail; every extension it knows has the same kind here.
import { EXECUTABLE_EXTENSIONS, FFMPEG_IMAGE_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, extensionOf } from './vaultNames'

export type FileKind = 'image' | 'video' | 'audio' | 'text' | 'document' | 'archive' | 'app' | 'unknown'
/** A file's kind, or a folder. */
export type EntryKind = FileKind | 'folder'

/**
 * Lower-cased extensions of each kind. An extension stands in one list only; `app` is looked at first. Left out on
 * purpose, because the same letters name two unlike things: 'ts' (a video stream, or source text) and 'key' (a
 * presentation, or a key file) show the plain file icon.
 */
export const KIND_EXTENSIONS: Readonly<Record<Exclude<FileKind, 'unknown'>, readonly string[]>> = {
  // Programs, installers, scripts and shortcuts Windows runs (the ones the app never opens), and their kin.
  app: [...EXECUTABLE_EXTENSIONS, 'apk', 'dll', 'sys', 'deb', 'rpm', 'app', 'ipa', 'pkg'],
  // v13.16: as wide as the iOS app's lists. The first two lists get a thumbnail; the rest (camera RAW, editors' own
  // files) only the icon.
  image: [
    ...IMAGE_EXTENSIONS,
    ...FFMPEG_IMAGE_EXTENSIONS,
    'heif', 'heics', 'icns', 'ai', 'raw', 'cr2', 'cr3', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'dng', 'orf', 'rw2', 'raf', 'pef', 'srw', 'erf',
    'clip', 'kra', 'xcf'
  ],
  video: [...VIDEO_EXTENSIONS],
  audio: [
    'mp3', 'wav', 'flac', 'aac', 'm4a', 'm4b', 'ogg', 'oga', 'opus', 'spx', 'wma', 'aiff', 'aif', 'caf', 'ape', 'mid', 'midi', 'amr', 'mka',
    'wv', 'tta', 'ac3', 'dts', 'mp2', 'mpc', 'ra', 'au', 'cue'
  ],
  document: [
    'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'hwp', 'hwpx', 'odt', 'ods', 'odp', 'rtf', 'epub', 'mobi', 'azw3', 'djvu', 'xps',
    'pages', 'numbers', 'one', 'pub', 'vsd', 'vsdx'
  ],
  archive: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'tbz2', 'xz', 'txz', 'zst', 'lz', 'lzma', 'lzh', 'cab', 'alz', 'egg', 'iso', 'img', 'dmg', 'vhd', 'vhdx'],
  text: [
    'txt', 'md', 'log', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'ini', 'cfg', 'conf', 'toml', 'nfo', 'srt', 'smi', 'ass', 'ssa', 'vtt', 'sub', 'lrc',
    'html', 'htm', 'css', 'scss', 'tsx', 'jsx', 'py', 'java', 'c', 'cpp', 'h', 'hpp', 'cs', 'go', 'rs', 'php', 'rb', 'sh', 'sql', 'lua', 'kt', 'swift'
  ]
}

/** In this order: the first list that holds the extension names the kind. */
const ORDER: readonly Exclude<FileKind, 'unknown'>[] = ['app', 'image', 'video', 'audio', 'document', 'archive', 'text']

const BY_EXTENSION: ReadonlyMap<string, FileKind> = (() => {
  const map = new Map<string, FileKind>()
  for (const kind of ORDER) for (const ext of KIND_EXTENSIONS[kind]) if (!map.has(ext)) map.set(ext, kind)
  return map
})()

/** The kind of a file by the text after its last '.', in any case; 'unknown' without one or for one no list holds. */
export function fileKind(name: string): FileKind {
  return BY_EXTENSION.get(extensionOf(name)) ?? 'unknown'
}

/** The kind of a list entry: a folder is a folder whatever its name. */
export function entryKind(entry: { name: string; isDir: boolean }): EntryKind {
  return entry.isDir ? 'folder' : fileKind(entry.name)
}

/** The Korean name of a kind, for a tooltip or a screen reader. */
export const KIND_LABEL: Readonly<Record<EntryKind, string>> = {
  folder: '폴더',
  image: '사진',
  video: '동영상',
  audio: '소리',
  text: '글',
  document: '문서',
  archive: '압축 파일',
  app: '프로그램',
  unknown: '파일'
}
