import { useCallback, useEffect, useRef, useState } from 'react'
import type { Events, MigrationState, SetupStatus, TransferState } from '../../shared/types'
import { call, subscribe } from './api'
import { errorMessage, useAction } from './useAction'
import { useLive } from './useLive'
import { Button, ErrorText, cx } from './ui'
import { SubscriptionBanner } from './subscription'
import SetupScreen from './screens/SetupScreen'
import MigrationScreen from './screens/MigrationScreen'
import VerifyScreen from './screens/VerifyScreen'
import VaultScreen from './screens/VaultScreen'
import TransfersScreen from './screens/TransfersScreen'
import { navNote as transfersNote } from './screens/transferView'

type ScreenId = Events['app:navigate']['screen']

const SCREENS: { id: ScreenId; label: string; hint: string }[] = [
  { id: 'setup', label: '연결 설정', hint: 'MEGA · Google Drive 로그인' },
  { id: 'migration', label: '이전', hint: 'MEGA에서 Google Drive로' },
  { id: 'verify', label: '검증', hint: '빠짐없이 옮겨졌는지 확인' },
  { id: 'vault', label: '보관함', hint: '암호화 보관함 사용' },
  { id: 'transfers', label: '전송', hint: '올리기 · 내려받기 목록' }
]

// Stable loaders for useLive.
const getMigration = (): Promise<MigrationState> => call('migration:get')
const getSubscription = () => call('sub:get')
const getBackup = () => call('backup:get')
const getTransfers = (): Promise<TransferState> => call('transfer:get')

function setupSteps(s: SetupStatus): boolean[] {
  return [s.hasSource, s.hasDrive, s.hasVault, s.recoveryKitSaved]
}

/** Something is queued, running or paused: the user most likely opened the window to look at it. */
function migrationInProgress(m: MigrationState | null): boolean {
  if (!m) return false
  if (m.phase === 'running' || m.phase === 'waiting-quota' || m.phase === 'paused') return true
  return m.items.some((i) => i.status !== 'done')
}

export default function App() {
  const [screen, setScreen] = useState<ScreenId>('setup')
  // Screens mount on first visit and then stay mounted (hidden), so a half-typed
  // form, an expanded folder tree or a pending Google login survives switching tabs.
  const [visited, setVisited] = useState<ReadonlySet<ScreenId>>(() => new Set<ScreenId>(['setup']))
  const userNavigated = useRef(false)
  const openingScreenChosen = useRef(false)

  const [status, setStatus] = useState<SetupStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)

  const migration = useLive('migration:update', getMigration)
  const subscription = useLive('sub:update', getSubscription)
  const backup = useLive('backup:update', getBackup)
  // Kept here, not in the transfers screen: the menu note needs it before that screen is first opened.
  const transfers = useLive('transfer:update', getTransfers)

  const show = useCallback((id: ScreenId) => {
    setScreen(id)
    setVisited((v) => (v.has(id) ? v : new Set(v).add(id)))
  }, [])

  const navigate = useCallback(
    (id: ScreenId) => {
      userNavigated.current = true
      show(id)
    },
    [show]
  )

  const reloadStatus = useCallback(async (): Promise<SetupStatus | null> => {
    setStatusLoading(true)
    try {
      const s = await call('setup:status')
      setStatus(s)
      setStatusError(null)
      return s
    } catch (e) {
      setStatusError(errorMessage(e))
      return null
    } finally {
      setStatusLoading(false)
    }
  }, [])

  useEffect(() => {
    void reloadStatus()
  }, [reloadStatus])

  // The tray menu and clicked notifications ask for a screen. It counts as the user's choice: the opening
  // screen below must not replace it.
  useEffect(
    () =>
      subscribe('app:navigate', ({ screen: id }) => {
        if (SCREENS.some((s) => s.id === id)) navigate(id)
      }),
    [navigate]
  )

  // Once, when both first answers are in: setup unfinished -> stay on setup,
  // otherwise open where the user's attention is most likely needed.
  useEffect(() => {
    if (openingScreenChosen.current || !status || !migration.settled) return
    openingScreenChosen.current = true
    if (userNavigated.current || !setupSteps(status).every(Boolean)) return
    show(migrationInProgress(migration.state) ? 'migration' : 'vault')
  }, [status, migration.settled, migration.state, show])

  // Dropping a file anywhere outside the upload area must not make the window navigate to it.
  useEffect(() => {
    const block = (e: DragEvent): void => {
      e.preventDefault()
      const overDropZone = e.target instanceof Element && e.target.closest('[data-dropzone]') !== null
      if (!overDropZone && e.dataTransfer) e.dataTransfer.dropEffect = 'none'
    }
    window.addEventListener('dragover', block)
    window.addEventListener('drop', block)
    return () => {
      window.removeEventListener('dragover', block)
      window.removeEventListener('drop', block)
    }
  }, [])

  const openLog = useAction(() => call('app:openLog'))

  const navNote = (id: ScreenId): { text: string; tone: 'ok' | 'warn' | 'info' | 'neutral' } | null => {
    if (id === 'setup' && status) {
      const steps = setupSteps(status)
      const done = steps.filter(Boolean).length
      return done === steps.length ? { text: '완료', tone: 'ok' } : { text: `${done}/${steps.length}`, tone: 'warn' }
    }
    const m = migration.state
    if (id === 'migration' && m) {
      if (m.phase === 'running') return { text: '진행 중', tone: 'info' }
      if (m.phase === 'waiting-quota') return { text: '한도 대기', tone: 'warn' }
      if (m.phase === 'paused') return { text: '일시정지', tone: 'neutral' }
      if (m.items.some((i) => i.status === 'error')) return { text: '실패 있음', tone: 'warn' }
      if (m.phase === 'finished') return { text: '완료', tone: 'ok' }
    }
    if (id === 'transfers') return transfersNote(transfers.state)
    return null
  }

  const goSetup = useCallback(() => navigate('setup'), [navigate])
  const goTransfers = useCallback(() => navigate('transfers'), [navigate])

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <div className="brand-name">CloudVault</div>
            <div className="brand-sub">암호화 보관함</div>
          </div>
        </div>

        <nav className="nav" aria-label="화면 이동">
          {SCREENS.map((s) => {
            const note = navNote(s.id)
            return (
              <button
                key={s.id}
                type="button"
                className={cx('nav-item', screen === s.id && 'is-active')}
                aria-current={screen === s.id ? 'page' : undefined}
                onClick={() => navigate(s.id)}
              >
                <span className="nav-text">
                  <span className="nav-label">{s.label}</span>
                  <span className="nav-hint">{s.hint}</span>
                </span>
                {note && <span className={cx('nav-note', `tone-${note.tone}`)}>{note.text}</span>}
              </button>
            )
          })}
        </nav>

        <div className="sidebar-foot">
          <Button variant="link" busy={openLog.busy} onClick={() => void openLog.run()}>
            로그 열기
          </Button>
          <p className="sidebar-foot-hint">문제가 생기면 이 기록을 확인하세요.</p>
          <ErrorText>{openLog.error}</ErrorText>
        </div>
      </aside>

      <main className="main">
        <SubscriptionBanner sub={subscription} backup={backup} />

        {visited.has('setup') && (
          <div className="pane" hidden={screen !== 'setup'}>
            <SetupScreen status={status} loading={statusLoading} error={statusError} reload={reloadStatus} />
          </div>
        )}
        {visited.has('migration') && (
          <div className="pane" hidden={screen !== 'migration'}>
            <MigrationScreen
              status={status}
              statusError={statusError}
              state={migration.state}
              setState={migration.set}
              loadError={migration.error}
              reload={migration.reload}
              goSetup={goSetup}
            />
          </div>
        )}
        {visited.has('verify') && (
          <div className="pane" hidden={screen !== 'verify'}>
            <VerifyScreen status={status} statusError={statusError} goSetup={goSetup} />
          </div>
        )}
        {visited.has('vault') && (
          <div className="pane" hidden={screen !== 'vault'}>
            <VaultScreen
              status={status}
              statusError={statusError}
              goSetup={goSetup}
              active={screen === 'vault'}
              subscription={subscription}
              backup={backup}
              setTransfers={transfers.set}
              goTransfers={goTransfers}
            />
          </div>
        )}
        {visited.has('transfers') && (
          <div className="pane" hidden={screen !== 'transfers'}>
            <TransfersScreen live={transfers} active={screen === 'transfers'} />
          </div>
        )}
      </main>
    </div>
  )
}
