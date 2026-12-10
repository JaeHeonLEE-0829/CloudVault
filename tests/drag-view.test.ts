// Dragging items inside the vault browser to move them (v12.3 B): which drag is the app's own, what is dragged, where
// it may be dropped, what the status line says, and what [되돌리기] asks for.
import { describe, expect, it, vi } from 'vitest'
import {
  DRAG_TYPE,
  MOVED_UNDO_MS,
  UNDO_BUTTON,
  UNDOING,
  GHOST_FLY_MS,
  GHOST_OFFSET,
  NO_DROP_MARK,
  dragAllowed,
  draggedPaths,
  draggedSet,
  dropHint,
  flightEnd,
  ghostMark,
  ghostPlace,
  ghostView,
  leftWindow,
  searchClosed,
  dropVerdict,
  edgeScrollStep,
  folderShowName,
  isAppDrag,
  isFileDrag,
  movedItems,
  movedLine,
  movingLine,
  runUndo,
  undoLine,
  undoPlan,
  type MoveCall
} from '../src/renderer/src/screens/dragView'
import { NO_SELECTION, pickOnly, type Selection } from '../src/renderer/src/screens/selection'
import type { MoveResult } from '../src/shared/types'

const item = (path: string, isDir = false) => ({ path, isDir, name: path.slice(path.lastIndexOf('/') + 1) })

describe('telling the app’s own drag from one out of Explorer', () => {
  it('knows its own drag by its data type', () => {
    expect(isAppDrag([DRAG_TYPE])).toBe(true)
    expect(isAppDrag(['text/plain', DRAG_TYPE])).toBe(true)
    expect(isAppDrag(['Files'])).toBe(false)
    expect(isAppDrag([])).toBe(false)
  })

  it('takes files for an upload only when the drag is not its own', () => {
    expect(isFileDrag(['Files'])).toBe(true)
    expect(isFileDrag(['Files', 'text/uri-list'])).toBe(true)
    expect(isFileDrag([DRAG_TYPE])).toBe(false)
    // A picture dragged inside the app would carry both: it is the app's drag, never an upload.
    expect(isFileDrag(['Files', DRAG_TYPE])).toBe(false)
    expect(isFileDrag(['text/plain'])).toBe(false)
  })
})

describe('draggedSet', () => {
  const listed = [item('d/a.txt'), item('d/b', true), item('d/c.txt'), item('d/e.txt')]
  const picked = (...paths: string[]): Selection => ({ picked: new Set(paths), anchor: paths[0] ?? null })

  it('dragging one of the picked rows drags all of them, in the order on display; the selection stays', () => {
    const sel = picked('d/c.txt', 'd/a.txt')
    const r = draggedSet(sel, listed, 'd/c.txt')
    expect(r.items.map((i) => i.path)).toEqual(['d/a.txt', 'd/c.txt'])
    expect(r.sel).toBe(sel)
  })

  it('dragging a row that is not picked drags it alone, and picks it', () => {
    const r = draggedSet(picked('d/a.txt', 'd/c.txt'), listed, 'd/b')
    expect(r.items.map((i) => i.path)).toEqual(['d/b'])
    expect(r.sel).toEqual(pickOnly('d/b'))
    expect(draggedSet(NO_SELECTION, listed, 'd/e.txt').items.map((i) => i.path)).toEqual(['d/e.txt'])
  })

  it('drags nothing when the row is not listed any more', () => {
    const sel = picked('d/a.txt')
    expect(draggedSet(sel, listed, 'd/gone.txt')).toEqual({ items: [], sel })
  })
})

describe('the drag ghost (v12.4): what follows the mouse', () => {
  it('shows the first item by its name and kind; several are a stack with their count', () => {
    expect(ghostView([item('d/사진.jpg')])).toEqual({ name: '사진.jpg', isDir: false, path: 'd/사진.jpg', stacked: false, badge: null })
    expect(ghostView([item('d/폴더', true), item('d/b'), item('d/c')])).toEqual({ name: '폴더', isDir: true, path: 'd/폴더', stacked: true, badge: '3' })
    expect(ghostView(Array.from({ length: 1234 }, (_, i) => item(`d/${i}`)))?.badge).toBe('1,234')
    expect(ghostView([])).toBeNull()
  })

  it('says where a drop would go, by the folder’s own name; the top is the vault', () => {
    expect(dropHint('사진/여행')).toBe('→ ‘여행’ 으로 옮기기')
    expect(dropHint('')).toBe('→ ‘보관함’ 으로 옮기기')
    expect(dropHint(null)).toBeNull()
  })

  it('is marked as not droppable wherever no folder is lit', () => {
    expect(NO_DROP_MARK).toBe('⊘')
    expect(ghostMark(null)).toBe('⊘')
    expect(ghostMark('사진')).toBeNull()
    expect(ghostMark('')).toBeNull()
  })

  it('dims exactly the dragged rows', () => {
    expect([...draggedPaths([item('d/a'), item('d/b', true)])]).toEqual(['d/a', 'd/b'])
    expect(draggedPaths([]).size).toBe(0)
  })

  it('stays beside the mouse, and flies to the middle of the folder it was dropped on', () => {
    expect(ghostPlace(100, 50)).toEqual({ x: 100 + GHOST_OFFSET.x, y: 50 + GHOST_OFFSET.y })
    expect(flightEnd({ left: 10, top: 20, width: 100, height: 40 })).toEqual({ x: 60, y: 40 })
    expect(GHOST_FLY_MS).toBe(150)
  })

  it('hides when the drag leaves the window: no element entered, or a point on or past an edge', () => {
    const win = { width: 800, height: 600 }
    expect(leftWindow({ related: false, x: 300, y: 200 }, win)).toBe(true)
    expect(leftWindow({ related: true, x: 300, y: 200 }, win)).toBe(false)
    expect(leftWindow({ related: true, x: 0, y: 200 }, win)).toBe(true)
    expect(leftWindow({ related: true, x: 300, y: 600 }, win)).toBe(true)
    expect(leftWindow({ related: true, x: 800, y: 10 }, win)).toBe(true)
  })
})

describe('closing a search takes the lines of a drop with it (v12.4)', () => {
  it('only the change from searching to not searching', () => {
    expect(searchClosed(true, false)).toBe(true)
    expect(searchClosed(false, false)).toBe(false)
    expect(searchClosed(false, true)).toBe(false)
    expect(searchClosed(true, true)).toBe(false)
  })
})

describe('dropVerdict', () => {
  const dragged = [item('a/b/x.txt'), item('a/b/sub', true)]
  const folder = (path: string) => ({ path, isDir: true })

  it('lets the items go into another folder: beside them, above them, anywhere else, the top', () => {
    expect(dropVerdict(dragged, folder('a/b/other'))).toBe('ok')
    expect(dropVerdict(dragged, folder('a'))).toBe('ok')
    expect(dropVerdict(dragged, folder('z/y'))).toBe('ok')
    expect(dropVerdict(dragged, folder(''))).toBe('ok')
  })

  it('refuses a file', () => {
    expect(dropVerdict(dragged, { path: 'a/b/y.txt', isDir: false })).toBe('no')
  })

  it('refuses a dragged folder itself, and anything inside one', () => {
    expect(dropVerdict(dragged, folder('a/b/sub'))).toBe('no')
    expect(dropVerdict(dragged, folder('a/b/sub/deep/er'))).toBe('no')
    // A name that only starts like the dragged folder's is another folder.
    expect(dropVerdict(dragged, folder('a/b/subway'))).toBe('ok')
  })

  it('refuses the folder the items are already in', () => {
    expect(dropVerdict(dragged, folder('a/b'))).toBe('no')
    expect(dropVerdict([item('top.txt')], folder(''))).toBe('no')
  })

  it('a dragged file never blocks the folders beside it', () => {
    expect(dropVerdict([item('a/b/x.txt')], folder('a/b/x.txt-folder'))).toBe('ok')
  })

  it('refuses when nothing is dragged', () => {
    expect(dropVerdict([], folder('a'))).toBe('no')
  })
})

describe('dragAllowed', () => {
  it('starts no drag while a move or its undo runs, or a dialog of the screen is open', () => {
    expect(dragAllowed({ moving: false, dialogOpen: false })).toBe(true)
    expect(dragAllowed({ moving: true, dialogOpen: false })).toBe(false)
    expect(dragAllowed({ moving: false, dialogOpen: true })).toBe(false)
  })
})

describe('what the status line says', () => {
  it('names the folder by its own name, the top as the vault', () => {
    expect(folderShowName('')).toBe('보관함')
    expect(folderShowName('사진')).toBe('사진')
    expect(folderShowName('a/b/여행')).toBe('여행')
  })

  it('counts while several go, and says only that it moves for one', () => {
    expect(movingLine(0, 1)).toBe('옮기는 중…')
    expect(movingLine(2, 5)).toBe('옮기는 중… 2/5')
    expect(movingLine(9, 5)).toBe('옮기는 중… 5/5')
  })

  it('says how many went where', () => {
    expect(movedLine(3, 'a/b/여행')).toBe('3개를 ‘여행’ 폴더로 옮겼습니다')
    expect(movedLine(1, '')).toBe('1개를 ‘보관함’ 폴더로 옮겼습니다')
    expect(movedLine(1500, 'x')).toBe('1,500개를 ‘x’ 폴더로 옮겼습니다')
  })

  it('offers the undo for ten seconds', () => {
    expect(MOVED_UNDO_MS).toBe(10_000)
    expect(UNDO_BUTTON).toBe('되돌리기')
    expect(UNDOING).toBe('되돌리는 중…')
  })
})

describe('movedItems', () => {
  const items = [item('d/a'), item('d/b'), item('d/c')]
  const paths = (r: MoveResult): string[] => movedItems(items, r).map((i) => i.path)
  it('is the items the answer names (went), in the order asked', () => {
    expect(paths({ moved: 3, total: 3, went: ['d/a', 'd/b', 'd/c'] })).toEqual(['d/a', 'd/b', 'd/c'])
  })

  it('an earlier item failed while a later one went: the later one is what [되돌리기] takes', () => {
    expect(paths({ moved: 2, total: 3, failed: { name: 'b', error: 'x' }, went: ['d/a', 'd/c'] })).toEqual(['d/a', 'd/c'])
    expect(paths({ moved: 1, total: 3, failed: { name: 'a', error: 'x' }, went: ['d/c'] })).toEqual(['d/c'])
    expect(paths({ moved: 0, total: 3, failed: { name: 'a', error: 'x' }, went: [] })).toEqual([])
  })

  it('a stopped move: only what went, whichever of the items that were', () => {
    expect(paths({ moved: 2, total: 3, went: ['d/b', 'd/c'] })).toEqual(['d/b', 'd/c'])
  })

  it('a path in went that was not asked is ignored', () => {
    expect(paths({ moved: 1, total: 3, went: ['d/zzz', 'd/b'] })).toEqual(['d/b'])
  })

  it('without went: all when the count is the whole, else none - never a guess', () => {
    expect(paths({ moved: 3, total: 3 })).toEqual(['d/a', 'd/b', 'd/c'])
    expect(paths({ moved: 1, total: 3, failed: { name: 'b', error: 'x' } })).toEqual([])
    expect(paths({ moved: 2, total: 3 })).toEqual([])
    expect(paths({ moved: 0, total: 3, failed: { name: 'a', error: 'x' } })).toEqual([])
  })
})

describe('undoPlan', () => {
  it('asks for the moved items, where they are now, back into the folder they came from', () => {
    expect(undoPlan([item('from/a.txt'), item('from/sub', true)], 'to/here')).toEqual([
      { items: [{ path: 'to/here/a.txt', isDir: false }, { path: 'to/here/sub', isDir: true }], target: 'from' }
    ])
  })

  it('works to and from the top of the vault', () => {
    expect(undoPlan([item('a.txt')], 'dest')).toEqual([{ items: [{ path: 'dest/a.txt', isDir: false }], target: '' }])
    expect(undoPlan([item('from/a.txt')], '')).toEqual([{ items: [{ path: 'a.txt', isDir: false }], target: 'from' }])
  })

  it('makes one call for each folder the items came from (a call moves the items of one folder)', () => {
    expect(undoPlan([item('x/a'), item('y/b'), item('x/c')], 't')).toEqual([
      { items: [{ path: 't/a', isDir: false }, { path: 't/c', isDir: false }], target: 'x' },
      { items: [{ path: 't/b', isDir: false }], target: 'y' }
    ])
  })

  it('asks for nothing when nothing was moved', () => {
    expect(undoPlan([], 't')).toEqual([])
  })
})

describe('runUndo', () => {
  const plan = undoPlan([item('from/a'), item('from/b'), item('from/c')], 'to')
  const all = (c: MoveCall): MoveResult => ({ moved: c.items.length, total: c.items.length })

  it('goes through the same move call as any move, once when everything can go back', async () => {
    const move = vi.fn(async (c: MoveCall) => all(c))
    expect(await runUndo(plan, move)).toEqual({ undone: 3, total: 3, failed: [] })
    expect(move.mock.calls).toEqual([[plan[0]]])
  })

  it('when the call is refused (nothing moved), asks item by item: what can go back goes, the rest say why', async () => {
    const move = vi.fn(async (c: MoveCall): Promise<MoveResult> => {
      if (c.items.some((i) => i.path === 'to/b')) throw new Error(c.items.length === 1 ? '옮길 곳에 같은 이름이 있습니다: b' : '옮기지 않았습니다. 옮길 수 없는 항목: b — …')
      return all(c)
    })
    expect(await runUndo(plan, move)).toEqual({ undone: 2, total: 3, failed: [{ name: 'b', error: '옮길 곳에 같은 이름이 있습니다: b' }] })
    expect(move.mock.calls.map(([c]) => c.items.map((i) => i.path))).toEqual([['to/a', 'to/b', 'to/c'], ['to/a'], ['to/b'], ['to/c']])
    expect(move.mock.calls.every(([c]) => c.target === 'from')).toBe(true)
  })

  it('a single item that is refused is asked once', async () => {
    const move = vi.fn(async (): Promise<MoveResult> => {
      throw new Error('이미 그 폴더에 있습니다.')
    })
    expect(await runUndo(undoPlan([item('from/a')], 'to'), move)).toEqual({ undone: 0, total: 1, failed: [{ name: 'a', error: '이미 그 폴더에 있습니다.' }] })
    expect(move).toHaveBeenCalledTimes(1)
  })

  it('counts what a call that broke off part way did move', async () => {
    const move = async (): Promise<MoveResult> => ({ moved: 1, total: 3, failed: { name: 'b', error: '끊겼습니다' } })
    expect(await runUndo(plan, move)).toEqual({ undone: 1, total: 3, failed: [{ name: 'b', error: '끊겼습니다' }] })
  })

  it('never throws', async () => {
    const move = async (): Promise<MoveResult> => {
      throw 'odd'
    }
    await expect(runUndo(plan, move)).resolves.toMatchObject({ undone: 0, total: 3 })
  })
})

describe('undoLine', () => {
  it('says that everything went back, or how much did and why the first one did not', () => {
    expect(undoLine({ undone: 3, total: 3, failed: [] })).toBe('3개를 원래 자리로 되돌렸습니다')
    expect(undoLine({ undone: 2, total: 3, failed: [{ name: 'b', error: '까닭' }] })).toBe('3개 중 2개를 되돌렸습니다. 되돌리지 못한 것: b — 까닭')
    expect(
      undoLine({
        undone: 0,
        total: 3,
        failed: [
          { name: 'a', error: '까닭' },
          { name: 'b', error: '다른 까닭' },
          { name: 'c', error: '또' }
        ]
      })
    ).toBe('3개 중 0개를 되돌렸습니다. 되돌리지 못한 것: a — 까닭 외 2개')
  })
})

describe('edgeScrollStep', () => {
  it('scrolls nothing in the middle of the list, up near its top, down near its bottom, faster nearer the edge', () => {
    expect(edgeScrollStep(300, 100, 500)).toBe(0)
    expect(edgeScrollStep(141, 100, 500)).toBe(0)
    expect(edgeScrollStep(459, 100, 500)).toBe(0)
    expect(edgeScrollStep(120, 100, 500)).toBeLessThan(0)
    expect(edgeScrollStep(480, 100, 500)).toBeGreaterThan(0)
    expect(edgeScrollStep(104, 100, 500)).toBeLessThan(edgeScrollStep(130, 100, 500))
    expect(edgeScrollStep(496, 100, 500)).toBeGreaterThan(edgeScrollStep(470, 100, 500))
  })

  it('never more than one step, and nothing outside the list', () => {
    expect(edgeScrollStep(100, 100, 500)).toBe(-24)
    expect(edgeScrollStep(500, 100, 500)).toBe(24)
    expect(edgeScrollStep(50, 100, 500)).toBe(0)
    expect(edgeScrollStep(560, 100, 500)).toBe(0)
  })
})
