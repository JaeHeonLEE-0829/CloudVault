// A folder for downloads on the vault's own drive is refused (spec 3.1 A90): what lands there would be uploaded again.
import { describe, expect, it } from 'vitest'
import { INSIDE_MOUNT, downloadChoice, insideMount } from '../src/main/transfer/downloadTarget'

describe('insideMount', () => {
  it('compares only the drive letter, in any case', () => {
    expect(insideMount('X:\\', 'X:')).toBe(true)
    expect(insideMount('X:', 'X:')).toBe(true)
    expect(insideMount('x:\\받은 파일\\2026', 'X:')).toBe(true)
    expect(insideMount('X:/받은 파일', 'x:\\')).toBe(true)
    expect(insideMount('Y:\\a', 'y')).toBe(true)
    expect(insideMount('\\\\?\\x:\\a', 'X:')).toBe(true)
    expect(insideMount('C:\\Users\\me\\Downloads', 'X:')).toBe(false)
    expect(insideMount('D:\\X:\\a', 'X:')).toBe(false)
    expect(insideMount('C:\\X', 'X:')).toBe(false)
    expect(insideMount('X:\\a', 'Y:')).toBe(false)
  })

  it('a network folder or an empty path is never inside', () => {
    expect(insideMount('\\\\nas\\share\\X:', 'X:')).toBe(false)
    expect(insideMount('\\\\?\\UNC\\nas\\share', 'X:')).toBe(false)
    expect(insideMount('', 'X:')).toBe(false)
    expect(insideMount('C:\\a', '')).toBe(false)
  })

  it('a mount point that is a folder holds itself and what lies under it', () => {
    expect(insideMount('C:\\mnt\\vault', 'C:\\mnt\\vault\\')).toBe(true)
    expect(insideMount('c:\\MNT\\vault\\받은 파일', 'C:\\mnt\\vault')).toBe(true)
    expect(insideMount('C:\\mnt\\vault2', 'C:\\mnt\\vault')).toBe(false)
    expect(insideMount('C:\\mnt', 'C:\\mnt\\vault')).toBe(false)
  })
})

describe('INSIDE_MOUNT', () => {
  it("is the spec's sentence with the configured letter", () => {
    expect(INSIDE_MOUNT('X:')).toBe('X: 드라이브 안의 폴더로는 받을 수 없습니다. 받은 파일이 다시 보관함으로 올라갑니다. 다른 폴더를 골라 주세요.')
    expect(INSIDE_MOUNT('Y:')).toBe('Y: 드라이브 안의 폴더로는 받을 수 없습니다. 받은 파일이 다시 보관함으로 올라갑니다. 다른 폴더를 골라 주세요.')
  })
})

describe('downloadChoice with a saved folder on the drive', () => {
  it('asks instead of going straight there, without looking at the folder (connected or not)', async () => {
    let looked = 0
    const isDir = async (): Promise<boolean> => {
      looked++
      return true
    }
    expect(await downloadChoice('X:\\받은 파일', isDir, 'X:')).toEqual({ kind: 'ask' })
    expect(await downloadChoice('x:\\', isDir, 'X:')).toEqual({ kind: 'ask' })
    expect(looked).toBe(0)
    expect(await downloadChoice('X:\\받은 파일', isDir, 'Y:')).toEqual({ kind: 'direct', dir: 'X:\\받은 파일' })
  })
})
