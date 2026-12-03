// Ends cryptcheck processes of this profile that a crash left running (rclone started them as children of the daemon).
import { execFile } from 'node:child_process'
import { CRYPTCHECK_CONF } from './tempfiles'

export type ProcessInfo = { pid: number; commandLine: string }

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const slashes = (s: string): string => s.split('\\').join('/').toLowerCase()

/** rclone processes whose command line names a cryptcheck-*.conf directly inside tmpDir (case-insensitive, \ or /). */
export function leftoverCheckPids(processes: ProcessInfo[], tmpDir: string): number[] {
  // The file-name part is taken from CRYPTCHECK_CONF itself, so the two can not drift apart.
  const name = CRYPTCHECK_CONF.source.replace(/^\^|\$$/g, '')
  const dir = slashes(tmpDir).replace(/\/+$/, '')
  const re = new RegExp(`(^|[\\s"'=])${escapeRe(dir)}/${name}(?=$|[\\s"'])`, 'i')
  const pids: number[] = []
  for (const p of processes) {
    if (typeof p?.commandLine === 'string' && re.test(slashes(p.commandLine))) pids.push(p.pid)
  }
  return pids
}

/** rclone.exe processes with their command lines (PowerShell Get-CimInstance Win32_Process, 15 s limit); [] on any failure. */
export function listRcloneProcesses(): Promise<ProcessInfo[]> {
  const script =
    "Get-CimInstance Win32_Process -Filter \"Name='rclone.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"
  return new Promise((resolve) => {
    try {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => {
          if (err) return resolve([])
          try {
            const text = String(stdout).trim()
            if (!text) return resolve([])
            const parsed = JSON.parse(text)
            const rows: any[] = Array.isArray(parsed) ? parsed : [parsed]
            resolve(
              rows
                .filter((r) => r && Number.isInteger(r.ProcessId))
                .map((r) => ({
                  pid: r.ProcessId as number,
                  commandLine: typeof r.CommandLine === 'string' ? r.CommandLine : ''
                }))
            )
          } catch {
            resolve([])
          }
        }
      )
    } catch {
      resolve([])
    }
  })
}

/** Kills the matches; logs `남아 있던 내용 비교 n개를 끝냈습니다` when n > 0. Never throws. */
export async function stopLeftoverChecks(
  tmpDir: string,
  o: { list?: () => Promise<ProcessInfo[]>; kill?: (pid: number) => void; log?: (line: string) => void } = {}
): Promise<number> {
  const list = o.list ?? listRcloneProcesses
  const kill = o.kill ?? ((pid: number) => process.kill(pid))
  let ended = 0
  try {
    for (const pid of leftoverCheckPids(await list(), tmpDir)) {
      try {
        kill(pid)
        ended++
      } catch {
        /* already gone */
      }
    }
    if (ended > 0) o.log?.(`남아 있던 내용 비교 ${ended}개를 끝냈습니다`)
  } catch {
    /* nothing to end */
  }
  return ended
}
