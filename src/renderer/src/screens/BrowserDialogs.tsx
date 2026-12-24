// The vault screen's dialogs for making a folder, renaming, moving and deleting several items. Each keeps its error
// inside itself and does not close while its call is running.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { DirEntry, MoveChoice, MoveClash, MoveReport, PendingDelete, VaultItem, VaultJob } from '../../../shared/types'
import { call, subscribe } from '../api'
import { FolderTreeView } from '../FolderTreeView'
import { useFolderTree } from '../folderTree'
import { useAction } from '../useAction'
import { Button, ErrorText, FolderIcon, Modal } from '../ui'
import { MOVE_TITLE, moveLine, movingText, NEW_FOLDER_NAME, RENAME_TITLE, stemRange } from './browserView'
import { MOVE_SEEN_IN_TRANSFERS, jobStopText, runningJob } from './jobView'
import { useLive } from '../useLive'
import { CLASH_CANCEL, CLASH_TITLE, KEEP_BOTH, MERGE, canMerge, choiceProgressLine, clashLines } from './moveChoiceView'
import { deleteDialog, manyDeleteDialog, type DeleteInfo } from './vaultView'

/** The first line of the list while a folder is made: a name box (first `새 폴더`, all selected, focused) with [만들기] and [취소]. */
export function NewFolderBox(p: { parent: string; onMade: (path: string) => void; onClose: () => void }) {
  const [name, setName] = useState(NEW_FOLDER_NAME)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  const make = useAction(async () => {
    const res = await call('vault:newFolder', { parent: p.parent, name })
    p.onMade(res.path)
  })
  const close = (): void => {
    if (!make.busy) p.onClose()
  }
  return (
    <div className="browser-new">
      <form
        className="browser-new-row"
        onSubmit={(e) => {
          e.preventDefault()
          void make.run()
        }}
      >
        <span className="browser-icon" aria-hidden="true">
          <FolderIcon />
        </span>
        <input
          ref={input}
          type="text"
          value={name}
          aria-label="새 폴더 이름"
          spellCheck={false}
          readOnly={make.busy}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              close()
            }
          }}
        />
        <Button small type="submit" variant="primary" busy={make.busy} disabled={name.trim() === ''}>
          만들기
        </Button>
        <Button small disabled={make.busy} onClick={close}>
          취소
        </Button>
      </form>
      <ErrorText>{make.error}</ErrorText>
    </div>
  )
}

export function RenameDialog(p: { entry: DirEntry; onRenamed: (path: string) => void; onClose: () => void }) {
  const { entry } = p
  const [name, setName] = useState(entry.name)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // The dialog is shown by Modal's own effect, which runs after this one: select once it is on screen.
    const frame = requestAnimationFrame(() => {
      const box = input.current
      if (!box) return
      box.focus()
      const [from, to] = stemRange(entry.name, entry.isDir)
      box.setSelectionRange(from, to)
    })
    return () => cancelAnimationFrame(frame)
  }, [entry.name, entry.isDir])
  const rename = useAction(async () => {
    const newName = name.trim()
    if (newName === entry.name) {
      p.onClose()
      return
    }
    const res = await call('vault:rename', { path: entry.path, isDir: entry.isDir, newName })
    p.onRenamed(res.path)
  })
  return (
    <Modal
      title={RENAME_TITLE}
      onClose={() => {
        if (!rename.busy) p.onClose()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void rename.run()
        }}
      >
        <input
          ref={input}
          type="text"
          data-autofocus
          value={name}
          aria-label="새 이름"
          spellCheck={false}
          readOnly={rename.busy}
          onChange={(e) => setName(e.target.value)}
        />
        <ErrorText>{rename.error}</ErrorText>
        <div className="row">
          <Button type="submit" variant="primary" busy={rename.busy} disabled={name.trim() === ''}>
            바꾸기
          </Button>
          <Button disabled={rename.busy} onClick={p.onClose}>
            취소
          </Button>
        </div>
      </form>
    </Modal>
  )
}

const getJobs = (): Promise<VaultJob[]> => call('vault:jobs')

export function MoveDialog(p: { items: DirEntry[]; onMoved: (r: MoveReport, target: string) => void; onClose: () => void }) {
  // One listing window per opening: it has its own fresh fs string in the main process.
  const [dialog] = useState(() => crypto.randomUUID())
  const listFolders = useCallback((path: string): Promise<DirEntry[]> => call('vault:listFolders', { dialog, path }), [dialog])
  const tree = useFolderTree(listFolders)
  const [selected, setSelected] = useState('')
  const expandTo = tree.expandTo
  useEffect(() => {
    void expandTo('')
  }, [expandTo])
  // How many of the items have gone, told by the main process after each one (two or more items only).
  const [done, setDone] = useState(0)
  // v13.1: a move with a choice counts every file and folder that went, one picked folder's merge too.
  const [movedSoFar, setMovedSoFar] = useState<number | null>(null)
  useEffect(
    () =>
      subscribe('vault:moveProgress', (m) => {
        setDone(m.done)
        setMovedSoFar(m.moved ?? null)
      }),
    []
  )
  // v13.1: the names the target already has, while the question about them is open (and the folder it was asked for).
  const [clash, setClash] = useState<{ clashes: MoveClash[]; target: string } | null>(null)
  const picked = (): VaultItem[] => p.items.map((i) => ({ path: i.path, isDir: i.isDir }))
  const move = useAction(async (choice?: MoveChoice) => {
    const target = clash?.target ?? selected
    if (choice === undefined) {
      // Asked first; the move itself checks every rule again (a clash without a choice is refused there).
      const clashes = await call('vault:moveClashes', { items: picked(), target })
      if (clashes.length > 0) {
        setClash({ clashes, target })
        return
      }
    }
    setDone(0)
    setMovedSoFar(null)
    const r = await call('vault:move', { items: picked(), target, choice })
    p.onMoved(r, target)
  })
  const progress =
    move.busy && (movedSoFar !== null || p.items.length >= 2) ? (
      <span className="move-progress" role="status">
        {movedSoFar !== null ? choiceProgressLine(movedSoFar) : movingText(done, p.items.length)}
      </span>
    ) : null
  // v13.6: the move shows in the transfer tab too, and can be stopped from here. Both only once its job exists (not
  // during the check for names the target already has).
  const jobs = useLive('vault:jobs', getJobs)
  const job = move.busy ? runningJob(jobs.state) : null
  const stop = useAction(async () => {
    if (job) jobs.set(await call('vault:jobStop', { id: job.id }))
  })
  const seenNote = job ? <p className="muted small">{MOVE_SEEN_IN_TRANSFERS}</p> : null
  const stopButton = job ? (
    <Button small busy={stop.busy} disabled={job.status === 'stopping'} onClick={() => void stop.run()}>
      {jobStopText(job.status)}
    </Button>
  ) : null
  return (
    <Modal
      title={clash ? CLASH_TITLE : MOVE_TITLE}
      onClose={() => {
        if (move.busy) return
        // Esc on the question is its [취소]: back to the folders.
        if (clash) setClash(null)
        else p.onClose()
      }}
    >
      {clash ? (
        <ClashChoice clashes={clash.clashes} target={clash.target} busy={move.busy} error={move.error} onChoose={(c) => void move.run(c)} onCancel={() => setClash(null)}>
          {progress}
          {stopButton}
        </ClashChoice>
      ) : (
        <>
          {/* While the move runs the choice is fixed: the line under the tree must go on naming where the items go. */}
          <FolderTreeView tree={tree} selected={selected} onPick={setSelected} label={MOVE_TITLE} className="move-tree" disabled={move.busy} />
          <p className="pw-target">{moveLine(selected, p.items.length)}</p>
          <ErrorText>{move.error}</ErrorText>
          <div className="row">
            <Button variant="primary" busy={move.busy} onClick={() => void move.run()}>
              여기로 옮기기
            </Button>
            <Button disabled={move.busy} onClick={p.onClose}>
              취소
            </Button>
            {progress}
            {stopButton}
          </div>
        </>
      )}
      <ErrorText>{stop.error}</ErrorText>
      {seenNote}
    </Modal>
  )
}

/**
 * v13.1 B1: what to do with picked items whose names the target already has. [둘 다 두기]; [합치기] only when a folder
 * meets a folder; [취소], the default (it has the focus). Nothing is ever overwritten, and the question says so.
 */
export function ClashChoice(p: {
  clashes: MoveClash[]
  target: string
  busy: boolean
  error?: string | null
  onChoose: (choice: MoveChoice) => void
  onCancel: () => void
  /** Beside the buttons (how far the move is). */
  children?: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  // Shown in place of the folders of an open dialog too, where the dialog's own first focus has already gone.
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
  }, [])
  const [chosen, setChosen] = useState<MoveChoice | null>(null)
  const choose = (c: MoveChoice): void => {
    setChosen(c)
    p.onChoose(c)
  }
  const lines = clashLines(p.clashes, p.target)
  return (
    <div ref={box} className="move-clash">
      {lines.map((line, i) => (
        <p key={i} className={i === 0 || i === lines.length - 1 ? undefined : 'muted small'}>
          {line}
        </p>
      ))}
      <ErrorText>{p.error ?? null}</ErrorText>
      <div className="row">
        <Button busy={p.busy && chosen === 'keepBoth'} disabled={p.busy} onClick={() => choose('keepBoth')}>
          {KEEP_BOTH}
        </Button>
        {canMerge(p.clashes) && (
          <Button busy={p.busy && chosen === 'merge'} disabled={p.busy} onClick={() => choose('merge')}>
            {MERGE}
          </Button>
        )}
        <Button data-autofocus disabled={p.busy} onClick={p.onCancel}>
          {CLASH_CANCEL}
        </Button>
        {p.children}
      </div>
    </div>
  )
}

/** The same question on its own, for a drop of dragged rows: a choice closes it and the move starts on the status line. */
export function ClashDialog(p: { clashes: MoveClash[]; target: string; onChoose: (choice: MoveChoice) => void; onClose: () => void }) {
  return (
    <Modal title={CLASH_TITLE} onClose={p.onClose}>
      <ClashChoice clashes={p.clashes} target={p.target} busy={false} onChoose={p.onChoose} onCancel={p.onClose} />
    </Modal>
  )
}

/**
 * Asks before a folder is deleted, and before a file is when deleted things would not go to the trash. Where deleted
 * things go is asked first and on its own: [지우기] waits only for that answer (when it can not be read, nothing is
 * promised and nothing is deleted). A folder is counted beside it, and a slow count never holds up the delete.
 */
export function DeleteDialog({
  entry,
  known,
  megaConnected,
  onInfo,
  onScheduled,
  onClose,
  returnFocus
}: {
  entry: DirEntry
  /** Already read (a file); when absent the dialog asks. */
  known?: DeleteInfo
  megaConnected: boolean
  onInfo: (info: DeleteInfo) => void
  onScheduled: (pending: PendingDelete[]) => void
  onClose: () => void
  /** Where the focus goes when the question closes (the list). */
  returnFocus?: () => HTMLElement | null
}) {
  // null until where deleted things go is known; the first answer that says it stays (it never flips).
  const [info, setInfo] = useState<DeleteInfo | null>(known ?? null)
  // The count may still come.
  const [counting, setCounting] = useState(!known)
  // How many hidden items the folder holds; null until known (the question waits for it: they would go unseen).
  const [hiddenInside, setHiddenInside] = useState<number | null>(entry.isDir ? null : 0)
  const ask = useAction(async () => {
    const [answer, inside] = await Promise.all([
      call('vault:deleteInfo', { path: entry.path, isDir: entry.isDir, count: false }),
      entry.isDir ? call('hidden:inside', { paths: [entry.path] }) : 0
    ])
    setHiddenInside(inside)
    // A count that came first already carries the same answer.
    setInfo((i) => i ?? { trash: answer.trash })
    onInfo(answer)
  })
  const askRun = ask.run
  useEffect(() => {
    if (!known) void askRun()
  }, [known, askRun])

  // Beside the trash question: when it comes without a count (rclone did not give it in time) or fails, the line
  // says the folder was not counted.
  useEffect(() => {
    if (known) return
    let open = true
    call('vault:deleteInfo', { path: entry.path, isDir: entry.isDir }).then(
      (answer) => {
        if (!open) return
        setInfo((i) => ({ files: answer.files, bytes: answer.bytes, trash: i?.trash ?? answer.trash }))
        setCounting(false)
      },
      () => {
        if (open) setCounting(false)
      }
    )
    return () => {
      open = false
    }
  }, [known, entry.path, entry.isDir])

  const remove = useAction(async () => {
    onScheduled(await call('vault:delete', { path: entry.path, isDir: entry.isDir, name: entry.name }))
    onClose()
  })

  const { title, lines } = deleteDialog(entry, info, megaConnected, counting, hiddenInside ?? 0)
  return (
    <Modal
      title={title}
      returnFocus={returnFocus}
      onClose={() => {
        if (!remove.busy) onClose()
      }}
    >
      {ask.error ? <ErrorText>{ask.error}</ErrorText> : lines.map((line) => <p key={line}>{line}</p>)}
      <div className="row">
        {/* A failed trash question blocks the delete, even if the count's answer says where things go. */}
        <Button variant="danger" busy={remove.busy} disabled={!info || hiddenInside === null || !!ask.error} onClick={() => void remove.run()}>
          지우기
        </Button>
        <Button data-autofocus disabled={remove.busy} onClick={onClose}>
          취소
        </Button>
      </div>
      <ErrorText>{remove.error}</ErrorText>
    </Modal>
  )
}

export function ManyDeleteDialog(p: {
  items: DirEntry[]
  trash: boolean
  /** How many hidden items the picked folders hold. */
  hiddenInside: number
  megaConnected: boolean
  onScheduled: (pending: PendingDelete[]) => void
  onClose: () => void
  /** Where the focus goes when the question closes (the list). */
  returnFocus?: () => HTMLElement | null
}) {
  const { title, lines } = manyDeleteDialog(p.items.length, p.trash, p.megaConnected, p.hiddenInside)
  const remove = useAction(async () => {
    p.onScheduled(await call('vault:deleteMany', { items: p.items.map((i) => ({ path: i.path, isDir: i.isDir })) }))
    p.onClose()
  })
  return (
    <Modal
      title={title}
      returnFocus={p.returnFocus}
      onClose={() => {
        if (!remove.busy) p.onClose()
      }}
    >
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      <div className="row">
        <Button variant="danger" busy={remove.busy} onClick={() => void remove.run()}>
          지우기
        </Button>
        <Button data-autofocus disabled={remove.busy} onClick={p.onClose}>
          취소
        </Button>
      </div>
      <ErrorText>{remove.error}</ErrorText>
    </Modal>
  )
}
