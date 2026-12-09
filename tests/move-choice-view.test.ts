// The question about names the target already has, and the line after a move with a choice (v13.1 B, pure).
import { describe, expect, it } from 'vitest'
import { canMerge, choiceLine, choiceProgressLine, clashLines } from '../src/renderer/src/screens/moveChoiceView'
import type { MoveClash } from '../src/shared/types'

const file = (name: string, takenIsDir = false): MoveClash => ({ name, isDir: false, takenIsDir })
const dir = (name: string, takenIsDir = true): MoveClash => ({ name, isDir: true, takenIsDir })

describe('the question', () => {
  it('offers [합치기] only when a folder meets a folder', () => {
    expect(canMerge([file('a.txt'), dir('D', false), file('F', true)])).toBe(false)
    expect(canMerge([file('a.txt'), dir('Photos')])).toBe(true)
  })

  it('names the count and the first three, explains the buttons it shows and says nothing is overwritten', () => {
    expect(clashLines([file('a.txt'), file('b.txt')], 'x/사진')).toEqual([
      '‘사진’ 폴더에 같은 이름이 있는 항목이 2개 있습니다: ‘a.txt’, ‘b.txt’',
      '둘 다 두기: 옮기는 항목의 이름 뒤에 (1) 을 붙입니다.',
      '어느 쪽이든 덮어쓰거나 지우는 파일은 없습니다.'
    ])
    const lines = clashLines([dir('A'), file('b'), file('c'), file('d'), file('e')], '')
    expect(lines[0]).toBe('‘보관함’ 폴더에 같은 이름이 있는 항목이 5개 있습니다: ‘A’, ‘b’, ‘c’ 외 2개')
    expect(lines).toHaveLength(4)
    expect(lines[2]).toContain('합치기: ')
    expect(lines[3]).toBe('어느 쪽이든 덮어쓰거나 지우는 파일은 없습니다.')
  })
})

describe('choiceLine', () => {
  const done = (o: object) => ({ choice: 'keepBoth' as const, items: 3, renamed: 1, merged: 0, kept: [] as string[], ...o })

  it('while it runs: how many files and folders went', () => {
    expect(choiceProgressLine(1234)).toBe('옮기는 중… 1,234개 옮김')
  })

  it('is null for a move without a choice', () => {
    expect(choiceLine({ moved: 2, total: 2 }, 'x')).toBeNull()
  })

  it('keep both: 3개 옮김 · 1개는 이름 뒤에 (1); nothing renamed says only the count', () => {
    expect(choiceLine({ moved: 3, total: 3, done: done({}) }, 'x/dst')).toBe('‘dst’ 폴더로 3개 옮김 · 1개는 이름 뒤에 (1)')
    expect(choiceLine({ moved: 3, total: 3, done: done({ renamed: 0 }) }, '')).toBe('‘보관함’ 폴더로 3개 옮김')
  })

  it('merge: 합침: 12개 옮김, 2개는 이름 뒤에 (1); merged folders not removed are said', () => {
    expect(choiceLine({ moved: 1, total: 1, done: done({ choice: 'merge', items: 12, renamed: 2, merged: 3 }) }, 'x/Album')).toBe(
      '‘Album’ 폴더에 합침: 12개 옮김, 2개는 이름 뒤에 (1)'
    )
    expect(choiceLine({ moved: 1, total: 1, done: done({ choice: 'merge', items: 1, renamed: 0, merged: 1, kept: ['s/Album'] }) }, 'd')).toBe(
      '‘d’ 폴더에 합침: 1개 옮김 · 원래 폴더 1개는 지우지 않고 두었습니다'
    )
  })

  it('a stop part way says what went, where it stopped and why, and that the rest is where it was', () => {
    const r = { moved: 0, total: 2, failed: { name: 'Album/b.txt', error: 'boom' }, done: done({ choice: 'merge', items: 1, renamed: 0 }) }
    expect(choiceLine(r, 'd')).toBe('‘d’ 폴더에 합침: 1개 옮김. 여기서 멈췄습니다: Album/b.txt — boom (남은 것은 원래 자리에 있습니다)')
  })
})
