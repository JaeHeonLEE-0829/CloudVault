// v13.2 T4: thumbnails made at upload. The app's own uploads (transfer queue, right-click upload) hand over the PC file
// and its vault path when rclone reports a file as sent; a file copied onto the drive letter is handed over when the
// drive watcher reports it uploaded. Both are best effort and silent, never awaited by the transfer, and bounded: the
// service itself runs at most THUMB_UPLOAD_AT_ONCE of them, and this class holds at most `max` waiting for it.
import { thumbKind } from '../../shared/vaultNames'
import type { ThumbItem } from '../../shared/types'
import { DIRECT_MAX_BYTES } from './thumbRules'

/** Uploaded files handed to the service and not finished yet; more than this are left to the normal thumbnail reads. */
export const UPLOAD_PENDING_MAX = 200

export type FileStat = { size: number; mtime: Date }

export type UploadMakerDeps = {
  makeFromLocal: (item: ThumbItem, localPath: string) => Promise<boolean>
  makeFromDrive: (item: ThumbItem) => Promise<boolean>
  /** null when the file can not be looked at (gone, locked, the drive not answering). */
  stat: (path: string) => Promise<FileStat | null>
  /** The path of a vault path on the drive letter; null when it has no name there or the drive is not connected. */
  xPath: (vaultPath: string) => string | null
  max?: number
}

const nameOf = (vaultPath: string): string => vaultPath.slice(vaultPath.lastIndexOf('/') + 1)

/**
 * Whether a file of this name and size is worth making a thumbnail for at upload: a picture or video kind, and a
 * non-video only up to 48 MB (a bigger one is not read whole; videos go by Windows' shell on the PC copy, any size).
 */
export function thumbAtUpload(name: string, size: number): boolean {
  const kind = thumbKind(name)
  if (kind === null) return false
  if (kind === 'video') return true
  return size <= DIRECT_MAX_BYTES
}

export class UploadMaker {
  private pending = 0
  constructor(private readonly deps: UploadMakerDeps) {}

  /** Files handed over and not finished (for tests). */
  get inFlight(): number {
    return this.pending
  }

  /** An upload of the app's own: the PC file `local` was sent as `vault`. Returns at once. */
  fromTransfer(f: { local: string; vault: string }): void {
    if (typeof f.local !== 'string' || typeof f.vault !== 'string' || f.vault === '') return
    // The name alone decides first: no look at the file for a document.
    if (thumbKind(nameOf(f.vault)) === null) return
    this.start(async () => {
      const st = await this.deps.stat(f.local)
      if (!st || !thumbAtUpload(nameOf(f.vault), st.size)) return
      // The key is the file as it is on the PC now. Should it have changed since it was sent, the listing will not
      // match it and the picture is simply never used.
      await this.deps.makeFromLocal({ path: f.vault, size: st.size, modTime: st.mtime.toISOString() }, f.local)
    })
  }

  /** A file the drive just uploaded (copied onto the drive letter): made through the drive while rclone still holds it. */
  fromDrive(f: { path: string }): void {
    if (typeof f.path !== 'string' || thumbKind(nameOf(f.path)) === null) return
    const xp = this.deps.xPath(f.path)
    if (xp === null) return
    this.start(async () => {
      // The modified time is the file's own (the watcher's `at` is the time of the upload and would not match the listing).
      const st = await this.deps.stat(xp)
      if (!st || !thumbAtUpload(nameOf(f.path), st.size)) return
      await this.deps.makeFromDrive({ path: f.path, size: st.size, modTime: st.mtime.toISOString() })
    })
  }

  private start(job: () => Promise<void>): void {
    if (this.pending >= (this.deps.max ?? UPLOAD_PENDING_MAX)) return
    this.pending++
    void job()
      .catch(() => undefined)
      .finally(() => {
        this.pending--
      })
  }
}
