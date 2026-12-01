import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ConflictPolicy, TransferBatch, TransferState } from '../../../shared/types'
import { call } from '../api'
import { formatCount, formatEta, formatSpeed } from '../format'
import { useAction } from '../useAction'
import type { Live } from '../useLive'
import { Badge, Button, Empty, ErrorText, Loading, Notice, ProgressBar, Screen, cx } from '../ui'
import {
  ACTION_LABEL,
  RETRY_HINT,
  actionAriaLabel,
  batchActions,
  batchPercent,
  conflictPreview,
  failedNamesText,
  filesText,
  frontIds,
  laneNotices,
  limitText,
  parseLimit,
  queueButtons,
  showsProgress,
  statusText,
  statusTone,
  type LimitInput
} from './transferView'

type Props = {
  /** Owned by App, so the menu note and a notification click work before this screen is first opened. */
  live: Live<TransferState>
  /** True while this screen is the one on display. Its dialogs exist only then (see Modal). */
  active: boolean
}

export default function TransfersScreen({ live, active }: Props) {
  const { state, set } = live
  const retryLoad = useAction(live.reload)
  const [choosing, setChoosing] = useState<string | null>(null)
  const [editingLimits, setEditingLimits] = useState(false)

  const pause = useAction(async () => set(await call('transfer:pause')))
  const resume = useAction(async () => set(await call('transfer:resume')))
  const clear = useAction(async () => set(await call('transfer:clearFinished')))

  // The dialog shows the batch as it is now; once the batch no longer asks (answered, cancelled), it closes.
  const asking = state?.batches.find((b) => b.id === choosing && b.status === 'asking')
  useEffect(() => {
    if (choosing !== null && state && !asking) setChoosing(null)
  }, [choosing, state, asking])

  const buttons = state ? queueButtons(state) : null
  const limit = state ? limitText(state.limits) : null
  const front = state ? frontIds(state) : new Set<string>()

  const actions = buttons && (
    <div className="row row-tight">
      <Button onClick={() => setEditingLimits(true)}>속도 제한…</Button>
      {buttons.pause && (
        <Button busy={pause.busy} onClick={() => void pause.run()}>
          일시정지
        </Button>
      )}
      {buttons.resume && (
        <Button variant="primary" busy={resume.busy} onClick={() => void resume.run()}>
          계속
        </Button>
      )}
      <Button busy={clear.busy} disabled={!buttons.clear} onClick={() => void clear.run()}>
        끝난 항목 지우기
      </Button>
    </div>
  )

  return (
    <Screen
      title="전송"
      lead="보관함에 올리거나 이 PC로 내려받는 파일의 진행과 결과를 한곳에서 봅니다."
      actions={actions}
    >
      {live.error && (
        <Notice
          tone="danger"
          title="전송 상태를 불러오지 못했습니다."
          action={
            <Button small busy={retryLoad.busy} onClick={() => void retryLoad.run()}>
              다시 시도
            </Button>
          }
        >
          <p>{live.error}</p>
        </Notice>
      )}

      {!state && !live.error && <Loading>전송 상태를 불러오는 중…</Loading>}

      {state && (
        <>
          {limit && (
            <div className="row">
              <Badge tone="warn">{limit}</Badge>
            </div>
          )}
          <ErrorText>{pause.error}</ErrorText>
          <ErrorText>{resume.error}</ErrorText>
          <ErrorText>{clear.error}</ErrorText>

          {laneNotices(state).map((n) => (
            <Notice key={n.text} tone={n.tone}>
              <p>{n.text}</p>
            </Notice>
          ))}

          {state.batches.length === 0 ? (
            <Empty>전송한 것이 없습니다. ‘보관함’ 화면에 파일을 끌어다 놓거나 [내려받기]를 눌러 보세요.</Empty>
          ) : (
            <section className="card">
              <div className="card-head">
                <h2>전송 목록</h2>
                <span className="muted">{formatCount(state.batches.length)}개 항목</span>
              </div>
              <ul className="tr-list">
                {state.batches.map((b) => (
                  <BatchRow
                    key={b.id}
                    batch={b}
                    isFront={front.has(b.id)}
                    onApplied={set}
                    onChoose={() => setChoosing(b.id)}
                  />
                ))}
              </ul>
            </section>
          )}

          {active && asking && (
            <ConflictDialog key={asking.id} batch={asking} onApplied={set} onClose={() => setChoosing(null)} />
          )}
          {active && editingLimits && (
            <LimitsDialog limits={state.limits} onApplied={set} onClose={() => setEditingLimits(false)} />
          )}
        </>
      )}
    </Screen>
  )
}

// ---------------------------------------------------------------------------
// One batch
// ---------------------------------------------------------------------------

const ARROW = { up: '↑', down: '↓' } as const
const DIRECTION = { up: '올리기', down: '내려받기' } as const

/** Where the batch sends to, for the name's tooltip. */
function destination(b: TransferBatch): string {
  if (b.direction === 'down') return b.target
  return b.target === '' ? '보관함 맨 위' : `보관함/${b.target}`
}

function BatchRow({
  batch,
  isFront,
  onApplied,
  onChoose
}: {
  batch: TransferBatch
  /** Runs next in its lane already: [맨 앞으로] has nothing to do. */
  isFront: boolean
  onApplied: (s: TransferState) => void
  onChoose: () => void
}) {
  const id = batch.id
  const moveToFront = useAction(async () => onApplied(await call('transfer:moveToFront', { id })))
  const cancel = useAction(async () => onApplied(await call('transfer:cancel', { id })))
  const retry = useAction(async () => onApplied(await call('transfer:retry', { id })))
  const run = { moveToFront, cancel, retry }
  const tone = statusTone(batch)
  const running = batch.status === 'running'
  const failed = batch.status === 'failed'
  const failedNames = failed ? failedNamesText(batch) : null

  return (
    <li className="tr-row">
      <span className={cx('tr-dir', `is-${batch.direction}`)} role="img" aria-label={DIRECTION[batch.direction]}>
        {ARROW[batch.direction]}
      </span>

      <div className="tr-main">
        <span className="tr-name" title={`${batch.name} → ${destination(batch)}`}>
          {batch.name}
        </span>
        <div className="tr-info">
          <span className={cx('tr-status', `tone-${tone}`)}>{statusText(batch)}</span>
          {showsProgress(batch) && (
            <>
              <span className="tr-bar">
                <ProgressBar
                  value={batchPercent(batch)}
                  tone={failed ? 'danger' : batch.status === 'done' ? 'ok' : running ? 'info' : 'neutral'}
                  label={`‘${batch.name}’ 진행률`}
                />
              </span>
              <span className="tr-num">{Math.floor(batchPercent(batch))}%</span>
              <span className="tr-num">{filesText(batch)}</span>
            </>
          )}
          {running && (
            <>
              <span className="tr-num">{formatSpeed(batch.speed)}</span>
              <span className="tr-num">{formatEta(batch.eta)}</span>
            </>
          )}
        </div>
        {failed && (
          <>
            {failedNames && <p className="tr-detail">{failedNames}</p>}
            {(batch.failed > 0 || batch.failedNames.length > 0) && <p className="tr-detail">{RETRY_HINT}</p>}
          </>
        )}
        <ErrorText>{moveToFront.error}</ErrorText>
        <ErrorText>{cancel.error}</ErrorText>
        <ErrorText>{retry.error}</ErrorText>
      </div>

      <div className="tr-actions">
        {batchActions(batch).map((action) =>
          action === 'choose' ? (
            <Button key={action} small variant="primary" aria-label={actionAriaLabel(batch, action)} onClick={onChoose}>
              {ACTION_LABEL[action]}
            </Button>
          ) : (
            <Button
              key={action}
              small
              busy={run[action].busy}
              disabled={action === 'moveToFront' && isFront}
              aria-label={actionAriaLabel(batch, action)}
              onClick={() => void run[action].run()}
            >
              {ACTION_LABEL[action]}
            </Button>
          )
        )}
      </div>
    </li>
  )
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

/**
 * A modal <dialog>, open while it is mounted. The parent mounts it only while this screen is on display: a
 * modal dialog inside a hidden screen would be invisible yet keep the whole window inert. It is never closed
 * by a call here (a close event queued by a StrictMode re-run would close it again); unmounting takes it out
 * of the window, and a close the browser does by itself (Escape) is reported through onClose.
 */
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  if (opener.current === null) opener.current = document.activeElement
  const titleId = useId()

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (!d.open) d.showModal()
    d.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    return () => {
      // A real unmount (not a StrictMode re-run): give the focus back to what opened the dialog.
      if (!d.isConnected && opener.current instanceof HTMLElement) opener.current.focus()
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
      onClose={onClose}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  )
}

const CHOICES: { policy: ConflictPolicy; label: string }[] = [
  { policy: 'replace', label: '새 것으로 바꾸기' },
  { policy: 'skip', label: '건너뛰기' },
  { policy: 'keepBoth', label: '둘 다 보관' }
]

function ConflictDialog({
  batch,
  onApplied,
  onClose
}: {
  batch: TransferBatch
  onApplied: (s: TransferState) => void
  onClose: () => void
}) {
  const [pending, setPending] = useState<ConflictPolicy | null>(null)
  const answer = useAction(async (policy: ConflictPolicy) => {
    setPending(policy)
    onApplied(await call('transfer:answer', { id: batch.id, policy }))
    onClose()
  })
  const { names, more } = conflictPreview(batch.conflicts)
  const count = batch.conflicts?.length ?? 0

  return (
    <Modal title={`‘${batch.name}’ — 같은 이름 파일 ${formatCount(count)}개`} onClose={onClose}>
      <p className="muted">
        크기와 날짜가 같거나 내용이 같은 파일은 이미 건너뛰었습니다. 아래 파일은 이름은 같지만 내용이 다릅니다.
      </p>
      <ul className="pathlist-rows">
        {names.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
      {more > 0 && <p className="muted small">외 {formatCount(more)}개</p>}
      <div className="row">
        {CHOICES.map((c) => (
          <Button
            key={c.policy}
            busy={answer.busy && pending === c.policy}
            disabled={answer.busy}
            onClick={() => void answer.run(c.policy)}
          >
            {c.label}
          </Button>
        ))}
        <Button variant="link" data-autofocus disabled={answer.busy} onClick={onClose}>
          나중에
        </Button>
      </div>
      <ErrorText>{answer.error}</ErrorText>
    </Modal>
  )
}

function LimitField({
  label,
  value,
  input,
  autoFocus,
  onChange
}: {
  label: string
  value: string
  input: LimitInput
  autoFocus?: boolean
  onChange: (v: string) => void
}) {
  const hintId = useId()
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={value}
        placeholder="제한 없음"
        spellCheck={false}
        aria-invalid={!input.ok || undefined}
        aria-describedby={hintId}
        data-autofocus={autoFocus || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      <span id={hintId} className={cx('field-hint', !input.ok && 'field-hint-error')}>
        {input.ok ? '0.1 ~ 1000 MB/s. 비우면 제한 없음' : input.error}
      </span>
    </label>
  )
}

function LimitsDialog({
  limits,
  onApplied,
  onClose
}: {
  limits: TransferState['limits']
  onApplied: (s: TransferState) => void
  onClose: () => void
}) {
  const [up, setUp] = useState(limits.uploadMBps ? String(limits.uploadMBps) : '')
  const [down, setDown] = useState(limits.downloadMBps ? String(limits.downloadMBps) : '')
  const upInput = parseLimit(up)
  const downInput = parseLimit(down)
  const valid = upInput.ok && downInput.ok

  const apply = useAction(async () => {
    if (!upInput.ok || !downInput.ok) return
    onApplied(await call('transfer:setLimits', { uploadMBps: upInput.value, downloadMBps: downInput.value }))
    onClose()
  })

  return (
    <Modal title="속도 제한" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) void apply.run()
        }}
      >
        <LimitField label="올리기 (MB/s)" value={up} input={upInput} autoFocus onChange={setUp} />
        <LimitField label="내려받기 (MB/s)" value={down} input={downInput} onChange={setDown} />
        <p className="muted small">이 제한은 X: 드라이브·새 파일 다시 확인·검증에도 함께 걸립니다.</p>
        <div className="row">
          <Button type="submit" variant="primary" busy={apply.busy} disabled={!valid}>
            적용
          </Button>
          <Button disabled={apply.busy} onClick={onClose}>
            닫기
          </Button>
        </div>
        <ErrorText>{apply.error}</ErrorText>
      </form>
    </Modal>
  )
}
