// The loop of a thumbnail worker window (preload "worker mode"). Windows' createThumbnailFromPath stops the calling
// thread while it works, so it is only ever called here, in a hidden renderer of its own (never in main or the main
// window). v13.2: the same windows also decode picture files main read straight from rclone (THUMB_DECODE); either
// way the answer is the stored pictures (thumbEncode.ts). A worker gets paths or bytes, never a URL or a credential.
import type { DecodeJob, Picture, ThumbDone, ThumbJob } from '../shared/thumbContract'
import { THUMB_DECODE, THUMB_MADE, THUMB_MAKE } from '../shared/thumbContract'
import { encodePictures } from './thumbEncode'

type Encode = (blob: Blob, sizes: readonly number[], quality: number, maxPixels?: number) => Promise<Picture[]>

export function runThumbWorker(deps: {
  ipcRenderer: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a ThumbJob or a DecodeJob, by the channel
    on(channel: string, listener: (e: unknown, job: any) => void): unknown
    send(channel: string, done: ThumbDone): void
  }
  nativeImage: {
    createThumbnailFromPath(path: string, size: { width: number; height: number }): Promise<{ isEmpty(): boolean; toPNG(): Uint8Array }>
  }
  /** Tests give their own; the window uses Chromium's decoder and canvas. */
  encode?: Encode
}): void {
  const encode = deps.encode ?? encodePictures
  const send = (done: ThumbDone): void => deps.ipcRenderer.send(THUMB_MADE, done)

  deps.ipcRenderer.on(THUMB_MAKE, (_e, job: ThumbJob) => {
    void (async () => {
      let png: Uint8Array | null = null
      try {
        const max = Math.max(...job.sizes)
        const img = await deps.nativeImage.createThumbnailFromPath(job.path, { width: max, height: max })
        png = img.isEmpty() ? null : img.toPNG()
      } catch {
        // Windows failing is not Windows having none: a video of the drive often fails once ("Failed to get thumbnail
        // from local thumbnail cache reference") and works the next time, so main may try again.
        return send({ id: job.id, pictures: null, error: true })
      }
      if (png === null || png.length === 0) return send({ id: job.id, pictures: null })
      try {
        send({ id: job.id, pictures: await encode(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }), job.sizes, job.quality) })
      } catch {
        send({ id: job.id, pictures: null, error: true })
      }
    })()
  })

  deps.ipcRenderer.on(THUMB_DECODE, (_e, job: DecodeJob) => {
    void (async () => {
      try {
        const blob = new Blob([job.bytes as Uint8Array<ArrayBuffer>], { type: job.type })
        send({ id: job.id, pictures: await encode(blob, job.sizes, job.quality, job.maxPixels) })
      } catch {
        // Not decodable here (a kind or variant Chromium does not read): main tries the Windows way.
        send({ id: job.id, pictures: null })
      }
    })()
  })
}
