import { describe, expect, it } from 'vitest'
import { askRefreshExpiry, maskClientId, refreshExpiry } from '../src/main/google-login'
import { driveConnection, rememberExpiry, type Dump } from '../src/main/setup'
import type { DriveLoginExpiry, Settings } from '../src/shared/types'

const CLIENT_ID = '987654321098-q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6.apps.googleusercontent.com'
const CLIENT_SECRET = 'GOCSPX-abcdefghijklmnopqrstuvwxyz12'
const REFRESH_TOKEN = '1//0e-refresh-token-value'

/** Google's answer to a refresh while the OAuth app is in "testing" (the sign-in lasts 7 days). */
const TESTING_ANSWER = {
  access_token: 'ya29.a0-access-token',
  expires_in: 3599,
  refresh_token_expires_in: 604799,
  scope: 'https://www.googleapis.com/auth/drive',
  token_type: 'Bearer'
}

/** The same answer once the OAuth app is published to production. */
const PRODUCTION_ANSWER = {
  access_token: 'ya29.a0-access-token',
  expires_in: 3599,
  scope: 'https://www.googleapis.com/auth/drive',
  token_type: 'Bearer'
}

describe('maskClientId', () => {
  it('maskClientId shows the first six and last four characters of the id part', () => {
    expect(maskClientId(CLIENT_ID)).toBe('987654…g5h6')
  })

  it('maskClientId gives nothing for a value that is not a Google client id', () => {
    expect(maskClientId('')).toBe('')
    // A project id or the secret pasted into the wrong field.
    expect(maskClientId('cloudvault-480012')).toBe('')
    expect(maskClientId(CLIENT_SECRET)).toBe('')
    expect(maskClientId(`${CLIENT_ID} `)).toBe('')
    expect(maskClientId('987654321098-q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6')).toBe('')
  })
})

describe('refreshExpiry', () => {
  it('a refresh answer with refresh_token_expires_in gives the expiry time', () => {
    expect(refreshExpiry(TESTING_ANSWER, 1_000_000)).toEqual({ kind: 'expires', at: 605_799_000 })
  })

  it('a normal refresh answer without it means no expiry', () => {
    expect(refreshExpiry(PRODUCTION_ANSWER, 1_000_000)).toEqual({ kind: 'none' })
  })

  it('an error answer or a broken value is unknown', () => {
    const unknown = { kind: 'unknown' }
    expect(refreshExpiry({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 1)).toEqual(
      unknown
    )
    expect(refreshExpiry({ error: 'invalid_client', error_description: 'Unauthorized' }, 1)).toEqual(unknown)
    expect(refreshExpiry(undefined, 1)).toEqual(unknown)
    expect(refreshExpiry(null, 1)).toEqual(unknown)
    expect(refreshExpiry('<html>Bad Gateway</html>', 1)).toEqual(unknown)
    expect(refreshExpiry([], 1)).toEqual(unknown)
    // Without an access token it is not a refresh answer, whatever else it holds.
    expect(refreshExpiry({}, 1)).toEqual(unknown)
    expect(refreshExpiry({ refresh_token_expires_in: 604799 }, 1)).toEqual(unknown)
    expect(refreshExpiry({ ...TESTING_ANSWER, refresh_token_expires_in: '604799' }, 1)).toEqual(unknown)
    expect(refreshExpiry({ ...TESTING_ANSWER, refresh_token_expires_in: -5 }, 1)).toEqual(unknown)
    expect(refreshExpiry({ ...TESTING_ANSWER, refresh_token_expires_in: null }, 1)).toEqual(unknown)
  })
})

describe('askRefreshExpiry', () => {
  it('asks Google for a refresh with the stored client and reads the answer', async () => {
    const asked: { url: string; form: Record<string, string> }[] = []
    const r = await askRefreshExpiry(
      { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, refreshToken: REFRESH_TOKEN },
      () => 5000,
      async (url, form) => {
        asked.push({ url, form })
        return TESTING_ANSWER
      }
    )
    expect(asked).toEqual([
      {
        url: 'https://oauth2.googleapis.com/token',
        form: {
          grant_type: 'refresh_token',
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
          refresh_token: REFRESH_TOKEN
        }
      }
    ])
    expect(r).toEqual({ kind: 'expires', at: 604_804_000 })
  })

  it('is unknown when the request fails', async () => {
    const r = await askRefreshExpiry(
      { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, refreshToken: REFRESH_TOKEN },
      () => 5000,
      async () => {
        throw new Error('getaddrinfo ENOTFOUND oauth2.googleapis.com')
      }
    )
    expect(r).toEqual({ kind: 'unknown' })
  })
})

const SETTINGS: Settings = {
  sourceRemote: 'mega',
  driveRemote: 'gdrive',
  vaultRemote: 'gcrypt',
  vaultFolder: 'vault',
  mountPoint: 'X:',
  autoMount: false,
  recoveryKitSaved: false,
  extraProtected: []
}

function driveDump(over: Record<string, string> = {}, refreshToken = REFRESH_TOKEN): Dump {
  return {
    gdrive: {
      type: 'drive',
      scope: 'drive',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      token: JSON.stringify({
        access_token: 'ya29.a0-access-token',
        token_type: 'Bearer',
        refresh_token: refreshToken,
        expiry: '2026-12-01T23:27:00.0000000+09:00'
      }),
      ...over
    }
  }
}

/** A stand-in for askRefreshExpiry that counts the questions and answers 'none'. */
function fakeGoogle(): {
  ask: (c: { clientId: string; clientSecret: string; refreshToken: string }) => Promise<DriveLoginExpiry>
  asked: { clientId: string; clientSecret: string; refreshToken: string }[]
} {
  const asked: { clientId: string; clientSecret: string; refreshToken: string }[] = []
  return {
    asked,
    ask: async (c) => {
      asked.push(c)
      return { kind: 'none' }
    }
  }
}

describe('driveConnection', () => {
  it('shows the own client by its masked id and passes no secret on', async () => {
    const google = fakeGoogle()
    const c = await driveConnection(driveDump(), { ...SETTINGS, driveLoggedInAt: 1_764_595_620_000 }, google.ask)
    expect(c).toEqual({
      driveClient: 'own',
      driveClientMasked: '987654…g5h6',
      driveLoggedInAt: 1_764_595_620_000,
      driveLoginExpiry: { kind: 'none' }
    })
    expect(google.asked).toEqual([{ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, refreshToken: REFRESH_TOKEN }])
    const sent = JSON.stringify(c)
    for (const secret of [CLIENT_ID, CLIENT_SECRET, REFRESH_TOKEN, 'ya29']) expect(sent).not.toContain(secret)
  })

  it('leaves the sign-in time out when none was kept', async () => {
    const c = await driveConnection(driveDump(), SETTINGS, fakeGoogle().ask)
    expect(c.driveLoggedInAt).toBeUndefined()
  })

  it("does not ask Google about rclone's shared client, whose secret it does not hold", async () => {
    const google = fakeGoogle()
    // rclone stores no client_id / client_secret at all for its own client.
    const { client_id: _id, client_secret: _secret, ...shared } = driveDump().gdrive
    const c = await driveConnection({ gdrive: shared }, SETTINGS, google.ask)
    expect(c).toEqual({ driveClient: 'shared', driveLoginExpiry: { kind: 'unknown' } })
    expect(google.asked).toEqual([])
  })

  it('is unknown without asking when the stored token holds no refresh token', async () => {
    const google = fakeGoogle()
    const c = await driveConnection(driveDump({ token: '{"access_token":"ya29.x"' }), SETTINGS, google.ask)
    expect(c.driveLoginExpiry).toEqual({ kind: 'unknown' })
    expect(google.asked).toEqual([])
  })

  it('tells nothing about a connection that does not exist or never finished signing in', async () => {
    const google = fakeGoogle()
    expect(await driveConnection({}, SETTINGS, google.ask)).toEqual({})
    expect(await driveConnection(driveDump({ token: '' }), SETTINGS, google.ask)).toEqual({})
    expect(google.asked).toEqual([])
  })
})

describe('rememberExpiry', () => {
  const creds = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, refreshToken: REFRESH_TOKEN }

  it('asks Google about one sign-in at most once per ten minutes', async () => {
    const google = fakeGoogle()
    let t = 0
    const expiry = rememberExpiry(google.ask, () => t)
    await expiry(creds)
    t = 9 * 60_000
    await expiry(creds)
    expect(google.asked.length).toBe(1)
    t = 10 * 60_000
    await expiry(creds)
    expect(google.asked.length).toBe(2)
  })

  it('asks once for questions that come in together', async () => {
    const google = fakeGoogle()
    const expiry = rememberExpiry(google.ask, () => 0)
    await Promise.all([expiry(creds), expiry(creds)])
    expect(google.asked.length).toBe(1)
  })

  it('asks at once after a new sign-in', async () => {
    const google = fakeGoogle()
    const expiry = rememberExpiry(google.ask, () => 0)
    await expiry(creds)
    await expiry({ ...creds, refreshToken: '1//0e-next-sign-in' })
    expect(google.asked.map((c) => c.refreshToken)).toEqual([REFRESH_TOKEN, '1//0e-next-sign-in'])
  })
})
