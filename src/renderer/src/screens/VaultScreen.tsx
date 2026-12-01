import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import type {
  BackupState,
  DirEntry,
  MountState,
  SetupStatus,
  SubscriptionState,
  TransferState,
  Usage
} from '../../../shared/types'
import { call, pathForFile } from '../api'
import { formatBytes, formatCount, formatDateTime, percent } from '../format'
import { SubscriptionCard } from '../subscription'
import { errorMessage, useAction } from '../useAction'
import type { Live } from '../useLive'
import {
  Badge,
  Button,
  Empty,
  ErrorText,
  FileIcon,
  FolderIcon,
  Loading,
  Notice,
  ProgressBar,
  Screen,
  SetupRequired,
  Spinner,
  StatusUnavailable,
  VirtualList,
  cx
} from '../ui'

type Props = {
  status: SetupStatus | null
  statusError: string | null
  goSetup: () => void
  /** True while this screen is the one on display. */
  active: boolean
  subscription: Live<SubscriptionState>
  backup: Live<BackupState>
  /** Applies the transfer state an enqueue returns. */
  setTransfers: (s: TransferState) => void
  goTransfers: () => void
}

export default function VaultScreen({
  status,
  statusError,
  goSetup,
  active,
  subscription,
  backup,
  setTransfers,
  goTransfers
}: Props) {
  let body
  if (!status) {
    body = <StatusUnavailable error={statusError} onGoSetup={goSetup} />
  } else if (!status.hasVault) {
    body = (
      <SetupRequired title="아직 암호화 보관함이 없습니다" onGoSetup={goSetup}>
        <p>연결 설정에서 Google 로그인과 ‘암호화 보관함 만들기’를 마치면 이 화면에서 보관함을 쓸 수 있습니다.</p>
      </SetupRequired>
    )
  } else {
    body = (
      <>
        <Notice tone="info" title="이 파일들은 이 앱으로만 볼 수 있습니다">
          <p>
            보관함의 파일은 암호화되어 있어서 Google Drive 웹사이트나 휴대폰 앱에서는 이름도 내용도 알아볼 수 없습니다.
            파일을 보거나 꺼내려면 이 앱을 사용하세요.
          </p>
        </Notice>
        <div className="cols">
          <MountCard winfspInstalled={status.winfspInstalled} active={active} />
          <UsageCard />
        </div>
        <SubscriptionCard sub={subscription} backup={backup} />
        <Browser setTransfers={setTransfers} goTransfers={goTransfers} />
      </>
    )
  }

  return (
    <Screen title="보관함" lead="Google Drive에 있는 암호화 보관함을 열어 보고, 파일을 올리거나 내려받습니다.">
      {body}
    </Screen>
  )
}

// ---------------------------------------------------------------------------
// Drive-letter connection
// ---------------------------------------------------------------------------

function MountCard({ winfspInstalled, active }: { winfspInstalled: boolean; active: boolean }) {
  const [mount, setMount] = useState<MountState | null>(null)

  const load = useAction(async () => setMount(await call('vault:mountState')))
  const loadRun = load.run
  // Re-check whenever the screen comes back into view: the drive can be
  // connected at start-up or disconnected from outside this window.
  useEffect(() => {
    if (active) void loadRun()
  }, [active, loadRun])

  const toggle = useAction(async () => {
    if (!mount) return
    setMount(mount.mounted ? await call('vault:unmount') : await call('vault:mount'))
  })
  const setAuto = useAction(async (enabled: boolean) => setMount(await call('vault:setAutoMount', { enabled })))
  const open = useAction(() => call('vault:openMount'))

  return (
    <section className="card">
      <div className="card-head">
        <h2>내 PC에 드라이브로 연결</h2>
        {mount && <Badge tone={mount.mounted ? 'ok' : 'neutral'}>{mount.mounted ? '연결됨' : '연결 안 됨'}</Badge>}
      </div>

      {!mount && !load.error && <Loading>연결 상태를 확인하는 중…</Loading>}
      {!mount && load.error && (
        <>
          <ErrorText>연결 상태를 확인하지 못했습니다: {load.error}</ErrorText>
          <Button small busy={load.busy} onClick={() => void load.run()}>
            다시 시도
          </Button>
        </>
      )}

      {mount && (
        <>
          <p className="muted">
            {mount.mounted
              ? `보관함이 ${mount.mountPoint} 드라이브로 연결되어 있습니다. 파일 탐색기에서 일반 드라이브처럼 열고 저장할 수 있습니다.`
              : `연결하면 보관함이 파일 탐색기에 ${mount.mountPoint} 드라이브로 나타나, 일반 폴더처럼 쓸 수 있습니다.`}
          </p>

          {!winfspInstalled && !mount.mounted && (
            <p className="msg msg-warn">
              이 기능에는 WinFsp라는 프로그램이 필요한데, 이 PC에 설치되어 있지 않습니다. 설치한 뒤 앱을 다시 켜 주세요.
              아래의 올리기·내려받기는 WinFsp 없이도 쓸 수 있습니다.
            </p>
          )}

          <div className="row">
            <Button
              variant={mount.mounted ? 'default' : 'primary'}
              busy={toggle.busy}
              disabled={!mount.mounted && !winfspInstalled}
              onClick={() => void toggle.run()}
            >
              {toggle.busy
                ? mount.mounted
                  ? '연결을 해제하는 중…'
                  : '연결하는 중…'
                : mount.mounted
                  ? '연결 해제'
                  : '드라이브로 연결'}
            </Button>
            {mount.mounted && (
              <Button busy={open.busy} onClick={() => void open.run()}>
                탐색기에서 열기
              </Button>
            )}
          </div>
          <ErrorText>{toggle.error}</ErrorText>
          <ErrorText>{open.error}</ErrorText>

          <label className="check">
            <input
              type="checkbox"
              checked={mount.autoMount}
              disabled={setAuto.busy}
              onChange={(e) => void setAuto.run(e.target.checked)}
            />
            <span>앱을 켤 때 자동으로 연결</span>
            {setAuto.busy && <Spinner />}
          </label>
          <ErrorText>{setAuto.error}</ErrorText>
        </>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Storage usage
// ---------------------------------------------------------------------------

function UsageCard() {
  const [usage, setUsage] = useState<Usage | null>(null)
  const load = useAction(async () => setUsage(await call('vault:usage')))
  const loadRun = load.run
  useEffect(() => {
    void loadRun()
  }, [loadRun])

  const { total, used, free } = usage ?? {}
  // Any two of the three numbers are enough to draw the bar.
  const knownTotal = total ?? (used != null && free != null ? used + free : undefined)
  const knownUsed = used ?? (total != null && free != null ? total - free : undefined)
  const knownFree = free ?? (knownTotal != null && knownUsed != null ? knownTotal - knownUsed : undefined)
  const pct = percent(knownUsed, knownTotal)
  const nothingKnown = knownTotal == null && knownUsed == null && knownFree == null

  return (
    <section className="card">
      <div className="card-head">
        <h2>Google Drive 저장 공간</h2>
        <Button small busy={load.busy && usage !== null} onClick={() => void load.run()}>
          새로 고침
        </Button>
      </div>

      {!usage && !load.error && <Loading>저장 공간을 확인하는 중…</Loading>}
      <ErrorText>{load.error && `저장 공간을 확인하지 못했습니다: ${load.error}`}</ErrorText>

      {usage &&
        (nothingKnown ? (
          <Empty>Google Drive가 저장 공간 정보를 알려 주지 않았습니다.</Empty>
        ) : (
          <>
            {knownTotal != null && knownUsed != null && (
              <ProgressBar value={pct} tone={pct >= 95 ? 'danger' : pct >= 85 ? 'warn' : 'info'} label="저장 공간 사용량" />
            )}
            <dl className="stat-grid">
              <div>
                <dt>사용 중</dt>
                <dd>{knownUsed != null ? formatBytes(knownUsed) : '알 수 없음'}</dd>
              </div>
              <div>
                <dt>남은 공간</dt>
                <dd>{knownFree != null ? formatBytes(knownFree) : '알 수 없음'}</dd>
              </div>
              <div>
                <dt>전체</dt>
                <dd>{knownTotal != null ? formatBytes(knownTotal) : '알 수 없음'}</dd>
              </div>
            </dl>
            <p className="muted small">보관함만이 아니라 이 Google 계정 전체(Gmail, 사진 포함)의 사용량입니다.</p>
          </>
        ))}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Vault browser with download and drag-and-drop upload
// ---------------------------------------------------------------------------

type Listing =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'loaded'; entries: DirEntry[] }

// 'queued': the transfer queue has taken it; the transfers screen shows how it goes.
type DownloadNote = { name: string; path: string; phase: 'busy' | 'queued' | 'cancelled' | 'error'; detail?: string }
type UploadNote = { phase: 'busy' | 'queued' | 'error'; count: number; dest: string; detail?: string }

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })
const ROW_HEIGHT = 38

const folderLabel = (path: string): string => (path === '' ? '보관함 맨 위' : path)

const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer.types).includes('Files')

function Browser({ setTransfers, goTransfers }: { setTransfers: (s: TransferState) => void; goTransfers: () => void }) {
  const [path, setPath] = useState('')
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  const [download, setDownload] = useState<DownloadNote | null>(null)
  const [upload, setUpload] = useState<UploadNote | null>(null)
  const [dragging, setDragging] = useState(false)
  const request = useRef(0)
  const dragDepth = useRef(0)

  const load = useCallback(async (target: string) => {
    // Only the answer to the most recent request may update the list.
    const mine = ++request.current
    setListing({ status: 'loading' })
    try {
      const list = await call('fs:list', { remote: 'vault', path: target })
      if (mine !== request.current) return
      const entries = [...list].sort((a, b) =>
        a.isDir === b.isDir ? collator.compare(a.name, b.name) : a.isDir ? -1 : 1
      )
      setListing({ status: 'loaded', entries })
    } catch (e) {
      if (mine !== request.current) return
      setListing({ status: 'error', message: errorMessage(e) })
    }
  }, [])

  useEffect(() => {
    void load(path)
  }, [path, load])

  const crumbs = path === '' ? [] : path.split('/').filter(Boolean)
  const downloading = download?.phase === 'busy'
  const uploading = upload?.phase === 'busy'

  const startDownload = async (entry: DirEntry): Promise<void> => {
    if (downloading) return
    const base = { name: entry.name, path: entry.path }
    setDownload({ ...base, phase: 'busy' })
    try {
      // Main asks for the folder to download into; null when the user closes that dialog.
      const next = await call('transfer:enqueueDownload', { items: [{ path: entry.path, isDir: entry.isDir }] })
      if (next) setTransfers(next)
      setDownload({ ...base, phase: next ? 'queued' : 'cancelled' })
    } catch (e) {
      setDownload({ ...base, phase: 'error', detail: errorMessage(e) })
    }
  }

  const onDragEnter = (e: DragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth.current++
    setDragging(true)
  }
  const onDragOver = (e: DragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = uploading ? 'none' : 'copy'
  }
  const onDragLeave = (e: DragEvent): void => {
    if (!hasFiles(e)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }
  const onDrop = async (e: DragEvent): Promise<void> => {
    e.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    if (uploading) return
    const dest = path
    const localPaths: string[] = []
    for (const file of Array.from(e.dataTransfer.files)) {
      try {
        const p = pathForFile(file)
        if (p) localPaths.push(p)
      } catch {
        /* not a file on this PC (for example an image dragged out of a web page) */
      }
    }
    if (localPaths.length === 0) {
      setUpload({
        phase: 'error',
        count: 0,
        dest,
        detail: '올릴 수 있는 파일을 찾지 못했습니다. 파일 탐색기에서 파일이나 폴더를 끌어다 놓아 주세요.'
      })
      return
    }
    setUpload({ phase: 'busy', count: localPaths.length, dest })
    try {
      setTransfers(await call('transfer:enqueueUpload', { localPaths, vaultFolder: dest }))
      setUpload({ phase: 'queued', count: localPaths.length, dest })
    } catch (err) {
      setUpload({ phase: 'error', count: localPaths.length, dest, detail: errorMessage(err) })
    }
  }

  const renderRow = (entry: DirEntry) => {
    const busyHere = downloading && download?.path === entry.path
    return (
      <div className="browser-row">
        {entry.isDir ? (
          <button type="button" className="browser-name is-dir" title={entry.name} onClick={() => setPath(entry.path)}>
            <FolderIcon />
            <span>{entry.name}</span>
          </button>
        ) : (
          <span className="browser-name" title={entry.name}>
            <FileIcon />
            <span>{entry.name}</span>
          </span>
        )}
        <span className="browser-size">{entry.isDir ? '' : formatBytes(entry.size)}</span>
        <span className="browser-date">{formatDateTime(entry.modTime)}</span>
        <span className="browser-action">
          <Button small busy={busyHere} disabled={downloading && !busyHere} onClick={() => void startDownload(entry)}>
            내려받기
          </Button>
        </span>
      </div>
    )
  }

  return (
    <section
      className={cx('card browser', dragging && 'is-dragging')}
      data-dropzone
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={(e) => void onDrop(e)}
    >
      <div className="card-head">
        <h2>보관함 둘러보기</h2>
        <div className="row row-tight">
          {listing.status === 'loaded' && <span className="muted">{formatCount(listing.entries.length)}개 항목</span>}
          <Button small busy={listing.status === 'loading'} onClick={() => void load(path)}>
            새로 고침
          </Button>
        </div>
      </div>

      <nav className="crumbs" aria-label="현재 위치">
        <button type="button" className="crumb" disabled={path === ''} onClick={() => setPath('')}>
          보관함
        </button>
        {crumbs.map((name, i) => {
          const target = crumbs.slice(0, i + 1).join('/')
          const last = i === crumbs.length - 1
          return (
            <span key={target} className="crumb-part">
              <span className="crumb-sep" aria-hidden="true">
                ›
              </span>
              <button type="button" className="crumb" disabled={last} onClick={() => setPath(target)}>
                {name}
              </button>
            </span>
          )
        })}
      </nav>

      <div className="browser-row browser-header" aria-hidden="true">
        <span>이름</span>
        <span className="browser-size">크기</span>
        <span className="browser-date">수정한 날짜</span>
        <span className="browser-action" />
      </div>

      <div className="browser-body">
        {listing.status === 'loading' && <Loading>폴더 내용을 불러오는 중…</Loading>}
        {listing.status === 'error' && (
          <div className="state-block">
            <ErrorText>폴더 내용을 불러오지 못했습니다: {listing.message}</ErrorText>
            <Button small onClick={() => void load(path)}>
              다시 시도
            </Button>
          </div>
        )}
        {listing.status === 'loaded' && listing.entries.length === 0 && (
          <Empty>이 폴더는 비어 있습니다. 파일이나 폴더를 여기로 끌어다 놓으면 올라갑니다.</Empty>
        )}
        {listing.status === 'loaded' && listing.entries.length > 0 && (
          <VirtualList
            key={path}
            className="browser-list"
            items={listing.entries}
            rowHeight={ROW_HEIGHT}
            getKey={(entry) => entry.path}
            renderRow={renderRow}
          />
        )}
        {dragging && (
          <div className="drop-overlay">
            {uploading ? '앞서 놓은 파일의 올리기를 준비하는 중입니다. 잠시 뒤에 다시 놓아 주세요.' : `여기에 놓으면 ‘${folderLabel(path)}’에 올립니다`}
          </div>
        )}
      </div>

      <div className="browser-foot">
        <p className="drop-hint">
          파일이나 폴더를 이 상자 안으로 끌어다 놓으면 지금 보고 있는 폴더(<strong>{folderLabel(path)}</strong>)에 암호화되어
          올라갑니다.
        </p>

        {upload?.phase === 'busy' && (
          <p className="msg">
            <Spinner /> {formatCount(upload.count)}개 항목의 올리기를 준비하는 중…
          </p>
        )}
        {upload?.phase === 'queued' && (
          <div className="row">
            <p className="msg msg-ok">
              ‘{folderLabel(upload.dest)}’에 올릴 {formatCount(upload.count)}개 항목을 전송 목록에 넣었습니다.
            </p>
            <Button small variant="link" onClick={goTransfers}>
              전송 보기
            </Button>
          </div>
        )}
        {upload?.phase === 'error' && <ErrorText>올리지 못했습니다: {upload.detail}</ErrorText>}

        {download?.phase === 'busy' && (
          <p className="msg">
            <Spinner /> ‘{download.name}’ — 폴더를 고르는 창이 뜨면 저장할 폴더를 골라 주세요.
          </p>
        )}
        {download?.phase === 'queued' && (
          <div className="row">
            <p className="msg msg-ok">‘{download.name}’ 내려받기를 전송 목록에 넣었습니다.</p>
            <Button small variant="link" onClick={goTransfers}>
              전송 보기
            </Button>
          </div>
        )}
        {download?.phase === 'cancelled' && <p className="msg">폴더를 고르지 않아 내려받기를 시작하지 않았습니다.</p>}
        {download?.phase === 'error' && (
          <ErrorText>
            ‘{download.name}’을(를) 내려받지 못했습니다: {download.detail}
          </ErrorText>
        )}
      </div>
    </section>
  )
}
