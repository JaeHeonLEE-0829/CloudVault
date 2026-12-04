// The popup at the bottom of the window after a delete: what was deleted, a countdown, [되돌리기] and the Ctrl+Z hint;
// after an undo it shows the result for a moment instead.
import { Button, useNow } from '../ui'
import { undoCountdown } from './vaultView'

export type UndoToastProps = {
  /** What was deleted (already worded). */
  text: string
  /** The latest commitAt (epoch ms) of what can still be taken back; ignored while `result` is shown. */
  commitAt: number
  /** When the pending list was last received: the clock never shows a time before it. */
  receivedAt: number
  /** The answer to an undo; shown in place of the countdown and the button. */
  result: string | null
  busy: boolean
  onUndo: () => void
}

export default function UndoToast({ text, commitAt, receivedAt, result, busy, onUndo }: UndoToastProps) {
  const tick = useNow(result === null, 1000)
  const now = Math.max(tick, receivedAt)
  const seconds = Math.max(0, Math.ceil((commitAt - now) / 1000))
  // Only the sentence is a live region: it is read once when it appears or changes. The countdown beside it changes
  // every second and stays outside, so a screen reader does not read every second out.
  return (
    <div className="undo-toast">
      <span className="undo-toast-text" role="status">
        {result ?? text}
      </span>
      {result === null && (
        <>
          <span className="muted small">{undoCountdown(seconds)}</span>
          <Button small busy={busy} onClick={onUndo}>
            되돌리기
          </Button>
          <kbd className="undo-toast-key">Ctrl+Z</kbd>
        </>
      )}
    </div>
  )
}
