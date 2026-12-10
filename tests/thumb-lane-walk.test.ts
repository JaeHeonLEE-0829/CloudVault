// v13.8.1: a lane's waiting jobs are walked while the walk's own steps take jobs out (start, unqueue). Taking one out
// can clean the lane — its lists are replaced by shorter ones once dead entries are many — and the walk must go on over
// what it began with, not index into the new list. (crash.log 2026-12-10: "Cannot read properties of undefined (reading
// 'job')" at ThumbnailService.live ← walk ← pump; the turn of the thumbnails was lost.)
import { describe, expect, it } from 'vitest'
import { ThumbnailService } from '../src/main/vault/thumbnails'

type FakeJob = { key: string; queued: boolean; lane: string; place: number; ready: null }
type Inner = {
  lanes: Record<string, { head: { job: FakeJob; place: number }[]; tail: { job: FakeJob; place: number }[]; dead: number; cursor: number }>
  waiting: Map<string, FakeJob>
  walk: (lane: string) => Generator<FakeJob>
  unqueue: (job: FakeJob) => void
}

function service(): Inner {
  const s = new ThumbnailService({
    shell: { make: async () => null, reset: () => undefined },
    decoder: { decode: async () => null, reset: () => undefined },
    xPath: () => null,
    mounted: () => false,
    onMade: () => undefined,
    rate: () => ({ atOnce: 8, perSecond: 10, burst: 10 })
  })
  return s as unknown as Inner
}

/** `dead` entries whose jobs left long ago, then `live` waiting ones, in `list` of the lane. */
function fill(s: Inner, lane: string, list: 'head' | 'tail', dead: number, live: number): FakeJob[] {
  const l = s.lanes[lane]
  let place = 0
  for (let i = 0; i < dead; i++) {
    const job: FakeJob = { key: `gone${i}`, queued: false, lane, place: ++place, ready: null }
    l[list].push({ job, place: job.place })
  }
  l.dead = dead
  const jobs: FakeJob[] = []
  for (let i = 0; i < live; i++) {
    const job: FakeJob = { key: `live${i}`, queued: true, lane, place: ++place, ready: null }
    s.waiting.set(job.key, job)
    l[list].push({ job, place: job.place })
    jobs.push(job)
  }
  return jobs
}

describe('walking a lane while its jobs leave', () => {
  for (const list of ['head', 'tail'] as const) {
    it(`the lane is cleaned in the middle of a walk over its ${list}: every waiting job is still met once, nothing throws`, () => {
      const s = service()
      const jobs = fill(s, 'view', list, 300, 5)
      const met: string[] = []
      expect(() => {
        for (const job of s.walk('view')) {
          met.push(job.key)
          s.unqueue(job) // what pump does through start() and for a job with no way to be made
        }
      }).not.toThrow()
      expect([...met].sort()).toEqual(jobs.map((j) => j.key).sort())
      expect(new Set(met).size).toBe(met.length)
      // The clean-up did happen (that is the case under test), and nothing waits any more.
      expect(s.lanes.view.head.length + s.lanes.view.tail.length).toBeLessThan(300)
      expect([...s.walk('view')]).toEqual([])
    })
  }

  it('jobs that are not taken out stay in the lane, in order, across a clean-up', () => {
    const s = service()
    const jobs = fill(s, 'upload', 'head', 300, 6)
    let n = 0
    for (const job of s.walk('upload')) if (n++ % 2 === 0) s.unqueue(job)
    // The head is walked newest first: live5, live4, … — every other one left.
    expect([...s.walk('upload')].map((j) => j.key)).toEqual(['live4', 'live2', 'live0'])
    expect(jobs.filter((j) => j.queued).map((j) => j.key)).toEqual(['live0', 'live2', 'live4'])
  })
})
