// Windows keeps programs with ordinary rights from reaching one that runs as administrator: nothing dragged from Explorer
// lands in its window, and a right-click request (a second start) never arrives. CloudVault needs no such rights, but gets
// them from whatever started it (a terminal, an installer), and every restart after an update passed them on.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { LOWERED_ARG } from './safety/runMarker'
import { psExecutableOf } from './update/install'

/** One argument as a Windows command line needs it. */
export function winQuote(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

/** `whoami /groups`: the integrity level of an administrator (or the system). */
export const isHighIntegrity = (groups: string): boolean => /S-1-16-(12288|16384)\b/.test(groups)

// Explorer runs with the user's ordinary rights: what it is asked to start has them too. 'started' only once the new
// process is there, so that the app never just goes away.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
$windows = [Activator]::CreateInstance([Type]::GetTypeFromCLSID('9BA05972-F6A8-11CF-A442-00A0C90A8F39'))
$handle = 0
$desktop = $windows.FindWindowSW(0, 0, 8, [ref]$handle, 1)
$known = @(Get-Process -Name $env:CV_LOWER_NAME -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$desktop.Document.Application.ShellExecute($env:CV_LOWER_EXE, $env:CV_LOWER_ARGS, (Split-Path $env:CV_LOWER_EXE), 'open', 1)
foreach ($i in 1..50) {
  Start-Sleep -Milliseconds 200
  if (Get-Process -Name $env:CV_LOWER_NAME -ErrorAction SilentlyContinue | Where-Object { $known -notcontains $_.Id }) { 'started'; exit }
}
`

/**
 * Started as administrator: starts the app again with ordinary rights and says true (this process is to end). False: go on.
 * Before the single-instance lock, which the new process needs.
 */
export function restartLowered(argv: readonly string[]): boolean {
  if (process.platform !== 'win32' || argv.includes(LOWERED_ARG)) return false
  try {
    const whoami = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe')
    if (!isHighIntegrity(execFileSync(whoami, ['/groups', '/fo', 'csv', '/nh'], { encoding: 'latin1', windowsHide: true, timeout: 5000 }))) return false
    const answer = execFileSync(psExecutableOf(), ['-NoProfile', '-NonInteractive', '-Command', '& ([ScriptBlock]::Create([Console]::In.ReadToEnd()))'], {
      input: SCRIPT,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20_000,
      env: {
        ...process.env,
        CV_LOWER_EXE: process.execPath,
        CV_LOWER_NAME: path.parse(process.execPath).name,
        CV_LOWER_ARGS: [...argv.slice(1), LOWERED_ARG].map(winQuote).join(' ')
      }
    })
    return answer.includes('started')
  } catch {
    return false
  }
}
