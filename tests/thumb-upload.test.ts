// v13.2 T4: thumbnails made at upload — when it is triggered and when skipped; what the transfer reports per file.
import { describe, expect, it } from 'vitest'
import { UPLOAD_PENDING_MAX, UploadMaker, thumbAtUpload, type UploadMakerDeps } from '../src/main/vault/thumbUpload'
import { uploadReporter } from '../src/main/transfer/send'

const MB = 1024 * 1024
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function maker(over: Partial<UploadMakerDeps> = {}) {
  const calls: { kind: 'local' | 'drive'; item: unknown; local?: string }[] = []
  const deps: UploadMakerDeps = {
    makeFromLocal: async (item, local) => (calls.push({ kind: 'local', item, local }), true),
    makeFromDrive: async (item) => (calls.push({ kind: 'drive', item }), true),
    stat: async () => ({ size: 1234, mtime: new Date('2024-05-06T07:08:09.987Z') }),
    xPath: (p) => `X:\\${p.replace(/\//g, '\\')}`,
    ...over
  }
  return { calls, maker: new UploadMaker(deps) }
}

describe('thumbAtUpload', () => {
  it('pictures and videos only; a non-video over 48 MB is skipped, a video of any size is not', () => {
    expect(thumbAtUpload('a.png', 10)).toBe(true)
    expect(thumbAtUpload('a.heic', 48 * MB)).toBe(true)
    expect(thumbAtUpload('a.png', 48 * MB + 1)).toBe(false)
    expect(thumbAtUpload('a.mp4', 900 * MB)).toBe(true)
    expect(thumbAtUpload('a.txt', 1)).toBe(false)
  })
})

describe('UploadMaker', () => {
  it('makes a thumbnail from the PC copy under the key of the PC file (size, modified time as the file has it)', async () => {
    const { calls, maker: m } = maker()
    m.fromTransfer({ local: 'C:\\pics\\a.png', vault: 'Photos/a.png' })
    await flush()
    expect(calls).toEqual([
      { kind: 'local', item: { path: 'Photos/a.png', size: 1234, modTime: '2024-05-06T07:08:09.987Z' }, local: 'C:\\pics\\a.png' }
    ])
    expect(m.inFlight).toBe(0)
  })

  it('skips what has no thumbnail without looking at the file, and a picture over 48 MB after the look', async () => {
    let looks = 0
    const { calls, maker: m } = maker({
      stat: async () => (looks++, { size: 60 * MB, mtime: new Date(0) })
    })
    m.fromTransfer({ local: 'C:\\x\\doc.txt', vault: 'doc.txt' })
    expect(looks).toBe(0)
    m.fromTransfer({ local: 'C:\\x\\big.png', vault: 'big.png' })
    m.fromTransfer({ local: 'C:\\x\\film.mp4', vault: 'film.mp4' })
    await flush()
    expect(looks).toBe(2)
    expect(calls.map((c) => (c.item as { path: string }).path)).toEqual(['film.mp4'])
  })

  it('is silent when the file can not be looked at or the service fails', async () => {
    const a = maker({ stat: async () => null })
    a.maker.fromTransfer({ local: 'C:\\gone.png', vault: 'gone.png' })
    await flush()
    expect(a.calls).toEqual([])
    const b = maker({ makeFromLocal: async () => Promise.reject(new Error('boom')) })
    b.maker.fromTransfer({ local: 'C:\\a.png', vault: 'a.png' })
    await flush()
    expect(b.maker.inFlight).toBe(0)
  })

  it('never throws at the caller, and holds at most `max` files for the service at once', async () => {
    const gate: (() => void)[] = []
    const { calls, maker: m } = maker({
      max: 3,
      makeFromLocal: (item) => new Promise<boolean>((r) => gate.push(() => (calls.push({ kind: 'local', item }), r(true))))
    })
    for (let i = 0; i < 10; i++) m.fromTransfer({ local: `C:\\${i}.png`, vault: `${i}.png` })
    await flush()
    expect(m.inFlight).toBe(3)
    expect(gate).toHaveLength(3)
    gate.forEach((g) => g())
    await flush()
    expect(m.inFlight).toBe(0)
    expect(() => m.fromTransfer({ local: 5 as unknown as string, vault: null as unknown as string })).not.toThrow()
    expect(UPLOAD_PENDING_MAX).toBeGreaterThan(2)
  })

  it('a file the drive uploaded: made through the drive with the modified time read from the drive, not the time of the upload', async () => {
    const seen: string[] = []
    const { calls, maker: m } = maker({
      stat: async (p) => (seen.push(p), { size: 77, mtime: new Date('2023-01-02T03:04:05.000Z') })
    })
    m.fromDrive({ path: 'Photos/b.jpg' })
    await flush()
    expect(seen).toEqual(['X:\\Photos\\b.jpg'])
    expect(calls).toEqual([{ kind: 'drive', item: { path: 'Photos/b.jpg', size: 77, modTime: '2023-01-02T03:04:05.000Z' } }])
  })

  it('skips a drive file when the drive has no name for it or is not this app\'s mount, or it has no thumbnail', async () => {
    const a = maker({ xPath: () => null })
    a.maker.fromDrive({ path: 'a.jpg' })
    const b = maker()
    b.maker.fromDrive({ path: 'a.zip' })
    await flush()
    expect(a.calls).toEqual([])
    expect(b.calls).toEqual([])
  })
})

describe('uploadReporter (what a finished copy tells the app)', () => {
  const got: { local: string; vault: string; size: number }[] = []
  const report = (f: { local: string; vault: string; size: number }): void => void got.push(f)
  const run = {} as never

  it('a list copy: the name is the path under both folders; a name is reported once per run', () => {
    got.length = 0
    const arrived = uploadReporter(report, '/Photos/2024/', 'C:\\pics', { files: [] })
    arrived(run, 'a.png', 10)
    arrived(run, 'sub\\b.png', 20)
    arrived(run, 'a.png', 10)
    expect(got.map((g) => g.vault)).toEqual(['Photos/2024/a.png', 'Photos/2024/sub/b.png'])
    expect(got[0].local.endsWith('a.png')).toBe(true)
    expect(got[0].size).toBe(10)
  })

  it('a single-file copy: the PC file and the vault name it was sent to; the vault root takes no prefix', () => {
    got.length = 0
    const arrived = uploadReporter(report, '', 'C:\\pics', { to: 'a (2).png', files: [{ f: { rel: 'a.png' } }] })
    arrived({} as never, 'a (2).png', undefined)
    expect(got).toHaveLength(1)
    expect(got[0].vault).toBe('a (2).png')
    expect(got[0].local.endsWith('a.png')).toBe(true)
    expect(got[0].size).toBe(-1)
  })

  it('a listener that throws does not reach the transfer', () => {
    const arrived = uploadReporter(() => {
      throw new Error('x')
    }, 'T', 'C:\\p', { files: [] })
    expect(() => arrived({} as never, 'a.png', 1)).not.toThrow()
  })
})
