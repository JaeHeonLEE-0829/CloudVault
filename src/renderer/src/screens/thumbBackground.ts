// v13.2 T3: the rest of the open folder, asked for as background work. Pure rules; the hook sends the list once per
// folder / sort order / tile size (not at every scroll tick) and the main process keeps its order.
import type { DirEntry, ThumbItem } from '../../../shared/types'
import { thumbAskable, thumbKey } from './browserView'

/** The most files one background list names (the main process cuts at the same number: THUMB_BACKGROUND_MAX in index.ts). */
export const THUMB_BACKGROUND_MAX = 30_000

/** A list of the same folder is not sent again sooner than this (a listing that changes while files arrive). */
export const BG_RESEND_GAP_MS = 4000

/**
 * The indexes 0…count-1 outside the viewport [lo, hi) from the viewport outward: the nearest one after it, the nearest
 * one before it, the second after, the second before, … When one side is used up the other goes on.
 */
export function outwardOrder(count: number, lo: number, hi: number): number[] {
  const start = Math.max(0, Math.min(lo, count))
  const end = Math.max(start, Math.min(hi, count))
  const out: number[] = []
  let after = end
  let before = start - 1
  while (after < count || before >= 0) {
    if (after < count) out.push(after++)
    if (before >= 0) out.push(before--)
  }
  return out
}

/**
 * The background list: every askable file of the folder outside the viewport [lo, hi) and not yet answered, from the
 * viewport outward, at most THUMB_BACKGROUND_MAX. `mounted`: whether the drive is connected (as in thumbWants).
 */
export function backgroundWants(
  all: readonly DirEntry[],
  range: readonly [number, number],
  known: ReadonlyMap<string, string | null>,
  css: number,
  mounted: boolean,
  max: number = THUMB_BACKGROUND_MAX
): ThumbItem[] {
  const out: ThumbItem[] = []
  for (const i of outwardOrder(all.length, range[0], range[1])) {
    const e = all[i]
    if (!thumbAskable(e, mounted) || known.has(thumbKey(e, css))) continue
    out.push({ path: e.path, size: e.size, modTime: e.modTime })
    if (out.length >= max) break
  }
  return out
}

/**
 * A short fingerprint of the order of the list (its length and a hash of the paths in order), so that the list is sent
 * again when its files or their order change and not when only the view scrolls. '' for an empty list.
 */
export function orderSignature(all: readonly { path: string }[]): string {
  if (all.length === 0) return ''
  let h = 2166136261
  for (const e of all) {
    const p = e.path
    for (let i = 0; i < p.length; i++) h = Math.imul(h ^ p.charCodeAt(i), 16777619)
    h = Math.imul(h ^ 47, 16777619)
  }
  return `${all.length}:${(h >>> 0).toString(36)}`
}

/** What the list sent last (the same folder and tile) and the list now say about sending it again. */
export type BackgroundSent = { key: string; at: number } | null

/**
 * Whether a background list has to go with the next want, and how long to hold it back: `key` names the list now
 * (folder, tile, mounted, order signature). Nothing sent yet or another key: send it (a key that changed after a send
 * waits for BG_RESEND_GAP_MS since that send). The same key: nothing.
 */
export function backgroundPlan(sent: BackgroundSent, key: string, now: number, gap: number = BG_RESEND_GAP_MS): { send: boolean; waitMs: number } {
  if (sent === null) return { send: true, waitMs: 0 }
  if (sent.key === key) return { send: false, waitMs: 0 }
  return { send: true, waitMs: Math.max(0, gap - (now - sent.at)) }
}
