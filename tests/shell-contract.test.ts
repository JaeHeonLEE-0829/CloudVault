// Text-level contract between build/installer.nsh, shell/CloudVault.Shell.cs, package.json and src/shared/shellContract.ts.
// Nothing here runs an installer or touches the registry.
import { readFileSync } from 'node:fs'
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

function macroBody(name: string): string {
  const start = nsh.indexOf(`!macro ${name}`)
  expect(start).toBeGreaterThanOrEqual(0)
  return nsh.slice(start, nsh.indexOf('!macroend', start))
}

describe('shell contract', () => {
  it('installer.nsh is UTF-8 with a BOM', () => {
    expect([...raw.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
  })

  it('installer.nsh registers the verb with the contract values', () => {
    expect(nsh).toContain(`Software\\Classes\\AllFilesystemObjects\\shell\\${VERB_KEY}`)
    expect(nsh).toContain(MENU_TEXT)
    expect(nsh).toMatch(/"Position"\s+"Top"/)
    expect(nsh).toContain(`${VERB_KEY}\\DropTarget`)
    expect(nsh).toContain(HANDLER_CLSID)
  })

  it('installer.nsh writes the CLSID in both registry views', () => {
    const body = macroBody('customInstall')
    expect(body).toContain('SetRegView 64')
    expect(body).toContain('SetRegView 32')
    expect(nsh).toContain('InprocServer32')
    expect(nsh).toContain('mscoree.dll')
    expect(nsh).toContain('v4.0.30319')
    expect(nsh).toContain(HANDLER_CLASS)
    expect(nsh).toContain(HANDLER_ASSEMBLY)
  })

  it("the inbox the installer names is the app's userData inbox", () => {
    expect(pkg.name).toBe('cloudvault')
    expect(INBOX_DIR).toBe('inbox')
    expect(nsh).toContain(`$APPDATA\\${pkg.name}\\${INBOX_DIR}`)
  })

  it('uninstall keeps everything on update', () => {
    expect(macroBody('customUnInstall')).toContain('${isUpdated}')
  })

  it('no REBOOTOK', () => {
    expect(nsh).not.toContain('/REBOOTOK')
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
