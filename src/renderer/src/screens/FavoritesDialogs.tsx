// The dialogs of the favourites view (v13 A6): the name of a folder of the favourites (new, or renamed), and the
// question before folders that hold something are deleted. Nothing here changes the vault, and each says so.
import { useEffect, useRef, useState } from 'react'
import { FAV_LOCAL_NOTE, FAV_NAME_MAX } from '../../../shared/favorites'
import { call } from '../api'
import { Button, ErrorText, Modal } from '../ui'
import { useAction } from '../useAction'
import { NEW_FOLDER_NAME } from './browserView'
import { FAV_NEW_FOLDER_TITLE, FAV_RENAME_TITLE } from './favoritesView'

/** `rename`: the folder to rename; without it a new folder is made in `parentId` (null: the top of the favourites). */
export function FavNameDialog(p: {
  parentId: string | null
  rename?: { id: string; name: string }
  onDone: (id: string) => void
  onClose: () => void
  returnFocus?: () => HTMLElement | null
}) {
  const [name, setName] = useState(p.rename?.name ?? NEW_FOLDER_NAME)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // Modal shows the dialog in its own effect, after this one: select once it is on screen.
    const frame = requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.select()
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  const save = useAction(async () => {
    if (p.rename) {
      if (name.trim() !== p.rename.name) await call('favorites:renameFolder', { id: p.rename.id, name })
      p.onDone(p.rename.id)
      return
    }
    const made = await call('favorites:newFolder', { parentId: p.parentId, name })
    p.onDone(made.id)
  })
  return (
    <Modal
      title={p.rename ? FAV_RENAME_TITLE : FAV_NEW_FOLDER_TITLE}
      returnFocus={p.returnFocus}
      onClose={() => {
        if (!save.busy) p.onClose()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save.run()
        }}
      >
        <input
          ref={input}
          type="text"
          data-autofocus
          value={name}
          maxLength={FAV_NAME_MAX * 2}
          aria-label="즐겨찾기 폴더 이름"
          spellCheck={false}
          readOnly={save.busy}
          onChange={(e) => setName(e.target.value)}
        />
        <p className="muted small">{FAV_LOCAL_NOTE}</p>
        <ErrorText>{save.error}</ErrorText>
        <div className="row">
          <Button type="submit" variant="primary" busy={save.busy} disabled={name.trim() === ''}>
            {p.rename ? '바꾸기' : '만들기'}
          </Button>
          <Button disabled={save.busy} onClick={p.onClose}>
            취소
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/** Asked before folders of the favourites that hold something are deleted. */
export function FavRemoveDialog(p: {
  title: string
  lines: readonly string[]
  folderIds: readonly string[]
  paths: readonly string[]
  onDone: () => void
  onClose: () => void
  returnFocus?: () => HTMLElement | null
}) {
  const remove = useAction(async () => {
    if (p.paths.length > 0) await call('favorites:remove', { paths: [...p.paths] })
    await call('favorites:removeFolders', { ids: [...p.folderIds] })
    p.onDone()
  })
  return (
    <Modal
      title={p.title}
      returnFocus={p.returnFocus}
      onClose={() => {
        if (!remove.busy) p.onClose()
      }}
    >
      {p.lines.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      <ErrorText>{remove.error}</ErrorText>
      <div className="row">
        <Button variant="primary" data-autofocus busy={remove.busy} onClick={() => void remove.run()}>
          즐겨찾기에서 빼기
        </Button>
        <Button disabled={remove.busy} onClick={p.onClose}>
          취소
        </Button>
      </div>
    </Modal>
  )
}
