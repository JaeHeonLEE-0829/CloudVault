// v13.20: 설치 도우미. 앱이 끝난 뒤(이 프로세스가 사라진 뒤) NSIS 설치 파일을 조용히(`/S`) 실행해 이미 깔린
// 자리를 그대로 덮어쓴다 — electron-builder 설치본은 업그레이드(isUpdated) 때 이전 판을 조용히 지우고 같은 폴더에
// 다시 설치하며, 사용자 데이터(%APPDATA%)·rclone 설정·보관함 캐시는 건드리지 않는다(deleteAppDataOnUninstall: false).
// 사용자가 '지금 다시 시작해 업데이트'를 눌렀으면 설치가 끝난 뒤 앱을 다시 띄운다.
//
// 도우미는 PowerShell 을 -EncodedCommand(UTF-16LE base64) 로 한 번 띄운다: 경로에 무엇이 들어 있어도 인용 문제가 없다.
// 설치가 성공(코드 0)하면 시작 점검이 보는 `pending` 표시를 지운다. 실패하면 표시가 남아 다음 시작 점검이 알린다.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { UPDATE_EXIT_WAIT_MS } from '../../shared/update'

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
}

/** PowerShell 작은따옴표 문자열. 안의 작은따옴표는 두 번 쓴다. */
export function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}

/** 도우미가 실행할 PowerShell 스크립트. 한 줄씩 나뉜 보통 스크립트다(테스트가 내용을 검사한다). */
export function installScript(p: InstallPlan): string {
  const waitMs = Math.trunc(p.waitMs ?? UPDATE_EXIT_WAIT_MS)
  const lines = [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    `try { $cv0 = Get-Process -Id ${Math.trunc(p.pid)} -ErrorAction Stop; [void]$cv0.WaitForExit(${waitMs}) } catch {}`,
    `Start-Sleep -Milliseconds 500`,
    `$cv = Start-Process -FilePath ${psQuote(p.installer)} -ArgumentList '/S' -PassThru -Wait`,
    `if ($cv -and $cv.ExitCode -eq 0) {`,
    `  Remove-Item -LiteralPath ${psQuote(p.pendingFile)} -Force -ErrorAction SilentlyContinue`
  ]
  if (p.relaunch) {
    lines.push(`  Start-Sleep -Milliseconds 500`, `  Start-Process -FilePath ${psQuote(p.exePath)}`)
  }
  lines.push(`}`)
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

/** 앱이 곧 끝난다고 보고 도우미를 띄운다. 띄웠으면 true. 무엇도 던지지 않는다. */
export function spawnInstaller(p: InstallPlan & { version: string }): boolean {
  try {
    writePending(p.pendingFile, { version: p.version, installer: path.basename(p.installer), at: Date.now() })
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encodePs(installScript(p))],
      { detached: true, stdio: 'ignore', windowsHide: true }
    )
    child.unref()
    return true
  } catch {
    return false
  }
}
