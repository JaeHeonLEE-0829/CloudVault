// Reading the Drive connection's client and sign-in out of the rclone config (v13 bundle C).
import { describe, expect, it } from 'vitest'
import { driveCredsOf, readDriveCreds } from '../src/main/drive/creds'
import type { RcCaller } from '../src/main/rclone/client'

const token = (refresh?: string): string => JSON.stringify({ access_token: 'ya29.x', token_type: 'Bearer', ...(refresh ? { refresh_token: refresh } : {}), expiry: '2026-12-08T00:00:00Z' })
const section = { type: 'drive', client_id: 'id.apps.googleusercontent.com', client_secret: 'GOCSPX-s', token: token('1//r') }

describe('driveCredsOf', () => {
  it('takes the client id, the secret and the refresh token of a connection with its own client', () => {
    expect(driveCredsOf(section)).toEqual({ clientId: 'id.apps.googleusercontent.com', clientSecret: 'GOCSPX-s', refreshToken: '1//r' })
  })

  it('gives null when any of the three is missing: rclone’s shared client, no sign-in, a broken token', () => {
    const { client_secret: _s, ...noSecret } = section
    const { client_id: _i, ...noId } = section
    expect(driveCredsOf(noSecret)).toBeNull()
    expect(driveCredsOf(noId)).toBeNull()
    expect(driveCredsOf({ ...section, token: token() })).toBeNull()
    expect(driveCredsOf({ ...section, token: '{"access_token":' })).toBeNull()
    expect(driveCredsOf({ ...section, token: '' })).toBeNull()
    expect(driveCredsOf(undefined)).toBeNull()
    expect(driveCredsOf({ ...section, type: 'mega' })).toBeNull()
  })
})

describe('readDriveCreds', () => {
  it('reads the named remote from config/dump', async () => {
    const asked: string[] = []
    const rc = (async (path: string) => {
      asked.push(path)
      return { gdrive: section, other: { type: 'drive' } }
    }) as RcCaller
    expect(await readDriveCreds(rc, 'gdrive')).toEqual({ clientId: 'id.apps.googleusercontent.com', clientSecret: 'GOCSPX-s', refreshToken: '1//r' })
    expect(await readDriveCreds(rc, 'other')).toBeNull()
    expect(await readDriveCreds(rc, 'none')).toBeNull()
    expect(asked).toEqual(['config/dump', 'config/dump', 'config/dump'])
  })
})
