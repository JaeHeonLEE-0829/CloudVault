import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { BackupState, SetupStatus, SubscriptionState, ThumbUsage, TransferState } from '../../../shared/types'
import { call } from '../api'
import { SubscriptionCard } from '../subscription'
import { setUiPrefs, useUiPrefs } from '../uiPrefs'
import { useAction } from '../useAction'
import { useDriveLetter } from '../useDriveLetter'
import type { Live } from '../useLive'
import { Badge, Button, Choice, ErrorText, Screen, cx } from '../ui'
import { SETTINGS_CARD_HELP, SETTINGS_CARD_OPEN, SETTINGS_CARD_TITLE } from './safetyView'
import { AutoShowCheck, LimitField } from './TransfersScreen'
import DriveSettings from './DriveSettings'
import UsageCard from './UsageCard'
import PlaybackCacheCard from './PlaybackCacheCard'
import LiteCopyCard from './LiteCopyCard'
import { ArchivePasswordsCard, ToolsCard } from './ArchivePasswordsCard'
import UpdateCard from './UpdateCard'
import {
  DATE_ONLY_CHOICES,
  DATE_ONLY_HELP,
  DATE_ONLY_LABEL,
  DOWNLOAD_CHOICES,
  FOLDER_PREVIEW_CHOICES,
  FOLDER_PREVIEW_HELP,
  FOLDER_PREVIEW_LABEL,
  ICON_SIZE_CHOICES,
  LIST_FONT_CHOICES,
  NOTE_AUTO_HELP,
  NOTE_AUTO_LABEL,
  NOTE_SECONDS_LABEL,
  NOTE_TIME_CHOICES,
  ON_OFF_CHOICES,
  PERF_CHOICES,
  PERF_LABEL,
  PERF_NOTE,
  PREVIEW_CHOICES,
  previewChoiceOf,
  previewSliderText,
  RECENT_MAX_CHOICES,
  RECENT_MAX_HELP,
  RECENT_MAX_LABEL,
  REMEMBER_UPLOAD_HELP,
  REMEMBER_UPLOAD_LABEL,
  SEARCH_HISTORY_HELP,
  SEARCH_HISTORY_LABEL,
  SETTINGS_LEAD,
  THEME_CHOICES,
  THUMBS_HELP,
  THUMBS_LABEL,
  THUMB_CLEAR_BUTTON,
  THUMB_HELP,
  THUMB_LIMIT_CHOICES,
  THUMB_LIMIT_HELP,
  THUMB_LIMIT_LABEL,
  UNDO_TIME_CHOICES,
  VIEW_CHOICES,
  ZOOM_HELP,
  ZOOM_TEXT_CHOICES,
  downloadLine,
  limitHelp,
  perfHelp,
  thumbLine,
  type DownloadMode
} from './settingsView'
import { limitText, parseLimit } from './transferView'
import { PREVIEW_MAX_PX, PREVIEW_MIN_PX, PREVIEW_STEP_PX } from '../../../shared/uiPrefs'
import { INDEX_HELP, REBUILD_BUTTON, indexLine } from './searchView'
import { useSearchStatus } from '../searchStatus'

type Props = {
  /** Owned by the window (App), like the transfers screen's. */
  transfers: Live<TransferState>
  /** True while this screen is the one on display. */
  active: boolean
  /** The setup status (null until read): the connection group and the two cards need a vault. */
  status: SetupStatus | null
  subscription: Live<SubscriptionState>
  backup: Live<BackupState>
  /** Shows the troubleshooting part of the settings (v13.4). */
  openTroubleshoot: () => void
  /** The summary of the last start check (null until it ran), for the card that leads to 문제 해결. */
  troubleLine: { text: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' | 'info' } | null
}

export default function SettingsScreen({ transfers, active, status, subscription, backup, openTroubleshoot, troubleLine }: Props) {
  const prefs = useUiPrefs()
  const save = useAction(async (patch: Parameters<typeof setUiPrefs>[0]) => void (await setUiPrefs(patch)))
  const hasVault = status?.hasVault === true
  const letter = useDriveLetter(active)

  return (
    <Screen title="설정" lead={SETTINGS_LEAD}>
      <ErrorText>{save.error}</ErrorText>

      {status?.hasVault === true && <DriveSettings winfspInstalled={status.winfspInstalled} active={active} />}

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
        <Row label={THUMBS_LABEL} help={THUMBS_HELP}>
          <Choice
            label={THUMBS_LABEL}
            value={prefs.thumbnails ? 'on' : 'off'}
            choices={ON_OFF_CHOICES}
            onChange={(v) => void save.run({ thumbnails: v === 'on' })}
          />
        </Row>
        <Row label={FOLDER_PREVIEW_LABEL} help={FOLDER_PREVIEW_HELP}>
          <Choice
            label={FOLDER_PREVIEW_LABEL}
            value={prefs.folderPreviews ? 'on' : 'off'}
            choices={FOLDER_PREVIEW_CHOICES}
            disabled={!prefs.thumbnails}
            onChange={(v) => void save.run({ folderPreviews: v === 'on' })}
          />
        </Row>
        <Row label="마우스를 올리면 미리보기" help="단추로 고르거나, 아래 막대로 크기를 자유롭게 정합니다.">
          <div className="set-preview">
            <Choice
              label="마우스를 올리면 미리보기"
              value={previewChoiceOf(prefs)}
              choices={PREVIEW_CHOICES}
              disabled={!prefs.thumbnails}
              onChange={(px) => void save.run(px === 0 ? { preview: 'off' } : { preview: 'normal', previewPx: px })}
            />
            <PreviewSlider
              px={prefs.previewPx}
              off={prefs.preview === 'off' || !prefs.thumbnails}
              onCommit={(px) => void save.run({ previewPx: px })}
            />
          </div>
        </Row>
        <Row label="지운 뒤 되돌릴 수 있는 시간">
          <Choice
            label="지운 뒤 되돌릴 수 있는 시간"
            value={prefs.undoSeconds}
            choices={UNDO_TIME_CHOICES}
            onChange={(undoSeconds) => void save.run({ undoSeconds })}
          />
        </Row>
        <Row label={NOTE_AUTO_LABEL} help={NOTE_AUTO_HELP}>
          <Choice
            label={NOTE_AUTO_LABEL}
            value={prefs.noteAutoHide ? 'on' : 'off'}
            choices={ON_OFF_CHOICES}
            onChange={(v) => void save.run({ noteAutoHide: v === 'on' })}
          />
        </Row>
        <Row label={NOTE_SECONDS_LABEL}>
          <Choice
            label={NOTE_SECONDS_LABEL}
            value={prefs.noteSeconds}
            choices={NOTE_TIME_CHOICES}
            disabled={!prefs.noteAutoHide}
            onChange={(noteSeconds) => void save.run({ noteSeconds })}
          />
        </Row>
        {hasVault && <IndexRow />}
        <Row label={SEARCH_HISTORY_LABEL} help={SEARCH_HISTORY_HELP}>
          <Choice
            label={SEARCH_HISTORY_LABEL}
            value={prefs.searchHistory ? 'on' : 'off'}
            choices={ON_OFF_CHOICES}
            onChange={(v) => void save.run({ searchHistory: v === 'on' })}
          />
        </Row>
        <Row label={RECENT_MAX_LABEL} help={RECENT_MAX_HELP}>
          <Choice
            label={RECENT_MAX_LABEL}
            value={prefs.recentMax}
            choices={RECENT_MAX_CHOICES}
            disabled={!prefs.searchHistory}
            onChange={(recentMax) => void save.run({ recentMax })}
          />
        </Row>
        {hasVault && <ThumbRow active={active} />}
        {hasVault && (
          <Row label={THUMB_LIMIT_LABEL} help={THUMB_LIMIT_HELP}>
            <Choice
              label={THUMB_LIMIT_LABEL}
              value={prefs.thumbStoreGB}
              choices={THUMB_LIMIT_CHOICES}
              onChange={(thumbStoreGB) => void save.run({ thumbStoreGB })}
            />
          </Row>
        )}
      </section>

      {hasVault && <PlaybackCacheCard active={active} />}

      {hasVault && <LiteCopyCard active={active} />}

      <section className="card">
        <h2>내려받기</h2>
        <DownloadRow downloadDir={prefs.downloadDir} />
      </section>

      <section className="card">
        <h2>전송</h2>
        <Row label={PERF_LABEL} help={perfHelp(prefs.perf, letter)}>
          <Choice label={PERF_LABEL} value={prefs.perf} choices={PERF_CHOICES} onChange={(perf) => void save.run({ perf })} />
        </Row>
        <p className="muted small">{PERF_NOTE}</p>
        <Row label={DATE_ONLY_LABEL} help={DATE_ONLY_HELP}>
          <Choice
            label={DATE_ONLY_LABEL}
            value={prefs.dateOnly}
            choices={DATE_ONLY_CHOICES}
            onChange={(dateOnly) => void save.run({ dateOnly })}
          />
        </Row>
        <Row label={REMEMBER_UPLOAD_LABEL} help={REMEMBER_UPLOAD_HELP}>
          <Choice
            label={REMEMBER_UPLOAD_LABEL}
            value={prefs.rememberUploadPlace ? 'on' : 'off'}
            choices={ON_OFF_CHOICES}
            onChange={(v) => void save.run({ rememberUploadPlace: v === 'on' })}
          />
        </Row>
        <LimitsRow transfers={transfers} letter={letter} />
        <AutoShowCheck active={active} />
      </section>

      {hasVault && (
        <>
          <UsageCard />
          <SubscriptionCard sub={subscription} backup={backup} />
        </>
      )}

      {hasVault && <ArchivePasswordsCard active={active} />}

      <UpdateCard active={active} />

      <section className="card">
        <div className="card-head">
          <h2>{SETTINGS_CARD_TITLE}</h2>
          {troubleLine && <Badge tone={troubleLine.tone}>{troubleLine.text}</Badge>}
        </div>
        <p className="muted">{SETTINGS_CARD_HELP}</p>
        <div className="row">
          <Button onClick={openTroubleshoot}>{SETTINGS_CARD_OPEN}</Button>
        </div>
      </section>

      <ToolsCard />
    </Screen>
  )
}

/** The slider under the size buttons: follows the stored size, and saves a moment after the last move (not once per pixel). */
function PreviewSlider({ px, off, onCommit }: { px: number; off: boolean; onCommit: (px: number) => void }) {
  const [shown, setShown] = useState(px)
  const commit = useRef(onCommit)
  commit.current = onCommit
  useEffect(() => setShown(px), [px])
  useEffect(() => {
    if (shown === px) return
    const t = setTimeout(() => commit.current(shown), 250)
    return () => clearTimeout(t)
  }, [shown, px])
  return (
    <div className="set-slider">
      <input
        type="range"
        aria-label="미리보기 크기"
        min={PREVIEW_MIN_PX}
        max={PREVIEW_MAX_PX}
        step={PREVIEW_STEP_PX}
        value={shown}
        disabled={off}
        onChange={(e) => setShown(Number(e.target.value))}
      />
      <span className="set-slider-value">{previewSliderText(shown)}</span>
    </div>
  )
}

export function Row({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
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
// 색인
// ---------------------------------------------------------------------------

function IndexRow() {
  const index = useSearchStatus()
  const rebuild = useAction(async () => index.set(await call('search:rebuild')))
  const building = index.state?.state === 'building'
  return (
    <>
      <Row label="색인" help={INDEX_HELP}>
        <span className="set-text">{indexLine(index.state)}</span>
        <Button small busy={rebuild.busy} disabled={building} onClick={() => void rebuild.run()}>
          {REBUILD_BUTTON}
        </Button>
      </Row>
      <ErrorText>{rebuild.error}</ErrorText>
    </>
  )
}

// ---------------------------------------------------------------------------
// 썸네일
// ---------------------------------------------------------------------------

/** The thumbnails kept on this PC. Counted each time the screen comes on display: browsing the vault adds to them. */
export function ThumbRow({ active }: { active: boolean }) {
  const [usage, setUsage] = useState<ThumbUsage | null>(null)
  const clear = useAction(async () => {
    try {
      setUsage(await call('thumbs:clear'))
    } catch (e) {
      // Some could not be removed: the line shows what is left, the error says why.
      setUsage(await call('thumbs:usage').catch(() => null))
      throw e
    }
  })
  useEffect(() => {
    if (!active) return
    let stale = false
    call('thumbs:usage').then(
      (u) => {
        if (!stale) setUsage(u)
      },
      () => undefined
    )
    return () => {
      stale = true
    }
  }, [active])
  return (
    <>
      <Row label="썸네일" help={THUMB_HELP}>
        <span className="set-text">{thumbLine(usage)}</span>
        <Button small busy={clear.busy} disabled={usage === null} onClick={() => void clear.run()}>
          {THUMB_CLEAR_BUTTON}
        </Button>
      </Row>
      <ErrorText>{clear.error}</ErrorText>
    </>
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

/** `letter`: the vault's drive ('X:') for the help line; null until it is known. */
function LimitsRow({ transfers, letter }: { transfers: Live<TransferState>; letter: string | null }) {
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

  // The switch applies at once and sends only { on }: the queue keeps the numbers it has; they change with [적용].
  const toggle = useAction(async (next: boolean) => set(await call('transfer:setLimits', { on: next })))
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
      {letter !== null && <p className="muted small">{limitHelp(letter)}</p>}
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
