// v13.7: the window `압축 풀기` — where the archives are extracted, what happens to them afterwards, how a top level
// that is not one folder is handled, the code page of old zips; [풀기] hands the choices to the main process, which
// checks everything again and runs the job (it shows in the transfer tab). All words and rules: extractView.ts.
import { useEffect, useRef, useState } from 'react'
import type { ExtractCheck, VaultItem } from '../../../shared/types'
import { call } from '../api'
import { useAction } from '../useAction'
import { Button, ErrorText, Loading, Modal, cx } from '../ui'
import {
  AFTERWARDS_CHOICES,
  AFTERWARDS_LEGEND,
  CHOICES_KEY,
  CODEPAGE_CHOICES,
  CODEPAGE_LEGEND,
  DETAILS_LABEL,
  EXTRACT_CANCEL,
  EXTRACT_START,
  EXTRACT_TITLE,
  TEMP_NOTE,
  TEMP_NOTE_MANY,
  TRASH_NOTE,
  WRAP_LEGEND,
  WRAP_NOTE,
  WRAP_NOTE_MANY,
  archivesLine,
  buildRequest,
  effectiveWrap,
  parseChoices,
  serializeChoices,
  startState,
  tempLine,
  whereText,
  wrapChoices,
  wrapNameError,
  type ExtractChoices
} from './extractView'
import { wrapNameOf } from '../../../shared/archiveNames'

/** The last choices, from this window's own storage (never anything about passwords). */
function remembered(): ExtractChoices {
  try {
    const raw = localStorage.getItem(CHOICES_KEY)
    const c = parseChoices(raw)
    // An older version also stored the afterwards choice: it is taken out (the window always opens on 남겨 두기).
    if (raw !== null && raw !== serializeChoices(c)) localStorage.setItem(CHOICES_KEY, serializeChoices(c))
    return c
  } catch {
    return parseChoices(null)
  }
}

function remember(c: ExtractChoices): void {
  try {
    localStorage.setItem(CHOICES_KEY, serializeChoices(c))
  } catch {
    /* the choices are only a convenience */
  }
}

export function ExtractDialog(p: { items: readonly VaultItem[]; onStarted: () => void; onClose: () => void }) {
  const [check, setCheck] = useState<ExtractCheck | null>(null)
  const [choices, setChoices] = useState<ExtractChoices>(remembered)
  const [typed, setTyped] = useState('')
  const [details, setDetails] = useState(false)
  const typedBox = useRef<HTMLInputElement>(null)

  const load = useAction(async () => setCheck(await call('archive:check', { items: p.items.map((i) => ({ path: i.path, isDir: i.isDir })) })))
  const loadRun = load.run
  useEffect(() => {
    void loadRun()
  }, [loadRun])

  // A typed name starts as the archive's own name: the user changes what is there.
  const firstName = check?.archives[0]?.name
  useEffect(() => {
    if (firstName !== undefined) setTyped((t) => (t === '' ? wrapNameOf(firstName) : t))
  }, [firstName])

  const start = useAction(async () => {
    if (check === null) return
    remember(choices)
    await call('archive:start', buildRequest(p.items, choices, typed, check.archives.length))
    p.onStarted()
  })

  const archives = check?.archives.length ?? p.items.length
  const state = startState(check, choices, typed)
  const set = (patch: Partial<ExtractChoices>): void => setChoices((c) => ({ ...c, ...patch }))
  const typedError = choices.wrap === 'typed' && archives === 1 ? wrapNameError(typed) : null

  return (
    <Modal
      title={EXTRACT_TITLE}
      onClose={() => {
        if (!start.busy) p.onClose()
      }}
    >
      {check === null && !load.error && <Loading>확인하는 중…</Loading>}
      <ErrorText>{load.error}</ErrorText>

      {check !== null && (
        <form
          className="form extract-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (state.enabled) void start.run()
          }}
        >
          <p>{whereText(check.folder)}</p>
          <p className="muted small">
            {archivesLine(check)} · {tempLine(check.temp)}
          </p>

          <fieldset className="extract-group" disabled={start.busy}>
            <legend>{AFTERWARDS_LEGEND}</legend>
            {AFTERWARDS_CHOICES.map((c) => (
              <label key={c.value} className="check">
                <input type="radio" name="extract-afterwards" checked={choices.afterwards === c.value} onChange={() => set({ afterwards: c.value })} />
                <span>{c.label}</span>
              </label>
            ))}
            {choices.afterwards === 'trash' && <p className="muted small">{TRASH_NOTE}</p>}
          </fieldset>

          <fieldset className="extract-group" disabled={start.busy}>
            <legend>{WRAP_LEGEND}</legend>
            {wrapChoices(archives).map((c) => (
              <label key={c.value} className="check">
                <input
                  type="radio"
                  name="extract-wrap"
                  checked={effectiveWrap(choices.wrap, archives) === c.value}
                  onChange={() => {
                    set({ wrap: c.value })
                    if (c.value === 'typed') requestAnimationFrame(() => typedBox.current?.focus())
                  }}
                />
                <span>{c.label}</span>
              </label>
            ))}
            {choices.wrap === 'typed' && archives === 1 && (
              <>
                <input
                  ref={typedBox}
                  type="text"
                  value={typed}
                  aria-label="폴더 이름"
                  aria-invalid={typedError !== null || undefined}
                  spellCheck={false}
                  onChange={(e) => setTyped(e.target.value)}
                />
                {typedError !== null && <p className="msg msg-error">{typedError}</p>}
              </>
            )}
            <p className="muted small">{archives === 1 ? WRAP_NOTE : WRAP_NOTE_MANY}</p>
          </fieldset>

          <div className="extract-details">
            <Button variant="link" small aria-expanded={details} onClick={() => setDetails((d) => !d)}>
              {DETAILS_LABEL}
            </Button>
            {details && (
              <fieldset className={cx('extract-group')} disabled={start.busy}>
                <legend>{CODEPAGE_LEGEND}</legend>
                <div className="row">
                  {CODEPAGE_CHOICES.map((c) => (
                    <label key={c.value} className="check">
                      <input type="radio" name="extract-codepage" checked={choices.codepage === c.value} onChange={() => set({ codepage: c.value })} />
                      <span>{c.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>

          <p className="muted small">{archives === 1 ? TEMP_NOTE : TEMP_NOTE_MANY}</p>
          {state.reason !== null && check.refusal !== null && <p className="msg msg-error">{state.reason}</p>}
          <ErrorText>{start.error}</ErrorText>
          <div className="row">
            <Button type="submit" variant="primary" data-autofocus busy={start.busy} disabled={!state.enabled}>
              {EXTRACT_START}
            </Button>
            <Button disabled={start.busy} onClick={p.onClose}>
              {EXTRACT_CANCEL}
            </Button>
          </div>
        </form>
      )}

      {check === null && load.error && (
        <div className="row">
          <Button onClick={p.onClose}>{EXTRACT_CANCEL}</Button>
        </div>
      )}
    </Modal>
  )
}
