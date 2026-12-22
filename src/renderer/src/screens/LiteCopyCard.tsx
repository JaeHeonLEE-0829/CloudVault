// v13.20: 설정 › 영상 경량 사본. Makes 480p / 720p lightweight copies of vault videos in a batch — the whole vault
// or one folder — skipping videos that already have a valid copy. The batch runs in main (src/main/vault/liteBatch.ts)
// and pushes its state through 'lite:batch'; this card only chooses the scope and quality, shows how far it is, and
// asks to stop. Words and rules: liteCopyView.ts.
//
// v13.21: the same scope also cleans up (경량 사본 정리): every lightweight copy in the chosen scope goes to the
// Drive trash, originals untouched. Its state comes through 'lite:cleanup'. Main holds one lock for both, so making
// copies and cleaning them up never run at the same time; this card disables both buttons while either runs.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { LiteBatchScope, LiteBatchState, LiteCleanupPreview, LiteCleanupState, LiteQuality } from '../../../shared/liteCopy'
import type { DirEntry } from '../../../shared/types'
import { call } from '../api'
import { useAction } from '../useAction'
import { useLive } from '../useLive'
import { FolderTreeView } from '../FolderTreeView'
import { useFolderTree } from '../folderTree'
import { Button, Choice, ErrorText, Loading, Modal, OkText, ProgressBar, cx } from '../ui'
import {
  LITE_CARD_HELP,
  LITE_CARD_TITLE,
  LITE_CLEAN_BUTTON,
  LITE_CLEAN_CONFIRM_LOOKING,
  LITE_CLEAN_CONFIRM_OK,
  LITE_CLEAN_CONFIRM_TITLE,
  LITE_CLEAN_FAILURES_TITLE,
  LITE_CLEAN_HELP,
  LITE_CLEAN_RUNNING_NOTE,
  LITE_FAILURES_TITLE,
  LITE_FOLDER_LABEL,
  LITE_FOLDER_NEEDED,
  LITE_FOLDER_PICKED,
  LITE_FOLDER_PICK_BUTTON,
  LITE_FOLDER_PICK_OK,
  LITE_FOLDER_PICK_TITLE,
  LITE_PAUSED_NOTE,
  LITE_PAUSE_BUTTON,
  LITE_QUALITY_CHOICES,
  LITE_QUALITY_LABEL,
  LITE_RESUME_BUTTON,
  LITE_RUNNING_NOTE,
  LITE_SCOPE_CHOICES,
  LITE_SCOPE_LABEL,
  LITE_START_BUTTON,
  LITE_STOP_BUTTON,
  liteBatchActive,
  liteBatchCurrentLine,
  liteBatchFailureLines,
  liteBatchPercent,
  liteBatchStatusLine,
  liteCleanConfirm,
  liteCleanupActive,
  liteCleanupCurrentLine,
  liteCleanupFailureLines,
  liteCleanupPercent,
  liteCleanupStatusLine,
  liteFolderLine,
  type LiteScopeChoice
} from './liteCopyView'

const getLiteBatch = (): Promise<LiteBatchState> => call('lite:batchGet')
const getLiteCleanup = (): Promise<LiteCleanupState> => call('lite:cleanupGet')

export default function LiteCopyCard({ active }: { active: boolean }) {
  const live = useLive('lite:batch', getLiteBatch)
  const s = live.state
  const liveClean = useLive('lite:cleanup', getLiteCleanup)
  const c = liveClean.state
  const [scopeKind, setScopeKind] = useState<LiteScopeChoice>('all')
  // null: 폴더별 선택 with no folder picked yet; '' is the vault's top (the whole vault).
  const [folder, setFolder] = useState<string | null>(null)
  const [quality, setQuality] = useState<LiteQuality>('480p')
  const [picking, setPicking] = useState(false)
  const [cleanAsk, setCleanAsk] = useState<LiteBatchScope | null>(null)

  const running = liteBatchActive(s)
  const cleanRunning = liteCleanupActive(c)
  const anyRunning = running || cleanRunning
  const needsFolder = scopeKind === 'folder' && folder === null
  const scope = (): { kind: 'all' } | { kind: 'folder'; path: string } =>
    scopeKind === 'all' || folder === null || folder === '' ? { kind: 'all' } : { kind: 'folder', path: folder }

  const start = useAction(async () => {
    live.set(await call('lite:batchStart', { scope: scope(), quality }))
  })
  const pause = useAction(async () => live.set(await call('lite:batchPause')))
  const resume = useAction(async () => live.set(await call('lite:batchResume')))
  const stop = useAction(async () => live.set(await call('lite:batchStop')))
  const startClean = useAction(async (asked: LiteBatchScope) => {
    liveClean.set(await call('lite:cleanupStart', { scope: asked }))
  })
  const pauseClean = useAction(async () => liveClean.set(await call('lite:cleanupPause')))
  const resumeClean = useAction(async () => liveClean.set(await call('lite:cleanupResume')))
  const stopClean = useAction(async () => liveClean.set(await call('lite:cleanupStop')))

  const ending = s !== null && !running && (s.phase === 'done' || s.phase === 'cancelled')
  const failedRun = s !== null && s.phase === 'failed'
  const cleanEnding = c !== null && !cleanRunning && (c.phase === 'done' || c.phase === 'cancelled')
  const cleanFailed = c !== null && c.phase === 'failed'

  return (
    <section className="card">
      <h2>{LITE_CARD_TITLE}</h2>
      <p className="muted">{LITE_CARD_HELP}</p>

      <Row label={LITE_SCOPE_LABEL}>
        <Choice label={LITE_SCOPE_LABEL} value={scopeKind} choices={LITE_SCOPE_CHOICES} disabled={anyRunning} onChange={setScopeKind} />
      </Row>
      {scopeKind === 'folder' && (
        <Row label={LITE_FOLDER_LABEL} help={needsFolder ? LITE_FOLDER_NEEDED : undefined}>
          <span className={cx('set-path', folder === null && 'muted')} title={folder ? folder : undefined}>
            {liteFolderLine(folder)}
          </span>
          <Button small disabled={anyRunning} onClick={() => setPicking(true)}>
            {LITE_FOLDER_PICK_BUTTON}
          </Button>
        </Row>
      )}
      <Row label={LITE_QUALITY_LABEL}>
        <Choice label={LITE_QUALITY_LABEL} value={quality} choices={LITE_QUALITY_CHOICES} disabled={anyRunning} onChange={setQuality} />
      </Row>

      <div className="row">
        <Button variant="primary" busy={start.busy} disabled={anyRunning || needsFolder} onClick={() => void start.run()}>
          {LITE_START_BUTTON}
        </Button>
        {running && s && (s.phase === 'scanning' || s.phase === 'running') && (
          <Button busy={pause.busy} onClick={() => void pause.run()}>
            {LITE_PAUSE_BUTTON}
          </Button>
        )}
        {running && s?.phase === 'pausing' && <Button disabled>{LITE_PAUSE_BUTTON}</Button>}
        {running && s?.phase === 'paused' && (
          <Button variant="primary" busy={resume.busy} onClick={() => void resume.run()}>
            {LITE_RESUME_BUTTON}
          </Button>
        )}
        {running && (
          <Button busy={stop.busy} disabled={s?.phase === 'stopping'} onClick={() => void stop.run()}>
            {LITE_STOP_BUTTON}
          </Button>
        )}
      </div>
      <ErrorText>{live.error}</ErrorText>
      <ErrorText>{start.error || stop.error || pause.error || resume.error}</ErrorText>

      {running && s && (
        <div className="lite-batch-progress" role="status">
          <ProgressBar
            value={liteBatchPercent(s)}
            indeterminate={s.phase === 'scanning' || s.phase === 'pausing' || s.phase === 'stopping'}
            label="경량 사본 진행률"
          />
          <p className="lite-batch-status">{liteBatchStatusLine(s)}</p>
          {liteBatchCurrentLine(s) !== '' && <p className="muted small">{liteBatchCurrentLine(s)}</p>}
          <p className="muted small">{s.phase === 'paused' ? LITE_PAUSED_NOTE : LITE_RUNNING_NOTE}</p>
        </div>
      )}
      {ending && s && <OkText>{liteBatchStatusLine(s)}</OkText>}
      {failedRun && s && <ErrorText>{liteBatchStatusLine(s)}</ErrorText>}

      {s !== null && s.failures.length > 0 && (
        <div className="lite-batch-failures">
          <p className="field-label">{LITE_FAILURES_TITLE}</p>
          {liteBatchFailureLines(s).map((line, i) => (
            <p key={i} className="muted small">
              {line}
            </p>
          ))}
        </div>
      )}

      {/* v13.21: 경량 사본 정리 — the lightweight copies in the scope go to the Drive trash (originals stay). */}
      <div className="row">
        <Button busy={startClean.busy} disabled={anyRunning || needsFolder} onClick={() => setCleanAsk(scope())}>
          {LITE_CLEAN_BUTTON}
        </Button>
        {cleanRunning && c && (c.phase === 'scanning' || c.phase === 'running') && (
          <Button busy={pauseClean.busy} onClick={() => void pauseClean.run()}>
            {LITE_PAUSE_BUTTON}
          </Button>
        )}
        {cleanRunning && c?.phase === 'pausing' && <Button disabled>{LITE_PAUSE_BUTTON}</Button>}
        {cleanRunning && c?.phase === 'paused' && (
          <Button variant="primary" busy={resumeClean.busy} onClick={() => void resumeClean.run()}>
            {LITE_RESUME_BUTTON}
          </Button>
        )}
        {cleanRunning && (
          <Button busy={stopClean.busy} disabled={c?.phase === 'stopping'} onClick={() => void stopClean.run()}>
            {LITE_STOP_BUTTON}
          </Button>
        )}
      </div>
      <p className="muted small">{LITE_CLEAN_HELP}</p>
      <ErrorText>{liveClean.error}</ErrorText>
      <ErrorText>{startClean.error || stopClean.error || pauseClean.error || resumeClean.error}</ErrorText>

      {cleanRunning && c && (
        <div className="lite-batch-progress" role="status">
          <ProgressBar
            value={liteCleanupPercent(c)}
            indeterminate={c.phase === 'scanning' || c.phase === 'pausing' || c.phase === 'stopping'}
            label="경량 사본 정리 진행률"
          />
          <p className="lite-batch-status">{liteCleanupStatusLine(c)}</p>
          {liteCleanupCurrentLine(c) !== '' && <p className="muted small">{liteCleanupCurrentLine(c)}</p>}
          <p className="muted small">{LITE_CLEAN_RUNNING_NOTE}</p>
        </div>
      )}
      {cleanEnding && c && <OkText>{liteCleanupStatusLine(c)}</OkText>}
      {cleanFailed && c && <ErrorText>{liteCleanupStatusLine(c)}</ErrorText>}

      {c !== null && c.failures.length > 0 && (
        <div className="lite-batch-failures">
          <p className="field-label">{LITE_CLEAN_FAILURES_TITLE}</p>
          {liteCleanupFailureLines(c).map((line, i) => (
            <p key={i} className="muted small">
              {line}
            </p>
          ))}
        </div>
      )}

      {active && cleanAsk !== null && (
        <LiteCleanConfirm
          scope={cleanAsk}
          onOk={() => {
            setCleanAsk(null)
            void startClean.run(cleanAsk)
          }}
          onClose={() => setCleanAsk(null)}
        />
      )}
      {active && picking && (
        <LiteFolderPicker
          initial={folder ?? ''}
          onPick={(p) => {
            setFolder(p)
            setPicking(false)
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </section>
  )
}

/** The question before a cleanup: it looks first (nothing is removed yet), then says what would go. */
function LiteCleanConfirm({ scope, onOk, onClose }: { scope: LiteBatchScope; onOk: () => void; onClose: () => void }) {
  const [preview, setPreview] = useState<LiteCleanupPreview | null>(null)
  const look = useAction(async () => setPreview(await call('lite:cleanupPreview', { scope })))
  const run = look.run
  useEffect(() => {
    void run()
  }, [run])
  const text = preview === null ? null : liteCleanConfirm(preview)
  return (
    <Modal title={LITE_CLEAN_CONFIRM_TITLE} onClose={onClose}>
      <p className="muted small">
        {LITE_SCOPE_LABEL}: {liteFolderLine(scope.kind === 'folder' ? scope.path : '')}
      </p>
      {text === null && !look.error && <Loading>{LITE_CLEAN_CONFIRM_LOOKING}</Loading>}
      <ErrorText>{look.error}</ErrorText>
      {text?.lines.map((line) => <p key={line}>{line}</p>)}
      {text !== null && text.warning !== null && <p className="msg msg-warn">{text.warning}</p>}
      <div className="row">
        <Button variant="danger" disabled={preview === null || preview.count === 0} onClick={onOk}>
          {LITE_CLEAN_CONFIRM_OK}
        </Button>
        <Button data-autofocus onClick={onClose}>
          취소
        </Button>
      </div>
    </Modal>
  )
}

/** Its own listing window per opening (the main process keeps a fresh fs string for that id). */
function LiteFolderPicker({ initial, onPick, onClose }: { initial: string; onPick: (path: string) => void; onClose: () => void }) {
  const [dialog] = useState(() => crypto.randomUUID())
  const listFolders = useCallback((path: string): Promise<DirEntry[]> => call('vault:listFolders', { dialog, path }), [dialog])
  const tree = useFolderTree(listFolders)
  const [selected, setSelected] = useState(initial)
  const expandTo = tree.expandTo
  useEffect(() => {
    void expandTo('')
  }, [expandTo])
  return (
    <Modal title={LITE_FOLDER_PICK_TITLE} onClose={onClose}>
      <FolderTreeView tree={tree} selected={selected} onPick={setSelected} label={LITE_FOLDER_PICK_TITLE} className="move-tree" />
      <p className="pw-target">
        {LITE_FOLDER_PICKED} {liteFolderLine(selected)}
      </p>
      <div className="row">
        <Button variant="primary" data-autofocus onClick={() => onPick(selected)}>
          {LITE_FOLDER_PICK_OK}
        </Button>
        <Button onClick={onClose}>취소</Button>
      </div>
    </Modal>
  )
}

/** The settings screen's row (not imported from SettingsScreen, which imports this card). */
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
