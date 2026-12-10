import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type {
  ConflictPolicy,
  TransferBatch,
  TransferState,
  XDriveFile,
  XDrivePhase,
  XDriveState
} from '../../../shared/types'
import { driveLetter } from '../../../shared/vaultNames'
import { OPENING_EXPLORER } from './browserMenu'
import { call } from '../api'
import { formatCount, formatEta, formatSpeed, formatTimeLeft } from '../format'
import { useAction } from '../useAction'
import { useDriveLetter } from '../useDriveLetter'
import type { Live } from '../useLive'
import {
  Badge,
  Button,
  Empty,
  ErrorText,
  IconButton,
  Loading,
  Modal,
  Notice,
  ProgressBar,
  Screen,
  Spinner,
  cx,
  type Tone
} from '../ui'
import {
  ACTION_LABEL,
  RETRY_HINT,
  RETRY_OFFLINE_LABEL,
  actionAriaLabel,
  actionDisabled,
  batchActions,
  batchPercent,
  conflictPreview,
  conflictTexts,
  countedDown,
  currentCount,
  currentFileLines,
  currentFilesText,
  dateOnlyTexts,
  destination,
  failedNamesText,
  filesText,
  foldLabel,
  frontIds,
  laneNotices,
  limitText,
  moreFilesText,
  newlyAsking,
  openTargetLabel,
  parseLimit,
  queueButtons,
  showsBar,
  statusText,
  statusTone,
  topNotices,
  type LimitInput
} from './transferView'
import {
  AUTO_SHOW_LABEL,
  XDRIVE_COPYING,
  interruptedText,
  leftoverText,
  limitAlsoNote,
  showsXDrive,
  xdriveConnectLabel,
  xdriveFileStatus,
  xdriveHint,
  xdriveLoadFailed,
  xdriveRecentText,
  xdriveSummary,
  xdriveTitle,
  xdriveWarnings
} from './xdriveView'

type Props = {
  /**
   * Owned by the window (App, or the transfer window), so the menu note and a notification click work before
   * this screen is first opened.
   */
  live: Live<TransferState>
  /** What X: is doing; owned by the window, like `live`. */
  xdrive: Live<XDriveState>
  /** True while this screen is the one on display. Its dialogs exist only then (see Modal). */
  active: boolean
  /** Drawn alone in the transfer window: it has no [전송 창으로 보기]. */
  standalone?: boolean
}

export default function TransfersScreen({ live, xdrive, active, standalone }: Props) {
  const { state, set } = live
  const retryLoad = useAction(live.reload)
  const [choosing, setChoosing] = useState<string | null>(null)
  const [editingLimits, setEditingLimits] = useState(false)

  const pause = useAction(async () => set(await call('transfer:pause')))
  const resume = useAction(async () => set(await call('transfer:resume')))
  const clear = useAction(async () => set(await call('transfer:clearFinished')))
  const retryOffline = useAction(async () => set(await call('transfer:retryOffline')))
  const openWindow = useAction(() => call('window:openTransfers'))
  const listRef = useRef<HTMLUListElement>(null)

  // The dialog shows the batch as it is now; once the batch no longer asks (answered, cancelled), it closes.
  const asking = state?.batches.find((b) => b.id === choosing && b.status === 'asking')
  useEffect(() => {
    if (choosing !== null && state && !asking) setChoosing(null)
  }, [choosing, state, asking])

  // A batch that starts to ask is brought to the top of what is in view (its row has the accent frame): the window was
  // just put in front of the user for it, and the row must not be somewhere below the fold. The focus is not moved.
  const askedBefore = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (!state) return
    const { show, asking: now } = newlyAsking(askedBefore.current, state.batches)
    askedBefore.current = now
    if (show === null) return
    const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>('li[data-batch]') ?? []).find((li) => li.dataset.batch === show)
    row?.scrollIntoView({ block: 'start' })
  }, [state])

  /**
   * Where the focus goes when the conflict dialog of batch `id` closes: nowhere special while the row still has its
   * [선택하기] (the dialog's opener gets it back), else the batch's row, else the list.
   */
  const afterDialog = (id: string): HTMLElement | null => {
    const list = listRef.current
    if (!list) return null
    const row = Array.from(list.querySelectorAll<HTMLElement>('li[data-batch]')).find((li) => li.dataset.batch === id)
    if (row?.querySelector('[data-choose]')) return null
    return row ?? list
  }

  const buttons = state ? queueButtons(state) : null
  const limit = state ? limitText(state.limits, state.limitsOn !== false) : null
  const front = state ? frontIds(state) : new Set<string>()

  // The speed limit holds for X: and the app alike, so it sits at the top.
  const actions = (
    <div className="row row-tight">
      {state && (
        <Button disabled={state.unreadable} onClick={() => setEditingLimits(true)}>
          속도 제한…
        </Button>
      )}
      {!standalone && (
        <Button busy={openWindow.busy} onClick={() => void openWindow.run()}>
          전송 창으로 보기
        </Button>
      )}
    </div>
  )

  // Pausing and clearing act on the app's queue only: rclone has no way to pause what X: uploads.
  const queueActions = buttons && (
    <div className="row row-tight">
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
      <ErrorText>{openWindow.error}</ErrorText>
      {/* What holds the whole queue comes before everything else, in both windows. */}
      {state &&
        topNotices(state).map((n) => (
          <Notice
            key={n.action ?? 'unreadable'}
            tone={n.tone}
            action={
              n.action === 'retryOffline' && (
                <Button small busy={retryOffline.busy} onClick={() => void retryOffline.run()}>
                  {RETRY_OFFLINE_LABEL}
                </Button>
              )
            }
          >
            <p>{n.text}</p>
          </Notice>
        ))}
      <ErrorText>{retryOffline.error}</ErrorText>
      {limit && (
        <div className="row">
          <Badge tone="warn">{limit}</Badge>
        </div>
      )}

      <XDriveSection live={xdrive} />

      <section className="card">
        <div className="card-head">
          <div className="row">
            <h2>앱으로 올리기·내려받기</h2>
            {state && state.batches.length > 0 && (
              <span className="muted">{formatCount(state.batches.length)}개 항목</span>
            )}
          </div>
          {queueActions}
        </div>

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
            <ErrorText>{pause.error}</ErrorText>
            <ErrorText>{resume.error}</ErrorText>
            <ErrorText>{clear.error}</ErrorText>

            {laneNotices(state).map((n) => (
              <Notice key={n.text} tone={n.tone}>
                <p>{n.text}</p>
              </Notice>
            ))}

            {state.batches.length === 0 ? (
              // The list of a state file that could not be read is unknown, not empty: the notice at the top says so.
              !state.unreadable && (
                <Empty>전송한 것이 없습니다. ‘보관함’ 화면에 파일을 끌어다 놓거나 [내려받기]를 눌러 보세요.</Empty>
              )
            ) : (
              <ul className="tr-list" ref={listRef} tabIndex={-1}>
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
            )}
          </>
        )}
      </section>

      <AutoShowCheck active={active} />

      {state && active && asking && asking.dateOnly && (
        <DateOnlyDialog
          key={asking.id}
          batch={asking}
          question={asking.dateOnly}
          returnFocus={() => afterDialog(asking.id)}
          onApplied={set}
          onClose={() => setChoosing(null)}
        />
      )}
      {state && active && asking && !asking.dateOnly && (
        <ConflictDialog
          key={asking.id}
          batch={asking}
          returnFocus={() => afterDialog(asking.id)}
          onApplied={set}
          onClose={() => setChoosing(null)}
        />
      )}
      {state && active && editingLimits && (
        <LimitsDialog
          limits={state.limits}
          limitsOn={state.limitsOn !== false}
          onApplied={set}
          onClose={() => setEditingLimits(false)}
        />
      )}
    </Screen>
  )
}

// ---------------------------------------------------------------------------
// X: drive
// ---------------------------------------------------------------------------

const FILE_TONE: Record<XDrivePhase, Tone> = { uploading: 'info', waiting: 'neutral', retrying: 'warn' }

/** What Explorer copies into X: and how rclone uploads it, from the copy to the end. */
function XDriveSection({ live }: { live: Live<XDriveState> }) {
  const { state: s, set } = live
  const clearList = useAction(async () => set(await call('xdrive:clearInterrupted')))
  const connect = useAction(() => call('vault:mount'))
  const retryLoad = useAction(live.reload)
  // The drive's own state names its letter; without a state (the first read failed) the letter is asked for.
  const asked = useDriveLetter()
  const letter = s ? driveLetter(s.mountPoint) : asked

  // The first read failed: the section says so in its place, instead of just not being there.
  if (!s && live.error) {
    if (letter === null) return null
    return (
      <section className="card">
        <div className="xd-head">
          <h2>{xdriveTitle(letter)}</h2>
        </div>
        <Notice
          tone="danger"
          action={
            <Button small busy={retryLoad.busy} onClick={() => void retryLoad.run()}>
              다시 시도
            </Button>
          }
        >
          <p>{xdriveLoadFailed(letter, live.error)}</p>
        </Notice>
      </section>
    )
  }
  if (!s || letter === null || !showsXDrive(s)) return null

  const warnings = xdriveWarnings(s)
  const interrupted = interruptedText(s.interrupted)
  const leftover = !s.mounted && s.leftover ? s.leftover : 0
  const hasRows = s.copying.length + s.copyingMore + s.files.length + s.more + s.recent.length > 0

  return (
    <section className="card">
      <div className="xd-head">
        <h2>{xdriveTitle(letter)}</h2>
        {/* Nothing is counted while the drive is not connected. */}
        {s.mounted && <span className="muted">{xdriveSummary(s)}</span>}
        {warnings.map((w) => (
          <Badge key={w} tone="warn">
            {w}
          </Badge>
        ))}
      </div>

      {interrupted && (
        <Notice
          tone="warn"
          action={
            <Button small busy={clearList.busy} onClick={() => void clearList.run()}>
              목록 지우기
            </Button>
          }
        >
          <p>{interrupted}</p>
        </Notice>
      )}
      <ErrorText>{clearList.error}</ErrorText>

      {leftover > 0 && (
        <Notice
          tone="warn"
          action={
            <Button small variant="primary" busy={connect.busy} onClick={() => void connect.run()}>
              {xdriveConnectLabel(letter)}
            </Button>
          }
        >
          <p>{leftoverText(letter, leftover)}</p>
        </Notice>
      )}
      <ErrorText>{connect.error}</ErrorText>

      {hasRows && (
        <ul className="tr-list xd-list">
          {s.copying.map((c) => (
            <XDriveRow key={c.path} mark="⋯" tone="neutral" path={c.path}>
              <span className="tr-status tone-neutral">{XDRIVE_COPYING}</span>
            </XDriveRow>
          ))}
          {s.copyingMore > 0 && <li className="xd-more">외 {formatCount(s.copyingMore)}개 복사 중</li>}
          {s.files.map((f) => (
            <XDriveFileRow key={f.id} file={f} />
          ))}
          {s.more > 0 && <li className="xd-more">외 {formatCount(s.more)}개 대기</li>}
          {s.recent.map((r) => {
            const tone = r.result === 'uploaded' ? 'ok' : 'neutral'
            return (
              <XDriveRow key={`${r.at}:${r.path}`} mark={r.result === 'uploaded' ? '✓' : '–'} tone={tone} path={r.path}>
                <span className={cx('tr-status', `tone-${tone}`)}>{xdriveRecentText(r)}</span>
              </XDriveRow>
            )
          })}
        </ul>
      )}

      <p className="muted small">{xdriveHint(letter)}</p>
    </section>
  )
}

function XDriveRow({ mark, tone, path, children }: { mark: string; tone: Tone; path: string; children: ReactNode }) {
  return (
    <li className="tr-row">
      <span className={cx('tr-dir', 'xd-mark', `tone-${tone}`)} aria-hidden="true">
        {mark}
      </span>
      <div className="tr-main">
        <span className="tr-name" title={path}>
          {path}
        </span>
        <div className="tr-info">{children}</div>
      </div>
    </li>
  )
}

function XDriveFileRow({ file: f }: { file: XDriveFile }) {
  const tone = FILE_TONE[f.phase]
  return (
    <XDriveRow mark="↑" tone="info" path={f.path}>
      <span className={cx('tr-status', `tone-${tone}`)}>{xdriveFileStatus(f)}</span>
      {/* Without a percentage (rclone's stats did not name the file) it is just '올리는 중'. */}
      {f.phase === 'uploading' && f.percent !== undefined && (
        <>
          <span className="tr-bar">
            <ProgressBar value={f.percent} tone="info" label={`‘${f.path}’ 진행률`} />
          </span>
          <span className="tr-num">{Math.floor(f.percent)}%</span>
          {f.speed !== undefined && <span className="tr-num">{formatSpeed(f.speed)}</span>}
          {f.etaSec !== undefined && <span className="tr-num">{formatEta(f.etaSec)}</span>}
        </>
      )}
    </XDriveRow>
  )
}

// ---------------------------------------------------------------------------
// Opening the transfer window by itself
// ---------------------------------------------------------------------------

/** The setting is shown in both windows; each reads it again when it comes into view or gets the focus. */
export function AutoShowCheck({ active }: { active: boolean }) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  // Counts the user's changes: the answer of a read that was asked before one is older than what the box shows.
  const changes = useRef(0)
  const load = useAction(async () => {
    const seen = changes.current
    const answer = await call('window:autoShow', {})
    if (changes.current === seen) setEnabled(answer.enabled)
  })
  const change = useAction(async (next: boolean) => {
    changes.current++
    setEnabled((await call('window:autoShow', { enabled: next })).enabled)
  })
  const loadRun = load.run

  useEffect(() => {
    if (!active) return
    void loadRun()
    const onFocus = (): void => void loadRun()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [active, loadRun])

  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={enabled ?? false}
          disabled={enabled === null || change.busy}
          onChange={(e) => void change.run(e.target.checked)}
        />
        <span>{AUTO_SHOW_LABEL}</span>
        {change.busy && <Spinner />}
      </label>
      <ErrorText>{load.error}</ErrorText>
      <ErrorText>{change.error}</ErrorText>
    </>
  )
}

// ---------------------------------------------------------------------------
// One batch
// ---------------------------------------------------------------------------

const ARROW = { up: '↑', down: '↓' } as const
const DIRECTION = { up: '올리기', down: '내려받기' } as const

/**
 * The batches whose files are unfolded (v13 B2). Folded is the start; what the user unfolds stays so while the app
 * runs (in this window), also when the screen is left and opened again.
 */
const unfolded = new Set<string>()

/**
 * A time left as the main process gave it, counted down here between two of its reads (v13 B1): the row shows another
 * value every second even when the next read is late. `value` is a new one at every read.
 */
function useCountdown(value: number | null | undefined): number | null {
  const got = useRef<{ value: number | null | undefined; at: number }>({ value, at: performance.now() })
  if (got.current.value !== value) got.current = { value, at: performance.now() }
  const [, tick] = useState(0)
  const counting = value != null
  useEffect(() => {
    if (!counting) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [counting])
  return countedDown(value, performance.now() - got.current.at)
}

/** P2: the clock, once a second while `active` (a step with no count shows the seconds it has taken). */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return active ? now : Date.now()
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
  // Where the batch put its files: the vault folder on the drive (an upload), the folder on this PC (a download).
  const openTarget = useAction(() => call('transfer:openTarget', { id }))
  const openLabel = openTargetLabel(batch)
  const tone = statusTone(batch)
  const running = batch.status === 'running'
  const failed = batch.status === 'failed'
  const failedNames = failed ? failedNamesText(batch) : null
  // Absent between two of the batch's jobs: then no line at all.
  const current = running ? currentFilesText(batch) : null
  // v13 B2: every file on its way with its own bar, behind a fold (folded at first).
  const [open, setOpen] = useState(() => unfolded.has(id))
  const toggle = (): void => {
    if (open) unfolded.delete(id)
    else unfolded.add(id)
    setOpen(!open)
  }
  const lines = running && open ? currentFileLines(batch) : []
  const moreFiles = running && open ? moreFilesText(batch) : null
  // v13 B1: counted down between the reads, for the send and for the check before it.
  const left = useCountdown(running ? batch.eta : null)
  const checkLeft = useCountdown(batch.status === 'scanning' ? batch.checking?.eta : null)
  const now = useNow(batch.status === 'scanning' && !batch.checking && !!batch.stage)

  return (
    // Focusable by script only: the focus lands here when the row's conflict dialog was answered (see afterDialog).
    <li className={cx('tr-row', batch.status === 'asking' && 'is-asking')} data-batch={id} tabIndex={-1}>
      <span className={cx('tr-dir', `is-${batch.direction}`)} role="img" aria-label={DIRECTION[batch.direction]}>
        {ARROW[batch.direction]}
      </span>

      <div className="tr-main">
        <span className="tr-name" title={`${batch.name} → ${destination(batch)}`}>
          {batch.name}
        </span>
        <div className="tr-info">
          <span className={cx('tr-status', `tone-${tone}`)}>{statusText(batch, checkLeft, now)}</span>
          {showsBar(batch) && (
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
              <span className="tr-num">{formatTimeLeft(left)}</span>
            </>
          )}
        </div>
        {current && (
          <div className="tr-fold">
            <Button variant="link" small aria-expanded={open} onClick={toggle}>
              {foldLabel(open, currentCount(batch))}
            </Button>
            {!open && <span className="tr-detail">{current}</span>}
          </div>
        )}
        {lines.length > 0 && (
          <ul className="tr-files" aria-label={`‘${batch.name}’ 지금 옮기는 파일`}>
            {lines.map((f) => (
              <li key={f.key} className="tr-file">
                <span className="tr-file-name" title={f.name}>
                  {f.name}
                </span>
                <span className="tr-bar">
                  <ProgressBar value={f.percent} tone="info" label={`‘${f.name}’ 진행률`} />
                </span>
                <span className="tr-num">{Math.floor(f.percent)}%</span>
                {f.amount !== null && <span className="tr-num">{f.amount}</span>}
                <span className="tr-num">{f.speed}</span>
              </li>
            ))}
            {moreFiles && <li className="tr-detail">{moreFiles}</li>}
          </ul>
        )}
        {failed && (
          <>
            {failedNames && <p className="tr-detail">{failedNames}</p>}
            {(batch.failed > 0 || batch.failedNames.length > 0) && <p className="tr-detail">{RETRY_HINT}</p>}
          </>
        )}
        <ErrorText>{moveToFront.error}</ErrorText>
        <ErrorText>{cancel.error}</ErrorText>
        <ErrorText>{retry.error}</ErrorText>
        <ErrorText>{openTarget.error}</ErrorText>
        {openTarget.busy && (
          <p className="muted small" role="status">
            {OPENING_EXPLORER}
          </p>
        )}
      </div>

      <div className="tr-actions">
        {openLabel !== null && (
          <IconButton small icon={batch.direction === 'up' ? 'origin' : 'received'} label={openLabel} busy={openTarget.busy} onClick={() => void openTarget.run()} />
        )}
        {batchActions(batch).map((action) =>
          action === 'choose' ? (
            <Button
              key={action}
              small
              variant="primary"
              data-choose
              aria-label={actionAriaLabel(batch, action)}
              onClick={onChoose}
            >
              {ACTION_LABEL[action]}
            </Button>
          ) : (
            <Button
              key={action}
              small
              busy={run[action].busy}
              disabled={actionDisabled(batch, action, isFront)}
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

function ConflictDialog({
  batch,
  returnFocus,
  onApplied,
  onClose
}: {
  batch: TransferBatch
  /** Where the focus goes when the dialog closes; null for what opened it (see Modal). */
  returnFocus: () => HTMLElement | null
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
  const texts = conflictTexts(batch)
  const choices: { policy: ConflictPolicy; label: string }[] = [
    { policy: 'replace', label: texts.replace },
    { policy: 'skip', label: '건너뛰기' },
    { policy: 'keepBoth', label: '둘 다 보관' }
  ]

  return (
    <Modal title={`‘${batch.name}’ — 같은 이름 파일 ${formatCount(count)}개`} returnFocus={returnFocus} onClose={onClose}>
      <p className="muted">
        크기와 날짜가 같거나 내용이 같은 파일은 이미 건너뛰었습니다. 아래 파일은 이름은 같지만 내용이 다릅니다.
      </p>
      <p>{texts.destination}</p>
      <ul className="pathlist-rows">
        {names.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
      {more > 0 && <p className="muted small">외 {formatCount(more)}개</p>}
      <p>{texts.explanation}</p>
      <div className="row">
        {choices.map((c) => (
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

/** v13 B3: files that differ from their counterpart in the date only - compare their content, or skip them. */
function DateOnlyDialog({
  batch,
  question,
  returnFocus,
  onApplied,
  onClose
}: {
  batch: TransferBatch
  question: { count: number; seconds: number }
  returnFocus: () => HTMLElement | null
  onApplied: (s: TransferState) => void
  onClose: () => void
}) {
  const [pending, setPending] = useState<'compare' | 'same' | null>(null)
  const [remember, setRemember] = useState(false)
  const answer = useAction(async (choice: 'compare' | 'same') => {
    setPending(choice)
    onApplied(await call('transfer:answerDates', { id: batch.id, choice, remember }))
    onClose()
  })
  const texts = dateOnlyTexts(question)

  return (
    <Modal title={`‘${batch.name}’ — ${texts.title}`} returnFocus={returnFocus} onClose={onClose}>
      <p>{texts.body}</p>
      <p>받는 곳: {destination(batch)}</p>
      <p className="muted small">{texts.note}</p>
      <label className="check">
        <input type="checkbox" checked={remember} disabled={answer.busy} onChange={(e) => setRemember(e.target.checked)} />
        <span>{texts.remember}</span>
      </label>
      <div className="row">
        <Button variant="primary" busy={answer.busy && pending === 'compare'} disabled={answer.busy} onClick={() => void answer.run('compare')}>
          {texts.compare}
        </Button>
        <Button busy={answer.busy && pending === 'same'} disabled={answer.busy} onClick={() => void answer.run('same')}>
          {texts.same}
        </Button>
        <Button variant="link" data-autofocus disabled={answer.busy} onClick={onClose}>
          나중에
        </Button>
      </div>
      <ErrorText>{answer.error}</ErrorText>
    </Modal>
  )
}

export function LimitField({
  label,
  value,
  input,
  onChange
}: {
  label: string
  value: string
  input: LimitInput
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
  limitsOn,
  onApplied,
  onClose
}: {
  limits: TransferState['limits']
  limitsOn: boolean
  onApplied: (s: TransferState) => void
  onClose: () => void
}) {
  const letter = useDriveLetter()
  const [on, setOn] = useState(limitsOn)
  const [up, setUp] = useState(limits.uploadMBps ? String(limits.uploadMBps) : '')
  const [down, setDown] = useState(limits.downloadMBps ? String(limits.downloadMBps) : '')
  const upInput = parseLimit(up)
  const downInput = parseLimit(down)
  const valid = upInput.ok && downInput.ok

  const apply = useAction(async () => {
    if (!upInput.ok || !downInput.ok) return
    onApplied(await call('transfer:setLimits', { uploadMBps: upInput.value, downloadMBps: downInput.value, on }))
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
        <label className="row row-tight">
          <input type="checkbox" checked={on} data-autofocus onChange={(e) => setOn(e.target.checked)} />
          <span>속도 제한 쓰기</span>
        </label>
        <div className="form" style={on ? undefined : { opacity: 0.5 }}>
          <LimitField label="올리기 (MB/s)" value={up} input={upInput} onChange={setUp} />
          <LimitField label="내려받기 (MB/s)" value={down} input={downInput} onChange={setDown} />
        </div>
        {letter !== null && <p className="muted small">{limitAlsoNote(letter)}</p>}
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
