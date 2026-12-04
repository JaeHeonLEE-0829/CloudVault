// The Explorer handler (shell/CloudVault.Shell.cs) and its build script. The real and the test DLL are built into
// os.tmpdir() by scripts/build-shell.mjs, the test-only harness (shell/ShellHarness.cs) is compiled next to the real one
// and runs handler functions. Nothing is registered: these tests never touch the registry.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import {
  HANDLER_ASSEMBLY,
  HANDLER_CLASS,
  HANDLER_CLSID,
  LIST_HEADER,
  TEST_HANDLER_CLSID,
  UPLOAD_LIST_SWITCH
} from '../src/shared/shellContract'

const root = path.join(__dirname, '..')
const windows = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows'
const csc = ['Framework64', 'Framework']
  .map((dir) => path.join(windows, 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe'))
  .find((file) => existsSync(file))
const noCsc = csc === undefined

let tmp = ''
let realDll = ''
let testDll = ''
let harness = ''
let buildStart = 0
let buildEnd = 0

function run(file: string, args: string[]): string {
  try {
    return execFileSync(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true })
  } catch (e) {
    const err = e as Error & { stdout?: string; stderr?: string }
    throw new Error(`${err.message}\n${err.stdout ?? ''}${err.stderr ?? ''}`)
  }
}

const shell = (...args: string[]): string => run(harness, args)

/** Paths for the harness to read: UTF-8, one per line. */
function pathsFile(name: string, paths: string[]): string {
  const file = path.join(tmp, name)
  writeFileSync(file, paths.join('\n'), 'utf8')
  return file
}

/** The harness's key=value lines. */
function fields(text: string): Record<string, string> {
  return Object.fromEntries(
    text.split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
  )
}

/** Local time as the number yyyyMMddHHmmss. */
function localStamp(d: Date): number {
  const p = (n: number) => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
  return Number(`${date}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`)
}

const minutesSince2026 = (ms: number) => Math.floor((ms - Date.UTC(2026, 0, 1)) / 60_000)

beforeAll(() => {
  if (!csc) return
  tmp = mkdtempSync(path.join(os.tmpdir(), 'cloudvault-shell-'))
  const script = path.join(root, 'scripts', 'build-shell.mjs')
  buildStart = Date.now()
  run(process.execPath, [script, '--out', path.join(tmp, 'real')])
  run(process.execPath, [script, '--test', '--out', path.join(tmp, 'test')])
  buildEnd = Date.now()
  realDll = path.join(tmp, 'real', 'CloudVault.Shell.dll')
  testDll = path.join(tmp, 'test', 'CloudVault.Shell.Test.dll')
  // Next to the real DLL, where the harness looks for it.
  harness = path.join(tmp, 'real', 'ShellHarness.exe')
  run(csc, [
    '-nologo',
    '-utf8output',
    '-codepage:65001',
    '-target:exe',
    '-platform:anycpu',
    `-out:${harness}`,
    `-r:${realDll}`,
    path.join(root, 'shell', 'ShellHarness.cs')
  ])
}, 120_000)

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true })
})

it.skipIf(noCsc)('WriteList writes the v1 header and every path in order as UTF-8 without BOM', () => {
  const paths = ['C:\\t\\가나 다.txt', '\\\\srv\\공유\\b', 'D:\\사진\\여름 휴가']
  const list = shell('write-list', path.join(tmp, 'inbox-order'), pathsFile('order.txt', paths))
  const bytes = readFileSync(list)
  expect([...bytes.subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf])
  const text = bytes.toString('utf8')
  expect(text).toBe('cloudvault-upload-list v1\r\nC:\\t\\가나 다.txt\r\n\\\\srv\\공유\\b\r\nD:\\사진\\여름 휴가\r\n')
  // The app checks the first line against its own copy of the contract.
  expect(text.split('\r\n')[0]).toBe(LIST_HEADER)
})

it.skipIf(noCsc)('WriteList names the file yyyyMMdd-HHmmss-xxxxxxxx.txt inside the inbox', () => {
  // A new inbox, two folders deep: WriteList makes it.
  const inbox = path.join(tmp, '새 폴더', 'inbox')
  const from = localStamp(new Date())
  const lists = shell('write-list', inbox, pathsFile('name.txt', ['C:\\a.txt']), '2').split('\n')
  const to = localStamp(new Date())
  expect(lists).toHaveLength(2)
  for (const list of lists) {
    expect(path.dirname(list)).toBe(inbox)
    const name = /^(\d{8})-(\d{6})-[0-9a-f]{8}\.txt$/.exec(path.basename(list))
    expect(name, path.basename(list)).not.toBeNull()
    // Local time of the request, month before day and 24-hour clock.
    const stamp = Number(name![1] + name![2])
    expect(stamp).toBeGreaterThanOrEqual(from)
    expect(stamp).toBeLessThanOrEqual(to)
  }
  // Two requests in the same second still get two files.
  expect(lists[0]).not.toBe(lists[1])
  expect(readdirSync(inbox).sort()).toEqual(lists.map((list) => path.basename(list)).sort())
})

it.skipIf(noCsc)(
  'WriteList takes 3,000 long Korean paths',
  () => {
    const paths = Array.from(
      { length: 3000 },
      (_, i) => `D:\\자료\\${'가나다라마바사아자차'.repeat(19)}\\파일 ${String(i).padStart(4, '0')}.txt`
    )
    expect(paths[0]).toHaveLength(208)
    const list = shell('write-list', path.join(tmp, 'inbox-many'), pathsFile('many.txt', paths))
    const text = readFileSync(list, 'utf8')
    expect(text.endsWith('\r\n')).toBe(true)
    const lines = text.slice(0, -2).split('\r\n')
    expect(lines).toHaveLength(3001)
    expect(lines[0]).toBe('cloudvault-upload-list v1')
    expect(lines.slice(1)).toEqual(paths)
  },
  60_000
)

it.skipIf(noCsc)('CommandLine quotes the exe and the list file', () => {
  const exe = 'C:\\Program Files\\CV\\CloudVault.exe'
  // Each run prints CommandLine (the whole line CreateProcessW is given), then Arguments (its part after the exe).
  expect(shell('command-line', exe, '', 'C:\\a b\\l.txt').split('\n')).toEqual([
    '"C:\\Program Files\\CV\\CloudVault.exe" --upload-list "C:\\a b\\l.txt"',
    '--upload-list "C:\\a b\\l.txt"'
  ])
  const withArgs = shell('command-line', exe, '--user-data-dir=C:\\sb', 'C:\\a b\\l.txt').split('\n')
  expect(withArgs).toEqual([
    '"C:\\Program Files\\CV\\CloudVault.exe" --user-data-dir=C:\\sb --upload-list "C:\\a b\\l.txt"',
    '--user-data-dir=C:\\sb --upload-list "C:\\a b\\l.txt"'
  ])
  // The switch is the one the app looks for.
  expect(withArgs[0]).toContain(` --${UPLOAD_LIST_SWITCH} "`)
})

it.skipIf(noCsc)('the handler class has no static fields', () => {
  for (const dll of [realDll, testDll]) {
    // handler: every static field of the handler class (constants too).
    // assembly: static fields that hold state (not constants) in any type of the DLL.
    expect(fields(shell('static-fields', dll, HANDLER_CLASS)), dll).toEqual({ handler: '0', assembly: '0' })
  }
})

it.skipIf(noCsc)('both builds carry the contract CLSID, class and assembly name, and the version of version.nsh', () => {
  const minutes = new Set<number>()
  for (let m = minutesSince2026(buildStart); m <= minutesSince2026(buildEnd); m++) minutes.add(m % 65000)
  const builds = [
    { dll: realDll, clsid: HANDLER_CLSID, assembly: HANDLER_ASSEMBLY },
    { dll: testDll, clsid: TEST_HANDLER_CLSID, assembly: 'CloudVault.Shell.Test' }
  ]
  for (const build of builds) {
    const nsh = readFileSync(path.join(path.dirname(build.dll), 'version.nsh'), 'utf8')
    const version = /^!define SHELL_VERSION "(0\.1\.0\.(\d+))"\r?\n$/.exec(nsh)
    expect(version, nsh).not.toBeNull()
    // 0.1.0.<minutes since 2026-01-01 UTC % 65000> at build time.
    expect([...minutes]).toContain(Number(version![2]))
    expect(fields(shell('contract', build.dll, HANDLER_CLASS))).toEqual({
      guid: build.clsid,
      assembly: build.assembly,
      version: version![1],
      comVisible: 'True',
      dropTarget: 'True'
    })
  }
})

it.skipIf(noCsc)('a failure is logged as one line with the item count and told in Korean', () => {
  const out = shell('failure-text', '2026-12-03T04:05:06.789Z', '3', '디스크에 공간이\r\n부족합니다.\r\n')
  expect(out.split('\n')).toEqual([
    '2026-12-03T04:05:06.789Z 우클릭 요청 실패 (3개): IOException: 디스크에 공간이 부족합니다.',
    'CloudVault 를 시작하지 못했습니다: 디스크에 공간이 부족합니다.'
  ])
})

it.skipIf(noCsc)('a failure is logged in the logs folder beside the inbox, or under %APPDATA%\\cloudvault without one', () => {
  // The installed app's Inbox: the log stays at %APPDATA%\cloudvault\logs\shell.log.
  expect(shell('log-path', 'C:\\Users\\u\\AppData\\Roaming\\cloudvault\\inbox')).toBe(
    'C:\\Users\\u\\AppData\\Roaming\\cloudvault\\logs\\shell.log'
  )
  // A test registration's Inbox is in its sandbox profile (a trailing backslash changes nothing).
  expect(shell('log-path', 'D:\\시험 프로필\\inbox\\')).toBe('D:\\시험 프로필\\logs\\shell.log')
  // Inbox could not be read: the installed app's logs folder.
  const fallback = path.join(process.env.APPDATA ?? '', 'cloudvault', 'logs', 'shell.log')
  expect(shell('log-path')).toBe(fallback)
  expect(shell('log-path', '')).toBe(fallback)
})

it.skipIf(noCsc)(
  'ReadPaths reads every CF_HDROP path of a 3,000-item selection in order, longer than MAX_PATH too',
  () => {
    const paths = Array.from({ length: 2999 }, (_, i) => `C:\\사진\\${'여름휴가'.repeat(48)}\\${i}.jpg`)
    paths.push(`\\\\서버\\공유\\${'아주긴이름'.repeat(60)}`)
    expect(paths[2999].length).toBeGreaterThan(260)
    expect(shell('read-drop', pathsFile('drop.txt', paths)).split('\n')).toEqual(paths)
  },
  60_000
)

it.skipIf(noCsc)(
  'Drop reads a 10,000-item CF_HDROP of 200-character paths in under 200 ms',
  () => {
    const paths = Array.from(
      { length: 10000 },
      (_, i) => `C:\\자료\\${'가나다라마바사아자차'.repeat(19)}\\${String(i).padStart(5, '0')}.txt`
    )
    expect(paths[0]).toHaveLength(206)
    // Timed inside the harness: ReadPaths alone, from GetData to the list.
    const timed = fields(shell('time-read-drop', pathsFile('timed.txt', paths)))
    expect({ count: timed.count, same: timed.same }).toEqual({ count: '10000', same: 'True' })
    expect(Number(timed.ms)).toBeLessThan(200)
  },
  60_000
)

it.skipIf(noCsc)('Drop still reads an ANSI CF_HDROP', () => {
  const paths = ['C:\\docs\\a b.txt', '\\\\server\\share\\c', 'D:\\x']
  expect(shell('read-drop', pathsFile('ansi.txt', paths), 'ansi').split('\n')).toEqual(paths)
})

it.skipIf(noCsc)(
  'Start runs the exe in its folder with the command line and lets it inherit no handle',
  async () => {
    // The harness holds an inheritable handle to a marker file and starts itself through UploadRequest.Start; the
    // child reports what it got. A child that inherited handles would keep e.g. a file dialog host's pipes open.
    const report = path.join(tmp, 'child report.txt')
    const listFile = path.join(tmp, '목록 폴더', 'l.txt')
    const [commandLine, marker] = shell('start-child', report, listFile).split('\n')
    expect(marker).toBe(`${report}.marker`)
    const deadline = Date.now() + 20_000
    while (!existsSync(report) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fields(readFileSync(report, 'utf8'))).toEqual({
      commandLine,
      directory: path.dirname(harness),
      switch: '--upload-list',
      listFile,
      handlePath: ''
    })
  },
  30_000
)
