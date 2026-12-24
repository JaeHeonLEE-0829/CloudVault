import { useCallback, useEffect, useRef, useState } from 'react'
import type { MigrationState, SetupStatus, ExtractJob, TransferState, VaultJob, XDriveState } from '../../shared/types'
import type { SafetyState } from '../../shared/safety'
import { call, subscribe } from './api'
import { errorMessage, useAction } from './useAction'
import { useLive } from './useLive'
import { ChevronIcon, ErrorText, cx, useNoDropNavigation } from './ui'
import { Icon, type IconName } from './icons'
import { SubscriptionBanner } from './subscription'
import SetupScreen from './screens/SetupScreen'
import MegaScreen from './screens/MegaScreen'
import MigrationScreen from './screens/MigrationScreen'
import VerifyScreen from './screens/VerifyScreen'
import VaultScreen from './screens/VaultScreen'
import TransfersScreen from './screens/TransfersScreen'
import SettingsScreen from './screens/SettingsScreen'
import TroubleshootScreen from './screens/TroubleshootScreen'
import SafetyBanner from './screens/SafetyBanner'
import { checkSummary, navNote as safetyNote } from './screens/safetyView'
import { navNote as transfersNote } from './screens/transferView'
import {
  MAIN_SCREENS,
  MIGRATION_GROUP,
  MIGRATION_GROUP_ID,
  MIGRATION_SCREENS,
  VAULT_CHILDREN,
  dailySetupSteps,
  groupHead,
  migrationBadge,
  migrationFinishedOn,
  navMarked,
  openingScreen,
  SETTINGS_CHILD,
  settingsMarked,
  type ScreenId,
  type SettingsPart,
  type VaultView
} from './nav'

const SCREENS = [...MAIN_SCREENS, ...MIGRATION_SCREENS]
/** v13.16: one icon and one line per entry of the side menu; what each is for is its tooltip. */
const NAV_ICON: Record<ScreenId, IconName> = { vault: 'folder', transfers: 'sort', setup: 'link', settings: 'settings', mega: 'user', migration: 'move', verify: 'check' }
const VAULT_CHILD_ICON: Record<Exclude<VaultView, 'files'>, IconName> = { favorites: 'star', hidden: 'hide', bin: 'trash' }
const LOG_HINT = '문제가 생기면 이 기록을 확인하세요.'
const GROUP_KEY = 'cloudvault.migrationGroupOpen'

/** What the user last chose for the migration group ('1' open, '0' folded); null when never chosen. */
function readGroupChoice(): boolean | null {
  try {
    const v = localStorage.getItem(GROUP_KEY)
    return v === '1' ? true : v === '0' ? false : null
  } catch {
    return null
  }
}

// Stable loaders for useLive.
const getMigration = (): Promise<MigrationState> => call('migration:get')
const getSubscription = () => call('sub:get')
const getBackup = () => call('backup:get')
const getTransfers = (): Promise<TransferState> => call('transfer:get')
const getXDrive = (): Promise<XDriveState> => call('xdrive:get')
const getJobs = (): Promise<VaultJob[]> => call('vault:jobs')
const getExtractJobs = (): Promise<ExtractJob[]> => call('archive:jobs')
const getSafety = (): Promise<SafetyState> => call('safety:state')

export default function App() {
  const [screen, setScreen] = useState<ScreenId>('setup')
  // Screens mount on first visit and then stay mounted (hidden), so a half-typed
  // form, an expanded folder tree or a pending Google login survives switching tabs.
  const [visited, setVisited] = useState<ReadonlySet<ScreenId>>(() => new Set<ScreenId>(['setup']))
  const userNavigated = useRef(false)
  const openingScreenChosen = useRef(false)
  const [groupChoice, setGroupChoice] = useState<boolean | null>(readGroupChoice)
  // The vault screen's views (v13): what the side menu last asked it to show, and what it shows now.
  const [vaultAsk, setVaultAsk] = useState<{ want: VaultView; n: number; folder?: string; select?: string[]; noneLanded?: true }>({ want: 'files', n: 0 })
  const [vaultView, setVaultView] = useState<VaultView>('files')
  // The settings pane's part (v13.4): the settings, or 문제 해결 under them.
  const [settingsPart, setSettingsPart] = useState<SettingsPart>('main')

  const [status, setStatus] = useState<SetupStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)

  const migration = useLive('migration:update', getMigration)
  const subscription = useLive('sub:update', getSubscription)
  const backup = useLive('backup:update', getBackup)
  // Kept here, not in the transfers screen: the menu note needs it before that screen is first opened.
  const transfers = useLive('transfer:update', getTransfers)
  // The vault's moves and merges (v13.6), shown in the transfer list: kept here for the menu note, like `transfers`.
  const jobs = useLive('vault:jobs', getJobs)
  // The archives being extracted (v13.7): kept here too, for the menu note and both lists.
  const extract = useLive('archive:jobs', getExtractJobs)
  // What X: is doing. Kept here too: the vault screen needs it beside the transfers screen.
  const xdrive = useLive('xdrive:update', getXDrive)
  // The safety nets' state (v13.4): the start check, safe mode, disk, a cut-off move, notices.
  const safety = useLive('safety:changed', getSafety)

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
      subscribe('app:navigate', ({ screen: id, folder, select, noneLanded }) => {
        // v13.8: the vault screen at a given folder (the transfer rows' 앱에서 열기); v13.11: with what the row put there selected.
        if (id === 'vault' && folder !== undefined) setVaultAsk((a) => ({ want: 'files', n: a.n + 1, folder, ...(select && select.length > 0 ? { select } : {}), ...(noneLanded ? { noneLanded } : {}) }))
        if (SCREENS.some((s) => s.id === id)) navigate(id)
      }),
    [navigate]
  )

  // Safe mode, the fallback page's [문제 해결] and the tray ask for the troubleshooting part: go there once, then say so.
  const wantTrouble = safety.state?.startScreen === 'troubleshoot'
  const setSafety = safety.set
  useEffect(() => {
    if (!wantTrouble) return
    userNavigated.current = true
    setSettingsPart('troubleshoot')
    show('settings')
    void call('safety:startScreenSeen').then(setSafety, () => undefined)
  }, [wantTrouble, show, setSafety])

  // Once, when both first answers are in: open where the user's attention is most likely needed.
  // A later change of state must not move the user off the screen they are on.
  useEffect(() => {
    if (openingScreenChosen.current || !status || !migration.settled) return
    openingScreenChosen.current = true
    if (userNavigated.current) return
    show(openingScreen(status, migration.state))
  }, [status, migration.settled, migration.state, show])

  // Dropping a file anywhere outside the upload area must not make the window navigate to it.
  useNoDropNavigation()

  const openLog = useAction(() => call('app:openLog'))

  const navNote = (id: ScreenId): { text: string; tone: 'ok' | 'warn' | 'info' | 'neutral' } | null => {
    if (id === 'setup' && status) {
      const steps = dailySetupSteps(status)
      const done = steps.filter(Boolean).length
      return done === steps.length ? { text: '완료', tone: 'ok' } : { text: `${done}/${steps.length}`, tone: 'warn' }
    }
    if (id === 'transfers') return transfersNote(transfers.state, jobs.state ?? [], extract.state ?? [])
    return null
  }

  const goSetup = useCallback(() => navigate('setup'), [navigate])
  const goMega = useCallback(() => navigate('mega'), [navigate])
  const goTransfers = useCallback(() => navigate('transfers'), [navigate])
  const openTroubleshoot = useCallback(() => {
    setSettingsPart('troubleshoot')
    navigate('settings')
  }, [navigate])
  const closeTroubleshoot = useCallback(() => setSettingsPart('main'), [])

  const inGroup = MIGRATION_SCREENS.some((m) => m.id === screen)
  // Standing inside the group keeps it open, whatever was chosen; its head then shows as not pressable.
  const head = groupHead({ inGroup, choice: groupChoice, migration: migration.state })
  const groupOpen = head.open
  const badge = migrationBadge(migration.state)
  const finishedOn = migrationFinishedOn(migration.state)
  const toggleGroup = () => {
    if (head.locked) return
    const next = !groupOpen
    setGroupChoice(next)
    try {
      localStorage.setItem(GROUP_KEY, next ? '1' : '0')
    } catch {
      /* the choice is simply not remembered */
    }
  }

  /** Shows the vault screen with one of its views (its folders, or a view listed under it). */
  const openVault = (want: VaultView): void => {
    setVaultAsk((a) => ({ want, n: a.n + 1 }))
    navigate('vault')
  }

  const navItem = (s: (typeof SCREENS)[number]) => {
    const note = navNote(s.id)
    const marked = s.id === 'settings' ? settingsMarked(screen, settingsPart, 'main') : navMarked(screen, vaultView, { screen: s.id })
    const item = (
      <button
        key={s.id}
        type="button"
        className={cx('nav-item', marked && 'is-active')}
        aria-current={marked ? 'page' : undefined}
        title={s.hint}
        onClick={() => {
          if (s.id === 'vault') openVault('files')
          else {
            if (s.id === 'settings') setSettingsPart('main')
            navigate(s.id)
          }
        }}
      >
        <Icon name={NAV_ICON[s.id]} />
        <span className="nav-label">{s.label}</span>
        {note && <span className={cx('nav-note', `tone-${note.tone}`)}>{note.text}</span>}
      </button>
    )
    if (s.id === 'settings') {
      const on = settingsMarked(screen, settingsPart, SETTINGS_CHILD.part)
      const note = safetyNote(safety.state)
      return (
        <div key={s.id} className="nav-with-children">
          {item}
          <button
            type="button"
            className={cx('nav-item nav-child', on && 'is-active')}
            aria-current={on ? 'page' : undefined}
            title={SETTINGS_CHILD.hint}
            onClick={openTroubleshoot}
          >
            <Icon name="help" />
            <span className="nav-label">{SETTINGS_CHILD.label}</span>
            {note && <span className={cx('nav-note', `tone-${note.tone}`)}>{note.text}</span>}
          </button>
        </div>
      )
    }
    if (s.id !== 'vault') return item
    // The views of the vault screen, one short line each under it.
    return (
      <div key={s.id} className="nav-with-children">
        {item}
        {VAULT_CHILDREN.map((c) => {
          const on = navMarked(screen, vaultView, { screen: 'vault', view: c.view })
          return (
            <button
              key={c.view}
              type="button"
              className={cx('nav-item nav-child', on && 'is-active')}
              aria-current={on ? 'page' : undefined}
              title={c.hint}
              onClick={() => openVault(c.view)}
            >
              <Icon name={VAULT_CHILD_ICON[c.view]} />
              <span className="nav-label">{c.label}</span>
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand" title="암호화 보관함">
          <span className="brand-mark" aria-hidden="true" />
          <div className="brand-name">CloudVault</div>
        </div>

        <nav className="nav" aria-label="화면 이동">
          {MAIN_SCREENS.map(navItem)}

          <div className="nav-divider" role="separator" />
          <button
            type="button"
            className="nav-group-head"
            aria-expanded={groupOpen}
            aria-controls={head.controls}
            aria-disabled={head.locked || undefined}
            title={head.title ?? `${MIGRATION_GROUP.lead}${finishedOn ? ` ${finishedOn} 에 끝났습니다.` : ''}`}
            onClick={toggleGroup}
          >
            <ChevronIcon open={groupOpen} />
            <span className="nav-label">{MIGRATION_GROUP.title}</span>
            {badge && <span className={cx('nav-note', `tone-${badge.tone}`)}>{badge.text}</span>}
          </button>
          {groupOpen && (
            <div id={MIGRATION_GROUP_ID} className="nav-group">
              {MIGRATION_SCREENS.map(navItem)}
            </div>
          )}
        </nav>

        <div className="sidebar-foot">
          <button type="button" className="nav-item" title={LOG_HINT} disabled={openLog.busy} onClick={() => void openLog.run()}>
            <Icon name="log" />
            <span className="nav-label">로그 열기</span>
          </button>
          <ErrorText>{openLog.error}</ErrorText>
        </div>
      </aside>

      <main className="main">
        {/* v13.16: the window has no title bar of its own. This strip is it (it drags the window) on every screen but the
            vault's, whose path row takes its place (styles.css). */}
        <div className="titlebar-strip" aria-hidden="true" />
        <SafetyBanner
          safety={safety}
          onScreen={screen === 'settings' && settingsPart === 'troubleshoot'}
          openScreen={openTroubleshoot}
          transfers={transfers.state}
          xdrive={xdrive.state}
        />
        <SubscriptionBanner sub={subscription} backup={backup} />

        {visited.has('setup') && (
          <div className="pane" hidden={screen !== 'setup'}>
            <SetupScreen status={status} loading={statusLoading} error={statusError} reload={reloadStatus} goMega={goMega} />
          </div>
        )}
        {visited.has('mega') && (
          <div className="pane" hidden={screen !== 'mega'}>
            <MegaScreen status={status} loading={statusLoading} error={statusError} reload={reloadStatus} />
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
              goMega={goMega}
            />
          </div>
        )}
        {visited.has('verify') && (
          <div className="pane" hidden={screen !== 'verify'}>
            <VerifyScreen status={status} statusError={statusError} goSetup={goSetup} goMega={goMega} />
          </div>
        )}
        {visited.has('vault') && (
          <div className="pane pane-fill" hidden={screen !== 'vault'}>
            <VaultScreen
              status={status}
              statusError={statusError}
              goSetup={goSetup}
              active={screen === 'vault'}
              setTransfers={transfers.set}
              goTransfers={goTransfers}
              transfers={transfers.state}
              xdrive={xdrive.state}
              view={vaultAsk}
              onView={setVaultView}
            />
          </div>
        )}
        {visited.has('transfers') && (
          <div className="pane" hidden={screen !== 'transfers'}>
            <TransfersScreen live={transfers} xdrive={xdrive} jobs={jobs} extract={extract} active={screen === 'transfers'} />
          </div>
        )}
        {visited.has('settings') && (
          <div className="pane" hidden={screen !== 'settings'}>
            <div hidden={settingsPart !== 'main'}>
              <SettingsScreen
                transfers={transfers}
                active={screen === 'settings' && settingsPart === 'main'}
                status={status}
                subscription={subscription}
                backup={backup}
                openTroubleshoot={openTroubleshoot}
                troubleLine={safety.state?.check ? checkSummary(safety.state.check) : null}
              />
            </div>
            {settingsPart === 'troubleshoot' && (
              <TroubleshootScreen
                safety={safety}
                transfers={transfers.state}
                xdrive={xdrive.state}
                active={screen === 'settings'}
                onBack={closeTroubleshoot}
                goTransfers={goTransfers}
                goBin={() => openVault('bin')}
              />
            )}
          </div>
        )}
      </main>
    </div>
  )
}
