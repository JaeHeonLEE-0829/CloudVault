// Builds the Explorer handler (shell/CloudVault.Shell.cs) with the C# compiler of .NET Framework 4.
//   node scripts/build-shell.mjs          build/shell-out/CloudVault.Shell.dll and version.nsh
//   node scripts/build-shell.mjs --test   build/shell-test/CloudVault.Shell.Test.dll and version.nsh: TEST_HANDLER, the
//                                         test CLSID (never installed)
//   --out <folder>                        build there instead (the tests build into os.tmpdir())
// Every build has the assembly version 0.1.0.<n>, n = minutes since 2026-01-01 UTC % 65000, written to a generated
// AssemblyVersion file compiled along; version.nsh holds it for the installer: !define SHELL_VERSION "0.1.0.<n>".
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const test = args.includes('--test')
const outAt = args.indexOf('--out')
if (outAt >= 0 && !args[outAt + 1]) {
  console.error('build-shell: --out needs a folder')
  process.exit(2)
}
const outDir = outAt >= 0 ? path.resolve(args[outAt + 1]) : path.join(root, 'build', test ? 'shell-test' : 'shell-out')
const dll = path.join(outDir, test ? 'CloudVault.Shell.Test.dll' : 'CloudVault.Shell.dll')
const nsh = path.join(outDir, 'version.nsh')

const windows = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
const csc = ['Framework64', 'Framework']
  .map((dir) => path.join(windows, 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe'))
  .find((file) => fs.existsSync(file))
if (!csc) {
  console.error('build-shell: csc.exe of .NET Framework 4 not found')
  process.exit(1)
}

const minutes = Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 60_000)
const version = `0.1.0.${((minutes % 65000) + 65000) % 65000}`

fs.mkdirSync(outDir, { recursive: true })
// A failed build leaves neither an old DLL nor a version.nsh that does not match it.
fs.rmSync(dll, { force: true })
fs.rmSync(nsh, { force: true })
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudvault-shell-build-'))
try {
  const versionFile = path.join(temp, 'AssemblyVersion.cs')
  fs.writeFileSync(versionFile, `[assembly: System.Reflection.AssemblyVersion("${version}")]\n`)
  execFileSync(
    csc,
    [
      '-nologo',
      '-target:library',
      '-platform:anycpu',
      '-optimize+',
      // The source is UTF-8 without BOM (Korean messages); compiler messages in UTF-8 too.
      '-codepage:65001',
      '-utf8output',
      ...(test ? ['-define:TEST_HANDLER'] : []),
      `-out:${dll}`,
      path.join(root, 'shell', 'CloudVault.Shell.cs'),
      versionFile
    ],
    { stdio: 'inherit', windowsHide: true }
  )
} catch {
  console.error('build-shell: csc failed')
  process.exitCode = 1
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
if (process.exitCode !== 1) {
  fs.writeFileSync(nsh, `!define SHELL_VERSION "${version}"\n`)
  console.log(`build-shell: ${dll} ${version}`)
}
