import { useEffect, useId, useState, type ReactNode } from 'react'
import type { TransferState } from '../../../shared/types'
import { call } from '../api'
import { setUiPrefs, useUiPrefs } from '../uiPrefs'
import { useAction } from '../useAction'
import type { Live } from '../useLive'
import { Button, Choice, ErrorText, Screen, cx } from '../ui'
import { AutoShowCheck } from './TransfersScreen'
import {
  DOWNLOAD_CHOICES,
  ICON_SIZE_CHOICES,
  LIMIT_HELP,
  LIST_FONT_CHOICES,
  PREVIEW_CHOICES,
  SETTINGS_LEAD,
  THEME_CHOICES,
  UNDO_TIME_CHOICES,
  VIEW_CHOICES,
  ZOOM_HELP,
  ZOOM_TEXT_CHOICES,
  downloadLine,
  type DownloadMode
} from './settingsView'
import { limitText, parseLimit, type LimitInput } from './transferView'

type Props = {
  /** Owned by the window (App), like the transfers screen's. */
  transfers: Live<TransferState>
  /** True while this screen is the one on display. */
  active: boolean
}

export default function SettingsScreen({ transfers, active }: Props) {
  const prefs = useUiPrefs()
  const save = useAction(async (patch: Parameters<typeof setUiPrefs>[0]) => void (await setUiPrefs(patch)))

  return (
    <Screen title="설정" lead={SETTINGS_LEAD}>
      <ErrorText>{save.error}</ErrorText>

      <section className="card">
        <h2>화면</h2>
        <Row label="테마">
          <Choice
            label="테마"
            value={prefs.theme}
            choices={THEME_CHOICES}
            onChange={(theme) => void save.run({ theme })}
          />
        </Row>
        <Row label="화면 크기" help={ZOOM_HELP}>
          <Choice
            label="화면 크기"
            value={prefs.zoom}
            choices={ZOOM_TEXT_CHOICES}
            onChange={(zoom) => void save.run({ zoom })}
          />
        </Row>
        <Row label="목록 글자 크기">
          <Choice
            label="목록 글자 크기"
            value={prefs.listFont}
            choices={LIST_FONT_CHOICES}
            onChange={(listFont) => void save.run({ listFont })}
          />
        </Row>
      </section>

      <section className="card">
        <h2>보관함</h2>
        <Row label="보기 방식">
          <Choice
            label="보기 방식"
            value={prefs.view}
            choices={VIEW_CHOICES}
            onChange={(view) => void save.run({ view })}
          />
        </Row>
        <Row label="큰 아이콘 크기">
          <Choice
            label="큰 아이콘 크기"
            value={prefs.iconSize}
            choices={ICON_SIZE_CHOICES}
            onChange={(iconSize) => void save.run({ iconSize })}
          />
        </Row>
        <Row label="마우스를 올리면 미리보기">
          <Choice
            label="마우스를 올리면 미리보기"
            value={prefs.preview}
            choices={PREVIEW_CHOICES}
            onChange={(preview) => void save.run({ preview })}
          />
        </Row>
        <Row label="지운 뒤 되돌릴 수 있는 시간">
          <Choice
            label="지운 뒤 되돌릴 수 있는 시간"
            value={prefs.undoSeconds}
            choices={UNDO_TIME_CHOICES}
            onChange={(undoSeconds) => void save.run({ undoSeconds })}
          />
        </Row>
      </section>

      <section className="card">
        <h2>내려받기</h2>
        <DownloadRow downloadDir={prefs.downloadDir} />
      </section>

      <section className="card">
        <h2>전송</h2>
        <LimitsRow transfers={transfers} />
        <AutoShowCheck active={active} />
      </section>
    </Screen>
  )
}

function Row({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-label">
        <span className="field-label">{label}</span>
        {help && <span className="field-hint">{help}</span>}
      </div>
      <div className="set-control">{children}</div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// 받을 곳
// ---------------------------------------------------------------------------

function DownloadRow({ downloadDir }: { downloadDir: string | null }) {
  const mode: DownloadMode = downloadDir ? 'folder' : 'ask'
  // Cancelling the dialog leaves the prefs as they were (main answers null).
  const pick = useAction(async () => void (await call('ui:pickDownloadDir')))
  const ask = useAction(async () => void (await setUiPrefs({ downloadDir: null })))

  return (
    <>
      <Row label="받을 곳">
        <Choice
          label="받을 곳"
          value={mode}
          choices={DOWNLOAD_CHOICES}
          disabled={pick.busy || ask.busy}
          onChange={(m) => void (m === 'folder' ? pick.run() : ask.run())}
        />
      </Row>
      <div className="set-folder">
        <span className={cx('set-path', !downloadDir && 'muted')} title={downloadDir ?? undefined}>
          {downloadLine(downloadDir)}
        </span>
        <Button small busy={pick.busy} onClick={() => void pick.run()}>
          폴더 고르기
        </Button>
      </div>
      <ErrorText>{pick.error}</ErrorText>
      <ErrorText>{ask.error}</ErrorText>
    </>
  )
}

// ---------------------------------------------------------------------------
// 속도 제한
// ---------------------------------------------------------------------------

function LimitField({ label, value, input, onChange }: { label: string; value: string; input: LimitInput; onChange: (v: string) => void }) {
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

function LimitsRow({ transfers }: { transfers: Live<TransferState> }) {
  const { state, set } = transfers
  const upMBps = state?.limits.uploadMBps
  const downMBps = state?.limits.downloadMBps
  const on = state ? state.limitsOn !== false : true
  const [up, setUp] = useState('')
  const [down, setDown] = useState('')

  // Typing is kept while other parts of the transfer state change; the fields follow only a change of the limits.
  useEffect(() => {
    setUp(upMBps ? String(upMBps) : '')
    setDown(downMBps ? String(downMBps) : '')
  }, [upMBps, downMBps])

  const upInput = parseLimit(up)
  const downInput = parseLimit(down)
  const valid = upInput.ok && downInput.ok

  // The switch applies at once and keeps the numbers that are applied now; a blank direction is sent as undefined.
  const toggle = useAction(async (next: boolean) =>
    set(await call('transfer:setLimits', { uploadMBps: upMBps, downloadMBps: downMBps, on: next }))
  )
  const apply = useAction(async () => {
    if (!upInput.ok || !downInput.ok) return
    set(await call('transfer:setLimits', { uploadMBps: upInput.value, downloadMBps: downInput.value, on }))
  })
  const current = state ? limitText(state.limits, on) : null

  return (
    <div className="form">
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          disabled={!state || toggle.busy}
          onChange={(e) => void toggle.run(e.target.checked)}
        />
        <span>속도 제한 쓰기</span>
      </label>
      <div className="form" style={on ? undefined : { opacity: 0.5 }}>
        <LimitField label="올리기 (MB/s)" value={up} input={upInput} onChange={setUp} />
        <LimitField label="내려받기 (MB/s)" value={down} input={downInput} onChange={setDown} />
      </div>
      <p className="muted small">{LIMIT_HELP}</p>
      {current && <p className="muted small">{current}</p>}
      <div className="row">
        <Button variant="primary" busy={apply.busy} disabled={!state || !valid} onClick={() => void apply.run()}>
          적용
        </Button>
      </div>
      <ErrorText>{toggle.error}</ErrorText>
      <ErrorText>{apply.error}</ErrorText>
    </div>
  )
}
