// The Google sign-in as the setup screen shows it: the client id in a form safe to show, and whether the sign-in
// runs out, as Google itself answers. The client secret and the tokens passed in here are never logged, returned
// or put into an error message.
import type { DriveLoginExpiry } from '../shared/types'

/** An OAuth client id as Google Cloud Console makes it: '<project number>-<letters and digits>.apps.googleusercontent.com'. */
export const CLIENT_ID_FORMAT = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/i

const CLIENT_ID_SUFFIX = '.apps.googleusercontent.com'

const TOKEN_URL ='https://oauth2.googleapis.com/token'

/** '123456789012-abc…xyz.apps.googleusercontent.com' -> '123456…wxyz'. Anything else -> ''. */
export function maskClientId(id: string): string {
  if (!CLIENT_ID_FORMAT.test(id)) return ''
  const part = id.slice(0, -CLIENT_ID_SUFFIX.length)
  return `${part.slice(0, 6)}…${part.slice(-4)}`
}

const UNKNOWN: DriveLoginExpiry = { kind: 'unknown' }

/**
 * Reads Google's answer to a refresh of the sign-in. While the OAuth app is in "testing" Google adds
 * `refresh_token_expires_in` (seconds); a published app's answer has no such entry. 'invalid_grant' is Google's
 * answer for a sign-in that has run out or was revoked.
 */
export function refreshExpiry(answer: unknown, now: number): DriveLoginExpiry {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return UNKNOWN
  const a = answer as Record<string, unknown>
  if (a.error === 'invalid_grant') return { kind: 'expired' }
  // Any other error answer, or anything else that is not a refresh.
  if (a.error !== undefined || typeof a.access_token !== 'string' || !a.access_token) return UNKNOWN
  if (!('refresh_token_expires_in' in a)) return { kind: 'none' }
  const seconds = a.refresh_token_expires_in
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return UNKNOWN
  return { kind: 'expires', at: now + seconds * 1000 }
}

/** Sends a form to `url` and gives back the JSON answer, whatever its HTTP status. Gives up once `signal` aborts. */
export type TokenPost = (url: string, form: Record<string, string>, signal: AbortSignal) => Promise<unknown>

const postForm: TokenPost = async (url, form, signal) => {
  const res = await fetch(url, { method: 'POST', body: new URLSearchParams(form), signal })
  return await res.json()
}

/** The setup status waits for this question: the first one decides the opening screen. */
const ASK_LIMIT_MS = 5000

/**
 * Asks Google whether the sign-in runs out by refreshing it. That also gives a new access token, which is
 * dropped: rclone refreshes its own. No answer within five seconds, or any failure, is 'unknown'; the error itself
 * is dropped as well.
 */
export async function askRefreshExpiry(
  creds: { clientId: string; clientSecret: string; refreshToken: string },
  now: () => number = Date.now,
  post: TokenPost = postForm
): Promise<DriveLoginExpiry> {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), ASK_LIMIT_MS)
  try {
    const answer = await post(
      TOKEN_URL,
      {
        grant_type: 'refresh_token',
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken
      },
      stop.signal
    )
    return refreshExpiry(answer, now())
  } catch {
    return UNKNOWN
  } finally {
    clearTimeout(timer)
  }
}
