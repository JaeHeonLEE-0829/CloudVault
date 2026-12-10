// v13.7 test helpers: archives made in an OS temp folder by the shipped 7z.exe itself (passwords on its input, never on
// its command line), and a stored zip written byte by byte (for names 7-Zip would never write, like `..\x`).
import { spawn } from 'node:child_process'
import { crc32 } from 'node:zlib'
import path from 'node:path'

export const TOOL_DIR = path.resolve(__dirname, '..', '..', 'build', '7zip')
export const SEVEN_ZIP = path.join(TOOL_DIR, '7z.exe')

/** Runs 7z.exe in `cwd` with `args`; `input` goes to its input (a password twice for `a -p`). */
export function run7z(cwd: string, args: string[], input?: string | Buffer): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const c = spawn(SEVEN_ZIP, args, { cwd, windowsHide: true })
    let stdout = ''
    let stderr = ''
    c.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')))
    c.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')))
    c.stdin.on('error', () => undefined)
    c.on('error', reject)
    c.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
    if (input !== undefined) c.stdin.end(input)
    else c.stdin.end()
  })
}

/**
 * Makes `archive` (in `cwd`) of `items` (paths relative to `cwd`). `password`: given twice on the input with `-p`;
 * `headers`: names encrypted too (7z only); `type`: '7z' or 'zip'; `volume`: split into volumes of that size ('-v').
 */
export async function makeArchive(
  cwd: string,
  archive: string,
  items: string[],
  o: { password?: string; headers?: boolean; type?: '7z' | 'zip'; volume?: string; level?: number } = {}
): Promise<void> {
  const args = ['a', '-bso0', '-bsp0', '-sccUTF-8', `-t${o.type ?? (archive.endsWith('.zip') ? 'zip' : '7z')}`]
  if (o.level !== undefined) args.push(`-mx=${o.level}`)
  if (o.password !== undefined) args.push('-p')
  if (o.headers) args.push('-mhe=on')
  if (o.volume) args.push(`-v${o.volume}`)
  args.push(archive, ...items)
  const r = await run7z(cwd, args, o.password !== undefined ? `${o.password}\n${o.password}\n` : undefined)
  if (r.code !== 0) throw new Error(`7z a failed (${r.code}): ${r.stderr}`)
}

// ---- RAR 4 (7-Zip reads RAR but never writes it): stored files, written by the format's own rules ----

function rarHead(type: number, flags: number, body: Buffer): Buffer {
  const h = Buffer.alloc(7)
  h.writeUInt8(type, 2)
  h.writeUInt16LE(flags, 3)
  h.writeUInt16LE(7 + body.length, 5)
  const all = Buffer.concat([h, body])
  all.writeUInt16LE(crc32(all.subarray(2)) & 0xffff, 0)
  return all
}

function rarFile(name: string, part: Buffer, total: number, crc: number, flags: number): Buffer {
  const n = Buffer.from(name, 'latin1')
  const b = Buffer.alloc(25)
  b.writeUInt32LE(part.length, 0)
  b.writeUInt32LE(total, 4)
  b.writeUInt8(2, 8)
  b.writeUInt32LE(crc >>> 0, 9)
  b.writeUInt32LE(0x5a210000, 13)
  b.writeUInt8(29, 17)
  b.writeUInt8(0x30, 18)
  b.writeUInt16LE(n.length, 19)
  b.writeUInt32LE(0x20, 21)
  return Buffer.concat([rarHead(0x74, 0x8000 | flags, Buffer.concat([b, n])), part])
}

const RAR_MARK = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])

/** A single-volume RAR 4 archive of stored files (ASCII names, `\` separated). */
export function rar4(files: { name: string; data: string }[]): Buffer {
  const parts = files.map((f) => {
    const d = Buffer.from(f.data)
    return rarFile(f.name, d, d.length, crc32(d), 0)
  })
  return Buffer.concat([RAR_MARK, rarHead(0x73, 0, Buffer.alloc(6)), ...parts, rarHead(0x7b, 0x4000, Buffer.alloc(0))])
}

/** One stored file split over two RAR 4 volumes; `newNumbering`: x.part1.rar / x.part2.rar, else x.rar / x.r00. */
export function rar4Split(name: string, data: string, newNumbering: boolean): [Buffer, Buffer] {
  const all = Buffer.from(data)
  const half = Math.floor(all.length / 2)
  const main = (first: boolean): Buffer => rarHead(0x73, 0x0001 | (newNumbering ? 0x0010 : 0) | (first ? 0x0100 : 0), Buffer.alloc(6))
  const v1 = Buffer.concat([RAR_MARK, main(true), rarFile(name, all.subarray(0, half), all.length, crc32(all.subarray(0, half)), 0x02), rarHead(0x7b, 0x4001, Buffer.alloc(0))])
  const v2 = Buffer.concat([RAR_MARK, main(false), rarFile(name, all.subarray(half), all.length, crc32(all), 0x01), rarHead(0x7b, 0x4000, Buffer.alloc(0))])
  return [v1, v2]
}

/**
 * A zip whose entries are stored as given: a string name as UTF-8 (flag 0x0800) — any name, `..\x` and `C:\x` included —
 * or raw bytes without that flag (an old zip's names in a local code page).
 */
export function rawZip(entries: { name: string | Buffer; data?: string }[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const name = typeof e.name === 'string' ? Buffer.from(e.name, 'utf8') : e.name
    const flags = typeof e.name === 'string' ? 0x0800 : 0
    const data = Buffer.from(e.data ?? '', 'utf8')
    const crc = crc32(data) >>> 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x5a21, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x5a21, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, data)
    centrals.push(central, name)
    offset += local.length + name.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, cd, end])
}
