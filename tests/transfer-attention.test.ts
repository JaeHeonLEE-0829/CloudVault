// Telling the user that a transfer batch needs an answer (v12.3 A): the window, its flashing taskbar button and the
// notification each time a batch asks, one reminder after five minutes, and the notice after a long check.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Attention,
  LONG_CHECK_MS,
  REMIND_MS,
  checkDoneText,
  longCheckNotice,
  remindText,
  type AttentionDeps
} from '../src/main/transfer/attention'
import { noticeText } from '../src/main/transfer/notice'
import { emptyTransferState } from '../src/main/transfer/state'
import type { TransferBatch, TransferState } from '../src/shared/types'

function batch(over: Partial<TransferBatch>): TransferBatch {
  return {
    id: 'b1',
    direction: 'up',
    sources: ['C:\\사진\\2024 여행'],
    target: '',
    name: '2024 여행',
    status: 'asking',
    conflicts: ['a.jpg', 'b.jpg'],
    plannedFiles: 0,
    plannedBytes: 0,
    doneFiles: 0,
    doneBytes: 0,
    skipped: 0,
    failed: 0,
    failedNames: [],
    speed: 0,
    eta: null,
    createdAt: 1,
    ...over
  }
}

/** An Attention over a queue that holds `batches` (changed by the tests as the queue would), recording what it does. */
function setup(over: Partial<AttentionDeps> = {}) {
  const batches: TransferBatch[] = []
  const did: string[] = []
  const toasts: { title: string; body: string }[] = []
  let quitting = false
  const a = new Attention({
    quitting: () => quitting,
    batch: (id) => batches.find((b) => b.id === id),
    toast: (t) => {
      did.push('toast')
      toasts.push(t)
    },
    showWindow: () => did.push('window'),
    flash: (on) => did.push(on ? 'flash' : 'unflash'),
    ...over
  })
  const state = (): TransferState => ({ ...emptyTransferState(), batches })
  /** The queue settles `b` as asking: its update comes first, then the notify. */
  const ask = (b: TransferBatch): void => {
    const at = batches.findIndex((x) => x.id === b.id)
    if (at >= 0) batches[at] = b
    else batches.push(b)
    a.update(state())
    a.asked(b)
  }
  /** The user answered: the batch runs again. */
  const answer = (id: string): void => {
    const b = batches.find((x) => x.id === id)!
    b.status = 'running'
    delete b.conflicts
    a.update(state())
  }
  return { a, did, toasts, ask, answer, state, quit: () => (quitting = true) }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the texts', () => {
  it('reminds with the same title and the waiting words before the same body', () => {
    const first = noticeText(batch({}))
    expect(remindText(first)).toEqual({ title: first.title, body: `아직 답을 기다립니다 — ${first.body}` })
  })

  it('says that the check is over and what starts', () => {
    expect(checkDoneText('up', 12)).toEqual({ title: '확인이 끝났습니다', body: '12개를 올리기 시작합니다' })
    expect(checkDoneText('down', 1)).toEqual({ title: '확인이 끝났습니다', body: '1개를 내려받기 시작합니다' })
  })

  it('five minutes, thirty seconds', () => {
    expect(REMIND_MS).toBe(300_000)
    expect(LONG_CHECK_MS).toBe(30_000)
  })
})

describe('longCheckNotice', () => {
  it('tells only after a check of 30 seconds or more', () => {
    expect(longCheckNotice('up', { checkMs: 29_999, toSend: 5 })).toBeNull()
    expect(longCheckNotice('up', { checkMs: 30_000, toSend: 5 })).toEqual(checkDoneText('up', 5))
    expect(longCheckNotice('down', { checkMs: 95_000, toSend: 2 })).toEqual(checkDoneText('down', 2))
  })

  it('tells nothing when there is nothing to send (the batch ends at once, and says so itself)', () => {
    expect(longCheckNotice('up', { checkMs: 60_000, toSend: 0 })).toBeNull()
  })

  it('tells nothing for a time that is not one', () => {
    expect(longCheckNotice('up', { checkMs: Number.NaN, toSend: 3 })).toBeNull()
  })
})

describe('a batch asks', () => {
  it('shows the window, flashes it and notifies, each time', () => {
    const { did, toasts, ask } = setup()
    const b = batch({})
    ask(b)
    expect([...did].sort()).toEqual(['flash', 'toast', 'window'])
    expect(toasts).toEqual([noticeText(b)])
    ask(batch({ id: 'b2', name: '다른 것', conflicts: ['x'] }))
    expect(did.filter((d) => d === 'window')).toHaveLength(2)
    expect(did.filter((d) => d === 'flash')).toHaveLength(2)
    expect(toasts).toHaveLength(2)
  })

  it('reminds once after five minutes without an answer: the notification again with the waiting words, and the flashing', () => {
    const { did, toasts, ask } = setup()
    const b = batch({})
    ask(b)
    did.length = 0
    vi.advanceTimersByTime(REMIND_MS - 1)
    expect(did).toEqual([])
    vi.advanceTimersByTime(1)
    expect([...did].sort()).toEqual(['flash', 'toast'])
    expect(toasts[1]).toEqual(remindText(noticeText(b)))
    // Once: an hour later nothing more has been said.
    vi.advanceTimersByTime(60 * 60_000)
    expect(toasts).toHaveLength(2)
    expect(did.filter((d) => d === 'window')).toHaveLength(0)
  })

  it('the reminder names the files that wait at that moment', () => {
    const { toasts, ask, state, a } = setup()
    ask(batch({}))
    const now = state().batches[0]
    now.conflicts = ['only.jpg']
    a.update(state())
    vi.advanceTimersByTime(REMIND_MS)
    expect(toasts[1]).toEqual(remindText(noticeText(batch({ conflicts: ['only.jpg'] }))))
  })

  it('answered in time: no reminder, and the flashing stops', () => {
    const { did, toasts, ask, answer } = setup()
    ask(batch({}))
    did.length = 0
    answer('b1')
    expect(did).toEqual(['unflash'])
    vi.advanceTimersByTime(REMIND_MS * 3)
    expect(toasts).toHaveLength(1)
    expect(did).toEqual(['unflash'])
  })

  it('the flashing goes on while another batch still asks, and that one is still reminded', () => {
    const { did, toasts, ask, answer } = setup()
    ask(batch({}))
    ask(batch({ id: 'b2', name: '다른 것' }))
    did.length = 0
    answer('b1')
    expect(did).toEqual([])
    vi.advanceTimersByTime(REMIND_MS)
    expect(toasts).toHaveLength(3)
    expect(toasts[2].body).toContain('다른 것')
    answer('b2')
    expect(did.filter((d) => d === 'unflash')).toHaveLength(1)
  })

  it('a batch that asks again is told again, and reminded once for that question too', () => {
    const { toasts, did, ask, answer } = setup()
    ask(batch({}))
    vi.advanceTimersByTime(REMIND_MS)
    expect(toasts).toHaveLength(2)
    answer('b1')
    ask(batch({ conflicts: ['late.txt'] }))
    expect(toasts).toHaveLength(3)
    expect(did.filter((d) => d === 'window')).toHaveLength(2)
    vi.advanceTimersByTime(REMIND_MS - 1)
    expect(toasts).toHaveLength(3)
    vi.advanceTimersByTime(1)
    expect(toasts).toHaveLength(4)
    vi.advanceTimersByTime(REMIND_MS * 5)
    expect(toasts).toHaveLength(4)
  })

  it('a question asked again before the first reminder starts its five minutes anew', () => {
    const { toasts, ask } = setup()
    ask(batch({}))
    vi.advanceTimersByTime(REMIND_MS - 1000)
    ask(batch({ conflicts: ['late.txt'] }))
    vi.advanceTimersByTime(1000)
    expect(toasts).toHaveLength(2) // the two questions, no reminder yet
    vi.advanceTimersByTime(REMIND_MS)
    expect(toasts).toHaveLength(3)
  })

  it('a batch cancelled or taken off the list is not reminded', () => {
    const { toasts, ask, state, a } = setup()
    ask(batch({}))
    state().batches.length = 0
    vi.advanceTimersByTime(REMIND_MS * 2)
    expect(toasts).toHaveLength(1)
    // Even when no update told of it: the batch is looked at when the five minutes are over.
    const s = setup()
    s.ask(batch({}))
    s.state().batches[0].status = 'cancelled'
    vi.advanceTimersByTime(REMIND_MS * 2)
    expect(s.toasts).toHaveLength(1)
    a.stop()
    s.a.stop()
  })

  it('the window getting the focus stops the flashing; the reminder starts it again', () => {
    const { did, ask, a } = setup()
    ask(batch({}))
    did.length = 0
    a.focused()
    expect(did).toEqual(['unflash'])
    // Not flashing: a second focus has nothing to stop.
    a.focused()
    expect(did).toEqual(['unflash'])
    vi.advanceTimersByTime(REMIND_MS)
    expect(did.filter((d) => d === 'flash')).toHaveLength(1)
  })

  it('an update without a batch that asks stops nothing that was not started', () => {
    const { did, a, state } = setup()
    a.update(state())
    a.update(state())
    expect(did).toEqual([])
  })
})

describe('a long check ends', () => {
  it('notifies once, without the window and without flashing', () => {
    const { did, toasts, a } = setup()
    a.checked(batch({ status: 'scanning' }), { checkMs: 31_000, toSend: 7 })
    expect(did).toEqual(['toast'])
    expect(toasts).toEqual([checkDoneText('up', 7)])
  })

  it('says nothing after a short one', () => {
    const { did, a } = setup()
    a.checked(batch({ status: 'scanning' }), { checkMs: 2_000, toSend: 7 })
    expect(did).toEqual([])
  })
})

describe('while the app is quitting', () => {
  it('does nothing: no window, no flashing, no notification, no reminder', () => {
    const { did, a, ask, quit, state } = setup()
    quit()
    ask(batch({}))
    a.checked(batch({ status: 'scanning' }), { checkMs: 60_000, toSend: 1 })
    a.update(state())
    vi.advanceTimersByTime(REMIND_MS * 2)
    expect(did).toEqual([])
  })

  it('a reminder that was already waiting says nothing', () => {
    const { did, ask, quit } = setup()
    ask(batch({}))
    did.length = 0
    quit()
    vi.advanceTimersByTime(REMIND_MS * 2)
    expect(did).toEqual([])
  })

  it('stop() drops the reminders', () => {
    const { did, ask, a } = setup()
    ask(batch({}))
    did.length = 0
    a.stop()
    vi.advanceTimersByTime(REMIND_MS * 2)
    expect(did).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('nothing is thrown into the queue', () => {
  const boom = (): never => {
    throw new Error('no window this time')
  }

  it('whatever fails: the window, the flashing, the notification, the look at the batch, the quitting question', () => {
    const { a, state } = setup({ showWindow: boom, flash: boom, toast: boom, batch: boom })
    const b = batch({})
    expect(() => a.asked(b)).not.toThrow()
    expect(() => a.update(state())).not.toThrow()
    expect(() => a.focused()).not.toThrow()
    expect(() => a.checked(b, { checkMs: 40_000, toSend: 3 })).not.toThrow()
    expect(() => vi.advanceTimersByTime(REMIND_MS * 2)).not.toThrow()
    const q = setup({ quitting: boom })
    expect(() => q.a.asked(b)).not.toThrow()
    expect(() => q.a.checked(b, { checkMs: 40_000, toSend: 3 })).not.toThrow()
    expect(() => vi.advanceTimersByTime(REMIND_MS * 2)).not.toThrow()
    // What can not be asked counts as quitting: nothing was done.
    expect(q.did).toEqual([])
  })

  it('one thing failing does not keep the others from happening', () => {
    const { did, a } = setup({ showWindow: boom })
    a.asked(batch({}))
    expect([...did].sort()).toEqual(['flash', 'toast'])
  })

  it('a state that is not one is ignored', () => {
    const { a } = setup()
    expect(() => a.update(undefined as unknown as TransferState)).not.toThrow()
    expect(() => a.asked(undefined as unknown as TransferBatch)).not.toThrow()
  })
})
