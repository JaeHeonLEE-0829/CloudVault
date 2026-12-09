// The Drive connection's own OAuth client and sign-in, read out of the rclone config for drive/api.ts (v13 bundle C).
// The same three values setup.ts reads for the question whether the sign-in runs out (its helpers are not exported, so
// the few lines are repeated here). Nothing read here is logged or returned to a window.
import type { RcCaller } from '../rclone/client'
import type { DriveCreds } from './api'

/** The three values of a Drive remote's config section, or null when it has no client of its own or no sign-in to refresh. */
export function driveCredsOf(section: Record<string, string> | undefined): DriveCreds | null {
  if (!section || section.type !== 'drive' || !section.client_id || !section.client_secret || !section.token) return null
  let refreshToken: unknown
  try {
    refreshToken = JSON.parse(section.token)?.refresh_token
  } catch {
    return null
  }
  if (typeof refreshToken !== 'string' || refreshToken === '') return null
  return { clientId: section.client_id, clientSecret: section.client_secret, refreshToken }
}

/** Reads them from rclone as they are now (a new sign-in is a new refresh token). */
export async function readDriveCreds(rc: RcCaller, driveRemote: string): Promise<DriveCreds | null> {
  const dump = await rc<Record<string, Record<string, string> | undefined>>('config/dump')
  return driveCredsOf(dump?.[driveRemote])
}
