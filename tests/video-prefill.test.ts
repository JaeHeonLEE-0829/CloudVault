import { describe, expect, it } from 'vitest'
import type { ThumbItem } from '../src/shared/types'
import { NameIndex } from '../src/main/search/nameIndex'
import { startVideoPrefill } from '../src/main/vault/videoPrefill'

const item = (path: string): ThumbItem => ({ path, size: 1, modTime: '' })
const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5))
}

describe('videoPrefill', () => {
  it('asks for every video, a few at a time, waits while not ready, and logs the pass', async () => {
    const asked: string[] = []
    const logs: string[] = []
    let ready = false
    let open = 0
    let most = 0
    const p = startVideoPrefill({
      videos: () => ['a', 'b', 'c', 'd', 'e'].map((n) => item(`f/${n}.mp4`)),
      ready: () => ready,
      make: async (it) => {
        open++
        most = Math.max(most, open)
        asked.push(it.path)
        await new Promise((r) => setTimeout(r, 5))
        open--
        return it.path !== 'f/c.mp4'
      },
      room: async () => true,
      log: (l) => logs.push(l),
      atOnce: 2,
      startMs: 0,
      waitMs: 10,
      againMs: 60_000
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(asked).toEqual([])
    ready = true
    await until(() => logs.length > 0)
    p.stop()
    expect(asked.sort()).toEqual(['f/a.mp4', 'f/b.mp4', 'f/c.mp4', 'f/d.mp4', 'f/e.mp4'])
    expect(most).toBe(2)
    expect(logs[0]).toContain('5개 중 4개 준비됨, 1개 못 만듦')
  })

  it('stops the pass when the thumbnail store has no room left', async () => {
    const asked: string[] = []
    const logs: string[] = []
    const p = startVideoPrefill({
      videos: () => ['a', 'b', 'c', 'd'].map((n) => item(`f/${n}.mp4`)),
      ready: () => true,
      make: async (it) => {
        asked.push(it.path)
        return true
      },
      room: async () => asked.length < 2,
      log: (l) => logs.push(l),
      atOnce: 1,
      startMs: 0,
      againMs: 60_000
    })
    await until(() => logs.length > 0)
    p.stop()
    expect(asked).toEqual(['f/a.mp4', 'f/b.mp4'])
    expect(logs[0]).toContain('한도에 가까워 멈춤')
  })

  it('the index gives the videos the drive shows, folder by folder', () => {
    const ix = new NameIndex()
    for (const p of ['f/b.mp4', 'f/a.MKV', 'f/c.jpg', 'g/x.mov', 'f/sub/y.mp4', 'top.webm']) ix.put(p, { name: p.split('/').pop() as string, isDir: false, size: 3, modTime: 'm' }, 0)
    const got = ix.videos().map((v) => v.path)
    expect([...got].sort()).toEqual(['f/a.MKV', 'f/b.mp4', 'f/sub/y.mp4', 'g/x.mov', 'top.webm'])
    expect(got.indexOf('f/a.MKV')).toBeLessThan(got.indexOf('f/b.mp4'))
  })
})
