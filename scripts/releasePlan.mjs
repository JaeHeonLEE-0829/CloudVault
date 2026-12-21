// v13.9 B: the choosing part of scripts/release.mjs — which entries of cloudvault-dist stay and which go. Pure (no
// disk, no processes), so it is tested on its own (tests/release-plan.test.ts).
import path from 'node:path'

/** A folder name for a build (`v13.9`, `v13.9-rc1`): letters, digits, '.', '_', '-'; never '.' or '..'. */
export function validName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9._-]+$/.test(name) && name !== '.' && name !== '..'
}

/**
 * v13.20: the folder name of a build (`v13.19`, `v13.8.1`) → the package version electron-builder stamps into the app
 * (`13.19.0`, `13.8.1`). The app's package.json stays 0.1.0; release.mjs passes this with
 * `--config.extraMetadata.version=…`, so app.getVersion() names the release the updater compares with GitHub tags.
 * One to three dot-separated numbers, with or without a leading v; null otherwise.
 */
export function semverOf(name) {
  if (typeof name !== 'string') return null
  const m = /^[vV]?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(name.trim())
  if (!m) return null
  return `${Number(m[1])}.${Number(m[2] ?? 0)}.${Number(m[3] ?? 0)}`
}

/** The build logs left by hand-made builds (`build-v13.8.log`, `build-1.log`). */
export function isBuildLog(name) {
  return /^build-.*\.log$/i.test(name)
}

const key = (p) => path.win32.normalize(p).replace(/[\\/]+$/, '').toLowerCase()

/** `p` is strictly inside `root` (never `root` itself). */
export function insideDist(root, p) {
  const r = key(root)
  const k = key(p)
  return k !== r && k.startsWith(`${r}\\`)
}

/**
 * The dist folders a running process was started from: its executable lies in one, or its command line names one.
 * `processes`: { exe, cmd } (either may be empty). `names`: the folders of the dist root.
 */
export function busyFolders(root, names, processes) {
  const busy = new Set()
  for (const name of names) {
    const dir = `${key(path.win32.join(root, name))}\\`
    for (const p of processes) {
      const exe = p.exe ? key(p.exe) : ''
      const cmd = p.cmd ? p.cmd.replace(/\//g, '\\').toLowerCase() : ''
      if (exe.startsWith(dir) || cmd.includes(dir) || cmd.includes(`${key(path.win32.join(root, name))}"`)) {
        busy.add(name)
        break
      }
    }
  }
  return busy
}

/**
 * What to keep and what to remove in the dist root.
 *   entries: { name, dir } of the root's entries
 *   built: the folder just built (kept)
 *   keep: names kept besides (--keep)
 *   installedHash: SHA-256 of the installed app.asar, or null
 *   asarHash: name -> SHA-256 of <name>\win-unpacked\resources\app.asar, or null
 *   busy: names a running process was started from
 * Folders: kept when built, named by --keep, matching the installed app.asar, or busy; else removed. Files: only build
 * logs (`build-*.log`) are removed, except the built one's (`build-<built>.log`); every other file stays. A name that
 * is not a plain folder name is never removed.
 */
export function planPrune({ entries, built, keep = [], installedHash = null, asarHash = {}, busy = new Set() }) {
  const kept = []
  const remove = []
  for (const e of entries) {
    if (!validName(e.name)) {
      kept.push({ name: e.name, why: '이름이 보통 폴더 이름이 아님' })
      continue
    }
    if (!e.dir) {
      if (isBuildLog(e.name) && e.name.toLowerCase() !== `build-${built}.log`.toLowerCase()) remove.push({ name: e.name, dir: false })
      else kept.push({ name: e.name, why: '파일' })
      continue
    }
    if (e.name === built) kept.push({ name: e.name, why: '이번에 만든 것' })
    else if (keep.includes(e.name)) kept.push({ name: e.name, why: '--keep' })
    else if (installedHash && asarHash[e.name] && asarHash[e.name] === installedHash) kept.push({ name: e.name, why: '설치된 판과 app.asar 가 같음' })
    else if (busy.has(e.name)) kept.push({ name: e.name, why: '실행 중인 프로그램이 여기서 시작됨' })
    else remove.push({ name: e.name, dir: true })
  }
  return { kept, remove }
}

/**
 * Review S5: why nothing may be removed, or null. `installed`: 'missing' (no installed app: nothing is kept for it),
 * 'read' (hashed), 'unreadable' (there, but could not be read or hashed: which folder matches it is unknown, so nothing
 * is removed). `processesRead`: false when the running processes could not be listed.
 */
export function pruneBlocked({ installed, processesRead }) {
  if (installed === 'unreadable') return 'the installed app.asar is there but could not be read: nothing removed'
  if (!processesRead) return 'could not list the running processes: nothing removed'
  return null
}
