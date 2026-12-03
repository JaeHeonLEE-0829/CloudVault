import { describe, expect, it } from 'vitest'
import { UploadRequests } from '../src/main/upload/requests'

const ids = (): (() => string) => {
  let n = 0
  return () => `id${++n}`
}

describe('UploadRequests', () => {
  it('add/get/take/drop/dropAll/ids', () => {
    const r = new UploadRequests()
    const nid = ids()
    const a = r.add(['C:\\a'], undefined, 10, nid)
    const b = r.add(['C:\\b'], 'note', 20, nid)
    expect(a).toEqual({ id: 'id1', paths: ['C:\\a'], note: undefined, createdAt: 10 })
    expect(b.note).toBe('note')
    expect(r.get('id1')).toBe(a)
    expect(r.get('nope')).toBeUndefined()
    expect(r.ids()).toEqual(['id1', 'id2'])
    r.drop('id1')
    expect(r.ids()).toEqual(['id2'])
    r.drop('missing')
  })
  it('take removes', () => {
    const r = new UploadRequests()
    const a = r.add(['C:\\a'], undefined, 1, ids())
    expect(r.take(a.id)).toBe(a)
    expect(r.take(a.id)).toBeUndefined()
    expect(r.get(a.id)).toBeUndefined()
  })
  it('dropAll leaves nothing', () => {
    const r = new UploadRequests()
    const nid = ids()
    r.add(['C:\\a'], undefined, 1, nid)
    r.add(['C:\\b'], undefined, 2, nid)
    r.dropAll()
    expect(r.ids()).toEqual([])
  })
})
