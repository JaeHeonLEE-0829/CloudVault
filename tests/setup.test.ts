// v12 (D38): what setup.ts says when a command (rclone) fails. execFile's own message holds the whole command line,
// so it must never be the text; every value here is made up.
import { execFile, type ExecFileException } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RcCaller } from '../src/main/rclone/client'
import { commandFailure, createDrive, reveal } from '../src/main/setup'
import type { Settings } from '../src/shared/types'

const SECRET = 'MADE-UP-SECRET-0000'
const NO_SUCH = path.join(process.cwd(), 'no-such-folder-for-tests', 'rclone.exe')

/** Runs `file` as setup.ts runs rclone, with a secret among the arguments; resolves to what execFile's callback got. */
const failing = (file: string, script: string, timeout = 20_000): Promise<{ err: ExecFileException; stderr: string }> =>
  new Promise((resolve, reject) => {
    execFile(file, ['-e', script, `client_secret=${SECRET}`], { timeout, windowsHide: true }, (err, _out, stderr) => {
      if (err) resolve({ err, stderr })
      else reject(new Error('the command was meant to fail'))
    })
  })

describe('commandFailure', () => {
  it('says how the command ended when it wrote nothing, and never repeats the command line', async () => {
    const { err, stderr } = await failing(process.execPath, 'process.exit(3)')
    // The hazard itself: Node's message carries every argument.
    expect(err.message).toContain(SECRET)
    expect(stderr).toBe('')
    const text = commandFailure(err, stderr)
    expect(text).toBe('rclone 이 사유 없이 끝났습니다 (종료 코드 3)')
    expect(text).not.toContain(SECRET)
  })

  it('gives what the command wrote to stderr when it wrote anything, as before', async () => {
    const { err, stderr } = await failing(process.execPath, 'process.stderr.write("  didn\'t find section in config file\\n"); process.exit(1)')
    expect(commandFailure(err, stderr)).toBe("didn't find section in config file")
  })

  it('says the time ran out when the time limit ended the command', async () => {
    const { err, stderr } = await failing(process.execPath, 'setTimeout(() => {}, 60000)', 400)
    expect(err.killed).toBe(true)
    const text = commandFailure(err, stderr)
    expect(text).toBe('시간이 초과되었습니다')
    expect(text).not.toContain(SECRET)
  })

  it('names the system code when the program could not be run at all', async () => {
    const { err, stderr } = await failing(NO_SUCH, 'process.exit(0)')
    // Node's message names the path here (not the arguments); the text gives neither.
    expect(err.message).toContain('no-such-folder-for-tests')
    const text = commandFailure(err, stderr)
    expect(text).toBe('rclone 을 실행하지 못했습니다 (ENOENT)')
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain('no-such-folder-for-tests')
  })

  it('covers the shapes execFile can hand over', () => {
    expect(commandFailure({ code: 1 }, Buffer.from(' boom \n'))).toBe('boom')
    expect(commandFailure({ code: 1 }, '   \n')).toBe('rclone 이 사유 없이 끝났습니다 (종료 코드 1)')
    expect(commandFailure({ code: 'EACCES', killed: false }, undefined)).toBe('rclone 을 실행하지 못했습니다 (EACCES)')
    // Ended by a signal that was not the time limit: no code to name.
    expect(commandFailure({ code: null, killed: false }, '')).toBe('rclone 이 사유 없이 끝났습니다 (종료 코드 없음)')
    // The time limit with something on stderr: the command's own words win.
    expect(commandFailure({ code: null, killed: true }, 'context canceled')).toBe('context canceled')
  })
})

describe('the two callers', () => {
  it('reveal() of a value fails without the value in its text', async () => {
    const obscured = 'MADE-UP-OBSCURED-VALUE-1111'
    const e = await reveal(NO_SUCH, obscured).catch((x: Error) => x)
    expect(e).toBeInstanceOf(Error)
    expect((e as Error).message).toBe('rclone 을 실행하지 못했습니다 (ENOENT)')
    expect((e as Error).message).not.toContain(obscured)
  })

  it('a Google sign-in that cannot start says so without the client secret', async () => {
    const calls: string[] = []
    const rc = (async (p: string) => {
      calls.push(p)
      return {}
    }) as RcCaller
    const settings = { driveRemote: 'gdrive' } as Settings
    const clientSecret = `GOCSPX-${SECRET}-padding-to-length`
    const e = await createDrive(rc, NO_SUCH, settings, {
      clientId: '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com',
      clientSecret
    }).catch((x: Error) => x)
    expect(e).toBeInstanceOf(Error)
    expect((e as Error).message).toBe('Google 로그인이 완료되지 않았습니다: rclone 을 실행하지 못했습니다 (ENOENT)')
    expect((e as Error).message).not.toContain(SECRET)
    // The scratch entry is cleaned up before and after, and the real one is never touched.
    expect(calls).toEqual(['config/delete', 'config/delete'])
  })
})
