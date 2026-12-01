// New names for 'keep both' (names.ts): pure functions, no rclone.
import { describe, expect, it } from 'vitest'
import { NameSet, freeName, numbered } from '../src/main/transfer/names'

const nfd = (s: string): string => s.normalize('NFD')
const nfc = (s: string): string => s.normalize('NFC')

describe('keep-both names', () => {
  it('numbered puts " (n)" before the extension, in the same folder', () => {
    expect(numbered('report.txt', 2)).toBe('report (2).txt')
    expect(numbered('archive.tar.gz', 3)).toBe('archive.tar (3).gz')
    expect(numbered('docs/a.txt', 2)).toBe('docs/a (2).txt')
  })

  it('a name without an extension gets " (n)" at its end', () => {
    expect(numbered('notes', 2)).toBe('notes (2)')
    expect(numbered('docs/notes', 4)).toBe('docs/notes (4)')
  })

  it('a leading dot starts the name, not an extension', () => {
    expect(numbered('.profile', 2)).toBe('.profile (2)')
    expect(numbered('cfg/.env', 2)).toBe('cfg/.env (2)')
    expect(numbered('cfg/.env.local', 2)).toBe('cfg/.env (2).local')
  })

  it('a dot in a folder name is not an extension', () => {
    expect(numbered('v1.2/notes', 2)).toBe('v1.2/notes (2)')
    expect(numbered('v1.2/a.txt', 2)).toBe('v1.2/a (2).txt')
  })

  it('a name that already ends in " (2)" gets another number after it', () => {
    expect(numbered('x (2).txt', 2)).toBe('x (2) (2).txt')
    expect(numbered('x (2)', 2)).toBe('x (2) (2)')
  })

  it('NameSet compares names by the pairing rule (letter case, Unicode normalization)', () => {
    const names = new NameSet(['Docs/Photo (2).JPG', nfd('사과 (2).txt')])
    expect(names.has('docs/photo (2).jpg')).toBe(true)
    expect(names.has(nfc('사과 (2).txt'))).toBe(true)
    expect(names.has('Docs/Photo (3).JPG')).toBe(false)
    names.add('a.txt')
    expect(names.has('A.TXT')).toBe(true)
  })

  it('freeName takes the first number that is neither taken nor on the receiving side', async () => {
    const asked: string[] = []
    const there = async (name: string): Promise<boolean> => {
      asked.push(name)
      return name === 'docs/a (3).txt'
    }

    const name = await freeName('docs/a.txt', new NameSet(['DOCS/A (2).TXT']), there)

    expect(name).toBe('docs/a (4).txt')
    // A taken name is not asked about.
    expect(asked).toEqual(['docs/a (3).txt', 'docs/a (4).txt'])
  })

  it('freeName without anything taken is "(2)"', async () => {
    expect(await freeName('notes', new NameSet(), async () => false)).toBe('notes (2)')
  })
})
