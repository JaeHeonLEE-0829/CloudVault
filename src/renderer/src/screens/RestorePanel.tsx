// 백업에서 되돌리기: the list of backup sets (date, reason, what differs from now in plain words), all or some files, the
// separate off-by-default box for rclone.conf, then one question and main's restart. Pure rules: safetyView.ts.
import { useEffect, useState } from 'react'
import type { BackupSetView } from '../../../shared/safety'
import { call } from '../api'
import { Button, ErrorText, Loading } from '../ui'
import { errorMessage } from '../useAction'
import { ConfirmButton } from './SafetyParts'
import {
  BAD_COPY_NOTE,
  PICK_ALL,
  PICK_NONE,
  RCLONE_CONF_LABEL,
  RCLONE_CONF_WARNING,
  RESTARTING,
  RESTORE_BUTTON,
  RESTORE_CLOSE,
  RESTORE_CONFIRM,
  RESTORE_LEAD,
  RESTORE_NONE,
  RESTORE_TITLE,
  RESTORE_WORK_NOTE,
  canRestore,
  confRow,
  defaultPick,
  fileChange,
  hasWorkFile,
  pickAll,
  restoreArgs,
  setSummary,
  setTitle,
  stateRows
} from './safetyView'

type Props = {
  /** Main's sentence when a restore (it restarts the app) would cut a transfer short now; null when it may run. */
  reason: string | null
  onClose: () => void
  /** Bumped by the parent after a new set was made, so the list is read again. */
  version: number
}

export default function RestorePanel({ reason, onClose, version }: Props) {
  const [sets, setSets] = useState<BackupSetView[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [conf, setConf] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [restarting, setRestarting] = useState(false)

  useEffect(() => {
    let stale = false
    setLoadError(null)
    call('safety:backups').then(
      (list) => {
        if (stale) return
        setSets(list)
        setChosen((c) => (c !== null && list.some((x) => x.id === c) ? c : (list[0]?.id ?? null)))
      },
      (e) => {
        if (!stale) setLoadError(errorMessage(e))
      }
    )
    return () => {
      stale = true
    }
  }, [version])

  const set = sets?.find((x) => x.id === chosen) ?? null
  // Opening a set ticks what differs and can be read, but never the work files (review M2); rclone.conf starts unticked, always.
  useEffect(() => {
    setPicked(set ? defaultPick(set) : [])
    setConf(false)
    setError(null)
  }, [set?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (name: string, on: boolean): void => setPicked((p) => (on ? [...new Set([...p, name])] : p.filter((n) => n !== name)))

  const restore = async (): Promise<void> => {
    if (!set || busy) return
    setBusy(true)
    setError(null)
    try {
      await call('safety:restore', restoreArgs(set, picked, conf))
      // Main restarts the app by itself; what was asked for is applied at that start.
      setRestarting(true)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const cRow = set ? confRow(set) : null

  return (
    <div className="ts-restore" aria-label={RESTORE_TITLE}>
      <div className="card-head">
        <h3>{RESTORE_TITLE}</h3>
        <Button small onClick={onClose}>
          {RESTORE_CLOSE}
        </Button>
      </div>
      <p className="muted small">{RESTORE_LEAD}</p>
      <ErrorText>{loadError}</ErrorText>
      {sets === null && !loadError && <Loading />}
      {sets !== null && sets.length === 0 && <p className="muted">{RESTORE_NONE}</p>}

      {sets !== null && sets.length > 0 && (
        <div className="ts-sets" role="radiogroup" aria-label="백업 고르기">
          {sets.map((x) => (
            <label key={x.id} className={x.id === chosen ? 'ts-set is-on' : 'ts-set'}>
              <input type="radio" name="backup-set" checked={x.id === chosen} onChange={() => setChosen(x.id)} />
              <span className="ts-set-text">
                <strong>{setTitle(x)}</strong>
                <span className="muted small">{setSummary(x)}</span>
              </span>
            </label>
          ))}
        </div>
      )}

      {set && (
        <div className="ts-files">
          <div className="row">
            <span className="field-label">되돌릴 파일</span>
            <Button small onClick={() => setPicked(pickAll(set))}>
              {PICK_ALL}
            </Button>
            <Button small onClick={() => setPicked([])}>
              {PICK_NONE}
            </Button>
          </div>
          <ul className="ts-file-list">
            {stateRows(set).map((f) => (
              <li key={f.name}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={f.parsed && picked.includes(f.name)}
                    disabled={!f.parsed}
                    onChange={(e) => toggle(f.name, e.target.checked)}
                  />
                  <span>
                    {f.label} <span className="muted small">{fileChange(f)}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {hasWorkFile(set) && <p className="field-hint">{RESTORE_WORK_NOTE}</p>}
          {!set.allParsed && <p className="muted small">{BAD_COPY_NOTE}</p>}

          {cRow && (
            <div className="ts-conf">
              <label className="check">
                <input type="checkbox" checked={conf} disabled={!cRow.parsed} onChange={(e) => setConf(e.target.checked)} />
                <span>{RCLONE_CONF_LABEL}</span>
              </label>
              <p className="field-hint">{RCLONE_CONF_WARNING}</p>
            </div>
          )}

          {restarting ? (
            <p className="msg msg-ok" role="status">
              {RESTARTING}
            </p>
          ) : (
            <ConfirmButton
              variant="primary"
              label={RESTORE_BUTTON}
              confirm={RESTORE_CONFIRM}
              reason={reason}
              busy={busy}
              disabled={!canRestore(picked, conf)}
              onRun={() => void restore()}
            />
          )}
          <ErrorText>{error}</ErrorText>
        </div>
      )}
    </div>
  )
}
