// Text-level contract between build/installer.nsh, shell/CloudVault.Shell.cs, package.json and src/shared/shellContract.ts.
// Nothing here runs an installer or touches the registry; the optional makensis check only compiles.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  HANDLER_ASSEMBLY,
  HANDLER_CLASS,
  HANDLER_CLSID,
  INBOX_DIR,
  LIST_HEADER,
  MENU_TEXT,
  TEST_HANDLER_CLSID,
  UPLOAD_LIST_SWITCH,
  VERB_KEY
} from '../src/shared/shellContract'

const root = path.join(__dirname, '..')
const raw = readFileSync(path.join(root, 'build', 'installer.nsh'))
const nsh = raw.toString('utf8').replace(/^﻿/, '')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const cs = readFileSync(path.join(root, 'shell', 'CloudVault.Shell.cs'), 'utf8')

// Anchored so that customInstall does not match customInstallMode.
function macroBody(name: string): string {
  const m = new RegExp(`^!macro ${name}\\s*$`, 'm').exec(nsh)
  expect(m).not.toBeNull()
  const start = m!.index
  return nsh.slice(start, nsh.indexOf('!macroend', start))
}

/** True when `WriteRegStr HKCU "<key>" "<name>" "<value>"` is in the text (key/value may use defines). */
function writes(key: string, name: string, value: string): boolean {
  const line = new RegExp(
    `WriteRegStr HKCU "${escapeRe(key)}" "${escapeRe(name)}" "${escapeRe(value)}"`
  )
  return line.test(nsh)
}
function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const CLSID_KEY = '${CV_CLSID_KEY}'
const INPROC = '${CV_CLSID_KEY}\\InprocServer32'
const VERB = '${CV_VERB_KEY}'

describe('shell contract', () => {
  it('installer.nsh is UTF-8 with a BOM and LF', () => {
    expect([...raw.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(raw.includes(0x0d)).toBe(false)
  })

  it('installer.nsh defines the contract keys', () => {
    expect(nsh).toContain(`!define CV_HANDLER_CLSID "${HANDLER_CLSID}"`)
    expect(nsh).toContain(`!define CV_VERB_KEY "Software\\Classes\\AllFilesystemObjects\\shell\\${VERB_KEY}"`)
    expect(nsh).toContain(`!define CV_CLSID_KEY "Software\\Classes\\CLSID\\\${CV_HANDLER_CLSID}"`)
  })

  it('installer.nsh registers the verb with the contract values', () => {
    expect(writes(VERB, 'MUIVerb', MENU_TEXT)).toBe(true)
    expect(writes(VERB, 'Icon', '$INSTDIR\\CloudVault.exe,0')).toBe(true)
    expect(writes(VERB, 'Position', 'Top')).toBe(true)
    // The DropTarget key is spelled out; its Clsid is the handler's CLSID define.
    expect(nsh).toContain(
      `WriteRegStr HKCU "Software\\Classes\\AllFilesystemObjects\\shell\\${VERB_KEY}\\DropTarget" "Clsid" "\${CV_HANDLER_CLSID}"`
    )
  })

  it('installer.nsh writes the CLSID values the handler reads', () => {
    expect(writes(CLSID_KEY, '', 'CloudVault upload handler')).toBe(true)
    expect(writes(CLSID_KEY, 'Exe', '$INSTDIR\\CloudVault.exe')).toBe(true)
    expect(writes(CLSID_KEY, 'Inbox', `$APPDATA\\${pkg.name}\\${INBOX_DIR}`)).toBe(true)
    expect(writes(CLSID_KEY, 'Args', '')).toBe(true)
    expect(writes(INPROC, '', 'mscoree.dll')).toBe(true)
    expect(writes(INPROC, 'ThreadingModel', 'Apartment')).toBe(true)
    expect(writes(INPROC, 'Class', HANDLER_CLASS)).toBe(true)
    expect(
      writes(INPROC, 'Assembly', `${HANDLER_ASSEMBLY}, Version=\${SHELL_VERSION}, Culture=neutral, PublicKeyToken=null`)
    ).toBe(true)
    expect(writes(INPROC, 'RuntimeVersion', 'v4.0.30319')).toBe(true)
    // CodeBase is file:/// + the DLL path with slashes, built in customInstall.
    expect(writes(INPROC, 'CodeBase', '$R9')).toBe(true)
    const install = macroBody('customInstall')
    expect(install).toContain('StrCpy $R9 "file:///$R9"')
    expect(install).toContain('${CV_SHELL_ROOT}\\${SHELL_VERSION}\\CloudVault.Shell.dll')
    expect(install).toContain('Call CvSlashes')
  })

  it('installer.nsh writes the CLSID in both registry views', () => {
    const body = macroBody('customInstall')
    expect(body).toMatch(/SetRegView 64\s+!insertmacro cvWriteClsid/)
    expect(body).toMatch(/SetRegView 32\s+!insertmacro cvWriteClsid/)
  })

  it("the inbox the installer names is the app's userData inbox", () => {
    expect(pkg.name).toBe('cloudvault')
    expect(INBOX_DIR).toBe('inbox')
    expect(nsh).toContain(`$APPDATA\\${pkg.name}\\${INBOX_DIR}`)
  })

  it('installs per user only', () => {
    expect(macroBody('customInstallMode')).toContain('StrCpy $isForceCurrentInstall "1"')
  })

  it('helper functions are not compiled into the uninstaller pass', () => {
    const guard = nsh.indexOf('!ifndef BUILD_UNINSTALLER')
    expect(guard).toBeGreaterThanOrEqual(0)
    const end = nsh.indexOf('!endif', guard)
    for (const fn of ['Function CvSlashes', 'Function CvPruneOldVersions']) {
      const at = nsh.indexOf(fn)
      expect(at).toBeGreaterThan(guard)
      expect(at).toBeLessThan(end)
    }
  })

  it('uninstall keeps everything on update', () => {
    const body = macroBody('customUnInstall')
    const gate = /\$\{ifNot\}\s+\$\{isUpdated\}/.exec(body)
    expect(gate).not.toBeNull()
    const gateEnd = body.indexOf('${endIf}', gate!.index)
    expect(gateEnd).toBeGreaterThan(gate!.index)
    const removals = [...body.matchAll(/^\s*(DeleteRegKey|RMDir)\b.*$/gm)]
    expect(removals.length).toBeGreaterThanOrEqual(4)
    for (const removal of removals) {
      expect(removal.index!).toBeGreaterThan(gate!.index)
      expect(removal.index!).toBeLessThan(gateEnd)
    }
    expect(body).toMatch(/DeleteRegKey HKCU "\$\{CV_VERB_KEY\}"/)
    expect(body).toMatch(/SetRegView 64\s+DeleteRegKey HKCU "\$\{CV_CLSID_KEY\}"/)
    expect(body).toMatch(/SetRegView 32\s+DeleteRegKey HKCU "\$\{CV_CLSID_KEY\}"/)
    expect(body).toContain('RMDir /r "${CV_SHELL_ROOT}"')
  })

  it('no REBOOTOK', () => {
    expect(nsh).not.toContain('/REBOOTOK')
  })

  it('v13.23: the running-app check counts a single match in Windows PowerShell 5.1 (electron-builder #10454)', () => {
    const body = macroBody('customCheckAppRunning')
    // every CIM pipeline that reads .Count must be wrapped in @(...): one CimInstance has no .Count in PS 5.1
    const counts = [...body.matchAll(/Get-CimInstance[^\n]*?\)\.Count/g)].map((m) => m[0])
    expect(counts.length).toBeGreaterThanOrEqual(1)
    for (const line of body.split('\n')) {
      if (!line.includes('Get-CimInstance') || !line.includes('.Count')) continue
      expect(line).toContain('@(Get-CimInstance')
      expect(line).toContain('}).Count')
    }
    expect(body).toContain('Stop-Process -Id $$_.ProcessId -Force')
    expect(body).toMatch(/If|if/)
    expect(body).not.toContain('$(appRunning)')
  })

  it('v13.23: a non-zero old-uninstaller code does not abort a silent update that already removed the old app', () => {
    const body = macroBody('cvOldUninstallCheck')
    expect(body).toContain('${FileExists} "$INSTDIR\\CloudVault.exe"')
    expect(body).toContain("ExecWait '\"$PLUGINSDIR\\old-uninstaller.exe\" /S /KEEP_APP_DATA $0 _?=$INSTDIR' $R0")
    expect(body).toContain('Stop-Process -Id $$_.ProcessId -Force')
    expect(nsh).toContain('!macro customUnInstallCheck')
    expect(nsh).toContain('!macro customUnInstallCheckCurrentUser')
    // a silent failure must not leave a message box waiting (it would hold the single-installer mutex)
    const silentQuit = /\$\{if\} \$\{Silent\}\s+Quit\s+\$\{endif\}\s+MessageBox/g
    expect((body.match(silentQuit) ?? []).length).toBe(1)
  })

  it('v13.23: only a silent install replacing an old install without --updated starts the app itself', () => {
    const init = macroBody('customInit')
    expect(init).toContain('IfFileExists "$INSTDIR\\CloudVault.exe"')
    const install = macroBody('customInstall')
    const block = /\$\{if\} \$\{Silent\}\s+\$\{andIfNot\} \$\{isUpdated\}\s+\$\{andIf\} \$CvHadOldInstall == "1"\s+ExecShell "open" "\$INSTDIR\\CloudVault\.exe" SW_SHOWNORMAL\s+\$\{endIf\}/.exec(install)
    expect(block).not.toBeNull()
  })

  it('the C# handler carries the same contract', () => {
    const bare = (clsid: string): string => clsid.replace(/[{}]/g, '')
    expect(cs.toLowerCase()).toContain(bare(HANDLER_CLSID).toLowerCase())
    expect(cs.toLowerCase()).toContain(bare(TEST_HANDLER_CLSID).toLowerCase())
    expect(cs).toContain(LIST_HEADER)
    expect(cs).toContain(`--${UPLOAD_LIST_SWITCH}`)
  })

  it('package.json ships the handler', () => {
    expect(pkg.build.extraResources).toContainEqual({
      from: 'build/shell-out/CloudVault.Shell.dll',
      to: 'shell/CloudVault.Shell.dll'
    })
    expect(pkg.scripts.dist.startsWith('node scripts/build-shell.mjs')).toBe(true)
  })
})

// Compile-only check of both electron-builder passes (installer with customInstall, uninstaller pass with
// BUILD_UNINSTALLER). Warnings are fatal like electron-builder's -WX. The output is never run.
function findMakensis(): string | undefined {
  const base = path.join(process.env.LOCALAPPDATA ?? '', 'electron-builder', 'Cache', 'nsis-3.0.4.1')
  if (!existsSync(base)) return undefined
  for (const sub of ['.', ...readdirSync(base)]) {
    const candidate = path.join(base, sub, 'makensis.exe')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}
const nsis = findMakensis()

describe.skipIf(nsis === undefined)('installer.nsh compiles with makensis', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'cv-nsis-'))
  const resources = path.join(tmp, 'res')
  mkdirSync(path.join(resources, 'shell-out'), { recursive: true })
  writeFileSync(path.join(resources, 'shell-out', 'version.nsh'), '!define SHELL_VERSION "0.1.0.1"\n')
  const header = [
    '!macro _isUpdated _a _b _t _f',
    '  StrCpy $R9 "false"',
    '  StrCmp "$R9" "true" `${_t}` `${_f}`',
    '!macroend',
    '!define isUpdated `"" isUpdated ""`',
    `!include "${path.join(root, 'build', 'installer.nsh')}"`,
    '!include "LogicLib.nsh"',
    'RequestExecutionLevel user'
  ]
  const passA = [
    ...header,
    'Var isForceCurrentInstall',
    'Var PowerShellPath',
    'Name "A"',
    `OutFile "${path.join(tmp, 'a.exe')}"`,
    'Function .onInit',
    '  StrCpy $PowerShellPath "$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe"',
    '  !insertmacro customInit',
    'FunctionEnd',
    'Section "install"',
    '  !insertmacro customInstallMode',
    '  !insertmacro customCheckAppRunning',
    '  !insertmacro customInstall',
    'SectionEnd'
  ]
  const passB = [
    ...header,
    'Var PowerShellPath',
    'Name "B"',
    `OutFile "${path.join(tmp, 'b.exe')}"`,
    'SilentInstall silent',
    'Function .onInit',
    `  WriteUninstaller "${path.join(tmp, 'un.exe')}"`,
    '  Quit',
    'FunctionEnd',
    'Function un.checkAppRunning',
    '  StrCpy $PowerShellPath "$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe"',
    '  !insertmacro customCheckAppRunning',
    'FunctionEnd',
    'Function un.checkUninstallResult',
    '  !insertmacro customUnInstallCheck',
    'FunctionEnd',
    'Section "install"',
    'SectionEnd',
    'Section "un.install"',
    '  !insertmacro customUnInstall',
    '  Call un.checkAppRunning',
    '  Call un.checkUninstallResult',
    'SectionEnd'
  ]
  function compile(name: string, lines: string[], uninstallerPass: boolean): void {
    const file = path.join(tmp, name)
    writeFileSync(file, lines.join('\n') + '\n')
    const args = ['-WX', '-V2', `-DBUILD_RESOURCES_DIR=${resources}`, '-DAPP_64']
    if (uninstallerPass) args.push('-DBUILD_UNINSTALLER')
    args.push(file)
    execFileSync(nsis!, args, { stdio: 'pipe' })
  }

  it('compiles the installer pass', () => {
    compile('a.nsi', passA, false)
  })
  it('compiles the uninstaller pass without unreferenced-function warnings', () => {
    compile('b.nsi', passB, true)
    rmSync(tmp, { recursive: true, force: true })
  })
})
