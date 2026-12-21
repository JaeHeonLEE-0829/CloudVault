// v13.9 B: builds an installer and prunes the old builds (package.json is frozen, so `npm run dist` stays as it is).
//   node scripts/release.mjs <version>            build-shell -> electron-vite build -> electron-builder --win nsis into
//                                                 C:/Users/pllop/dev/cloudvault-dist/<version>, print size / SHA-256 /
//                                                 app.asar size, then prune cloudvault-dist
//   --dir                                         electron-builder's `dir` target (win-unpacked only) instead of nsis
//   --keep <name>                                 keep this dist folder too (may be given more than once)
//   --dry-run                                     build nothing, remove nothing: print the steps and what would go
// Pruning keeps the folder just built, the folder whose win-unpacked\resources\app.asar is the installed one's
// (%LOCALAPPDATA%\Programs\CloudVault\resources\app.asar, by SHA-256), --keep names, and any folder a running process
// was started from; every other folder and the build-*.log files go. Nothing outside cloudvault-dist is ever removed.
// The choosing is in releasePlan.mjs (tested); this file does the disk and process work.
import { spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { busyFolders, insideDist, planPrune, pruneBlocked, semverOf, validName } from './releasePlan.mjs'

const DIST = 'C:\\Users\\pllop\\dev\\cloudvault-dist'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function fail(text) {
  console.error(`release: ${text}`)
  process.exit(2)
}

// ---- arguments ----
const args = process.argv.slice(2)
let version = null
let dirTarget = false
let dryRun = false
const keep = []
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === '--dir') dirTarget = true
  else if (a === '--dry-run') dryRun = true
  else if (a === '--keep') {
    const n = args[++i]
    if (!validName(n)) fail('--keep needs a folder name')
    keep.push(n)
  } else if (a.startsWith('--')) fail(`unknown option ${a}`)
  else if (version === null) version = a
  else fail(`one version only (got ${version} and ${a})`)
}
if (!validName(version)) fail('usage: node scripts/release.mjs <version> [--dir] [--keep <name>]... [--dry-run]')
// v13.20: the installer and the packaged package.json carry this version (app.getVersion()), which the auto-updater
// compares with the GitHub release tag (v13.19 ↔ 13.19.0). A name without a version (e.g. a test build `probe`) keeps 0.1.0.
const semver = semverOf(version)

const out = path.join(DIST, version)
if (!insideDist(DIST, out)) fail('the output folder is not inside cloudvault-dist')

// ---- helpers ----
function sha256(file) {
  const h = createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(1024 * 1024)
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

const hashOrNull = (file) => {
  try {
    return fs.statSync(file).isFile() ? sha256(file) : null
  } catch {
    return null
  }
}

/** Bytes under `p` (apparent sizes), never following links. */
function treeBytes(p) {
  let st
  try {
    st = fs.lstatSync(p)
  } catch {
    return 0
  }
  if (!st.isDirectory()) return st.size
  let n = 0
  for (const e of fs.readdirSync(p)) n += treeBytes(path.join(p, e))
  return n
}

const mb = (n) => `${(n / 1024 ** 2).toFixed(1)} MB`
const gb = (n) => `${(n / 1024 ** 3).toFixed(2)} GB`

/** The running processes' executable paths and command lines (Windows). Throws when they can not be read. */
function runningProcesses() {
  const text = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_Process | Select-Object ExecutablePath,CommandLine | ConvertTo-Json -Compress'
    ],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }
  )
  const list = JSON.parse(text)
  return (Array.isArray(list) ? list : [list]).map((p) => ({ exe: p?.ExecutablePath ?? '', cmd: p?.CommandLine ?? '' }))
}

function run(cmd, cmdArgs) {
  console.log(`> ${cmd} ${cmdArgs.join(' ')}`)
  if (dryRun) return
  const r = spawnSync(cmd, cmdArgs, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) fail(`${cmd} ${cmdArgs[0] ?? ''} failed (exit ${r.status})`)
}

// ---- build ----
if (!dryRun && fs.existsSync(out) && fs.readdirSync(out).length > 0) fail(`${out} already exists and is not empty: give another version name`)
run('node', ['scripts/fetch-ffmpeg.mjs'])
run('node', ['scripts/build-shell.mjs'])
run('npx', ['electron-vite', 'build'])
run('npx', [
  'electron-builder',
  '--win',
  dirTarget ? 'dir' : 'nsis',
  `--config.directories.output=${out.replace(/\\/g, '/')}`,
  ...(semver === null ? [] : [`--config.extraMetadata.version=${semver}`])
])

if (!dryRun) {
  const asar = path.join(out, 'win-unpacked', 'resources', 'app.asar')
  if (!fs.existsSync(asar)) fail(`no app.asar in ${out}`)
  if (!dirTarget) {
    for (const f of fs.readdirSync(out).filter((n) => n.toLowerCase().endsWith('.exe'))) {
      const p = path.join(out, f)
      console.log(`installer: ${f}  ${mb(fs.statSync(p).size)} (${fs.statSync(p).size} bytes)  SHA-256 ${sha256(p)}`)
    }
  }
  console.log(`app.asar: ${mb(fs.statSync(asar).size)} (${fs.statSync(asar).size} bytes)  SHA-256 ${sha256(asar)}`)
}

// ---- prune ----
if (!fs.existsSync(DIST)) {
  console.log('prune: cloudvault-dist is not there, nothing to prune')
  process.exit(0)
}
const entries = fs.readdirSync(DIST, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() }))
const dirs = entries.filter((e) => e.dir).map((e) => e.name)
const installed = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'CloudVault', 'resources', 'app.asar') : null
// Missing = not installed (nothing kept for it); there but unreadable = nothing removed at all (review S5).
let installedHash = null
let installedState = 'missing'
if (installed && fs.existsSync(installed)) {
  try {
    installedHash = sha256(installed)
    installedState = 'read'
  } catch {
    installedState = 'unreadable'
  }
}
if (installedState === 'missing') console.log('prune: no installed app.asar: no folder is kept for it')
const asarHash = {}
for (const name of dirs) asarHash[name] = hashOrNull(path.join(DIST, name, 'win-unpacked', 'resources', 'app.asar'))
let processes = []
let processesRead = true
try {
  processes = runningProcesses()
} catch {
  processesRead = false
}
const blocked = pruneBlocked({ installed: installedState, processesRead })
if (blocked) fail(blocked)
const busy = busyFolders(DIST, dirs, processes)
// This script's own working folder counts as a running process's too.
for (const name of dirs) if (insideDist(path.join(DIST, name), path.join(process.cwd(), 'x'))) busy.add(name)

const plan = planPrune({ entries, built: version, keep, installedHash, asarHash, busy })
for (const k of plan.kept) console.log(`keep   ${k.name}  (${k.why})`)
let regained = 0
for (const r of plan.remove) {
  const p = path.join(DIST, r.name)
  // Never anything but a direct entry of cloudvault-dist.
  if (!insideDist(DIST, p) || path.dirname(path.resolve(p)).toLowerCase() !== path.resolve(DIST).toLowerCase()) {
    console.log(`skip   ${r.name}  (not inside cloudvault-dist)`)
    continue
  }
  const bytes = treeBytes(p)
  if (dryRun) {
    console.log(`would remove ${r.name}  (${gb(bytes)})`)
    regained += bytes
    continue
  }
  try {
    fs.rmSync(p, { recursive: r.dir, force: true })
    console.log(`removed ${r.name}  (${gb(bytes)})`)
    regained += bytes
  } catch (e) {
    console.log(`could not remove ${r.name}: ${e?.code ?? e}`)
  }
}
console.log(`${dryRun ? 'would regain' : 'regained'} ${gb(regained)}`)
