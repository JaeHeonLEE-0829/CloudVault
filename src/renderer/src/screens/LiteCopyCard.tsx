// v13.20: 설정 › 영상 경량 사본. Makes 480p / 720p lightweight copies of vault videos in a batch — the whole vault
// or one folder — skipping videos that already have a valid copy. The batch runs in main (src/main/vault/liteBatch.ts)
// and pushes its state through 'lite:batch'; this card only chooses the scope and quality, shows how far it is, and
// asks to stop. Words and rules: liteCopyView.ts.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { LiteBatchState, LiteQuality } from '../../../shared/liteCopy'
import type { DirEntry } from '../../../shared/types'
import { call } from '../api'
import { useAction } from '../useAction'
import { useLive } from '../useLive'
import { FolderTreeView } from '../FolderTreeView'
import { useFolderTree } from '../folderTree'
import { Button, Choice, ErrorText, Modal, OkText, ProgressBar, cx } from '../ui'
import {
  LITE_CARD_HELP,
  LITE_CARD_TITLE,
  LITE_FAILURES_TITLE,
  LITE_FOLDER_LABEL,
  LITE_FOLDER_NEEDED,
  LITE_FOLDER_PICKED,
  LITE_FOLDER_PICK_BUTTON,
  LITE_FOLDER_PICK_OK,
  LITE_FOLDER_PICK_TITLE,
  LITE_QUALITY_CHOICES,
  LITE_QUALITY_LABEL,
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
  liteFolderLine,
  type LiteScopeChoice
} from './liteCopyView'

const getLiteBatch = (): Promise<LiteBatchState> => call('lite:batchGet')

export default function LiteCopyCard({ active }: { active: boolean }) {
  const live = useLive('lite:batch', getLiteBatch)
  const s = live.state
  const [scopeKind, setScopeKind] = useState<LiteScopeChoice>('all')
  // null: 폴더별 선택 with no folder picked yet; '' is the vault's top (the whole vault).
  const [folder, setFolder] = useState<string | null>(null)
  const [quality, setQuality] = useState<LiteQuality>('480p')
  const [picking, setPicking] = useState(false)

  const running = liteBatchActive(s)
  const needsFolder = scopeKind === 'folder' && folder === null

  const start = useAction(async () => {
    const scope = scopeKind === 'all' || folder === null || folder === '' ? { kind: 'all' as const } : { kind: 'folder' as const, path: folder }
    live.set(await call('lite:batchStart', { scope, quality }))
  })
  const stop = useAction(async () => live.set(await call('lite:batchStop')))

  const ending = s !== null && !running && (s.phase === 'done' || s.phase === 'cancelled')
  const failedRun = s !== null && s.phase === 'failed'

  return (
    <section className="card">
      <h2>{LITE_CARD_TITLE}</h2>
      <p className="muted">{LITE_CARD_HELP}</p>

      <Row label={LITE_SCOPE_LABEL}>
        <Choice label={LITE_SCOPE_LABEL} value={scopeKind} choices={LITE_SCOPE_CHOICES} disabled={running} onChange={setScopeKind} />
      </Row>
      {scopeKind === 'folder' && (
        <Row label={LITE_FOLDER_LABEL} help={needsFolder ? LITE_FOLDER_NEEDED : undefined}>
          <span className={cx('set-path', folder === null && 'muted')} title={folder ? folder : undefined}>
            {liteFolderLine(folder)}
          </span>
          <Button small disabled={running} onClick={() => setPicking(true)}>
            {LITE_FOLDER_PICK_BUTTON}
          </Button>
        </Row>
      )}
      <Row label={LITE_QUALITY_LABEL}>
        <Choice label={LITE_QUALITY_LABEL} value={quality} choices={LITE_QUALITY_CHOICES} disabled={running} onChange={setQuality} />
      </Row>

      <div className="row">
        <Button variant="primary" busy={start.busy} disabled={running || needsFolder} onClick={() => void start.run()}>
          {LITE_START_BUTTON}
        </Button>
        {running && (
          <Button busy={stop.busy} disabled={s?.phase === 'stopping'} onClick={() => void stop.run()}>
            {LITE_STOP_BUTTON}
          </Button>
        )}
      </div>
      <ErrorText>{live.error}</ErrorText>
      <ErrorText>{start.error || stop.error}</ErrorText>

      {running && s && (
        <div className="lite-batch-progress" role="status">
          <ProgressBar
            value={liteBatchPercent(s)}
            indeterminate={s.phase === 'scanning' || s.phase === 'stopping'}
            label="경량 사본 진행률"
          />
          <p className="lite-batch-status">{liteBatchStatusLine(s)}</p>
          {liteBatchCurrentLine(s) !== '' && <p className="muted small">{liteBatchCurrentLine(s)}</p>}
          <p className="muted small">{LITE_RUNNING_NOTE}</p>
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
