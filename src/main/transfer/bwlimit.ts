import type { RcCaller } from '../rclone/client'

export interface BwLimits {
  uploadMBps?: number
  downloadMBps?: number
}

function side(mbps: number | undefined): string {
  return typeof mbps === 'number' && Number.isFinite(mbps) && mbps > 0 ? `${mbps}M` : 'off'
}

/** rclone rate string "UPLOAD:DOWNLOAD"; 0, negative, missing or NaN means no limit. */
export function bwlimitRate(l: BwLimits): string {
  const up = side(l.uploadMBps)
  const down = side(l.downloadMBps)
  return up === 'off' && down === 'off' ? 'off' : `${up}:${down}`
}

/** The limits that apply now: the saved numbers while the limit is on (missing = on), none while it is off. */
export function effectiveLimits(s: { limits: BwLimits; limitsOn?: boolean }): BwLimits {
  return s.limitsOn === false ? {} : s.limits
}

export async function applyBwLimit(rc: RcCaller, l: BwLimits): Promise<void> {
  await rc('core/bwlimit', { rate: bwlimitRate(l) })
}
