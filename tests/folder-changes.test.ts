import { expect, it } from 'vitest'
import { changedFolders } from '../src/main/vault/folderChanges'

const entry = (path: string) => ({ name: path.slice(path.lastIndexOf('/') + 1), path, isDir: false, size: 1, modTime: '' })

it('names the folder an item was added to or removed from', () => {
  expect(changedFolders({ kind: 'add', entry: entry('사진/a.jpg') })).toEqual(['사진'])
  expect(changedFolders({ kind: 'add', entry: entry('a.jpg') })).toEqual([''])
  expect(changedFolders({ kind: 'remove', path: '사진/a.jpg', isDir: false })).toEqual(['사진'])
  expect(changedFolders({ kind: 'remove', path: '사진/제주', isDir: true })).toEqual(['사진', '사진/제주'])
})

it('names both folders of a move, and a moved folder itself', () => {
  expect(changedFolders({ kind: 'move', from: '사진/a.jpg', to: '문서/a.jpg', isDir: false })).toEqual(['사진', '문서'])
  expect(changedFolders({ kind: 'move', from: '사진/a.jpg', to: '사진/b.jpg', isDir: false })).toEqual(['사진'])
  expect(changedFolders({ kind: 'move', from: '사진/제주', to: '여행', isDir: true })).toEqual(['사진', '', '사진/제주', '여행'])
})
