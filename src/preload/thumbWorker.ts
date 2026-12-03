// The loop of a thumbnail worker window (preload "worker mode"). Windows' createThumbnailFromPath stops the calling
// thread while it works, so it is only ever called here, in a hidden renderer of its own (never in main or the main window).
import type { ThumbDone, ThumbJob } from '../shared/thumbContract'
import { THUMB_MADE, THUMB_MAKE } from '../shared/thumbContract'

export function runThumbWorker(deps: {
  ipcRenderer: {
    on(channel: string, listener: (e: unknown, job: ThumbJob) => void): unknown
    send(channel: string, done: ThumbDone): void
  }
  nativeImage: {
    createThumbnailFromPath(
      path: string,
      size: { width: number; height: number }
    ): Promise<{ isEmpty(): boolean; toDataURL(): string }>
  }
}): void {
  deps.ipcRenderer.on(THUMB_MAKE, (_e, job) => {
    void (async () => {
      let url: string | null = null
      try {
        const img = await deps.nativeImage.createThumbnailFromPath(job.path, { width: job.px, height: job.px })
        url = img.isEmpty() ? null : img.toDataURL()
      } catch {
        url = null
      }
      deps.ipcRenderer.send(THUMB_MADE, { id: job.id, url })
    })()
  })
}
