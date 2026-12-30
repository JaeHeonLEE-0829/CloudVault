// UI preferences: the values, their validation, and the native menu point at a zoom. Pure; used by main and renderer.
import { RECENT_DEFAULT, RECENT_MAX, RECENT_MIN } from './recentSearches'

export type ThemeChoice = 'system' | 'light' | 'dark'
export type ListFont = 'small' | 'normal' | 'large'
export type ViewMode = 'list' | 'icons'
export type IconSize = 'medium' | 'large' | 'xlarge'
/** The hover preview as v13 stored it. v13.1 keeps writing it (off, or the nearer of normal / large to `previewPx`) so that v13 can still read the file; `previewPx` is the real size. */
export type PreviewSize = 'off' | 'normal' | 'large'
/** What the vault list is ordered by (folders always come first), and which way. One choice for every folder. */
export type SortKey = 'name' | 'modTime' | 'type' | 'size'
export type SortDir = 'asc' | 'desc'
/** v13.10 B: what the vault list is grouped by (분류), as Windows Explorer; 'none' is the plain list. One choice for the vault screen as a whole. */
export type GroupKey = 'none' | 'name' | 'modTime' | 'type' | 'size'
/** How much of the PC and of Google's allowance transfers may use (v13 B3): 보통 / 빠르게 / 최대. */
export type PerfLevel = 'normal' | 'fast' | 'max'
/** Files whose name and size are the same and only the date differs (v13 B3): ask when there are many, always compare the content, or always take them for the same file. */
export type DateOnlyChoice = 'ask' | 'compare' | 'same'
export type UiPrefs = {
  theme: ThemeChoice
  /** Screen size in percent, one of ZOOM_CHOICES. */
  zoom: number
  listFont: ListFont
  view: ViewMode
  iconSize: IconSize
  preview: PreviewSize
  /** The hover preview's size in css px, PREVIEW_MIN_PX … PREVIEW_MAX_PX (v13.1 A1); kept while the preview is off. */
  previewPx: number
  /** How long a delete can be undone (deletes only), one of UNDO_CHOICES. */
  undoSeconds: number
  /** Where downloads go without asking; set only by the folder dialog in main. */
  downloadDir: string | null
  sortKey: SortKey
  sortDir: SortDir
  /**
   * v13.32: whether the vault shows pictures of its files at all. Off: every list, tile and favourite shows its kind's
   * icon, nothing is read or made, and the hover preview (which needs the thumbnail under the pointer) does not show.
   */
  thumbnails: boolean
  /** Whether a folder's tile (large-icon view) shows the first pictures inside it. */
  folderPreviews: boolean
  perf: PerfLevel
  dateOnly: DateOnlyChoice
  /** Whether the upload dialogs open where the last upload was picked, and the right-click picker at the last vault folder. */
  rememberUploadPlace: boolean
  /** How much room the thumbnails kept on this PC may take, in GB (v13.2), one of THUMB_STORE_GB_CHOICES. */
  thumbStoreGB: number
  /** v13.10 B: the grouping of the vault list (folder view and search results) and the order of its groups. */
  groupKey: GroupKey
  groupDir: SortDir
  /**
   * v13.10 C: whether searches are remembered and how many (RECENT_MIN … RECENT_MAX). The list itself is not a
   * preference: main keeps it in recent-searches.json, out of settings.json and so out of the backups (recentStore.ts).
   */
  searchHistory: boolean
  recentMax: number
  /**
   * v13.11: the notes on the vault screen that say something went into the transfer list ('… 전송 목록에 넣었습니다')
   * close by themselves after noteSeconds (one of NOTE_CHOICES) while noteAutoHide is on.
   */
  noteAutoHide: boolean
  noteSeconds: number
}

export const SORT_KEYS: readonly SortKey[] = ['name', 'modTime', 'type', 'size']
export const SORT_DIRS: readonly SortDir[] = ['asc', 'desc']
export const GROUP_KEYS: readonly GroupKey[] = ['name', 'modTime', 'type', 'size', 'none']
export const PERF_LEVELS: readonly PerfLevel[] = ['normal', 'fast', 'max']
export const DATE_ONLY_CHOICES: readonly DateOnlyChoice[] = ['ask', 'compare', 'same']
export const ZOOM_CHOICES = [90, 100, 110, 125, 150] as const
/** The room the stored thumbnails may take (설정 > 보관함 > 썸네일), in GB. */
export const THUMB_STORE_GB_CHOICES = [1, 2, 4, 8] as const
export const thumbStoreBytes = (gb: number): number => gb * 1024 * 1024 * 1024
export const UNDO_CHOICES = [5, 10, 20, 30] as const
/** v13.11: how long a transfer note on the vault screen stays (설정 > 보관함). */
export const NOTE_CHOICES = [5, 10, 20, 30] as const
export const LIST_FONT_PX: Record<ListFont, number> = { small: 13, normal: 14, large: 16 }
export const ICON_SIZE_PX: Record<IconSize, number> = { medium: 96, large: 128, xlarge: 192 }
export const PREVIEW_PX: Record<PreviewSize, number> = { off: 0, normal: 256, large: 384 }
export const PREVIEW_MIN_PX = 200
export const PREVIEW_MAX_PX = 1000
export const PREVIEW_STEP_PX = 8
/** The four size buttons of 설정 (보통 · 크게 · 더 크게 · 아주 크게). */
export const PREVIEW_PRESETS: readonly number[] = [256, 384, 512, 768]
/** The sizes thumbnails are made at for a preview; a preview of another size scales the next bigger one down. */
export const PREVIEW_BUCKETS: readonly number[] = [256, 384, 512, 768, 1024]

/** The smallest bucket that is at least `css` (the biggest for anything above). */
export function previewBucket(css: number): number {
  return PREVIEW_BUCKETS.find((b) => b >= css) ?? PREVIEW_BUCKETS[PREVIEW_BUCKETS.length - 1]
}

/** v13.3 P1: the long side of the big stored picture, made for previews that need more than the 512 px master. */
export const BIG_PREVIEW_PX = 1024

/**
 * The device pixels a hover preview of `css` css px needs on a display of `scale` (devicePixelRatio, the zoom included):
 * its bucket × the scale (clamped to 1…4), at most BIG_PREVIEW_PX. 0 when the preview is off. 768 css at 125 % → 960.
 */
export function previewNeedPx(css: number, scale: number): number {
  if (!(css > 0)) return 0
  const s = Number.isFinite(scale) ? Math.min(4, Math.max(1, scale)) : 1
  return Math.min(BIG_PREVIEW_PX, Math.round(previewBucket(css) * s))
}

/** A slider value → a whole step inside the range; null when it is not a finite number. */
export function clampPreviewPx(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const snapped = Math.round(v / PREVIEW_STEP_PX) * PREVIEW_STEP_PX
  return Math.min(PREVIEW_MAX_PX, Math.max(PREVIEW_MIN_PX, snapped))
}

/** What v13 gets to read for `px`: the nearer of its two sizes (256 / 384). */
export const legacyPreview = (px: number): 'normal' | 'large' => (px <= 320 ? 'normal' : 'large')

/** The css size of the hover preview now; 0 = off (also while the thumbnails are off: it grows out of one). */
export const previewCssOf = (p: Pick<UiPrefs, 'preview' | 'previewPx' | 'thumbnails'>): number =>
  p.preview === 'off' || !p.thumbnails ? 0 : p.previewPx

/** v13.32: no picture of a vault file anywhere (`--previews-off`, a PC others can see). */
export const PREVIEWS_OFF: Partial<UiPrefs> = { thumbnails: false, folderPreviews: false, preview: 'off' }

export const DEFAULT_UI_PREFS: UiPrefs = {
  theme: 'system',
  zoom: 100,
  listFont: 'normal',
  view: 'list',
  iconSize: 'large',
  preview: 'normal',
  previewPx: 256,
  undoSeconds: 10,
  downloadDir: null,
  sortKey: 'name',
  sortDir: 'asc',
  thumbnails: true,
  folderPreviews: true,
  perf: 'fast',
  dateOnly: 'compare',
  rememberUploadPlace: true,
  thumbStoreGB: 2,
  groupKey: 'none',
  groupDir: 'asc',
  searchHistory: true,
  recentMax: RECENT_DEFAULT,
  noteAutoHide: true,
  noteSeconds: 10
}

const THEMES: readonly string[] = ['system', 'light', 'dark']
const LIST_FONTS: readonly string[] = Object.keys(LIST_FONT_PX)
const VIEWS: readonly string[] = ['list', 'icons']
const ICON_SIZES: readonly string[] = Object.keys(ICON_SIZE_PX)
const PREVIEWS: readonly string[] = Object.keys(PREVIEW_PX)

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const oneOf = <T extends string>(allowed: readonly string[], v: unknown): v is T => typeof v === 'string' && allowed.includes(v)
const numOf = (allowed: readonly number[], v: unknown): v is number => typeof v === 'number' && allowed.includes(v)

/** Known keys with allowed values only; anything else keeps `current`. `downloadDir` from a patch may only be null. */
export function mergeUiPrefs(current: UiPrefs, patch: unknown): UiPrefs {
  const next: UiPrefs = { ...current }
  if (!isRecord(patch)) return next
  if (oneOf<ThemeChoice>(THEMES, patch.theme)) next.theme = patch.theme
  if (numOf(ZOOM_CHOICES, patch.zoom)) next.zoom = patch.zoom
  if (oneOf<ListFont>(LIST_FONTS, patch.listFont)) next.listFont = patch.listFont
  if (oneOf<ViewMode>(VIEWS, patch.view)) next.view = patch.view
  if (oneOf<IconSize>(ICON_SIZES, patch.iconSize)) next.iconSize = patch.iconSize
  if (oneOf<PreviewSize>(PREVIEWS, patch.preview)) {
    next.preview = patch.preview
    // A bare v13 value carries its own size.
    if (patch.preview !== 'off') next.previewPx = PREVIEW_PX[patch.preview]
  }
  const px = clampPreviewPx(patch.previewPx)
  if (px !== null) next.previewPx = px
  // The value v13 reads follows the size (so that a settings file written here still starts v13).
  if (next.preview !== 'off') next.preview = legacyPreview(next.previewPx)
  if (numOf(UNDO_CHOICES, patch.undoSeconds)) next.undoSeconds = patch.undoSeconds
  if (patch.downloadDir === null) next.downloadDir = null
  if (oneOf<SortKey>(SORT_KEYS, patch.sortKey)) next.sortKey = patch.sortKey
  if (oneOf<SortDir>(SORT_DIRS, patch.sortDir)) next.sortDir = patch.sortDir
  if (typeof patch.thumbnails === 'boolean') next.thumbnails = patch.thumbnails
  if (typeof patch.folderPreviews === 'boolean') next.folderPreviews = patch.folderPreviews
  if (oneOf<PerfLevel>(PERF_LEVELS, patch.perf)) next.perf = patch.perf
  if (oneOf<DateOnlyChoice>(DATE_ONLY_CHOICES, patch.dateOnly)) next.dateOnly = patch.dateOnly
  if (typeof patch.rememberUploadPlace === 'boolean') next.rememberUploadPlace = patch.rememberUploadPlace
  if (numOf(THUMB_STORE_GB_CHOICES, patch.thumbStoreGB)) next.thumbStoreGB = patch.thumbStoreGB
  if (oneOf<GroupKey>(GROUP_KEYS, patch.groupKey)) next.groupKey = patch.groupKey
  if (oneOf<SortDir>(SORT_DIRS, patch.groupDir)) next.groupDir = patch.groupDir
  if (typeof patch.searchHistory === 'boolean') next.searchHistory = patch.searchHistory
  if (typeof patch.recentMax === 'number' && Number.isInteger(patch.recentMax) && patch.recentMax >= RECENT_MIN && patch.recentMax <= RECENT_MAX) {
    next.recentMax = patch.recentMax
  }
  if (typeof patch.noteAutoHide === 'boolean') next.noteAutoHide = patch.noteAutoHide
  if (numOf(NOTE_CHOICES, patch.noteSeconds)) next.noteSeconds = patch.noteSeconds
  return next
}

/** Prefs as stored (possibly partial or from an older version) → complete prefs (stored downloadDir kept if a non-empty string). */
export function uiPrefsOf(stored: unknown): UiPrefs {
  let source = stored
  // A file v13 touched after v13.1 wrote it: when its `preview` no longer matches the stored size, v13's value wins.
  if (isRecord(stored) && (stored.preview === 'normal' || stored.preview === 'large')) {
    const px = clampPreviewPx(stored.previewPx)
    if (px !== null && legacyPreview(px) !== stored.preview) source = { ...stored, previewPx: undefined }
  }
  const base = mergeUiPrefs(DEFAULT_UI_PREFS, source)
  if (isRecord(stored) && typeof stored.downloadDir === 'string' && stored.downloadDir !== '') base.downloadDir = stored.downloadDir
  return base
}

/** Native menu point in window DIPs from CSS px at a zoom percent. */
export function menuPoint(x: number, y: number, zoom: number): { x: number; y: number } {
  const f = zoom / 100
  return { x: Math.round(x * f), y: Math.round(y * f) }
}
