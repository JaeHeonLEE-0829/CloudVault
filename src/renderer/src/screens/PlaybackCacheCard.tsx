import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { CacheMaxAge, PlaybackCacheResult, PlaybackCacheUsage, PlaybackCacheView } from '../../../shared/types'
import { call } from '../api'
import { useDriveLetter } from '../useDriveLetter'
import { Button, Choice, ErrorText, OkText } from '../ui'
import { ConfirmButton, useDoer } from './SafetyParts'
import {
  CACHE_AGE_CHOICES,
  CACHE_AGE_LABEL,
  CACHE_CLEAR_BUTTON,
  CACHE_DEFAULT_BUTTON,
  CACHE_LIMIT_NOTE,
  CACHE_MAX_CHOICES,
  CACHE_MAX_LABEL,
  CACHE_PICK_BUTTON,
  CACHE_PLACE_LABEL,
  CACHE_SIZE_LABEL,
  CACHE_TITLE,
  cacheHelp,
  canUseDefault,
  clearConfirm,
  defaultConfirm,
  freeLine,
  pickConfirm,
  placeLine,
  restartHelp,
  usageLine
} from './cacheView'

// ---------------------------------------------------------------------------
// 재생 캐시 (v13.9 A): read when the screen comes on display and after each action.
// ---------------------------------------------------------------------------

export default function PlaybackCacheCard({ active }: { active: boolean }) {
  const letter = useDriveLetter(active)
  const [view, setView] = useState<PlaybackCacheView | null>(null)
  const [usage, setUsage] = useState<PlaybackCacheUsage | null>(null)

  const reload = useCallback(async (): Promise<void> => {
    const [v, u] = await Promise.all([call('cache:get').catch(() => null), call('cache:usage').catch(() => null)])
    setView(v)
    setUsage(u ?? { bytes: null, files: null })
  }, [])
  const doer = useDoer()
  const clearShown = doer.clear

  useEffect(() => {
    if (!active) return
    // A line left from an earlier action does not greet the user when the screen comes back.
    clearShown()
    let stale = false
    setUsage(null)
    call('cache:get').then(
      (v) => !stale && setView(v),
      () => undefined
    )
    call('cache:usage').then(
      (u) => !stale && setUsage(u),
      () => !stale && setUsage({ bytes: null, files: null })
    )
    return () => {
      stale = true
    }
  }, [active, clearShown])

  /** One action: the result's view and note are shown, and the size counted again. */
  const act = (key: string, fn: () => Promise<PlaybackCacheResult | null>): void =>
    void doer.perform(key, async () => {
      try {
        const r = await fn()
        if (r) setView(r.view)
        setUsage(null)
        return r?.note ?? undefined
      } finally {
        await reload()
      }
    })

  const blocked = view?.busy ?? null
  // A reason that now stands in the way replaces the red line of an earlier attempt.
  useEffect(() => {
    if (blocked !== null) clearShown()
  }, [blocked, clearShown])
  const running = doer.running !== null
  const disabled = view === null || blocked !== null || running

  return (
    <section className="card">
      <h2>{CACHE_TITLE}</h2>
      <p className="muted">{cacheHelp(letter)}</p>
      {view?.fellBack && <p className="msg msg-warn">{view.fellBack}</p>}

      <Row label={CACHE_PLACE_LABEL} help={freeLine(view) || undefined} narrow>
        <span className="set-path cache-path" title={view?.root ?? undefined}>
          {placeLine(view)}
        </span>
      </Row>
      <div className="row">
        <ConfirmButton
          small
          label={CACHE_PICK_BUTTON}
          confirm={pickConfirm(letter)}
          reason={null}
          busy={doer.running === 'pick'}
          disabled={disabled}
          onRun={() => act('pick', () => call('cache:pickPlace'))}
        />
        {canUseDefault(view) && (
          <ConfirmButton
            small
            label={CACHE_DEFAULT_BUTTON}
            confirm={defaultConfirm(letter)}
            reason={null}
            busy={doer.running === 'default'}
            disabled={disabled}
            onRun={() => act('default', () => call('cache:useDefault'))}
          />
        )}
      </div>

      <Row label={CACHE_MAX_LABEL}>
        <Choice
          label={CACHE_MAX_LABEL}
          value={view?.maxGB ?? 10}
          choices={CACHE_MAX_CHOICES}
          disabled={disabled}
          onChange={(maxGB: number) => act('limits', () => call('cache:setLimits', { maxGB }))}
        />
      </Row>
      <Row label={CACHE_AGE_LABEL}>
        <Choice
          label={CACHE_AGE_LABEL}
          value={view?.maxAge ?? '1h'}
          choices={CACHE_AGE_CHOICES}
          disabled={disabled}
          onChange={(maxAge: CacheMaxAge) => act('limits', () => call('cache:setLimits', { maxAge }))}
        />
      </Row>
      <p className="muted small">{CACHE_LIMIT_NOTE}</p>

      <Row label={CACHE_SIZE_LABEL}>
        <span className="set-path">{usageLine(usage)}</span>
        <ConfirmButton
          small
          label={CACHE_CLEAR_BUTTON}
          confirm={clearConfirm(letter)}
          reason={null}
          busy={doer.running === 'clear'}
          disabled={disabled}
          onRun={() => act('clear', () => call('cache:clear'))}
        />
        <Button small disabled={running} onClick={() => void reload()}>
          새로 고침
        </Button>
      </Row>

      <p className="field-hint">{blocked ?? restartHelp(letter)}</p>
      <ErrorText>{doer.error}</ErrorText>
      <OkText>{doer.note?.text}</OkText>
    </section>
  )
}

/** The settings screen's row (SettingsScreen's Row; not imported from there, as that screen imports this card). */
function Row({ label, help, narrow, children }: { label: string; help?: string; narrow?: boolean; children: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-label">
        <span className="field-label">{label}</span>
        {help && <span className="field-hint">{help}</span>}
      </div>
      <div className={narrow ? 'set-control cache-control' : 'set-control'}>{children}</div>
    </div>
  )
}
