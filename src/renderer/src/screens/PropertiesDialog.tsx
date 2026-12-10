// The properties window (속성, v13.5 P): read-only, compact label / value lines, never waits on Drive. What it shows and
// asks for is decided in propertiesView.ts; this only draws it and makes the few calls (the index's numbers, the size of
// one picture, copying a path, showing in Explorer).
import { useEffect, useRef, useState } from 'react'
import type { Favorites } from '../../../shared/favorites'
import { useSearchStatus } from '../searchStatus'
import { call } from '../api'
import { KindIcon } from '../icons'
import { useAction } from '../useAction'
import { Button, ErrorText, Modal } from '../ui'
import { EntryIcon } from './EntryArt'
import { revealTitle } from './browserMenu'
import {
  PROPS_CLOSE,
  PROPS_COPIED,
  PROPS_COPY,
  PROPS_RECEIVED,
  PROPS_REVEAL,
  PROPS_TITLE,
  headOf,
  mainAsk,
  pictureAsk,
  propertiesRows,
  revealAsk,
  type MainAnswer,
  type PropsSubject
} from './propertiesView'

type Props = {
  subject: PropsSubject
  favorites: Favorites
  /** The vault's drive ('X:'), and whether it is connected. */
  letter: string | null
  mounted: boolean
  /** The thumbnail the list already holds for the item (a data URL), if any. */
  thumb: string | null
  onClose: () => void
  returnFocus: () => HTMLElement | null
}

/** Puts text on the clipboard; true when it did. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // No clipboard permission (or no focus): the old way, through a hidden text box.
    const box = document.createElement('textarea')
    box.value = text
    box.setAttribute('readonly', '')
    box.style.position = 'fixed'
    box.style.opacity = '0'
    document.body.appendChild(box)
    box.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    box.remove()
    return ok
  }
}

export default function PropertiesDialog({ subject, favorites, letter, mounted, thumb, onClose, returnFocus }: Props) {
  const [main, setMain] = useState<MainAnswer>({ state: 'idle' })
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // The numbers come from the name index in main (no Drive call); the picture's size from one short read. The window
  // is already on screen and complete without either.
  // Asked again when the index changes (built, or grown: a folder just uploaded is read into it some seconds later),
  // so that "색인을 만드는 중…" and the counts of a new folder do not stay as they were when the window opened.
  const index = useSearchStatus().state
  const indexStamp = index === null ? '' : `${index.state}:${index.state === 'ready' ? `${index.builtAt}:${index.count}` : ''}`
  const asks = useRef(0)
  useEffect(() => {
    const paths = mainAsk(subject, favorites)
    if (paths === null) return
    const mine = ++asks.current
    // The numbers already shown stay until the new ones come.
    setMain((m) => (m.state === 'done' ? m : { state: 'loading' }))
    call('vault:properties', { paths }).then(
      (view) => alive.current && mine === asks.current && setMain({ state: 'done', view }),
      () => alive.current && mine === asks.current && setMain((m) => (m.state === 'done' ? m : { state: 'error' }))
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indexStamp])
  useEffect(() => {
    const pic = pictureAsk(subject)
    if (pic !== null) {
      call('vault:pictureSize', pic).then(
        (r) => alive.current && setSize(r),
        () => undefined
      )
    }
    // Asked once, when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const head = headOf(subject)
  const rows = propertiesRows(subject, { favorites, letter, mounted, main, size })
  const reveal = revealAsk(subject)
  const showReveal = useAction(async () => {
    if (reveal !== null) await call('vault:reveal', reveal.open ? { path: reveal.path, open: true } : { path: reveal.path })
  })
  const received = useAction(async (path: string) => void (await call('downloads:open', { path })))

  const copy = async (id: string, text: string): Promise<void> => {
    if (await copyText(text)) {
      setCopied(id)
      setTimeout(() => alive.current && setCopied((c) => (c === id ? null : c)), 1800)
    }
  }

  return (
    <Modal title={PROPS_TITLE} onClose={onClose} returnFocus={returnFocus}>
      <div className="props">
        <div className="props-head">
          <span className="props-icon" aria-hidden="true">
            {thumb !== null ? (
              <img src={thumb} alt="" draggable={false} />
            ) : head.icon === null ? (
              <KindIcon kind="unknown" />
            ) : (
              <EntryIcon entry={head.icon} />
            )}
          </span>
          <span className="props-name">{head.name}</span>
        </div>
        <dl className="props-rows">
          {rows.map((r) => (
            <div key={r.id} className={r.label === '' ? 'props-row props-row-wide' : 'props-row'}>
              {r.label !== '' && <dt>{r.label}</dt>}
              <dd>
                <span className="props-val">{r.value}</span>
                {r.copy !== undefined && (
                  <Button small onClick={() => void copy(r.id, r.copy as string)}>
                    {copied === r.id ? PROPS_COPIED : PROPS_COPY}
                  </Button>
                )}
                {r.received !== undefined && (
                  <Button small busy={received.busy} onClick={() => void received.run(r.received as string)}>
                    {PROPS_RECEIVED}
                  </Button>
                )}
                {r.note !== undefined && <span className="props-note">{r.note}</span>}
              </dd>
            </div>
          ))}
        </dl>
        <ErrorText>{showReveal.error}</ErrorText>
        <ErrorText>{received.error}</ErrorText>
      </div>
      <div className="row props-foot">
        {reveal !== null && (
          <Button
            busy={showReveal.busy}
            disabled={!mounted}
            title={letter === null ? PROPS_REVEAL : revealTitle(letter, mounted)}
            onClick={() => void showReveal.run()}
          >
            {PROPS_REVEAL}
          </Button>
        )}
        {showReveal.busy && <span className="muted small">탐색기를 여는 중…</span>}
        <span className="vfill" />
        <Button variant="primary" data-autofocus onClick={onClose}>
          {PROPS_CLOSE}
        </Button>
      </div>
    </Modal>
  )
}
