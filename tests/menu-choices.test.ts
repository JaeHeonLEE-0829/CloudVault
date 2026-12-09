import { expect, it } from 'vitest'
import { menuChoicesOk, menuLabel, MENU_MAX_ITEMS, MENU_MAX_SUB } from '../src/shared/menuChoices'

const line = (id: string) => ({ id, label: id, enabled: true })

it('accepts a plain menu, marks, separators and one level of submenu', () => {
  expect(menuChoicesOk([line('a')])).toBe(true)
  expect(menuChoicesOk([line('a'), { id: '', label: '', enabled: false, separator: true }, { ...line('b'), mark: true }])).toBe(true)
  expect(menuChoicesOk([{ ...line('fav'), submenu: [line('top'), line('f1')] }])).toBe(true)
})

it('refuses what is not a menu', () => {
  expect(menuChoicesOk(null)).toBe(false)
  expect(menuChoicesOk([])).toBe(false)
  expect(menuChoicesOk([{ id: '', label: '', enabled: false, separator: true }])).toBe(false)
  expect(menuChoicesOk([{ id: 'a', label: 'a' }])).toBe(false)
  expect(menuChoicesOk([{ ...line('a'), id: 'x'.repeat(41) }])).toBe(false)
  expect(menuChoicesOk([{ ...line('a'), label: 'x'.repeat(121) }])).toBe(false)
  expect(menuChoicesOk(Array.from({ length: MENU_MAX_ITEMS + 1 }, (_, i) => line(String(i))))).toBe(false)
})

it('refuses an empty, too long or nested submenu', () => {
  expect(menuChoicesOk([{ ...line('a'), submenu: [] }])).toBe(false)
  expect(menuChoicesOk([{ ...line('a'), submenu: 'x' }])).toBe(false)
  expect(menuChoicesOk([{ ...line('a'), submenu: Array.from({ length: MENU_MAX_SUB + 1 }, (_, i) => line(String(i))) }])).toBe(false)
  expect(menuChoicesOk([{ ...line('a'), submenu: [{ ...line('b'), submenu: [line('c')] }] }])).toBe(false)
  expect(menuChoicesOk([{ ...line('a'), submenu: [{ id: 'b', label: 3, enabled: true }] }])).toBe(false)
})

it('cuts a long label at its start', () => {
  expect(menuLabel('짧은 이름')).toBe('짧은 이름')
  const long = 'a'.repeat(100) + '끝'
  expect([...menuLabel(long)].length).toBe(80)
  expect(menuLabel(long).startsWith('…')).toBe(true)
  expect(menuLabel(long).endsWith('끝')).toBe(true)
})
