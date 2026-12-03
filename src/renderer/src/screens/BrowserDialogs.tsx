// The vault screen's dialogs for making a folder, renaming, moving and deleting several items. Each keeps its error
// inside itself and does not close while its call is running.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DirEntry, MoveResult, PendingDelete } from '../../../shared/types'
import { call } from '../api'
import { FolderTreeView } from '../FolderTreeView'
import { useFolderTree } from '../folderTree'
import { useAction } from '../useAction'
import { Button, ErrorText, Modal } from '../ui'
import { MOVE_TITLE, moveLine, NEW_FOLDER_NAME, RENAME_TITLE, stemRange } from './browserView'
import { manyDeleteDialog } from './vaultView'

/** A line above the list: a name box (first `새 폴더`, all selected, focused) with [만들기] and [취소]. */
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
        className="row row-tight"
        onSubmit={(e) => {
          e.preventDefault()
          void make.run()
        }}
      >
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
        <Button type="submit" variant="primary" busy={make.busy} disabled={name.trim() === ''}>
          만들기
        </Button>
        <Button disabled={make.busy} onClick={close}>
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
  const move = useAction(async () => {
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
      <FolderTreeView tree={tree} selected={selected} onPick={setSelected} label={MOVE_TITLE} className="move-tree" />
      <p className="pw-target">{moveLine(selected, p.items.length)}</p>
      <ErrorText>{move.error}</ErrorText>
      <div className="row">
        <Button variant="primary" busy={move.busy} onClick={() => void move.run()}>
          여기로 옮기기
        </Button>
        <Button disabled={move.busy} onClick={p.onClose}>
          취소
        </Button>
      </div>
    </Modal>
  )
}

export function ManyDeleteDialog(p: {
  items: DirEntry[]
  trash: boolean
  megaConnected: boolean
  onScheduled: (pending: PendingDelete[]) => void
  onClose: () => void
}) {
  const { title, lines } = manyDeleteDialog(p.items.length, p.trash, p.megaConnected)
  const remove = useAction(async () => {
    p.onScheduled(await call('vault:deleteMany', { items: p.items.map((i) => ({ path: i.path, isDir: i.isDir })) }))
    p.onClose()
  })
  return (
    <Modal
      title={title}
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
