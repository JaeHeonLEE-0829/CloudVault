// A file the user drops into the vault may be named *.asar (an Electron game's resources/app.asar). Inside
// Electron, node:fs presents such a file as a folder (its own archive format) or refuses it as an 'Invalid
// package', and keeps it open until the app exits. So a dropped file must be looked at only through the
// untouched fs of the staging module, as the staging folder is. Here every node:fs call on the dropped
// file's folder is recorded and refused, and the staging module stands for original-fs.
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { upload } from '../src/main/vault/mount'
import type { RcCaller } from '../src/main/rclone/client'

const guard = vi.hoisted(() => ({ roots: [] as string[], touched: [] as string[] }))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const { resolve } = await import('node:path')
  const guarded = (p: unknown): boolean =>
    typeof p === 'string' && guard.roots.some((r) => resolve(p).toLowerCase().startsWith(r.toLowerCase()))
  const names = ['accessSync', 'existsSync', 'lstatSync', 'openSync', 'readFileSync', 'readdirSync', 'statSync'] as const
  const electronFs: Record<string, unknown> = { ...real }
  for (const name of names) {
    const fn = real[name] as (...a: unknown[]) => unknown
    electronFs[name] = (...args: unknown[]) => {
      if (guarded(args[0])) {
        guard.touched.push(`${name} ${String(args[0])}`)
        throw new Error(`dropped file touched through node:fs (${name})`)
      }
      return fn(...args)
    }
  }
  return { ...electronFs, default: electronFs }
})

vi.mock('../src/main/stagefs', async () => ({ stageFs: await vi.importActual('node:fs') }))

// The test's own file handling uses the real fs.
const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudvault-drop-'))

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('dropping files into the vault inside Electron', () => {
  it('uploads a file named app.asar as one file, never looking at it through node:fs', async () => {
    const dir = path.join(tmp, 'Game', 'resources')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'app.asar')
    fs.writeFileSync(file, 'not an archive')
    guard.roots.push(tmp)
    const calls: { path: string; params?: Record<string, unknown> }[] = []
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      calls.push({ path: p, params })
      return {}
    }) as RcCaller

    const jobs = await upload(rc, 'gcrypt', ['mega'], [file], 'inbox')

    expect(guard.touched).toEqual([])
    expect(jobs).toBe(1)
    expect(calls).toHaveLength(1)
    expect(calls[0].path).toBe('operations/copyfile')
    expect(calls[0].params).toMatchObject({ srcFs: dir, srcRemote: 'app.asar', dstFs: 'gcrypt:', dstRemote: 'inbox/app.asar' })
  })
})
