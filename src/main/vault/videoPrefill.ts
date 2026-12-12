// v13.14: video thumbnails made ahead for the whole vault, so that a folder of videos shows them at once when opened
// (made on demand they came at ~2.4 a second: a folder of 200 still waited a minute). It goes through the videos of the
// name index, folder by folder, and asks the thumbnail service for each (ThumbnailService.prefillVideo): what the disk
// has costs nothing, the rest is made in the lowest lane (after the screen, within the background's share, not during a
// transfer or a bin run, stopped with the others when Google refuses). Then again every PREFILL_AGAIN_MS for new ones.
import type { ThumbItem } from '../../shared/types'

export const PREFILL_AT_ONCE = 8
/** The first pass waits this long after the start (the screen's first folder comes first). */
export const PREFILL_START_MS = 60_000
/** Without an index or ffmpeg/rclone: looked at again after this long. */
export const PREFILL_WAIT_MS = 30_000
/** A new pass (videos added since) after this long. */
export const PREFILL_AGAIN_MS = 30 * 60_000
/** The share of the thumbnail store's limit the prefill fills at most. */
export const PREFILL_STORE_SHARE = 0.8

export type PrefillDeps = {
  /** Every video of the vault now (empty while there is no index). */
  videos: () => ThumbItem[]
  /** ffmpeg and rclone's ranged reads can be used now. */
  ready: () => boolean
  /** True when the video's pictures are on the disk (already, or made now). */
  make: (item: ThumbItem) => Promise<boolean>
  /**
   * The thumbnail store has room for more (under PREFILL_STORE_SHARE of its limit, the disk not low): past it the pass
   * stops, else what it adds would push older pictures out and the next pass would make them again.
   */
  room: () => Promise<boolean>
  log: (line: string) => void
  atOnce?: number
  startMs?: number
  waitMs?: number
  againMs?: number
}

export function startVideoPrefill(d: PrefillDeps): { stop: () => void } {
  let stopped = false
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(() => {
        timers.delete(t)
        resolve()
      }, ms)
      ;(t as { unref?: () => void }).unref?.()
      timers.add(t)
    })
  const waitMs = d.waitMs ?? PREFILL_WAIT_MS

  async function pass(list: ThumbItem[]): Promise<void> {
    const t0 = Date.now()
    let next = 0
    let ok = 0
    let failed = 0
    let full = false
    const worker = async (): Promise<void> => {
      while (!stopped && !full && next < list.length) {
        if (!d.ready()) {
          await sleep(waitMs)
          continue
        }
        let room = false
        try {
          room = await d.room()
        } catch {
          room = false
        }
        if (!room) {
          full = true
          break
        }
        const item = list[next++]
        let done = false
        try {
          done = await d.make(item)
        } catch {
          done = false
        }
        if (done) ok++
        else failed++
      }
    }
    await Promise.all(Array.from({ length: d.atOnce ?? PREFILL_AT_ONCE }, worker))
    if (stopped) return
    const why = full ? ', 썸네일 저장 공간 한도에 가까워 멈춤' : ''
    d.log(`동영상 썸네일 미리 만들기: ${list.length}개 중 ${ok}개 준비됨, ${failed}개 못 만듦${why} (${Math.round((Date.now() - t0) / 1000)}초)`)
  }

  void (async () => {
    await sleep(d.startMs ?? PREFILL_START_MS)
    while (!stopped) {
      const list = d.videos()
      if (list.length === 0) {
        await sleep(waitMs)
        continue
      }
      await pass(list)
      await sleep(d.againMs ?? PREFILL_AGAIN_MS)
    }
  })()

  return {
    stop() {
      stopped = true
      for (const t of timers) clearTimeout(t)
      timers.clear()
    }
  }
}
