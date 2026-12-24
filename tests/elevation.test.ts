import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { isHighIntegrity, restartLowered, winQuote } from '../src/main/elevation'
import { LOWERED_ARG } from '../src/main/safety/runMarker'

describe('elevation', () => {
  it('tells the integrity levels apart', () => {
    expect(isHighIntegrity('"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288",""')).toBe(true)
    expect(isHighIntegrity('"Mandatory Label\\System Mandatory Level","Label","S-1-16-16384",""')).toBe(true)
    expect(isHighIntegrity('"Mandatory Label\\Medium Mandatory Level","Label","S-1-16-8192",""')).toBe(false)
  })
  it('never starts itself twice', () => {
    expect(restartLowered(['CloudVault.exe', LOWERED_ARG])).toBe(false)
  })
  it('quotes arguments so that a program reads the same ones back', () => {
    const args = ['--hidden', '--upload-list', 'C:\\a b\\목록 1.txt', 'C:\\끝 폴더\\', 'say "hi"', '']
    const line = args.map(winQuote).join(' ')
    const print = 'console.log(JSON.stringify(process.argv.slice(1)))'
    const r = spawnSync(process.execPath, ['-e', print, '--', line], { argv0: `"${process.execPath}"`, encoding: 'utf8', windowsVerbatimArguments: true })
    expect(JSON.parse(r.stdout)).toEqual(args)
  })
})
