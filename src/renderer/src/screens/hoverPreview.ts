// The hover preview's timing (v13.3 P1), apart from the screen so that it can be tested with a fake clock:
// - after SHARP_AFTER_MS of rest - no movement of the pointer (review M1: movement inside the item starts the rest
//   again) - the sharp picture is asked for (of a folder: all its pictures, up to four, at once); a pointer that keeps
//   moving starts no read, and when it leaves an item what was asked for and has not started is dropped (main also
//   drops it when another item's request comes: one hover's reads at most wait to start);
// - after HOVER_MS the best stored picture shows at once (memory or disk, no Drive read), and the sharp one replaces it
//   in place when it arrives (a failed or given-up sharp one leaves the first). Without any stored picture the sharp
//   one shows when it comes;
// - the wheel over a folder's preview shows the next picture at once in the same way.
import type { ThumbItem } from '../../../shared/types'
import { HOVER_MS, SHARP_AFTER_MS } from './browserView'

export type HoverShow = {
  url: string
  /** Which picture of the hover (a folder's: 0…3) and how many it has. */
  index: number
  count: number
  /** The same picture as shown now, sharper: it takes the place of the one shown (same box). */
  replace: boolean
  /** The picture's own size (from decoding it), for the box. */
  width: number
  height: number
}

export type HoverDeps = {
  /** The best picture of an item stored now (never a read); `sharp`: it already is the one the preview needs. */
  stored(item: ThumbItem): Promise<{ url: string | null; sharp: boolean }>
  /** The sharp picture (may read the file); the calls of one hover share `group`. */
  sharp(item: ThumbItem, group: number): Promise<string | null>
  /** The pointer left while a sharp request was unanswered: what has not started is dropped. */
  drop(): void
  /** Decodes a picture before it is shown (no blank frame); its size, or null when it can not be shown. */
  ready(url: string): Promise<{ width: number; height: number } | null>
  show(s: HoverShow): void
}

type Visit = {
  id: number
  items: readonly ThumbItem[]
  /** The sharp requests, by picture, once asked; and their answers. */
  asked: Map<number, Promise<string | null>>
  answered: Map<number, string | null>
  /** Sharp requests not answered yet. */
  open: number
  /** The picture shown, and whether it is the sharp one. */
  index: number | null
  sharpShown: boolean
  /** Bumped by every wheel step: an older step's late answer is not shown. */
  step: number
  /** The rest time came: the sharp requests went out; the showing began. */
  askedAll: boolean
  showing: boolean
}

/** A movement of the pointer smaller than this (css px, either way) from where it came to rest is still rest. */
export const MOVE_PX = 3

/** Decodes a picture (a data URL) before it is shown, so that a swap never shows a blank frame; its own size, or null. */
export function decodedSize(url: string): Promise<{ width: number; height: number } | null> {
  const img = new Image()
  img.src = url
  return img.decode().then(
    () => ({ width: img.naturalWidth, height: img.naturalHeight }),
    () => null
  )
}

export class HoverPreview {
  /** Visit numbers are the hovers' groups in main: they start where an earlier screen's could not have reached. */
  private visits = Date.now() % 1_000_000_000
  private cur: Visit | null = null
  private timers: ReturnType<typeof setTimeout>[] = []

  /** Where the pointer came to rest (a movement of less than MOVE_PX from it is still rest). */
  private restAt: { x: number; y: number } | null = null

  constructor(private readonly deps: HoverDeps) {}

  /**
   * The pointer came onto an item (`items`: its picture, or a folder's pictures) at `at`; what was shown before is
   * gone. Nothing is asked for until it rests there (review M1): see moved().
   */
  enter(items: readonly ThumbItem[], at?: { x: number; y: number }): void {
    this.leave()
    if (items.length === 0) return
    const v: Visit = {
      id: ++this.visits,
      items,
      asked: new Map(),
      answered: new Map(),
      open: 0,
      index: null,
      sharpShown: false,
      step: 0,
      askedAll: false,
      showing: false
    }
    this.cur = v
    this.restAt = at ?? null
    this.arm(v)
  }

  /**
   * The pointer moved over the item (review M1): the rest begins again - the sharp request (a whole-file read, of a
   * folder four) waits for SHARP_AFTER_MS without movement, the picture for HOVER_MS. Once both happened, nothing changes.
   */
  moved(x: number, y: number): void {
    const v = this.cur
    if (v === null) return
    const r = this.restAt
    if (r !== null && Math.abs(x - r.x) < MOVE_PX && Math.abs(y - r.y) < MOVE_PX) return
    this.restAt = { x, y }
    if (v.askedAll && v.showing) return
    this.arm(v)
  }

  /** The rest timers of a visit, from now: the sharp request and the showing, each until it has happened. */
  private arm(v: Visit): void {
    for (const t of this.timers) clearTimeout(t)
    this.timers = []
    if (!v.askedAll) this.timers.push(setTimeout(() => this.askAll(v), SHARP_AFTER_MS))
    if (!v.showing)
      this.timers.push(
        setTimeout(() => {
          v.showing = true
          void this.showFrom(v, 0, 1, v.step)
        }, HOVER_MS)
      )
  }

  /** The pointer left (or the preview closes): nothing more shows, and unanswered sharp requests are dropped. */
  leave(): void {
    for (const t of this.timers) clearTimeout(t)
    this.timers = []
    const v = this.cur
    this.cur = null
    if (v !== null && v.open > 0) this.deps.drop()
  }

  /** The visit now (for the screen: an answer of an older one is not shown). */
  get visit(): number | null {
    return this.cur?.id ?? null
  }

  /**
   * A wheel step over a folder's preview: the next (or previous) picture that has one, at once, going round (after the
   * last the first, before the first the last; v13.8). 'none' when no other picture has one (the screen leaves the shown
   * one as it is); 'busy' before the first picture shows.
   */
  async step(dir: 1 | -1): Promise<'shown' | 'none' | 'busy'> {
    const v = this.cur
    if (v === null || v.index === null) return 'busy'
    const step = ++v.step
    return (await this.showFrom(v, v.index + dir, dir, step, true)) ? 'shown' : this.cur === v && v.step === step ? 'none' : 'busy'
  }

  private live(v: Visit, step: number): boolean {
    return this.cur === v && v.step === step
  }

  private askAll(v: Visit): void {
    if (this.cur !== v) return
    v.askedAll = true
    v.items.forEach((_, i) => this.ask(v, i))
  }

  /** The sharp request of picture `i` (once per visit); when it comes it takes the place of the stored one shown. */
  private ask(v: Visit, i: number): Promise<string | null> {
    const had = v.asked.get(i)
    if (had) return had
    v.open++
    const p = this.deps.sharp(v.items[i], v.id).then(
      (url) => url,
      () => null
    )
    v.asked.set(i, p)
    void p.then((url) => {
      v.open--
      v.answered.set(i, url)
      if (url !== null) void this.replace(v, i, url)
    })
    return p
  }

  /** The sharp picture `i` takes the place of the stored one shown (same box), if that one still shows. */
  private async replace(v: Visit, i: number, url: string): Promise<void> {
    if (this.cur !== v || v.index !== i || v.sharpShown) return
    const dims = await this.deps.ready(url)
    if (dims === null || this.cur !== v || v.index !== i || v.sharpShown) return
    v.sharpShown = true
    this.deps.show({ url, index: i, count: v.items.length, replace: true, ...dims })
  }

  /** Shows the first picture from `from` on (in the direction `dir`) that has one. False when none has. */
  private async showFrom(v: Visit, from: number, dir: 1 | -1, step: number, round = false): Promise<boolean> {
    const n = v.items.length
    // Going round: every other picture once, from `from` on; else from `from` to the end.
    const total = round ? n - 1 : n
    for (let k = 0; k < total; k++) {
      const i = round ? (((from + k * dir) % n) + n) % n : from + k * dir
      if (i < 0 || i >= n) break
      if (!this.live(v, step)) return false
      // The sharp one already came: shown as it is.
      const sharp = v.answered.get(i)
      if (typeof sharp === 'string' && (await this.put(v, step, i, sharp, true))) return true
      const stored = await this.deps.stored(v.items[i]).catch(() => ({ url: null, sharp: false }))
      if (!this.live(v, step)) return false
      if (stored.url !== null && (await this.put(v, step, i, stored.url, stored.sharp))) {
        // Not sharp yet: the sharp request (asked now if the rest time had not come to it) replaces it when it comes.
        if (!stored.sharp) void this.ask(v, i)
        return true
      }
      // Nothing stored: wait for the sharp one.
      const url = await this.ask(v, i)
      if (!this.live(v, step)) return false
      if (url !== null && (await this.put(v, step, i, url, true))) return true
    }
    return false
  }

  /** Shows picture `i` (a new one: its own box). False when it can not be shown. */
  private async put(v: Visit, step: number, i: number, url: string, sharp: boolean): Promise<boolean> {
    const dims = await this.deps.ready(url)
    if (dims === null || !this.live(v, step)) return false
    // The sharp one may have come and been shown meanwhile: the stored one does not take its place.
    if (v.index === i && v.sharpShown) return true
    v.index = i
    v.sharpShown = sharp
    this.deps.show({ url, index: i, count: v.items.length, replace: false, ...dims })
    // The sharp one came while this one was being decoded: it takes its place now.
    const came = v.answered.get(i)
    if (!sharp && typeof came === 'string') void this.replace(v, i, came)
    return true
  }
}
