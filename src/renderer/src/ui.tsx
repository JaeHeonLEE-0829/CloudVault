// Small shared building blocks. No external UI library: plain elements + styles.css.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode
} from 'react'
import { Icon, type IconName } from './icons'
import { offsetsOf, rowAt, visibleRange, visibleRangeOf } from './listRange'

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

export type Tone = 'neutral' | 'info' | 'ok' | 'warn' | 'danger'

export function Spinner({ label = '처리 중' }: { label?: string }) {
  return <span className="spinner" role="status" aria-label={label} />
}

/** Inline error text, placed right under the control that failed. Renders nothing when empty. */
export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null
  return (
    <p className="msg msg-error" role="alert">
      {children}
    </p>
  )
}

export function OkText({ children }: { children: ReactNode }) {
  if (!children) return null
  return <p className="msg msg-ok">{children}</p>
}

export function Loading({ children = '불러오는 중…' }: { children?: ReactNode }) {
  return (
    <div className="state-row">
      <Spinner />
      <span>{children}</span>
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="state-row state-empty">{children}</div>
}

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cx('badge', `tone-${tone}`)}>{children}</span>
}

export function Notice({
  tone = 'info',
  title,
  children,
  action
}: {
  tone?: Tone
  title?: ReactNode
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className={cx('notice', `tone-${tone}`)} role={tone === 'danger' || tone === 'warn' ? 'alert' : undefined}>
      <div className="notice-text">
        {title && <strong className="notice-title">{title}</strong>}
        {children}
      </div>
      {action && <div className="notice-action">{action}</div>}
    </div>
  )
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'danger' | 'link'
  small?: boolean
  /** Shows a spinner and disables the button while its action is pending. */
  busy?: boolean
}

export function Button({ variant = 'default', small, busy, disabled, className, children, type, ...rest }: ButtonProps) {
  return (
    <button
      type={type ?? 'button'}
      className={cx('btn', `btn-${variant}`, small && 'btn-small', className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy && <Spinner />}
      {children}
    </button>
  )
}

/**
 * A square button that shows only an icon; `label` is its accessible name and its tooltip. `quiet`: no border and no
 * background until the mouse is on it (the buttons of a list row, back / forward / up).
 */
export function IconButton({
  icon,
  label,
  small,
  quiet,
  danger,
  busy,
  disabled,
  className,
  title,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> & {
  icon: IconName
  label: string
  small?: boolean
  quiet?: boolean
  danger?: boolean
  busy?: boolean
}) {
  return (
    <button
      type="button"
      className={cx(quiet ? 'icon-btn' : 'btn btn-default btn-icon', small && (quiet ? 'icon-btn-small' : 'btn-small'), danger && 'is-danger', className)}
      title={title ?? label}
      aria-label={label}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <Spinner /> : <Icon name={icon} />}
    </button>
  )
}

/** A group of buttons of which one is chosen (shown by colour and aria-pressed). */
export function Choice<T extends string | number>({
  label,
  value,
  choices,
  disabled,
  onChange
}: {
  label: string
  value: T
  choices: readonly { value: T; label: string }[]
  disabled?: boolean
  onChange: (v: T) => void
}) {
  return (
    <div className="choice" role="radiogroup" aria-label={label}>
      {choices.map((c) => (
        <button
          key={c.value}
          type="button"
          className={cx('choice-btn', c.value === value && 'is-on')}
          aria-pressed={c.value === value}
          disabled={disabled}
          onClick={() => {
            if (c.value !== value) onChange(c.value)
          }}
        >
          {c.label}
        </button>
      ))}
    </div>
  )
}

export function ProgressBar({
  value,
  tone = 'info',
  indeterminate,
  label
}: {
  /** 0..100 */
  value?: number
  tone?: Tone
  indeterminate?: boolean
  label?: string
}) {
  const v = Math.min(100, Math.max(0, value ?? 0))
  return (
    <div
      className={cx('bar', `tone-${tone}`, indeterminate && 'bar-indeterminate')}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(v)}
    >
      <div className="bar-fill" style={indeterminate ? undefined : { width: `${v}%` }} />
    </div>
  )
}

/**
 * A modal <dialog>, open while it is mounted. The parent mounts it only while this screen is on display: a
 * modal dialog inside a hidden screen would be invisible yet keep the whole window inert. It is never closed
 * by a call here (a close event queued by a StrictMode re-run would close it again); unmounting takes it out
 * of the window, and a close the browser does by itself (Escape) is reported through onClose.
 * When it goes, the focus returns to what opened it; `returnFocus` names another place (the list a delete was asked
 * for: its keys must go on working whichever button, menu or key opened the question).
 */
export function Modal({
  title,
  onClose,
  returnFocus,
  children
}: {
  title: string
  onClose: () => void
  returnFocus?: () => HTMLElement | null
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  if (opener.current === null) opener.current = document.activeElement
  const titleId = useId()
  const back = useRef(returnFocus)
  back.current = returnFocus

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (!d.open) d.showModal()
    d.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    return () => {
      // A real unmount (not a StrictMode re-run): give the focus back.
      if (d.isConnected) return
      const to = back.current?.() ?? null
      if (to !== null && to.isConnected) to.focus({ preventScroll: true })
      else if (opener.current instanceof HTMLElement) opener.current.focus()
    }
  }, [])

  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClose={() => {
        onClose()
        // A second Escape closes the dialog past onCancel. The parent kept it (busy): shown again, or it could never be reached.
        requestAnimationFrame(() => {
          const d = ref.current
          if (d?.isConnected && !d.open) d.showModal()
        })
      }}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  )
}

/**
 * A file dropped where nothing takes it must not make the window navigate to it. Elements marked
 * `data-dropzone` keep receiving drops.
 */
export function useNoDropNavigation(): void {
  useEffect(() => {
    const block = (e: DragEvent): void => {
      e.preventDefault()
      const overDropZone = e.target instanceof Element && e.target.closest('[data-dropzone]') !== null
      if (!overDropZone && e.dataTransfer) e.dataTransfer.dropEffect = 'none'
    }
    window.addEventListener('dragover', block)
    window.addEventListener('drop', block)
    return () => {
      window.removeEventListener('dragover', block)
      window.removeEventListener('drop', block)
    }
  }, [])
}

/** Current time, re-rendering every `intervalMs` while `active`. For countdowns and elapsed timers. */
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [active, intervalMs])
  return now
}

/**
 * Fixed-row-height windowed list: only the rows in view exist in the DOM, so a
 * folder with tens of thousands of entries scrolls as smoothly as one with ten.
 * The element scrolls inside itself; give it a height through `className`.
 */
export function VirtualList<T>({
  items,
  rowHeight,
  getKey,
  renderRow,
  className,
  overscan = 10,
  pad = 0,
  heights,
  onRangeChange
}: {
  items: readonly T[]
  rowHeight: number
  /** v13.10 B: the height of each row when they differ (group headers among the rows); `rowHeight` is then unused. */
  heights?: readonly number[]
  getKey: (item: T, index: number) => string
  renderRow: (item: T, index: number) => ReactNode
  className?: string
  overscan?: number
  /** Empty space above the first and below the last row, in px (it scrolls with the rows). */
  pad?: number
  /** Called when the rows in view (without overscan) change: [first, last). */
  onRangeChange?: (first: number, last: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewHeight, setViewHeight] = useState(0)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setViewHeight(el.clientHeight)
    const observer = new ResizeObserver(() => setViewHeight(el.clientHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const rangeCb = useRef(onRangeChange)
  rangeCb.current = onRangeChange
  // The rows start `pad` below the top of what scrolls.
  const rowsTop = Math.max(0, scrollTop - pad)
  // Rows of differing heights: their tops, found by a binary search (the same rules as the fixed rows).
  const offsets = useMemo(() => (heights === undefined ? null : offsetsOf(heights.slice(0, items.length))), [heights, items.length])
  const [seenFirst, seenLast] = offsets === null ? visibleRange(rowsTop, viewHeight, rowHeight, items.length) : visibleRangeOf(offsets, rowsTop, viewHeight)
  const lastRange = useRef('')
  useEffect(() => {
    const key = `${seenFirst}:${seenLast}`
    if (key === lastRange.current) return
    lastRange.current = key
    rangeCb.current?.(seenFirst, seenLast)
  }, [seenFirst, seenLast])

  const count = offsets === null ? items.length : offsets.length - 1
  const first = offsets === null ? Math.max(0, Math.floor(rowsTop / rowHeight) - overscan) : Math.max(0, rowAt(offsets, rowsTop) - overscan)
  const last = offsets === null ? Math.min(items.length, Math.ceil((rowsTop + viewHeight) / rowHeight) + overscan) : Math.min(count, seenLast + overscan)
  const rows: ReactNode[] = []
  for (let i = first; i < last; i++) {
    const top = offsets === null ? i * rowHeight : offsets[i]
    const height = offsets === null ? rowHeight : offsets[i + 1] - offsets[i]
    // The boxes around a row are layout only: the row itself (an option, a tree item) belongs to the list around them.
    rows.push(
      <div key={getKey(items[i], i)} className="vrow" role="presentation" style={{ top: pad + top, height }}>
        {renderRow(items[i], i)}
      </div>
    )
  }

  return (
    <div ref={ref} className={cx('vlist', className)} role="presentation" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
      <div className="vlist-inner" role="presentation" style={{ height: (offsets === null ? items.length * rowHeight : offsets[count]) + 2 * pad }}>
        {rows}
      </div>
    </div>
  )
}

/** Page frame shared by the screens (the vault screen with a vault draws its own: it fills the window). */
export function Screen({
  title,
  lead,
  actions,
  children
}: {
  title: string
  lead?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="screen">
      <header className="screen-head">
        <div>
          <h1>{title}</h1>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {actions && <div className="screen-actions">{actions}</div>}
      </header>
      {children}
    </div>
  )
}

/** Shown instead of a screen's content while the setup it depends on is unfinished. */
export function SetupRequired({
  title,
  children,
  onGoSetup
}: {
  title: string
  children: ReactNode
  onGoSetup: () => void
}) {
  return (
    <div className="card gate">
      <h2>{title}</h2>
      <div className="gate-body">{children}</div>
      <Button variant="primary" onClick={onGoSetup}>
        연결 설정으로 가기
      </Button>
    </div>
  )
}

/** Shown when only the MEGA login is missing: sends the user to the MEGA login screen. */
export function MegaRequired({ children, onGoMega }: { children: ReactNode; onGoMega: () => void }) {
  return (
    <div className="card gate">
      <h2>먼저 MEGA에 로그인해 주세요</h2>
      <div className="gate-body">{children}</div>
      <Button variant="primary" onClick={onGoMega}>
        MEGA 로그인으로 가기
      </Button>
    </div>
  )
}

/** Placeholder for screens that need the setup status before they can decide what to show. */
export function StatusUnavailable({ error, onGoSetup }: { error: string | null; onGoSetup: () => void }) {
  if (!error) return <Loading>설정 상태를 확인하는 중…</Loading>
  return (
    <Notice
      tone="danger"
      title="현재 설정 상태를 불러오지 못했습니다."
      action={
        <Button small onClick={onGoSetup}>
          연결 설정에서 다시 확인
        </Button>
      }
    >
      <p>{error}</p>
    </Notice>
  )
}

export function CheckIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg className={cx('icon icon-chevron', open && 'is-open')} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 3.5l4.5 4.5L6 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function FolderIcon() {
  return (
    <svg className="icon icon-folder" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.5h6.2c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2V4.2z" fill="currentColor" />
    </svg>
  )
}

export function FileIcon() {
  return (
    <svg className="icon icon-file" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 1.5h5l3.5 3.5v8.3c0 .7-.5 1.2-1.2 1.2H4.2c-.7 0-1.2-.5-1.2-1.2V2.7c0-.7.5-1.2 1.2-1.2z" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M9 1.5V5h3.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}
