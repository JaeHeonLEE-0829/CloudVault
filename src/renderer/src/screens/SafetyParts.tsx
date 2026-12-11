// Small pieces shared by the troubleshooting screen and the safety banners: a button that asks once in one line, and the
// bookkeeping of one running action with its message.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '../ui'
import { errorMessage } from '../useAction'
import { CONFIRM_CANCEL } from './safetyView'

/**
 * A button for something that restarts or removes: pressed, it asks once in one line ([label] again to go on, [취소]).
 * `reason`: main's sentence for a button that would cut something short now; the button is then disabled and says why.
 */
export function ConfirmButton({
  label,
  confirm,
  reason,
  busy,
  variant,
  small,
  disabled,
  onRun
}: {
  label: string
  confirm: string | null
  reason: string | null
  busy?: boolean
  variant?: 'default' | 'primary' | 'danger'
  small?: boolean
  disabled?: boolean
  onRun: () => void
}) {
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    if (reason) setAsking(false)
  }, [reason])

  if (asking && !reason && confirm) {
    return (
      <div className="ts-confirm" role="group" aria-label={label}>
        <span className="ts-confirm-text">{confirm}</span>
        <span className="ts-confirm-buttons">
          <Button
            small={small}
            variant={variant ?? 'primary'}
            data-autofocus
            onClick={() => {
              setAsking(false)
              onRun()
            }}
          >
            {label}
          </Button>
          <Button small={small} onClick={() => setAsking(false)}>
            {CONFIRM_CANCEL}
          </Button>
        </span>
      </div>
    )
  }
  return (
    <span className="ts-act">
      <Button
        small={small}
        variant={variant}
        busy={busy}
        disabled={disabled || reason !== null}
        onClick={() => (confirm ? setAsking(true) : onRun())}
      >
        {label}
      </Button>
      {reason && <span className="field-hint ts-reason">{reason}</span>}
    </span>
  )
}

export type Note = { tone: 'ok' | 'info'; text: string }

/**
 * One action at a time with its own message line: which one runs (`running`, for the spinner), the error it ended with, or
 * the sentence of its success. A second press while one runs is ignored.
 */
export function useDoer(onSettled?: () => void): {
  running: string | null
  error: string | null
  note: Note | null
  perform: (key: string, fn: () => Promise<string | void>) => Promise<void>
  say: (note: Note | null) => void
  /** v13.9: drops the last error and note (the card that shows them came back, or a reason now stands in their place). */
  clear: () => void
} {
  const [running, setRunning] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const busy = useRef(false)
  const alive = useRef(true)
  const settled = useRef(onSettled)
  settled.current = onSettled
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const perform = useCallback(async (key: string, fn: () => Promise<string | void>): Promise<void> => {
    if (busy.current) return
    busy.current = true
    setRunning(key)
    setError(null)
    setNote(null)
    try {
      const text = await fn()
      if (alive.current && text) setNote({ tone: 'ok', text })
    } catch (e) {
      if (alive.current) setError(errorMessage(e))
    } finally {
      busy.current = false
      if (alive.current) setRunning(null)
      settled.current?.()
    }
  }, [])

  const say = useCallback((n: Note | null) => setNote(n), [])
  const clear = useCallback(() => {
    setError(null)
    setNote(null)
  }, [])
  return { running, error, note, perform, say, clear }
}
