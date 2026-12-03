import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { DirEntry, UploadView } from '../../shared/types'
import { call, subscribe } from './api'
import { flattenTree, useFolderTree, type TreeRow } from './folderTree'
import { useAction } from './useAction'
import { Button, ChevronIcon, ErrorText, FolderIcon, Loading, Notice, useNoDropNavigation, VirtualList } from './ui'
import {
  ancestorsOf,
  FOLDER_EXISTS,
  itemsLine,
  mayConfirm,
  NO_SUBFOLDERS,
  PICKER_TITLE,
  problemText,
  ROOT_LABEL,
  START_FOLDER_MISSING,
  STARTING,
  startWalkEnd,
  targetLine,
  usableView,
  type UploadSize
} from './screens/pickerView'

const ROW_HEIGHT = 30
type PickRow = { kind: 'root'; key: string; depth: number } | TreeRow

const requestId = (): string => new URLSearchParams(location.search).get('id') ?? ''

/** The upload picker window (`index.html?window=picker&id=<id>`): where in the vault to put what Explorer handed over. */
export default function PickerWindow() {
  const id = useMemo(requestId, [])
  const [view, setView] = useState<UploadView | null>(null)
  const [viewError, setViewError] = useState<string | null>(null)
  const [size, setSize] = useState<UploadSize>('counting')
  const [selected, setSelected] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const treeRef = useRef<HTMLDivElement>(null)
  const started = useRef(false)
  // The walk down to the folder used last time has ended, whichever way.
  const [startSettled, setStartSettled] = useState(false)
  // The user has chosen a folder (a row, the keyboard or a new folder): the walk leaves that choice alone. A ref for
  // the walk, which reads it after its awaits; a state for drawing [여기에 올리기].
  const userPicked = useRef(false)
  const [picked, setPicked] = useState(false)
  const pick = (path: string): void => {
    userPicked.current = true
    setPicked(true)
    setSelected(path)
  }

  const listFolders = useCallback((path: string): Promise<DirEntry[]> => call('upload:listFolders', { id, path }), [id])
  const tree = useFolderTree(listFolders)

  useEffect(() => {
    document.title = `CloudVault — ${PICKER_TITLE}`
  }, [])
  // Nothing here takes a dropped file: it must not make the window navigate to it.
  useNoDropNavigation()

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setView(await call('upload:get', { id }))
      setViewError(null)
    } catch (e) {
      setViewError(e instanceof Error ? e.message : String(e))
    }
  }, [id])

  useEffect(() => {
    void refresh()
    return subscribe('upload:changed', (p) => {
      if (p.id === id) void refresh()
    })
  }, [id, refresh])

  const usable = usableView(view)
  const startFolder = view?.startFolder ?? ''

  // Once the request is usable: open the tree, going down to the folder used last time (without uploading). Each level
  // is a Drive listing: a folder the user chooses meanwhile stays chosen.
  useEffect(() => {
    if (!usable || started.current) return
    started.current = true
    void (async () => {
      try {
        let found = true
        for (const folder of ancestorsOf(startFolder)) {
          if (!(await tree.expandTo(folder))) {
            found = false
            break
          }
        }
        if (startFolder === '') {
          await tree.expandTo('')
          return
        }
        if (found) {
          const parent = startFolder.slice(0, Math.max(0, startFolder.lastIndexOf('/')))
          const parentNode = tree.peek(parent)
          found = parentNode?.status === 'loaded' && parentNode.entries.some((e) => e.path === startFolder)
        }
        const end = startWalkEnd(found, userPicked.current)
        if (end === 'select') setSelected(startFolder)
        else if (end === 'missing') setNote(START_FOLDER_MISSING)
      } finally {
        setStartSettled(true)
      }
    })()
  }, [usable, startFolder, tree])

  // The size is counted in the background: ask once a second until it is no longer 'counting'.
  useEffect(() => {
    if (!usable) return
    let stop = false
    let timer: number | undefined
    const poll = async (): Promise<void> => {
      let next: UploadSize = null
      try {
        next = await call('upload:size', { id })
      } catch {
        next = null
      }
      if (stop) return
      setSize(next)
      if (next === 'counting') timer = window.setTimeout(() => void poll(), 1000)
    }
    void poll()
    return () => {
      stop = true
      window.clearTimeout(timer)
    }
  }, [usable, id])

  const rows = useMemo<PickRow[]>(() => {
    if (!usable) return []
    const out: PickRow[] = [{ kind: 'root', key: 'root', depth: 0 }]
    for (const row of flattenTree(tree.nodes, tree.expanded, '')) out.push({ ...row, depth: row.depth + 1 })
    return out
  }, [usable, tree.nodes, tree.expanded])

  const pathOf = (row: PickRow): string | null => (row.kind === 'root' ? '' : row.kind === 'dir' ? row.entry.path : null)
  const selectedIndex = rows.findIndex((r) => pathOf(r) === selected)

  // Keep the chosen row in view (rows outside it are not drawn) and give it the focus. Runs when the choice changes
  // (and once when the rows first appear), not when rows above it open or close and shift its index.
  const hasRows = rows.length > 0
  useEffect(() => {
    const box = treeRef.current?.querySelector<HTMLElement>('.vlist')
    if (!box || selectedIndex < 0) return
    const top = selectedIndex * ROW_HEIGHT
    if (top < box.scrollTop) box.scrollTop = top
    else if (top + ROW_HEIGHT > box.scrollTop + box.clientHeight) box.scrollTop = top + ROW_HEIGHT - box.clientHeight
    const frame = requestAnimationFrame(() => treeRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus())
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- selectedIndex is read on purpose only when the choice changes
  }, [selected, hasRows])

  const onTreeKey = (e: KeyboardEvent): void => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step !== 0) {
      e.preventDefault()
      for (let i = selectedIndex + step; i >= 0 && i < rows.length; i += step) {
        const path = pathOf(rows[i])
        if (path !== null) {
          pick(path)
          break
        }
      }
    } else if (e.key === 'ArrowRight' && selected !== '' && !tree.expanded.has(selected)) {
      e.preventDefault()
      tree.toggle(selected)
    } else if (e.key === 'ArrowLeft' && selected !== '' && tree.expanded.has(selected)) {
      e.preventDefault()
      tree.toggle(selected)
    }
  }

  const cancel = useAction(() => call('upload:cancel', { id }))
  const confirm = useAction(() => call('upload:confirm', { id, vaultFolder: selected }))
  const openSetup = useAction(() => call('upload:openSetup', { id }))
  const retry = useAction(async () => {
    await refresh()
  })
  const mkdir = useAction(async () => {
    const res = await call('vault:mkdir', { id, parent: selected, name: newName })
    // The user's choice from here on, also for a walk that ends while the parent is read again.
    userPicked.current = true
    await tree.load(selected)
    await tree.expandTo(selected)
    pick(res.path)
    setNote(res.existed ? FOLDER_EXISTS : null)
    setCreating(false)
    setNewName('')
  })

  // Esc is [취소]; inside the new-folder box it only closes that box.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (confirm.busy) return
      if (creating) setCreating(false)
      else void cancel.run()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [creating, cancel, confirm.busy])

  const renderRow = (row: PickRow) => {
    const indent = { paddingLeft: 8 + row.depth * 20 }
    const noteIndent = { paddingLeft: indent.paddingLeft + 26 }
    if (row.kind === 'loading') {
      return (
        <div className="tree-row tree-note" style={noteIndent}>
          불러오는 중…
        </div>
      )
    }
    if (row.kind === 'empty') {
      return (
        <div className="tree-row tree-note" style={noteIndent}>
          {NO_SUBFOLDERS}
        </div>
      )
    }
    if (row.kind === 'error') {
      return (
        <div className="tree-row tree-note is-error" style={noteIndent}>
          <span className="tree-error-text" title={row.message}>
            불러오지 못했습니다: {row.message}
          </span>
          <Button small variant="link" onClick={() => void tree.load(row.path)}>
            다시 시도
          </Button>
        </div>
      )
    }
    const path = row.kind === 'root' ? '' : row.entry.path
    const name = row.kind === 'root' ? ROOT_LABEL : row.entry.name
    const open = row.kind === 'root' || tree.expanded.has(path)
    const active = path === selected
    return (
      <div
        className={active ? 'tree-row is-active' : 'tree-row'}
        style={indent}
        role="treeitem"
        aria-selected={active}
        aria-expanded={open}
        tabIndex={active ? 0 : -1}
        onClick={() => pick(path)}
      >
        {row.kind === 'root' ? (
          <span className="tree-toggle" aria-hidden="true" />
        ) : (
          <button
            type="button"
            className="tree-toggle"
            tabIndex={-1}
            aria-label={open ? `${name} 접기` : `${name} 펼치기`}
            onClick={(e) => {
              e.stopPropagation()
              tree.toggle(path)
            }}
          >
            <ChevronIcon open={open} />
          </button>
        )}
        <span className="tree-label" title={path === '' ? undefined : path}>
          <FolderIcon />
          <span className="tree-name">{name}</span>
        </span>
      </div>
    )
  }

  // Nothing is left to upload (all of it was on X:, or whole drives): only why, and [닫기] (spec 4). Needs no rclone,
  // so it shows while the app is still starting too.
  if (view?.count === 0) {
    return (
      <div className="pw">
        <h1 className="pw-title">{PICKER_TITLE}</h1>
        {view.note && <p className="pw-line">{view.note}</p>}
        <div className="pw-foot">
          <Button variant="primary" onClick={() => void cancel.run()}>
            닫기
          </Button>
        </div>
      </div>
    )
  }

  if (!view || view.phase === 'starting') {
    return (
      <div className="pw">
        <h1 className="pw-title">{PICKER_TITLE}</h1>
        {viewError ? <ErrorText>{viewError}</ErrorText> : <Loading>{STARTING}</Loading>}
        <div className="pw-foot">
          <Button onClick={() => void cancel.run()}>취소</Button>
        </div>
      </div>
    )
  }

  return (
    <div className="pw">
      <h1 className="pw-title">{PICKER_TITLE}</h1>
      <div className="pw-items">
        <p className="pw-line">{itemsLine(view.names, view.count, usable ? size : null)}</p>
        {view.names.length > 1 && (
          <details className="pw-names">
            <summary>이름 보기</summary>
            <ul>
              {view.names.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </details>
        )}
        {view.note && <p className="muted small">{view.note}</p>}
      </div>

      {view.phase === 'ready' && view.problem && (
        <Notice
          tone="warn"
          action={
            <>
              <Button small onClick={() => void openSetup.run()}>
                연결 설정 열기
              </Button>
              <Button small variant="primary" busy={retry.busy} onClick={() => void retry.run()}>
                다시 시도
              </Button>
            </>
          }
        >
          {problemText(view.problem)}
        </Notice>
      )}

      {usable && (
        <>
          {note && <p className="muted small pw-note">{note}</p>}
          <div ref={treeRef} role="tree" aria-label={PICKER_TITLE} className="pw-tree" onKeyDown={onTreeKey}>
            <VirtualList
              className="panel-scroll tree"
              items={rows}
              rowHeight={ROW_HEIGHT}
              getKey={(row) => row.key}
              renderRow={renderRow}
            />
          </div>
          {creating ? (
            <form
              className="row row-tight pw-new"
              onSubmit={(e) => {
                e.preventDefault()
                void mkdir.run()
              }}
            >
              <input
                type="text"
                autoFocus
                value={newName}
                placeholder="새 폴더 이름"
                aria-label="새 폴더 이름"
                spellCheck={false}
                disabled={mkdir.busy}
                onChange={(e) => setNewName(e.target.value)}
              />
              <Button type="submit" variant="primary" busy={mkdir.busy} disabled={newName.trim() === ''}>
                만들기
              </Button>
              <Button
                disabled={mkdir.busy}
                onClick={() => {
                  setCreating(false)
                  mkdir.clearError()
                }}
              >
                취소
              </Button>
            </form>
          ) : (
            <div className="pw-new">
              <Button
                small
                onClick={() => {
                  setNote(null)
                  setCreating(true)
                }}
              >
                새 폴더
              </Button>
            </div>
          )}
          <ErrorText>{mkdir.error}</ErrorText>
          <p className="pw-target">{targetLine(selected, view.count)}</p>
        </>
      )}

      <ErrorText>{viewError ?? confirm.error ?? cancel.error ?? openSetup.error ?? retry.error}</ErrorText>
      <div className="pw-foot">
        <Button
          variant="primary"
          busy={confirm.busy}
          disabled={!mayConfirm({ usable, startSettled, userPicked: picked })}
          onClick={() => void confirm.run()}
        >
          여기에 올리기
        </Button>
        <Button disabled={confirm.busy} onClick={() => void cancel.run()}>
          취소
        </Button>
      </div>
    </div>
  )
}
