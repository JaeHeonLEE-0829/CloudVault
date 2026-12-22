import { useEffect, useState, type ReactNode } from 'react'
import type { MountState } from '../../../shared/types'
import { call } from '../api'
import { useAction } from '../useAction'
import { Button, ErrorText, Modal, cx } from '../ui'
import { connectionNote, connectionText, toggleLabel, toggleShort, winfspMissingText } from './connectionView'

/**
 * The drive-letter connection of the vault screen, in the three places it shows: `line` at the right end of the command
 * row (the letter with its state, and the small button), `problem` under that row (at most one problem text, shortened
 * to a line until it is clicked; null when there is none) and `dialog` (the question before a disconnect that would
 * delay or lose something).
 */
export function useConnection({ winfspInstalled, active, driveMounted }: {
  winfspInstalled: boolean
  active: boolean
  /** What the drive watcher last said: a change of it (connected late at start, rclone back) reads the state again. */
  driveMounted: boolean | undefined
}): {
  line: ReactNode
  problem: ReactNode
  dialog: ReactNode
} {
  const [mount, setMount] = useState<MountState | null>(null)
  // What disconnecting now would delay or lose; the question stays open until it is answered.
  const [warning, setWarning] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)

  const load = useAction(async () => setMount(await call('vault:mountState')))
  const loadRun = load.run
  // Re-check whenever the screen comes back into view: the drive can be
  // connected at start-up or disconnected from outside this window.
  useEffect(() => {
    if (active) void loadRun()
  }, [active, loadRun, driveMounted])

  const toggle = useAction(async () => {
    if (!mount) return
    if (!mount.mounted) {
      setMount(await call('vault:mount'))
      return
    }
    // The main process counts afresh what is still waiting to be uploaded or being copied in.
    const check = await call('vault:unmountCheck')
    if (check.warning) {
      unmountAnyway.clearError()
      setWarning(check.warning)
    } else setMount(await call('vault:unmount'))
  })
  const unmountAnyway = useAction(async () => {
    setMount(await call('vault:unmount'))
    setWarning(null)
  })

  // One problem at a time: the state that could not be read, then the button's error, then the missing WinFsp.
  let problem: string | null = null
  if (!mount && load.error) problem = `연결 상태를 확인하지 못했습니다: ${load.error}`
  else if (toggle.error) problem = toggle.error
  else if (mount && !mount.mounted && !winfspInstalled) problem = winfspMissingText('vault')

  // A new problem starts folded.
  useEffect(() => {
    setExpanded(false)
  }, [problem])

  const line = (
    <div className="conn-line">
      {mount && (
        <span className={cx('conn-state', mount.mounted && 'is-on')} title={connectionNote(mount)}>
          <span className="conn-dot" aria-hidden="true" />
          {connectionText(mount)}
        </span>
      )}
      {mount && (
        <Button
          small
          busy={toggle.busy}
          disabled={!mount.mounted && !winfspInstalled}
          title={toggleLabel(mount.mounted, toggle.busy)}
          aria-label={toggleLabel(mount.mounted, toggle.busy)}
          onClick={() => void toggle.run()}
        >
          {toggleShort(mount.mounted)}
        </Button>
      )}
      {!mount && !load.error && <span className="conn-state">연결 상태를 확인하는 중…</span>}
      {!mount && load.error && (
        <Button small busy={load.busy} onClick={() => void load.run()}>
          다시 시도
        </Button>
      )}
    </div>
  )

  const problemLine =
    problem === null ? null : (
      <button
        type="button"
        className={cx('conn-problem', expanded && 'is-open')}
        title={problem}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {problem}
      </button>
    )

  const dialog =
    active && warning ? (
      <Modal
        title="연결 해제"
        onClose={() => {
          if (!unmountAnyway.busy) setWarning(null)
        }}
      >
        {warning.split('\n').map((text) => (
          <p key={text}>{text}</p>
        ))}
        <div className="row">
          <Button variant="danger" busy={unmountAnyway.busy} onClick={() => void unmountAnyway.run()}>
            그래도 해제
          </Button>
          <Button data-autofocus disabled={unmountAnyway.busy} onClick={() => setWarning(null)}>
            취소
          </Button>
        </div>
        <ErrorText>{unmountAnyway.error}</ErrorText>
      </Modal>
    ) : null

  return { line, problem: problemLine, dialog }
}
