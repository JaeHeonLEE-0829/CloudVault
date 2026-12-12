// v13.12: puts build/ffmpeg/ffmpeg.exe in place (it is not in git: 128 MB, over GitHub's file limit) and checks it against
// the SHA-256 recorded in build/ffmpeg/README.txt and src/main/vault/videoThumb.ts.
//   node scripts/fetch-ffmpeg.mjs              nothing to do when the exe is there and its hash is right
//   FFMPEG_ZIP=<file>  node scripts/fetch-ffmpeg.mjs   take it from this local copy of the zip
// Without a local zip the pinned one is searched for in C:\Users\pllop\dev\ffmpeg-pinned, then downloaded.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'build', 'ffmpeg')
const exe = path.join(outDir, 'ffmpeg.exe')
const EXE_SHA256 = '493e84486fe255ab55fa7e853dc2c78390a870f34ee1586e416ca6f6f54763ea'
const ZIP_SHA256 = 'fdee8929ad02699ec92aa4b6561db4341c4b6516378e1d826abe79a3ab020c5d'
const ZIP_NAME = 'ffmpeg-n8.1-latest-win64-lgpl-8.1.zip'
const ZIP_URL = `https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/${ZIP_NAME}`
const PINNED_DIR = 'C:\\Users\\pllop\\dev\\ffmpeg-pinned'

function sha256(file) {
  const h = createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(4 * 1024 * 1024)
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null)
      if (n <= 0) break
      h.update(buf.subarray(0, n))
    }
  } finally {
    fs.closeSync(fd)
  }
  return h.digest('hex')
}

function fail(text) {
  console.error(`fetch-ffmpeg: ${text}`)
  process.exit(2)
}

if (fs.existsSync(exe) && sha256(exe) === EXE_SHA256) {
  console.log('fetch-ffmpeg: build/ffmpeg/ffmpeg.exe is there and its hash is right')
  process.exit(0)
}

let zip = process.env.FFMPEG_ZIP || path.join(PINNED_DIR, ZIP_NAME)
if (!fs.existsSync(zip)) {
  zip = path.join(os.tmpdir(), ZIP_NAME)
  console.log(`fetch-ffmpeg: downloading ${ZIP_URL}`)
  const r = spawnSync('curl.exe', ['-L', '-s', '-f', '-o', zip, ZIP_URL], { stdio: 'inherit' })
  if (r.status !== 0) fail('the download failed; give the zip with FFMPEG_ZIP=<file>')
}
if (sha256(zip) !== ZIP_SHA256) fail(`${zip} is not the pinned zip (SHA-256 differs)`)

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-ffmpeg-'))
try {
  const r = spawnSync('tar', ['-xf', zip, '-C', tmp], { stdio: 'inherit' })
  if (r.status !== 0) fail('could not unpack the zip')
  const inner = fs.readdirSync(tmp).find((n) => n.startsWith('ffmpeg-'))
  if (!inner) fail('the zip has an unexpected layout')
  fs.mkdirSync(outDir, { recursive: true })
  fs.copyFileSync(path.join(tmp, inner, 'bin', 'ffmpeg.exe'), exe)
  fs.copyFileSync(path.join(tmp, inner, 'LICENSE.txt'), path.join(outDir, 'LICENSE.txt'))
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
if (sha256(exe) !== EXE_SHA256) {
  fs.rmSync(exe, { force: true })
  fail('ffmpeg.exe does not match the pinned SHA-256')
}
console.log('fetch-ffmpeg: build/ffmpeg/ffmpeg.exe is in place')
