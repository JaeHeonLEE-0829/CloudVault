// 문제 해결 (v13.4 S4): the start check's list, the repair buttons, backups and the way back from them, the safe-mode
// switch and the diagnostics file. It lives in the settings area (the settings pane shows it instead of the settings, and
// the side menu lists it under 설정). All rules and wording: safetyView.ts. Every call is a `safety:*` channel of main.
import { useRef, useState } from 'react'
import type { CheckLine, SafetyState } from '../../../shared/safety'
import type { TransferState, XDriveState } from '../../../shared/types'
import { call } from '../api'
import { useCanRun } from '../useCanRun'
import type { Live } from '../useLive'
import { Badge, Button, ErrorText, Notice, OkText, Screen } from '../ui'
import { useSearchStatus } from '../searchStatus'
import { indexLine } from './searchView'
import { Row, ThumbRow } from './SettingsScreen'
import RestorePanel from './RestorePanel'
import { ConfirmButton, useDoer } from './SafetyParts'
import {
  BACK_TO_SETTINGS,
  DRIVE_CHECK_HINT,
  DRIVE_CHECK_LABEL,
  HELD_TEXT,
  RECHECK_BUTTON,
  RESTARTING,
  SAFE_BODY,
  SAFE_LEAVE,
  SAFE_REASON_TEXT,
  SAFE_TITLE,
  TOOL_BACKUP,
  TOOL_DIAGNOSTICS,
  TOOL_NORMAL,
  TOOL_REBUILD_INDEX,
  TOOL_RECONNECT,
  TOOL_RESTART_RCLONE,
  TOOL_RESTORE,
  TOOL_SAFE,
  TROUBLE_LEAD,
  TROUBLE_TITLE,
  VERDICT_TEXT,
  backupLine,
  checkDoneText,
  checkSummary,
  disabledReason,
  heldLine,
  lastCheckText,
  orderedLines,
  repairPlan,
  resumeResult,
  setTitle,
  verdictTone,
  type CanRunMap
} from './safetyView'

type Props = {
  safety: Live<SafetyState>
  transfers: TransferState | null
  xdrive: XDriveState | null
  /** True while this part is the one on display. */
  active: boolean
  onBack: () => void
  goTransfers: () => void
  goBin: () => void
}

export default function TroubleshootScreen({ safety, transfers, xdrive, active, onBack, goTransfers, goBin }: Props) {
  const s = safety.state
  const can = useCanRun(active, transfers, xdrive)
  const [restoreOpen, setRestoreOpen] = useState(false)
  const [restoreVersion, setRestoreVersion] = useState(0)
  const restoreRef = useRef<HTMLDivElement>(null)

  const openRestore = (): void => {
    setRestoreOpen(true)
    setTimeout(() => restoreRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 50)
  }

  return (
    <Screen
      title={TROUBLE_TITLE}
      lead={TROUBLE_LEAD}
      actions={
        <Button small onClick={onBack}>
          {BACK_TO_SETTINGS}
        </Button>
      }
    >
      {s === null ? (
        <ErrorText>{safety.error ?? '상태를 불러오는 중입니다…'}</ErrorText>
      ) : (
        <>
          {s.safeMode.on && <SafeModeCard s={s} safety={safety} can={can.map} refresh={can.refresh} />}
          <CheckCard
            s={s}
            safety={safety}
            can={can.map}
            refresh={can.refresh}
            goTransfers={goTransfers}
            goBin={goBin}
            openRestore={openRestore}
            onBackup={() => setRestoreVersion((v) => v + 1)}
          />
          <ToolsCard active={active} can={can.map} refresh={can.refresh} />
          <section className="card">
            <h2>백업과 되돌리기</h2>
            <BackupRows
              s={s}
              safety={safety}
              can={can.map}
              refresh={can.refresh}
              restoreOpen={restoreOpen}
              openRestore={openRestore}
              onBackup={() => setRestoreVersion((v) => v + 1)}
            />
            <div ref={restoreRef}>
              {restoreOpen && (
                <RestorePanel reason={disabledReason(can.map, 'restore')} version={restoreVersion} onClose={() => setRestoreOpen(false)} />
              )}
            </div>
          </section>
          <RestartCard s={s} can={can.map} refresh={can.refresh} />
          <DiagnosticsCard />
        </>
      )}
    </Screen>
  )
}

// ---------------------------------------------------------------------------
// safe mode
// ---------------------------------------------------------------------------

function SafeModeCard({ s, safety, can, refresh }: { s: SafetyState; safety: Live<SafetyState>; can: CanRunMap; refresh: () => Promise<void> }) {
  const doer = useDoer(() => void refresh())
  const [restarting, setRestarting] = useState(false)
  if (!s.safeMode.on) return null
  return (
    <Notice
      tone="warn"
      title={SAFE_TITLE}
      action={
        restarting ? undefined : (
          <ConfirmButton
            variant="primary"
            label={SAFE_LEAVE}
            confirm={TOOL_NORMAL.confirm}
            reason={disabledReason(can, 'restart-app')}
            busy={doer.running === 'leave'}
            onRun={() =>
              void doer.perform('leave', async () => {
                await call('safety:restart', { mode: 'normal' })
                setRestarting(true)
              })
            }
          />
        )
      }
    >
      <p>{SAFE_REASON_TEXT[s.safeMode.reason]}</p>
      <p className="muted small">{SAFE_BODY}</p>
      {restarting && <OkText>{RESTARTING}</OkText>}
      {s.held.length > 0 && (
        <ul className="ts-held">
          {s.held.map((w) => (
            <li key={w}>
              <span>{heldLine(w)}</span>
              <Button
                small
                busy={doer.running === `held-${w}`}
                disabled={doer.running !== null}
                onClick={() => void doer.perform(`held-${w}`, async () => safety.set(await call('safety:startHeld', { what: w })))}
              >
                {HELD_TEXT[w].start}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorText>{doer.error}</ErrorText>
    </Notice>
  )
}

// ---------------------------------------------------------------------------
// the start check
// ---------------------------------------------------------------------------

function CheckCard({
  s,
  safety,
  can,
  refresh,
  goTransfers,
  goBin,
  openRestore,
  onBackup
}: {
  s: SafetyState
  safety: Live<SafetyState>
  can: CanRunMap
  refresh: () => Promise<void>
  goTransfers: () => void
  goBin: () => void
  openRestore: () => void
  onBackup: () => void
}) {
  const [withDrive, setWithDrive] = useState(false)
  const doer = useDoer(() => void refresh())
  const summary = checkSummary(s.check)

  const recheck = (): void =>
    void doer.perform('check', async () => {
      const report = await call('safety:check', { drive: withDrive })
      void safety.reload()
      return checkDoneText(report)
    })

  const repair = (line: CheckLine): void => {
    const r = line.repair
    if (!r) return
    const plan = repairPlan(r)
    // After a repair: the check is run again so that the list shows what is now.
    const again = async (): Promise<void> => {
      await call('safety:check', { drive: false }).catch(() => undefined)
      await safety.reload()
    }
    switch (plan.kind) {
      case 'heal':
        void doer.perform(line.id, async () => {
          await call('safety:heal', { file: r.file ?? '' })
          return RESTARTING
        })
        return
      case 'open-restore':
        openRestore()
        return
      case 'backup':
        void doer.perform(line.id, async () => {
          const v = await call('safety:backupNow')
          onBackup()
          await again()
          return `백업을 만들었습니다: ${setTitle(v)}`
        })
        return
      case 'reconnect':
        void doer.perform(line.id, async () => {
          await call('safety:reconnectDrive')
          await again()
          return '드라이브를 다시 연결했습니다.'
        })
        return
      case 'restart-rclone':
        void doer.perform(line.id, async () => {
          await call('safety:restartRclone')
          await again()
          return 'rclone 을 다시 시작했습니다.'
        })
        return
      case 'resume-move':
        void doer.perform(line.id, async () => {
          const target = s.move?.target ?? ''
          const res = await call('safety:resumeMove')
          await again()
          return resumeResult(res, target).text
        })
        return
      case 'go-transfers':
        goTransfers()
        return
      case 'go-bin':
        goBin()
        return
      case 'recovery-kit':
        void doer.perform(line.id, async () => {
          const res = await call('setup:exportRecoveryKit')
          if (res.saved) await again()
          return res.saved ? '복구 키트를 저장했습니다.' : undefined
        })
        return
      case 'start-held':
        void doer.perform(line.id, async () => {
          if (r.what) safety.set(await call('safety:startHeld', { what: r.what }))
        })
        return
      case 'restart-normal':
        void doer.perform(line.id, async () => {
          await call('safety:restart', { mode: 'normal' })
          return RESTARTING
        })
        return
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>점검 결과</h2>
        <Badge tone={summary.tone}>{summary.text}</Badge>
      </div>

      {s.check === null ? (
        <p className="muted">{summary.text}</p>
      ) : (
        <ul className="ts-lines">
          {orderedLines(s.check.lines).map((l) => {
            const plan = l.repair ? repairPlan(l.repair) : null
            return (
              <li key={l.id} className="ts-line">
                <Badge tone={verdictTone(l.verdict)}>{VERDICT_TEXT[l.verdict]}</Badge>
                <span className="ts-line-text">{l.text}</span>
                {l.repair && plan && (
                  <ConfirmButton
                    small
                    label={l.repair.label}
                    confirm={plan.confirm}
                    reason={disabledReason(can, plan.guard)}
                    busy={doer.running === l.id}
                    disabled={doer.running !== null}
                    onRun={() => repair(l)}
                  />
                )}
              </li>
            )
          })}
        </ul>
      )}

      <div className="ts-recheck">
        <Button busy={doer.running === 'check'} disabled={doer.running !== null} onClick={recheck}>
          {RECHECK_BUTTON}
        </Button>
        <label className="check">
          <input type="checkbox" checked={withDrive} onChange={(e) => setWithDrive(e.target.checked)} />
          <span>{DRIVE_CHECK_LABEL}</span>
        </label>
      </div>
      <p className="field-hint">
        {withDrive ? `${DRIVE_CHECK_HINT} ` : ''}
        {lastCheckText(s.check)}
      </p>
      <ErrorText>{doer.error}</ErrorText>
      <OkText>{doer.note?.text}</OkText>
    </section>
  )
}

// ---------------------------------------------------------------------------
// the repair buttons
// ---------------------------------------------------------------------------

function ToolsCard({ active, can, refresh }: { active: boolean; can: CanRunMap; refresh: () => Promise<void> }) {
  const doer = useDoer(() => void refresh())
  const index = useSearchStatus()
  const building = index.state?.state === 'building'
  return (
    <section className="card">
      <h2>고치기</h2>
      <Row label={TOOL_RECONNECT.label} help={TOOL_RECONNECT.help}>
        <ConfirmButton
          label={TOOL_RECONNECT.label}
          confirm={TOOL_RECONNECT.confirm}
          reason={disabledReason(can, TOOL_RECONNECT.guard)}
          busy={doer.running === 'reconnect'}
          disabled={doer.running !== null}
          onRun={() =>
            void doer.perform('reconnect', async () => {
              await call('safety:reconnectDrive')
              return TOOL_RECONNECT.done
            })
          }
        />
      </Row>
      <Row label={TOOL_RESTART_RCLONE.label} help={TOOL_RESTART_RCLONE.help}>
        <ConfirmButton
          label={TOOL_RESTART_RCLONE.label}
          confirm={TOOL_RESTART_RCLONE.confirm}
          reason={disabledReason(can, TOOL_RESTART_RCLONE.guard)}
          busy={doer.running === 'rclone'}
          disabled={doer.running !== null}
          onRun={() =>
            void doer.perform('rclone', async () => {
              await call('safety:restartRclone')
              return TOOL_RESTART_RCLONE.done
            })
          }
        />
      </Row>
      <Row label={TOOL_REBUILD_INDEX.label} help={TOOL_REBUILD_INDEX.help}>
        <span className="set-path">{indexLine(index.state)}</span>
        <Button
          small
          busy={doer.running === 'index'}
          disabled={building || doer.running !== null}
          onClick={() =>
            void doer.perform('index', async () => {
              index.set(await call('safety:rebuildIndex'))
              return TOOL_REBUILD_INDEX.done
            })
          }
        >
          {TOOL_REBUILD_INDEX.label}
        </Button>
      </Row>
      <ThumbRow active={active} />
      <ErrorText>{doer.error}</ErrorText>
      <OkText>{doer.note?.text}</OkText>
    </section>
  )
}

// ---------------------------------------------------------------------------
// backups
// ---------------------------------------------------------------------------

function BackupRows({
  s,
  safety,
  can,
  refresh,
  restoreOpen,
  openRestore,
  onBackup
}: {
  s: SafetyState
  safety: Live<SafetyState>
  can: CanRunMap
  refresh: () => Promise<void>
  restoreOpen: boolean
  openRestore: () => void
  onBackup: () => void
}) {
  const doer = useDoer(() => void refresh())
  return (
    <>
      <Row label={TOOL_BACKUP.label} help={TOOL_BACKUP.help}>
        <span className="set-path">{backupLine(s.backups)}</span>
        <Button
          small
          busy={doer.running === 'backup'}
          disabled={doer.running !== null}
          onClick={() =>
            void doer.perform('backup', async () => {
              const v = await call('safety:backupNow')
              onBackup()
              void safety.reload()
              return `백업을 만들었습니다: ${setTitle(v)}`
            })
          }
        >
          {TOOL_BACKUP.label}
        </Button>
      </Row>
      <Row label={TOOL_RESTORE.label} help={TOOL_RESTORE.help}>
        <Button small disabled={restoreOpen || s.backups.count === 0} onClick={openRestore}>
          {TOOL_RESTORE.label}
        </Button>
        {s.backups.count === 0 && <span className="field-hint ts-reason">아직 백업이 없습니다.</span>}
      </Row>
      <ErrorText>{doer.error}</ErrorText>
      <OkText>{doer.note?.text}</OkText>
      {/* can is read by the restore panel through the parent; kept here so a busy restore is explained at its button too */}
      {disabledReason(can, 'restore') && !restoreOpen && <p className="field-hint">{disabledReason(can, 'restore')}</p>}
    </>
  )
}

// ---------------------------------------------------------------------------
// restart
// ---------------------------------------------------------------------------

function RestartCard({ s, can, refresh }: { s: SafetyState; can: CanRunMap; refresh: () => Promise<void> }) {
  const doer = useDoer(() => void refresh())
  const [restarting, setRestarting] = useState(false)
  const tool = s.safeMode.on ? TOOL_NORMAL : TOOL_SAFE
  return (
    <section className="card">
      <h2>다시 시작</h2>
      <Row label={tool.label} help={tool.help}>
        {restarting ? (
          <OkText>{RESTARTING}</OkText>
        ) : (
          <ConfirmButton
            label={tool.label}
            confirm={tool.confirm}
            reason={disabledReason(can, 'restart-app')}
            busy={doer.running === 'restart'}
            onRun={() =>
              void doer.perform('restart', async () => {
                await call('safety:restart', { mode: s.safeMode.on ? 'normal' : 'safe' })
                setRestarting(true)
              })
            }
          />
        )}
      </Row>
      <ErrorText>{doer.error}</ErrorText>
    </section>
  )
}

// ---------------------------------------------------------------------------
// diagnostics
// ---------------------------------------------------------------------------

function DiagnosticsCard() {
  const doer = useDoer()
  const [rcloneLog, setRcloneLog] = useState(false)
  return (
    <section className="card">
      <h2>{TOOL_DIAGNOSTICS.label}</h2>
      <Row label={TOOL_DIAGNOSTICS.label} help={TOOL_DIAGNOSTICS.help}>
        <div className="ts-stack">
          <label className="check">
            <input type="checkbox" checked={rcloneLog} onChange={(e) => setRcloneLog(e.target.checked)} />
            <span>{TOOL_DIAGNOSTICS.rcloneLog}</span>
          </label>
          {rcloneLog && <span className="field-hint">{TOOL_DIAGNOSTICS.rcloneLogHint}</span>}
          <span>
            <Button
              small
              busy={doer.running === 'save'}
              onClick={() =>
                void doer.perform('save', async () => {
                  const r = await call('safety:saveDiagnostics', { rcloneLog })
                  return r.saved ? TOOL_DIAGNOSTICS.saved : undefined
                })
              }
            >
              {TOOL_DIAGNOSTICS.label}
            </Button>
          </span>
        </div>
      </Row>
      <ErrorText>{doer.error}</ErrorText>
      <OkText>{doer.note?.text}</OkText>
    </section>
  )
}
