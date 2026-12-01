// Parsing of MEGA's own client listing (`ls -l[r] --time-format=ISO6081_WITH_TIME`). The fixtures copy the
// shape of real output: the first block header is relative ("야겜:"), nested ones are absolute
// ("/야겜/sub:"), every block ends with a blank line, dates are local wall-clock time without a zone.
import { describe, expect, it } from 'vitest'
import { MegaCmd, parseLongListing, parseTransfers, type CmdResult } from '../src/main/megacmd'

/** MEGA's client stood in for at its process boundary: each call returns the next prepared reply. */
class ScriptedMega extends MegaCmd {
  calls: string[][] = []
  constructor(private replies: CmdResult[]) {
    super('C:\\no-megacmd-here')
  }
  override async run(args: string[]): Promise<CmdResult> {
    this.calls.push(args)
    return this.replies.shift() ?? { code: 0, out: '', stdout: '' }
  }
}

const MiB = 1024 * 1024
/** A byte-order mark, as Windows tools put at the start of a text stream. */
const BOM = String.fromCharCode(0xfeff)
/** What the client prints in place of bytes that are not valid text. */
const BAD = String.fromCharCode(0xfffd)

const RECURSIVE = [
  BOM + 'FLAGS VERS      SIZE                  DATE       NAME',
  '야겜:',
  'd---    -            - 2025-07-06T02:54:49 (18禁ゲーム) [121130] [Iris] 게임 A',
  '----    1    104857600 2025-08-05T00:08:33 top big.zip',
  '----    2          500 2025-08-05T00:08:34 small.txt',
  '',
  '/야겜/(18禁ゲーム) [121130] [Iris] 게임 A:',
  'd---    -            - 2025-07-06T02:54:50 data',
  '----    1     70000000 2024-01-02T03:04:05 IRIS:CD-002.WAV',
  '----    1      1000000 2024-01-02T03:04:06 readme.txt',
  '',
  '/야겜/(18禁ゲーム) [121130] [Iris] 게임 A/data:',
  '----    1     99999999 2023-12-31T23:59:59  leading space.bin',
  '',
  ''
].join('\r\n')

describe('MEGA client listing', () => {
  it('turns a recursive listing into big files with paths relative to the item and local dates', () => {
    const r = parseLongListing(RECURSIVE, '/야겜', true, 64 * MiB)
    expect(r.files).toEqual([
      { path: 'top big.zip', size: 104857600, modTime: new Date(2025, 7, 5, 0, 8, 33).getTime() },
      {
        path: '(18禁ゲーム) [121130] [Iris] 게임 A/IRIS:CD-002.WAV',
        size: 70000000,
        modTime: new Date(2024, 0, 2, 3, 4, 5).getTime()
      },
      {
        path: '(18禁ゲーム) [121130] [Iris] 게임 A/data/ leading space.bin',
        size: 99999999,
        modTime: new Date(2023, 11, 31, 23, 59, 59).getTime()
      }
    ])
    expect(r.skipped).toBe(0)
  })

  it('keeps every file when no minimum size is given, and never reports folders', () => {
    const r = parseLongListing(RECURSIVE, '/야겜', true)
    expect(r.files.map((f) => f.path)).toEqual([
      'top big.zip',
      'small.txt',
      '(18禁ゲーム) [121130] [Iris] 게임 A/IRIS:CD-002.WAV',
      '(18禁ゲーム) [121130] [Iris] 게임 A/readme.txt',
      '(18禁ゲーム) [121130] [Iris] 게임 A/data/ leading space.bin'
    ])
  })

  it('works for an item deeper in the tree', () => {
    const text = [
      'FLAGS VERS      SIZE                  DATE       NAME',
      '야겜/게임 B:',
      '----    1          10 2025-01-01T00:00:00 a.bin',
      '',
      '/야겜/게임 B/sub:',
      '----    1          20 2025-01-01T00:00:01 b.bin',
      ''
    ].join('\n')
    expect(parseLongListing(text, '/야겜/게임 B', true).files.map((f) => f.path)).toEqual(['a.bin', 'sub/b.bin'])
  })

  it('a block that is not inside the item, or a line it does not understand, is skipped and counted', () => {
    const text = [
      'FLAGS VERS      SIZE                  DATE       NAME',
      '야겜:',
      '----    1          10 2025-01-01T00:00:00 a.bin',
      '[API:err: 12:00:00] something went wrong',
      '',
      '/다른 폴더:',
      '----    1          20 2025-01-01T00:00:01 not ours.bin',
      '',
      '/야겜/sub:',
      '----    1          30 2025-01-01T00:00:02 c.bin',
      ''
    ].join('\n')
    const r = parseLongListing(text, '/야겜', true)
    expect(r.files.map((f) => f.path)).toEqual(['a.bin', 'sub/c.bin'])
    expect(r.skipped).toBe(2)
  })

  it('a name the client can only show with a replacement character is left out (the ordinary copy has its exact name)', () => {
    const text = [
      'FLAGS VERS      SIZE                  DATE       NAME',
      '야겜:',
      '----    1    100000000 2025-01-01T00:00:00 good.zip',
      '----    1    100000000 2025-01-01T00:00:00 bad' + BAD + 'name.zip',
      '',
      '/야겜/폴더' + BAD + ':',
      '----    1    100000000 2025-01-01T00:00:00 inside.zip',
      ''
    ].join('\n')
    const r = parseLongListing(text, '/야겜', true)
    expect(r.files.map((f) => f.path)).toEqual(['good.zip'])
    expect(r.skipped).toBe(2)
  })

  it('a listing that fails while the client is still loading the account is tried again', async () => {
    const notYet = { code: 57, out: '[err: Not logged in.]', stdout: '' }
    const mega = new ScriptedMega([notYet, notYet, { code: 0, out: RECURSIVE, stdout: RECURSIVE }])
    const files = await mega.listFiles('야겜', true, 64 * MiB, undefined, { retryDelaysMs: [1, 1, 1] })
    expect(files.map((f) => f.path)).toEqual([
      'top big.zip',
      '(18禁ゲーム) [121130] [Iris] 게임 A/IRIS:CD-002.WAV',
      '(18禁ゲーム) [121130] [Iris] 게임 A/data/ leading space.bin'
    ])
    expect(mega.calls.length).toBe(3)
    expect(mega.calls[0]).toEqual(['ls', '-lr', '--time-format=ISO6081_WITH_TIME', '/야겜'])
  })

  it('a pause while waiting to try the listing again ends it without asking the client once more', async () => {
    const notYet = { code: 57, out: '[err: Not logged in.]', stdout: '' }
    const mega = new ScriptedMega([notYet, notYet])
    let stop = false
    setTimeout(() => (stop = true), 100)
    const t0 = Date.now()
    await expect(mega.listFiles('야겜', true, 0, () => stop, { retryDelaysMs: [60000] })).rejects.toThrow(/멈췄습니다/)
    expect(Date.now() - t0).toBeLessThan(3000)
    expect(mega.calls.length).toBe(1)
  })

  it('a folder that does not exist is not asked for again', async () => {
    const mega = new ScriptedMega([{ code: 53, out: "[err: Couldn't find /없는 폴더]", stdout: '' }])
    await expect(mega.listFiles('없는 폴더', true, 0, undefined, { retryDelaysMs: [1, 1, 1] })).rejects.toThrow(/Couldn't find/)
    expect(mega.calls.length).toBe(1)
  })

  it('a listing whose layout is not understood is reported, not taken for an empty or flat folder', async () => {
    const changed = [
      'FLAGS VERS      SIZE                  DATE       NAME',
      '야겜 (folder):',
      '----    1    104857600 2025-08-05T00:08:33 top big.zip',
      ''
    ].join('\n')
    const mega = new ScriptedMega([{ code: 0, out: changed, stdout: changed }])
    await expect(mega.listFiles('야겜', true, 0)).rejects.toThrow(/형식/)
  })

  it('what the client writes to its error stream is never read as part of the listing', async () => {
    const noise = '----    1    999999999 2025-01-01T00:00:00 not a file.bin\n'
    const mega = new ScriptedMega([{ code: 0, out: RECURSIVE + noise, stdout: RECURSIVE }])
    const files = await mega.listFiles('야겜', true, 0)
    expect(files.map((f) => f.path)).not.toContain('not a file.bin')
    expect(files.length).toBe(5)
  })

  it('reads the transfer list (as printed with --col-separator) by source path, newest transfer of a path first', () => {
    // Shape copied from a live `transfers --only-downloads --show-completed --col-separator=|~|` (2026-11-27).
    const text = [
      ' ...  Showing first 12 transfers ...',
      'TYPE|~|TAG|~|SOURCEPATH|~|DESTINYPATH|~|PROGRESS|~|STATE',
      '▼|~|11068|~|/야겜/[Kimochi] 게임/pdf.dll|~|C:\\stage\\ab12\\[Kimochi] 게임\\|~|100.00% of   11.68 MB|~|COMPLETED',
      '▼|~|11080|~|/야겜/hime 1.07/pdf.dll|~|C:\\stage\\ab12\\hime 1.07\\|~|97.86% of   11.68 MB|~|ACTIVE',
      '▼|~|11002|~|/야겜/a|b.bin|~|C:\\stage\\ab12\\|~|0.00% of   80.00 MB|~|FAILED',
      '▼|~|11090|~|/야겜/a|b.bin|~|C:\\stage\\ab12\\|~|1.00% of   80.00 MB|~|QUEUED',
      ''
    ].join('\r\n')
    const m = parseTransfers(text)
    expect(m.get('/야겜/[Kimochi] 게임/pdf.dll')).toEqual({ tag: '11068', state: 'COMPLETED' })
    expect(m.get('/야겜/hime 1.07/pdf.dll')).toEqual({ tag: '11080', state: 'ACTIVE' })
    expect(m.get('/야겜/a|b.bin')).toEqual({ tag: '11090', state: 'QUEUED' })
    expect(m.size).toBe(3)
  })

  it('a flat listing of the top of the account has no block headers', () => {
    const text = [
      'FLAGS VERS      SIZE                  DATE       NAME',
      'd---    -            - 2025-07-06T02:54:49 야겜',
      '----    1    200000000 2025-01-01T00:00:00 root big.iso',
      '----    1           10 2025-01-01T00:00:00 root small.txt',
      ''
    ].join('\n')
    expect(parseLongListing(text, '/', false, 64 * MiB).files).toEqual([
      { path: 'root big.iso', size: 200000000, modTime: new Date(2025, 0, 1, 0, 0, 0).getTime() }
    ])
  })
})
