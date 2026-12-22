// v13.20: 설치 도우미. 앱이 끝난 뒤(이 프로세스가 사라진 뒤) NSIS 설치 파일을 조용히(`/S`) 실행해 이미 깔린
// 자리를 그대로 덮어쓴다 — electron-builder 설치본은 업그레이드(isUpdated) 때 이전 판을 조용히 지우고 같은 폴더에
// 다시 설치하며, 사용자 데이터(%APPDATA%)·rclone 설정·보관함 캐시는 건드리지 않는다(deleteAppDataOnUninstall: false).
// 사용자가 '지금 다시 시작해 업데이트'를 눌렀으면 설치가 끝난 뒤 앱을 다시 띄운다.
//
// 도우미는 PowerShell 을 -EncodedCommand(UTF-16LE base64) 로 한 번 띄운다: 경로에 무엇이 들어 있어도 인용 문제가 없다.
// 설치가 성공(코드 0)하면 시작 점검이 보는 `pending` 표시를 지운다. 실패하면 표시가 남아 다음 시작 점검이 알린다.
//
// v13.23: v13.22 도우미가 업데이트 뒤 앱을 다시 띄우지 못한 원인과 고침
//  1) Windows PowerShell 5.1 에서 `Start-Process -PassThru -Wait` 가 돌려주는 Process 객체에는 핸들이 없을 수 있고,
//     그때 `.ExitCode` 는 예외를 삼켜 `$null` 이 된다. `$null -eq 0` 은 거짓이라 설치가 성공(코드 0)해도 성공 가지
//     전체(pending 지우기·다시 띄우기)를 건너뛰었다 — 업데이트는 설치됐지만 앱이 돌아오지 않았고 pending 표시도
//     남았다. 이제 .NET Process(UseShellExecute=false)로 띄워 WaitForExit() 뒤 ExitCode 를 그대로 읽는다.
//  2) 앱의 본 프로세스(PID)만 기다렸다. Electron 의 renderer/GPU/utility 자식은 같은 이름의 exe 라서 `app.exit(0)`
//     직후 잠깐 남을 수 있고, 그러면 설치본이 파일을 밀어내는 동안 싸우거나 새 인스턴스가 옛 단일 인스턴스 락을
//     만난다. 이제 본 프로세스가 끝난 뒤 같은 이름(CloudVault)의 프로세스가 모두 사라질 때까지(최대 15초) 기다린다.
//  3) 설치본은 `/S --updated` 로 띄운다(electron-builder 가 업데이트 때 쓰는 표시: 페이지·데이터·바로가기를 그대로 두고,
//     남은 앱 프로세스를 조용히 정리). 끝난 뒤 설치된 exe 가 실제로 있는지 짧게 재시도하며 확인하고(옛 판 언인스톨러가
//     먼저 지우므로 잠깐 없는 구간이 있다), 설치는 설치 폴더를 WorkingDirectory 로 정해 다시 띄우며, 바로 종료돼 버리면
//     (단일 인스턴스 경합·파일 잠금) 잠시 뒤 다시 시도한다. 이미 다른 인스턴스가 살아 있으면 그것으로 성공이다.
//  4) `%LOCALAPPDATA%\cloudvault-updater\install.log` 에 비밀 없는 상태만 남긴다(시각·PID 종료 여부·남은 프로세스 수·
//     설치 종료 코드·exe 존재·다시 띄운 PID/시도). PowerShell 의 `$ErrorActionPreference = 'SilentlyContinue'` 가
//     오류를 숨기지 않도록 각 단계가 결과를 스스로 기록한다.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { UPDATE_EXIT_WAIT_MS } from '../../shared/update'

/** 같은 이름의 앱 프로세스(Electron 자식 포함)가 사라지기를 더 기다려 주는 최대 시간. */
export const UPDATE_STRAY_WAIT_MS = 15_000
/** 다시 띄운 앱이 살아 있는지 보기 전에 기다리는 시간(단일 인스턴스에서 진 쪽은 이 안에 종료된다). */
export const UPDATE_RELAUNCH_CHECK_MS = 1800
/** 다시 띄우기 시도 횟수와 시도 사이의 간격. */
export const UPDATE_RELAUNCH_TRIES = 6
export const UPDATE_RELAUNCH_GAP_MS = 1200
/** 설치 뒤 exe 가 나타나기를 확인하는 재시도(횟수 × 간격). */
export const UPDATE_EXE_WAIT_TRIES = 20
export const UPDATE_EXE_WAIT_MS = 300

export type InstallPlan = {
  /** 이 앱 프로세스의 PID. 도우미가 이 프로세스가 끝날 때까지 기다린다. */
  pid: number
  /** 받아 둔 설치 파일(.exe)의 절대 경로. */
  installer: string
  /** 시작 점검이 보는 표시 파일(%LOCALAPPDATA%\cloudvault-updater\pending). */
  pendingFile: string
  /** 설치가 끝난 뒤 다시 띄울 프로그램(지금 실행 중인 앱 exe). */
  exePath: string
  relaunch: boolean
  waitMs?: number
  /** 도우미가 남기는 비밀 없는 진단 기록. 없으면 pending 파일 옆의 install.log. */
  logFile?: string
}

/** PowerShell 작은따옴표 문자열. 안의 작은따옴표는 두 번 쓴다. */
export function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}

/** Windows 경로의 폴더 부분. OS 의 path 구현과 무관하게 같은 결과를 내려고 직접 자른다(테스트가 어디서 돌든 같다). */
function winDir(p: string): string {
  const cut = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  return cut > 0 ? p.slice(0, cut) : '.'
}

/** Windows 경로의 파일 이름 부분. */
function winBase(p: string): string {
  const cut = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  return cut >= 0 ? p.slice(cut + 1) : p
}

/** 도우미 기록 파일: 정해 주지 않았으면 pending 파일과 같은 폴더의 install.log. */
export function installLogOf(p: Pick<InstallPlan, 'logFile' | 'pendingFile'>): string {
  if (p.logFile !== undefined && p.logFile !== '') return p.logFile
  const dir = winDir(p.pendingFile)
  return dir === '.' ? 'install.log' : `${dir}\\install.log`
}

/** 다시 띄울 exe 의 프로세스 이름(확장자 뗀 것). Electron 자식 프로세스들도 이 이름이다. */
export function processNameOf(exePath: string): string {
  return winBase(exePath).replace(/\.exe$/i, '')
}

/** 도우미가 실행할 PowerShell 스크립트. 한 줄씩 나뉜 보통 스크립트다(테스트가 내용을 검사한다). */
export function installScript(p: InstallPlan): string {
  const waitMs = Math.max(1000, Math.trunc(p.waitMs ?? UPDATE_EXIT_WAIT_MS))
  const pid = Math.trunc(p.pid)
  const log = installLogOf(p)
  const installerDir = winDir(p.installer)
  const exeDir = winDir(p.exePath)
  const procName = psQuote(processNameOf(p.exePath))
  const exe = psQuote(p.exePath)
  const lines = [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    `$cvLog = ${psQuote(log)}`,
    `function Write-CvLog([string]$m) { try { Add-Content -LiteralPath $cvLog -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $m) -Encoding UTF8 } catch {} }`,
    `Write-CvLog 'start pid=${pid} relaunch=${p.relaunch ? 'true' : 'false'} waitMs=${waitMs}'`,
    `$cvExe = ${exe}`,
    // 1. 이 앱의 본 프로세스가 끝나기를 기다린다(최대 waitMs). 이미 없으면 바로 넘어간다.
    `$cvGone = $false`,
    `try { $cvMain = Get-Process -Id ${pid} -ErrorAction Stop; $cvGone = [bool]$cvMain.WaitForExit(${waitMs}) } catch { $cvGone = $true }`,
    `Write-CvLog "main-exited=$cvGone"`,
    // 2. 같은 이름의 남은 앱 프로세스(Electron 자식들)가 모두 사라질 때까지 기다린다 — 파일 잠금과 단일 인스턴스 경합을 막는다.
    `$cvDeadline = (Get-Date).AddMilliseconds(${UPDATE_STRAY_WAIT_MS})`,
    `while ((Get-Date) -lt $cvDeadline) { $cvLeft = @(Get-Process -Name ${procName} -ErrorAction SilentlyContinue); if ($cvLeft.Count -eq 0) { break }; Start-Sleep -Milliseconds 250 }`,
    `$cvLeft = @(Get-Process -Name ${procName} -ErrorAction SilentlyContinue)`,
    `Write-CvLog "app-processes-left=$($cvLeft.Count)"`,
    // 2b. 끝까지 남는 것이 이 앱의 exe 에서 돌고 있으면 강제로 끝낸다. 남은 프로세스가 딱 하나일 때 설치본의
    //     실행 중 검사가 잘못 "없음"으로 답하고 옛 판 파일을 못 옮겨 설치가 실패하는 일(electron-builder #10454)을 막는다.
    `if ($cvLeft.Count -gt 0) {`,
    `  foreach ($cvP in $cvLeft) { try { if ($cvP.Path -eq $cvExe) { Stop-Process -Id $cvP.Id -Force -ErrorAction SilentlyContinue } } catch {} }`,
    `  Start-Sleep -Milliseconds 800`,
    `  $cvLeft = @(Get-Process -Name ${procName} -ErrorAction SilentlyContinue)`,
    `  Write-CvLog "app-processes-after-kill=$($cvLeft.Count)"`,
    `}`,
    `Start-Sleep -Milliseconds 500`,
    // 3. 설치 파일을 조용히(/S), 업데이트 표시(--updated)와 함께 실행하고 종료 코드를 읽는다.
    //    Start-Process -PassThru -Wait 의 .ExitCode 는 Windows PowerShell 5.1 에서 $null 이 될 수 있어 .NET 으로 띄운다.
    `$cvCode = $null`,
    `try {`,
    `  $cvPsi = New-Object System.Diagnostics.ProcessStartInfo`,
    `  $cvPsi.FileName = ${psQuote(p.installer)}`,
    `  $cvPsi.Arguments = '/S --updated'`,
    `  $cvPsi.WorkingDirectory = ${psQuote(installerDir)}`,
    `  $cvPsi.UseShellExecute = $false`,
    `  $cvInst = [System.Diagnostics.Process]::Start($cvPsi)`,
    `  if ($cvInst) { [void]$cvInst.WaitForExit(); $cvCode = $cvInst.ExitCode }`,
    `} catch { Write-CvLog "installer-error=$($_.Exception.GetType().Name)" }`,
    `Write-CvLog "installer-exit=$cvCode"`,
    `if ($cvCode -eq 0) {`,
    `  Remove-Item -LiteralPath ${psQuote(p.pendingFile)} -Force -ErrorAction SilentlyContinue`,
    `  Write-CvLog 'pending-cleared'`,
    `}`,
    // 4. 옛 판 언인스톨러가 먼저 지우고 새 파일이 나중에 놓인다: 설치된 exe 가 보일 때까지 짧게 재시도한다.
    `$cvExeOk = $false`,
    `for ($cvW = 0; $cvW -lt ${UPDATE_EXE_WAIT_TRIES}; $cvW++) { if (Test-Path -LiteralPath $cvExe -PathType Leaf) { $cvExeOk = $true; break }; Start-Sleep -Milliseconds ${UPDATE_EXE_WAIT_MS} }`,
    `Write-CvLog "exe-present=$cvExeOk"`
  ]
  if (p.relaunch) {
    lines.push(
      // 5. 설치된 앱을 설치 폴더를 WorkingDirectory 로 두고 다시 띄운다. 곧바로 끝나면(단일 인스턴스 경합·파일 잠금)
      //    잠시 뒤 다시 시도하고, 다른 인스턴스가 이미 살아 있으면 그것으로 성공으로 본다.
      `if (-not $cvExeOk) { Write-CvLog 'relaunch=skipped-no-exe' }`,
      `if ($cvExeOk) {`,
      `  $cvLaunched = $false`,
      `  for ($cvTry = 1; $cvTry -le ${UPDATE_RELAUNCH_TRIES}; $cvTry++) {`,
      `    $cvApp = $null`,
      `    try { $cvApp = Start-Process -FilePath $cvExe -WorkingDirectory ${psQuote(exeDir)} -PassThru } catch {}`,
      `    if ($cvApp) {`,
      `      Start-Sleep -Milliseconds ${UPDATE_RELAUNCH_CHECK_MS}`,
      `      if (Get-Process -Id $cvApp.Id -ErrorAction SilentlyContinue) { Write-CvLog "relaunched pid=$($cvApp.Id) try=$cvTry"; $cvLaunched = $true; break }`,
      `      $cvOther = @(Get-Process -Name ${procName} -ErrorAction SilentlyContinue)`,
      `      if ($cvOther.Count -gt 0) { Write-CvLog "running pid=$($cvOther[0].Id) try=$cvTry"; $cvLaunched = $true; break }`,
      `      Write-CvLog "relaunch-exited try=$cvTry"`,
      `    } else { Write-CvLog "relaunch-start-failed try=$cvTry" }`,
      `    Start-Sleep -Milliseconds ${UPDATE_RELAUNCH_GAP_MS}`,
      `  }`,
      `  if (-not $cvLaunched) { Write-CvLog 'relaunch-failed' }`,
      `}`
    )
  }
  lines.push(`Write-CvLog 'done'`)
  return lines.join('\n')
}

/** PowerShell -EncodedCommand 에 넣는 값(UTF-16LE base64). */
export function encodePs(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

/** `pending` 표시를 쓴다: 남은 설치 파일 이름과 버전만(비밀 없음). */
export function writePending(file: string, info: { version: string; installer: string; at: number }): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(info), 'utf8')
}

/**
 * v13.25: 도우미를 띄울 PowerShell 의 경로. PATH 가 어떤 이유로 맺혀 있어도 Windows PowerShell 은 언제나
 * `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` 에 있으므로 그 절대 경로를 먼저 쓴다(없을 때만
 * PATH 의 `powershell.exe`). PATH 를 못 찾아 spawn 이 실패하면 도우미가 영영 시작되지 않아 install.log 도
 * 만들어지지 않는다.
 */
export function psExecutableOf(
  env: { SystemRoot?: string; windir?: string } = process.env as { SystemRoot?: string; windir?: string },
  exists: (p: string) => boolean = existsSync
): string {
  const root = env.SystemRoot || env.windir || ''
  if (root !== '') {
    const full = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (exists(full)) return full
  }
  return 'powershell.exe'
}

/** 환경 변수로 받은 도우미 스크립트를 실행한다(cmd 의 명령줄은 8191자까지라 명령줄에 싣지 못한다). */
const RUN_HELPER = '$s = $env:CV_UPDATE_HELPER; Remove-Item Env:CV_UPDATE_HELPER; & ([scriptblock]::Create($s))'

/**
 * 앱이 곧 끝난다고 보고 도우미를 띄운다. 띄웠으면 true. 무엇도 던지지 않는다.
 * v13.27: PowerShell 을 `detached` 로 바로 띄우면 콘솔이 없어 아무것도 실행하지 않고 0 으로 끝난다(v13.25 의
 * 업데이트가 앱만 끄고 설치하지 않던 원인). detached 가 아니면 앱과 함께 죽는다. 그래서 cmd 의 start 로 콘솔을 만들어 띄운다.
 * v13.25: spawn 이 비동기로 실패해도(오류 이벤트) 이벤트 없는 자식이 예외를 내지 않게 하고, 프로세스가 실제로
 * 만들어진 경우(pid)에만 true 를 돌려준다 — 실패를 감추고 '넘김'을 기록하지 않도록.
 */
export function spawnInstaller(p: InstallPlan & { version: string }): boolean {
  try {
    writePending(p.pendingFile, { version: p.version, installer: path.basename(p.installer), at: Date.now() })
    const child = spawn(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/c', 'start', '""', '/min', psExecutableOf(), '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encodePs(RUN_HELPER)],
      { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, env: { ...process.env, CV_UPDATE_HELPER: installScript(p) } }
    )
    child.on('error', () => undefined)
    child.unref()
    return typeof child.pid === 'number' && child.pid > 0
  } catch {
    return false
  }
}
