// The thumbnail progress in the status line (v13.1 A3): `썸네일 12 / 40` with a thin bar while thumbnails of the rows in
// view are being made; a click unfolds a small log of the last finished ones (window only, never written to app.log).
import { useEffect, useRef, useState } from 'react'
import { cx } from '../ui'
import { PAUSE_TEXT, logLineText, pauseShown, progressMode, progressRatio, progressText, progressVisible, type ThumbProgress } from './thumbProgress'

/** `pausedUntil` (v13.2): reads are stopped after Google refused them until then (epoch ms); the line says so. */
export function ThumbProgressLine({ progress, pausedUntil = null }: { progress: ThumbProgress; pausedUntil?: number | null }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const visible = progressVisible(progress)
  // v13.2 T3: while only the background list is left the line is quieter.
  const quiet = progressMode(progress) === 'background'
  const paused = pauseShown(progress, pausedUntil, Date.now())
  // Gone with the progress: the log closes too.
  useEffect(() => {
    if (!visible) setOpen(false)
  }, [visible])
  // Esc closes the log (and nothing else that listens for it).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
  // Newest at the bottom.
  useEffect(() => {
    const el = box.current
    if (open && el) el.scrollTop = el.scrollHeight
  }, [open, progress.log])
  if (!visible) return null
  return (
    <>
      <button
        type="button"
        className={cx('thumb-progress', open && 'is-open', quiet && 'is-quiet')}
        aria-expanded={open}
        title="눌러서 만든 썸네일 기록을 봅니다"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="thumb-progress-text">{progressText(progress)}</span>
        <span className="thumb-progress-bar" aria-hidden="true">
          <span className="thumb-progress-fill" style={{ width: `${Math.round(progressRatio(progress) * 100)}%` }} />
        </span>
        {paused && <span className="thumb-progress-text">{PAUSE_TEXT}</span>}
      </button>
      {open && (
        <div className="thumb-log" ref={box} role="log" aria-label="썸네일 기록">
          {progress.log.length === 0 ? (
            <p className="thumb-log-empty">아직 끝난 썸네일이 없습니다.</p>
          ) : (
            progress.log.map((l) => (
              <div key={l.id} className="thumb-log-line">
                {logLineText(l)}
              </div>
            ))
          )}
        </div>
      )}
    </>
  )
}
