// rclone's list of files in flight, as the screens show it.
import type { TransferStats } from '../../shared/types'

/**
 * A file's progress is the bytes sent over the file's own size. An encrypted upload is a little bigger than
 * the file (a header, and a tag for every 64 KiB), so rclone reports small files at up to about 101%.
 */
export function transferringOf(s: any): TransferStats['transferring'] {
  return (s?.transferring ?? []).map((t: any) => ({
    name: t.name,
    percentage: Math.min(100, t.percentage ?? 0),
    speed: t.speed ?? 0,
    size: t.size ?? 0
  }))
}
