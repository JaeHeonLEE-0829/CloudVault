// v13.4: the one banner of the safety nets at the top of the main window (one at a time; the rules are in safetyView.ts).
// It uses the app's own banner look (.banner, as the subscription banner does).
import { useEffect, useRef, useState } from 'react'
import type { SafetyState } from '../../../shared/safety'
import type { TransferState, XDriveState } from '../../../shared/types'
import { call, subscribe } from '../api'
import { useCanRun } from '../useCanRun'
import type { Live } from '../useLive'
import { Button, ErrorText, cx } from '../ui'
import { ConfirmButton, useDoer } from './SafetyParts'
import {
  RESTARTING,
  RESTART_NORMAL_CONFIRM,
  disabledReason,
  pickBanner,
  resumeProgress,
  resumeResult,
  type BannerAction,
  type SafetyTone
} from './safetyView'

type Props = {
  safety: Live<SafetyState>
  /** The troubleshooting screen is on display: banners that only lead there are left out. */
  onScreen: boolean
  openScreen: () => void
  transfers: TransferState | null
  xdrive: XDriveState | null
}

export default function SafetyBanner({ safety, onScreen, openScreen, transfers, xdrive }: Props) {
  const s = safety.state
  const [laterOf, setLaterOf] = useState<number | null>(null)
  // What a resumed move did: shown in place of the question until closed.
  const [result, setResult] = useState<{ tone: SafetyTone; text: string } | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [restarting, setRestarting] = useState(false)
  const lastTarget = useRef('')
  if (s?.move) lastTarget.current = s.move.target

  const banner = pickBanner(s, { onScreen, laterOf })
  const can = useCanRun(banner !== null && (s?.move != null || s?.safeMode.on === true), transfers, xdrive)
  const doer = useDoer(() => void can.refresh())

  useEffect(() => subscribe('vault:moveProgress', (m) => setProgress(resumeProgress(m))), [])

  const run = (a: BannerAction): void => {
    switch (a.id) {
      case 'open-screen':
        openScreen()
        return
      case 'later':
        setLaterOf(s?.check?.at ?? null)
        return
      case 'dismiss-notice':
        if (banner?.noticeId) void doer.perform(a.id, async () => safety.set(await call('safety:dismissNotice', { id: banner.noticeId as string })))
        return
      case 'dismiss-move':
        void doer.perform(a.id, async () => safety.set(await call('safety:dismissMove')))
        return
      case 'resume-move':
        void doer.perform(a.id, async () => {
          setProgress(null)
          try {
            const r = await call('safety:resumeMove')
            setResult(resumeResult(r, lastTarget.current))
          } finally {
            setProgress(null)
            void safety.reload()
          }
        })
        return
      case 'restart-normal':
        void doer.perform(a.id, async () => {
          await call('safety:restart', { mode: 'normal' })
          setRestarting(true)
        })
        return
    }
  }

  if (restarting) {
    return (
      <div className="banner banner-compact tone-info" role="status">
        <span className="banner-compact-text">{RESTARTING}</span>
      </div>
    )
  }

  // What a resumed move did stays as its own dismissible line; a banner that is pending now (a newly reported cut-off
  // move, a notice) is shown above it and is never hidden by it.
  const resultLine = result ? (
    <div className={cx('banner banner-compact', `tone-${result.tone}`)} role="status">
      <span className="banner-compact-text">{result.text}</span>
      <Button small onClick={() => setResult(null)}>
        닫기
      </Button>
    </div>
  ) : null

  if (!banner) return resultLine

  const button = (a: BannerAction) => {
    const busy = doer.running === a.id
    if (a.id === 'restart-normal') {
      return (
        <ConfirmButton
          key={a.id}
          small
          variant="primary"
          label={a.label}
          confirm={RESTART_NORMAL_CONFIRM}
          reason={disabledReason(can.map, 'restart-app')}
          busy={busy}
          disabled={doer.running !== null}
          onRun={() => run(a)}
        />
      )
    }
    if (a.id === 'resume-move') {
      const reason = disabledReason(can.map, 'resume-move')
      return (
        <span key={a.id} className="ts-act">
          <Button small variant="primary" busy={busy} disabled={doer.running !== null || reason !== null} onClick={() => run(a)}>
            {a.label}
          </Button>
          {reason && <span className="field-hint ts-reason">{reason}</span>}
        </span>
      )
    }
    return (
      <Button key={a.id} small variant={a.primary ? 'primary' : 'default'} busy={busy} disabled={doer.running !== null} onClick={() => run(a)}>
        {a.label}
      </Button>
    )
  }

  const bannerEl = banner.quiet ? (
    <div className={cx('banner banner-compact', `tone-${banner.tone}`)} role="status">
      <span className="banner-compact-text">{banner.body[0]}</span>
      <span className="banner-ask">{banner.actions.map(button)}</span>
      <ErrorText>{doer.error}</ErrorText>
    </div>
  ) : (
    <div className={cx('banner', `tone-${banner.tone}`)} role={banner.tone === 'danger' ? 'alert' : 'status'}>
      <div className="banner-text">
        {banner.title && <strong className="banner-title">{banner.title}</strong>}
        {banner.body.map((line, i) => (
          <span key={i}>{line}</span>
        ))}
        {progress && doer.running === 'resume-move' && <span className="muted">{progress}</span>}
      </div>
      {banner.actions.length > 0 && <div className="banner-ask">{banner.actions.map(button)}</div>}
      <ErrorText>{doer.error}</ErrorText>
    </div>
  )

  return (
    <>
      {bannerEl}
      {resultLine}
    </>
  )
}
