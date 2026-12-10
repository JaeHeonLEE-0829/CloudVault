// v13.7 review note 10: an app that crashed leaves 7-Zip running (nothing ties it to the app), and the next start can
// not remove its temp folder while 7-Zip writes there. The job writes down 7-Zip's process id and when it started; at
// the next start such a process is ended — only when that id is alive now, its image is `7z.exe` (tasklist), its
// program is exactly the app's own 7z.exe and it started when the job said (both asked of Windows for that one id).
// Never by image name; every Windows program by its full path.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { killTreeWindows, systemTool } from './sevenZip'

/** What Windows says of one process id: its image name, its program's full path and start time when they were told. */
export type ProcInfo = { image: string; path?: string; startedAt?: number }

/** Runs a program; its output (UTF-8), or null when it could not run or took longer than `ms`. */
function output(file: string, args: string[], ms: number): Promise<string | null> {
  return new Promise((resolve) => {
    let out = ''
    let done = false
    let c: ReturnType<typeof spawn> | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const end = (v: string | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(v)
    }
    try {
      c = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      end(null)
      return
    }
    const child = c
    timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* gone */
      }
      end(null)
    }, ms)
    child.stdout?.on('data', (d: Buffer) => (out += d.toString('utf8')))
    child.on('error', () => end(null))
    child.on('close', (code) => end(code === 0 ? out : null))
  })
}

/**
 * One process id as Windows has it now, or null when no such process runs (or Windows could not be asked).
 * `tasklist /FI "PID eq N" /FO CSV /NH` for the image name; for a `7z.exe`, PowerShell's Get-Process for that one id
 * for the program's path and start time (tasklist names neither).
 */
export async function processInfo(pid: number): Promise<ProcInfo | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null
  const list = await output(systemTool('tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], 10_000)
  if (list === null) return null
  const row = list
    .split(/\r?\n/)
    .map((l) => l.match(/"([^"]*)"/g)?.map((x) => x.slice(1, -1)) ?? [])
    .find((cells) => cells.length >= 2 && cells[1] === String(pid))
  if (!row) return null
  const info: ProcInfo = { image: row[0] }
  if (row[0].toLowerCase() !== '7z.exe') return info
  const ps = systemTool(path.join('WindowsPowerShell', 'v1.0', 'powershell.exe'))
  // UTF-8 out: a profile path may hold Hangul. `pid` is a checked integer: nothing else goes into the script.
  const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $p = Get-Process -Id ${pid} -ErrorAction Stop; '{0}|{1}' -f $p.Path, ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()`
  const told = await output(ps, ['-NoProfile', '-NonInteractive', '-Command', script], 20_000)
  const m = told === null ? null : /^(.*)\|(\d+)\s*$/m.exec(told.trim())
  if (m) {
    info.path = m[1]
    info.startedAt = Number(m[2])
  }
  return info
}

/** How far apart the start the job wrote down and the one Windows tells may be. */
export const START_SLACK_MS = 10_000

/** Whether `info` is the app's own 7z.exe (`exe`, full path) started at about `startedAt`. */
export function isOwn7z(info: ProcInfo | null, exe: string, startedAt: number): boolean {
  if (!info || info.image.toLowerCase() !== '7z.exe' || !info.path || info.startedAt === undefined) return false
  if (path.resolve(info.path).toLowerCase() !== path.resolve(exe).toLowerCase()) return false
  return Math.abs(info.startedAt - startedAt) <= START_SLACK_MS
}

export type Procs = {
  info: (pid: number) => Promise<ProcInfo | null>
  killTree: (pid: number) => Promise<void>
}

export const windowsProcs: Procs = { info: processInfo, killTree: killTreeWindows }
