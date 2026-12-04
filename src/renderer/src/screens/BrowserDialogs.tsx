// The vault screen's dialogs for making a folder, renaming, moving and deleting several items. Each keeps its error
// inside itself and does not close while its call is running.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DirEntry, MoveResult, PendingDelete } from '../../../shared/types'
import { call, subscribe } from '../api'
import { FolderTreeView } from '../FolderTreeView'
import { useFolderTree } from '../folderTree'
import { useAction } from '../useAction'
import { Button, ErrorText, FolderIcon, Modal } from '../ui'
import { MOVE_TITLE, moveLine, movingText, NEW_FOLDER_NAME, RENAME_TITLE, stemRange } from './browserView'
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

export function MoveDialog(p: { items: DirEntry[]; onMoved: (r: MoveResult) => void; onClose: () => void }) {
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
  useEffect(() => subscribe('vault:moveProgress', (m) => setDone(m.done)), [])
  const move = useAction(async () => {
    setDone(0)
    const r = await call('vault:move', { items: p.items.map((i) => ({ path: i.path, isDir: i.isDir })), target: selected })
    p.onMoved(r)
  })
  return (
    <Modal
      title={MOVE_TITLE}
      onClose={() => {
        if (!move.busy) p.onClose()
      }}
    >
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
        {move.busy && p.items.length >= 2 && (
          <span className="move-progress" role="status">
            {movingText(done, p.items.length)}
          </span>
        )}
      </div>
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
  const ask = useAction(async () => {
    const answer = await call('vault:deleteInfo', { path: entry.path, isDir: entry.isDir, count: false })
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

  const { title, lines } = deleteDialog(entry, info, megaConnected, counting)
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
        <Button variant="danger" busy={remove.busy} disabled={!info || !!ask.error} onClick={() => void remove.run()}>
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
  megaConnected: boolean
  onScheduled: (pending: PendingDelete[]) => void
  onClose: () => void
  /** Where the focus goes when the question closes (the list). */
  returnFocus?: () => HTMLElement | null
}) {
  const { title, lines } = manyDeleteDialog(p.items.length, p.trash, p.megaConnected)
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
