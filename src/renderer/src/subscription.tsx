// Subscription-end warning and the "save everything to this PC" (local backup) flow.
// The banner sits above every screen; the card lives on the vault screen.
import { useEffect, useState } from 'react'
import type { BackupState, SubscriptionState } from '../../shared/types'
import { call } from './api'
import {
  formatBytes,
  formatCount,
  formatDateTime,
  formatDay,
  formatEta,
  formatMonthDay,
  formatSpeed,
  percent
} from './format'
import { useAction, type Action } from './useAction'
import type { Live } from './useLive'
import { Badge, Button, ErrorText, Loading, Notice, ProgressBar, cx, useNow, type Tone } from './ui'

const QUESTION = '보관함 자료를 이 PC에 내려받아 둘까요?'
const RESUME_HINT =
  '‘이 PC에 저장’을 다시 누르고 같은 폴더를 고르면, 이미 받은 파일은 건너뛰고 멈춘 곳부터 이어서 진행합니다.'
const WEEK_MS = 7 * 24 * 60 * 60 * 1000

// Google's rule as the card below states it; every warning says the same.
const OVER_QUOTA_RULE = '용량을 넘긴 동안에는 새 파일을 올릴 수 없고, 그 상태가 2년 이어지면 Google이 파일을 지울 수 있습니다.'

type WarningCopy = { tone: Tone; title: string; detail: string }

function warningCopy(sub: SubscriptionState): WarningCopy | null {
  const day = formatDay(sub.endsOn)
  const days = sub.daysLeft
  switch (sub.warning) {
    case 'ending-soon':
      return {
        tone: 'warn',
        title:
          days === undefined
            ? 'Google 저장 용량 구독이 곧 끝납니다'
            : days <= 0
              ? 'Google 저장 용량 구독이 오늘 끝납니다'
              : `Google 저장 용량 구독이 ${formatCount(days)}일 뒤 끝납니다`,
        detail: `${day ? `종료일: ${day}. ` : ''}구독이 끝나면 저장 용량이 줄어듭니다. ${OVER_QUOTA_RULE}`
      }
    case 'ended':
      return {
        tone: 'danger',
        title: 'Google 저장 용량 구독 종료일이 지났습니다',
        detail: `${day ? `종료일: ${day}${days !== undefined && days < 0 ? ` (${formatCount(-days)}일 지남)` : ''}. ` : ''}${OVER_QUOTA_RULE}`
      }
    case 'quota-shrunk':
      return {
        tone: 'danger',
        title: 'Google Drive 전체 용량이 줄었습니다',
        detail: `${
          sub.previousTotal !== undefined && sub.total !== undefined
            ? `전체 용량: ${formatBytes(sub.previousTotal)} → ${formatBytes(sub.total)}. `
            : ''
        }구독이 끝났거나 요금제가 바뀐 것으로 보입니다. ${OVER_QUOTA_RULE}`
      }
    case 'over-quota':
      return {
        tone: 'danger',
        title: 'Google Drive에 허용된 용량보다 많이 저장되어 있습니다',
        detail: `${
          sub.used !== undefined && sub.total !== undefined
            ? `사용 중 ${formatBytes(sub.used)} / 허용된 용량 ${formatBytes(sub.total)}. `
            : ''
        }${OVER_QUOTA_RULE}`
      }
    default:
      return null
  }
}

/** Why an active warning is not asking right now. */
function quietReason(sub: SubscriptionState, now: number): string {
  if (sub.lastBackupAt !== undefined && now - sub.lastBackupAt < WEEK_MS) {
    return `${formatMonthDay(sub.lastBackupAt)}에 이 PC로 저장함 · 저장한 지 일주일이 지나면 다시 묻습니다`
  }
  if (sub.snoozedUntil !== undefined) return '내일 다시 묻습니다'
  return '지금은 묻지 않습니다'
}

// ---------------------------------------------------------------------------
// Local backup controls shared by the banner and the card
// ---------------------------------------------------------------------------

type BackupControls = {
  start: Action<[], void>
  stop: Action<[], void>
  /** The folder dialog was closed without choosing, so nothing started. */
  cancelled: boolean
}

function useBackupControls(backup: Live<BackupState>): BackupControls {
  const [cancelled, setCancelled] = useState(false)
  const start = useAction(async () => {
    setCancelled(false)
    const next = await call('backup:start')
    backup.set(next)
    // Main returns the unchanged (not running) state when the folder dialog is cancelled.
    if (!next.running) setCancelled(true)
  })
  const stop = useAction(async () => backup.set(await call('backup:stop')))
  return { start, stop, cancelled }
}

function BackupProgress({ backup, controls }: { backup: BackupState; controls: BackupControls }) {
  const stats = backup.stats
  return (
    <div className="backup-progress">
      <div className="backup-progress-head">
        <span>
          <strong>이 PC에 저장하는 중</strong>
          {backup.dest && <span className="muted"> · {backup.dest}</span>}
        </span>
        <Button small busy={controls.stop.busy} onClick={() => void controls.stop.run()}>
          {controls.stop.busy ? '중지하는 중…' : '중지'}
        </Button>
      </div>
      <ProgressBar
        value={stats ? percent(stats.bytes, stats.totalBytes) : 0}
        indeterminate={!stats}
        label="이 PC에 저장 진행률"
      />
      <span className="muted small">
        {stats
          ? `${formatBytes(stats.bytes)} / ${formatBytes(stats.totalBytes)} · ${formatSpeed(stats.speed)} · 남은 시간 ${formatEta(stats.eta)} · 파일 ${formatCount(stats.transfers)} / ${formatCount(stats.totalTransfers)}개`
          : '받을 파일을 확인하는 중…'}
      </span>
      <ErrorText>{controls.stop.error}</ErrorText>
    </div>
  )
}

/** Outcome of the last backup run in this session, if there was one. */
function BackupResult({ backup, showOk }: { backup: BackupState; showOk: boolean }) {
  if (backup.running || backup.finishedAt === undefined) return null
  if (backup.ok) {
    if (!showOk) return null
    return (
      <p className="msg msg-ok">
        보관함 자료를 이 PC에 모두 저장했습니다{backup.dest ? `: ${backup.dest}` : '.'}
        <span className="muted"> ({formatDateTime(backup.finishedAt)})</span>
      </p>
    )
  }
  return (
    <div className="backup-failed">
      <ErrorText>로컬 저장이 끝까지 진행되지 않았습니다{backup.error ? `: ${backup.error}` : '.'}</ErrorText>
      <p className="msg">{RESUME_HINT}</p>
    </div>
  )
}

// ---------------------------------------------------------------------------
// End-date editor
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function EndDateForm({
  sub,
  label,
  allowClear,
  requireChange,
  onSaved,
  onCancel
}: {
  sub: Live<SubscriptionState>
  label: string
  /** Offer "날짜 지우기". */
  allowClear?: boolean
  /** Keep 저장 disabled until the date differs from the stored one. */
  requireChange?: boolean
  onSaved?: () => void
  onCancel?: () => void
}) {
  const current = sub.state?.endsOn ?? ''
  const [draft, setDraft] = useState(current)
  useEffect(() => setDraft(current), [current])

  const save = useAction(async () => {
    sub.set(await call('sub:set', { endsOn: draft }))
    onSaved?.()
  })
  const clear = useAction(async () => {
    sub.set(await call('sub:set', { endsOn: null }))
    onSaved?.()
  })

  const busy = save.busy || clear.busy
  const canSave = DATE_RE.test(draft) && !(requireChange && draft === current)

  return (
    <form
      className="date-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (canSave && !busy) void save.run()
      }}
    >
      <label className="field">
        <span className="field-label">{label}</span>
        <input type="date" value={draft} max="9999-12-31" disabled={busy} onChange={(e) => setDraft(e.target.value)} />
      </label>
      <div className="row">
        <Button type="submit" variant="primary" busy={save.busy} disabled={!canSave || clear.busy}>
          저장
        </Button>
        {allowClear && (
          <Button busy={clear.busy} disabled={current === '' || save.busy} onClick={() => void clear.run()}>
            날짜 지우기
          </Button>
        )}
        {onCancel && (
          <Button variant="link" disabled={busy} onClick={onCancel}>
            취소
          </Button>
        )}
      </div>
      <ErrorText>{save.error}</ErrorText>
      <ErrorText>{clear.error}</ErrorText>
    </form>
  )
}

// ---------------------------------------------------------------------------
// App-wide banner
// ---------------------------------------------------------------------------

export function SubscriptionBanner({ sub, backup }: { sub: Live<SubscriptionState>; backup: Live<BackupState> }) {
  const controls = useBackupControls(backup)
  const [editing, setEditing] = useState(false)
  // A finished-backup message can be closed only when no warning is active.
  const [dismissedResult, setDismissedResult] = useState<number | null>(null)
  const snooze = useAction(async () => sub.set(await call('sub:snooze')))
  const retryLoad = useAction(sub.reload)
  const now = useNow(true, 60_000)

  const s = sub.state
  const b = backup.state
  const copy = s ? warningCopy(s) : null
  const running = b?.running ?? false
  const hasResult = !!b && !b.running && b.finishedAt !== undefined

  // Without the state we cannot warn about anything: say so instead of staying silent.
  if (!s && sub.error && !running) {
    return (
      <div className="banner banner-compact tone-neutral">
        <span className="banner-compact-text">
          <strong>구독 종료 알림 상태를 확인하지 못했습니다.</strong> <span className="muted">{sub.error}</span>
        </span>
        <Button small busy={retryLoad.busy} onClick={() => void retryLoad.run()}>
          다시 시도
        </Button>
      </div>
    )
  }

  // No warning: the banner only reports a backup started from the vault screen.
  if (!s || !copy) {
    if (!b || (!running && (!hasResult || dismissedResult === b.finishedAt))) return null
    return (
      <div className="banner tone-info">
        {running ? (
          <BackupProgress backup={b} controls={controls} />
        ) : (
          <div className="banner-result">
            <BackupResult backup={b} showOk />
            <Button small onClick={() => setDismissedResult(b.finishedAt ?? null)}>
              닫기
            </Button>
          </div>
        )}
      </div>
    )
  }

  const dateForm = editing && (
    <EndDateForm
      sub={sub}
      label="새 구독 종료일"
      onSaved={() => setEditing(false)}
      onCancel={() => setEditing(false)}
    />
  )

  // Warning active but quiet (snoozed, or saved to this PC within the last week).
  if (!s.asking) {
    return (
      <div className={cx('banner', `tone-${copy.tone}`)}>
        <div className="banner-compact">
          <span className="banner-compact-text">
            <strong>{copy.title}</strong> <span className="muted">· {quietReason(s, now)}</span>
          </span>
          {!running && (
            <span className="row row-tight">
              <Button small busy={controls.start.busy} onClick={() => void controls.start.run()}>
                지금 이 PC에 저장
              </Button>
              <Button small disabled={editing} onClick={() => setEditing(true)}>
                구독을 연장했어요
              </Button>
            </span>
          )}
        </div>
        {running && b && <BackupProgress backup={b} controls={controls} />}
        {b && <BackupResult backup={b} showOk={false} />}
        {controls.cancelled && !running && <p className="msg">폴더를 고르지 않아 저장을 시작하지 않았습니다.</p>}
        <ErrorText>{controls.start.error}</ErrorText>
        {dateForm}
      </div>
    )
  }

  // Asking: stays until the user answers. There is deliberately no way to close it.
  return (
    <div className={cx('banner', `tone-${copy.tone}`)}>
      <div className="banner-text" role="alert">
        <strong className="banner-title">{copy.title}</strong>
        <span>{copy.detail}</span>
      </div>

      {running && b ? (
        <BackupProgress backup={b} controls={controls} />
      ) : (
        <>
          {b && <BackupResult backup={b} showOk={false} />}
          <div className="banner-ask">
            <strong>{QUESTION}</strong>
            <div className="row">
              <Button variant="primary" busy={controls.start.busy} onClick={() => void controls.start.run()}>
                이 PC에 저장
              </Button>
              <Button busy={snooze.busy} disabled={controls.start.busy} onClick={() => void snooze.run()}>
                내일 다시 묻기
              </Button>
              <Button disabled={editing} onClick={() => setEditing(true)}>
                구독을 연장했어요
              </Button>
            </div>
          </div>
          {controls.cancelled && (
            <p className="msg">폴더를 고르지 않아 저장을 시작하지 않았습니다. 저장하려면 ‘이 PC에 저장’을 다시 눌러 주세요.</p>
          )}
          <ErrorText>{controls.start.error}</ErrorText>
          <ErrorText>{snooze.error}</ErrorText>
          {dateForm}
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Card on the vault screen
// ---------------------------------------------------------------------------

function statusBadge(s: SubscriptionState): { tone: Tone; text: string } {
  switch (s.warning) {
    case 'ending-soon':
      return { tone: 'warn', text: s.daysLeft !== undefined && s.daysLeft > 0 ? `${formatCount(s.daysLeft)}일 뒤 종료` : '오늘 종료' }
    case 'ended':
      return { tone: 'danger', text: '종료일 지남' }
    case 'quota-shrunk':
      return { tone: 'danger', text: '용량 줄어듦' }
    case 'over-quota':
      return { tone: 'danger', text: '용량 초과' }
    default:
      return s.endsOn ? { tone: 'ok', text: '알림 켜짐' } : { tone: 'ok', text: '용량 자동 감시 중' }
  }
}

function daysLeftText(days: number | undefined): string {
  if (days === undefined) return ''
  if (days > 0) return `${formatCount(days)}일 남음`
  if (days === 0) return '오늘 끝남'
  return `${formatCount(-days)}일 지남`
}

export function SubscriptionCard({ sub, backup }: { sub: Live<SubscriptionState>; backup: Live<BackupState> }) {
  const controls = useBackupControls(backup)
  const retrySub = useAction(sub.reload)
  const retryBackup = useAction(backup.reload)
  const s = sub.state
  const b = backup.state
  const badge = s ? statusBadge(s) : null

  return (
    <section className="card">
      <div className="card-head">
        <h2>구독 · 로컬 저장</h2>
        {badge && <Badge tone={badge.tone}>{badge.text}</Badge>}
      </div>
      <p className="muted">
        앱이 3시간마다 Google Drive의 총 용량을 확인합니다. 구독이 끝나 용량이 줄어든 것을 확인하면 알려 드리고, 보관함 전체를 이
        PC에 내려받을지 계속 묻습니다. 따로 입력할 것은 없습니다.
      </p>
      <p className="muted small">
        참고: Google은 구독이 끝나도 파일을 바로 지우지 않습니다. 새 파일을 올릴 수 없게 되고, 용량 초과 상태가 2년
        이어지면 삭제 대상이 됩니다(Google 정책 기준이며 바뀔 수 있습니다).
      </p>

      <div className="cols sub-cols">
        <div className="sub-part">
          <h3>구독 종료일 (선택)</h3>
          {!s && !sub.error && <Loading>구독 정보를 확인하는 중…</Loading>}
          {!s && sub.error && (
            <>
              <ErrorText>구독 정보를 확인하지 못했습니다: {sub.error}</ErrorText>
              <Button small busy={retrySub.busy} onClick={() => void retrySub.run()}>
                다시 시도
              </Button>
            </>
          )}
          {s && (
            <>
              {s.endsOn ? (
                <p className="sub-date">
                  <strong>{formatDay(s.endsOn)}</strong>
                  {s.daysLeft !== undefined && (
                    <span className={s.daysLeft <= 7 ? 'text-danger' : 'muted'}> · {daysLeftText(s.daysLeft)}</span>
                  )}
                </p>
              ) : (
                <p className="muted">입력하지 않았습니다. 용량 자동 감시만으로 동작합니다.</p>
              )}
              <EndDateForm sub={sub} label={s.endsOn ? '종료일 바꾸기' : '구독 종료일'} allowClear requireChange />
              <p className="muted small">
                종료일을 적어 두면 끝나기 일주일 전부터 미리 알려 드리고, 이를 위해 Windows에 로그인할 때 앱이 트레이에서 함께
                시작합니다. Google이 종료일을 앱에 알려 주지 않아 자동으로
                가져올 수는 없습니다. 적어 두었다면 구독을 연장할 때 이 날짜도 고쳐 주세요.
              </p>
            </>
          )}
        </div>

        <div className="sub-part">
          <h3>이 PC에 저장 (로컬 저장)</h3>
          {s &&
            (s.lastBackupAt !== undefined ? (
              <dl className="facts facts-compact">
                <div>
                  <dt>마지막 저장</dt>
                  <dd>{formatDateTime(s.lastBackupAt)}</dd>
                </div>
                {s.lastBackupDir && (
                  <div>
                    <dt>저장한 폴더</dt>
                    <dd>{s.lastBackupDir}</dd>
                  </div>
                )}
              </dl>
            ) : (
              <p className="muted">아직 이 PC에 저장한 적이 없습니다.</p>
            ))}

          {!b && !backup.error && <Loading>저장 상태를 확인하는 중…</Loading>}
          {!b && backup.error && (
            <>
              <ErrorText>저장 상태를 확인하지 못했습니다: {backup.error}</ErrorText>
              <Button small busy={retryBackup.busy} onClick={() => void retryBackup.run()}>
                다시 시도
              </Button>
            </>
          )}
          {b?.running && <BackupProgress backup={b} controls={controls} />}
          {b && !b.running && (
            <>
              <div className="row">
                <Button busy={controls.start.busy} onClick={() => void controls.start.run()}>
                  지금 이 PC에 저장
                </Button>
              </div>
              {controls.cancelled && <p className="msg">폴더를 고르지 않아 저장을 시작하지 않았습니다.</p>}
              <ErrorText>{controls.start.error}</ErrorText>
              <BackupResult backup={b} showOk />
            </>
          )}

          <p className="muted small">
            이 PC에 저장되는 파일은 <strong>암호가 풀린 보통 파일</strong>이라 누구나 열어 볼 수 있습니다. 보관함에 든 만큼의
            빈 디스크 공간이 필요합니다
            {s?.used !== undefined ? ` (지금 Google Drive 사용량 약 ${formatBytes(s.used)})` : ''}. 중간에 멈춰도 같은 폴더를
            다시 고르면 이어서 받습니다.
          </p>
        </div>
      </div>
    </section>
  )
}
