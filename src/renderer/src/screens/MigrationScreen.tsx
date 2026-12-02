import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  DirEntry,
  FastSettings,
  FastState,
  ItemStatus,
  MigrationItem,
  MigrationPhase,
  MigrationState,
  SetupStatus,
  TransferStats
} from '../../../shared/types'
import { call } from '../api'
import { formatBytes, formatCount, formatCountdown, formatDateTime, formatEta, formatSpeed, percent } from '../format'
import { errorMessage, useAction } from '../useAction'
import {
  Badge,
  Button,
  ChevronIcon,
  Empty,
  ErrorText,
  FolderIcon,
  Loading,
  Notice,
  ProgressBar,
  Screen,
  SetupRequired,
  StatusUnavailable,
  VirtualList,
  useNow,
  type Tone
} from '../ui'

type Props = {
  status: SetupStatus | null
  statusError: string | null
  state: MigrationState | null
  setState: (s: MigrationState) => void
  loadError: string | null
  reload: () => Promise<MigrationState | null>
  goSetup: () => void
  goMega: () => void
}

export default function MigrationScreen({ status, statusError, state, setState, loadError, reload, goSetup, goMega }: Props) {
  let body
  if (!status) {
    body = <StatusUnavailable error={statusError} onGoSetup={goSetup} />
  } else if (!status.hasDrive || !status.hasVault) {
    body = (
      <SetupRequired title="먼저 연결 설정을 마쳐 주세요" onGoSetup={goSetup}>
        <p>옮기기를 하려면 MEGA 로그인, Google 로그인, 암호화 보관함 만들기가 모두 끝나 있어야 합니다.</p>
        {!status.hasSource && (
          <p>
            <Button onClick={goMega}>MEGA 로그인으로 가기</Button>
          </p>
        )}
      </SetupRequired>
    )
  } else if (!status.hasSource) {
    body = (
      <div className="card gate">
        <h2>먼저 MEGA에 로그인해 주세요</h2>
        <div className="gate-body">
          <p>옮겨 올 자료가 있는 MEGA 계정에 로그인해야 옮기기를 할 수 있습니다.</p>
        </div>
        <Button variant="primary" onClick={goMega}>
          MEGA 로그인으로 가기
        </Button>
      </div>
    )
  } else if (!status.recoveryKitSaved) {
    body = (
      <SetupRequired title="복구 키트를 저장해야 이전을 시작할 수 있습니다" onGoSetup={goSetup}>
        <p>
          파일은 암호화되어 Google Drive에 올라갑니다. 보관함 비밀번호 두 개를 잃어버리면 옮긴 파일을 영원히 열 수
          없으므로, 이전을 시작하기 전에 복구 키트를 반드시 저장해야 합니다.
        </p>
        <p>연결 설정 화면의 3단계 ‘복구 키트 저장’을 마치면 이 화면이 열립니다.</p>
      </SetupRequired>
    )
  } else {
    body = <MigrationBody state={state} setState={setState} loadError={loadError} reload={reload} />
  }

  return (
    <Screen title="옮기기 (이전)" lead="MEGA의 폴더를 골라 Google Drive의 암호화 보관함으로 복사합니다.">
      {body}
    </Screen>
  )
}

function MigrationBody({
  state,
  setState,
  loadError,
  reload
}: Pick<Props, 'state' | 'setState' | 'loadError' | 'reload'>) {
  const retryLoad = useAction(reload)

  return (
    <>
      <Notice tone="info">
        <ul className="plain-list">
          <li>
            이 앱은 <strong>복사만</strong> 합니다. MEGA에 있는 파일은 어떤 경우에도 바뀌거나 지워지지 않습니다.
          </li>
          <li>
            이 창은 닫아도 됩니다. 닫아도 작업 표시줄 오른쪽 알림 영역(트레이)에 남아 계속 옮깁니다. PC는 켜 두세요.
          </li>
        </ul>
      </Notice>

      {loadError && (
        <Notice
          tone="danger"
          title="이전 상태를 불러오지 못했습니다."
          action={
            <Button small busy={retryLoad.busy} onClick={() => void retryLoad.run()}>
              다시 시도
            </Button>
          }
        >
          <p>{loadError}</p>
        </Notice>
      )}

      {!state && !loadError && <Loading>이전 상태를 불러오는 중…</Loading>}

      {state && (
        <>
          <ProgressCard state={state} setState={setState} />
          <FastModeCard busy={state.phase === 'running' || state.phase === 'waiting-quota'} />
          <div className="cols">
            <FolderPicker
              items={state.items}
              locked={state.phase === 'running' || state.phase === 'waiting-quota'}
              onApplied={setState}
            />
            <ItemList items={state.items} currentId={state.currentId} />
          </div>
        </>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// Progress and controls
// ---------------------------------------------------------------------------

const PHASE_BADGE: Record<MigrationPhase, { text: string; tone: Tone }> = {
  idle: { text: '대기 중', tone: 'neutral' },
  running: { text: '이전 중', tone: 'info' },
  paused: { text: '일시정지됨', tone: 'neutral' },
  'waiting-quota': { text: '하루 한도 대기 중', tone: 'warn' },
  finished: { text: '끝남', tone: 'ok' }
}

function itemLabel(item: Pick<MigrationItem, 'src' | 'rootFilesOnly'>): string {
  if (item.src === '') return item.rootFilesOnly ? '맨 위에 바로 있는 파일들' : 'MEGA 전체'
  return item.rootFilesOnly ? `${item.src} (폴더 바로 아래 파일만)` : item.src
}

function ProgressCard({ state, setState }: { state: MigrationState; setState: (s: MigrationState) => void }) {
  const { phase, items } = state
  const total = items.length
  const done = items.filter((i) => i.status === 'done').length
  const failed = items.filter((i) => i.status === 'error').length
  const waiting = total - done - failed
  const current = items.find((i) => i.id === state.currentId)
  const [retryNote, setRetryNote] = useState(false)

  const start = useAction(async () => {
    setRetryNote(false)
    setState(await call('migration:start'))
  })
  const pause = useAction(async () => setState(await call('migration:pause')))
  const retry = useAction(async () => {
    const wasFinished = phase === 'finished'
    let next = await call('migration:retryFailed')
    setState(next)
    if (wasFinished && next.phase === 'idle') {
      // Everything else had already finished, so retrying can only mean "go again now".
      next = await call('migration:start')
      setState(next)
    } else {
      setRetryNote(next.phase !== 'running')
    }
  })

  const recheck = useAction(async () => {
    setRetryNote(false)
    setState(await call('migration:recheck'))
  })
  const canRecheck = done > 0 && phase !== 'running' && phase !== 'waiting-quota'
  const canStart = phase !== 'running' && waiting > 0
  const canPause = phase === 'running' || phase === 'waiting-quota'
  const startLabel = phase === 'waiting-quota' ? '지금 다시 시도' : phase === 'paused' ? '이어서 시작' : '시작'

  let headline: string
  if (total === 0) headline = '아직 옮길 폴더를 고르지 않았습니다. 아래에서 폴더를 고르고 ‘목록 적용’을 눌러 주세요.'
  else if (phase === 'finished' && failed === 0) headline = '고른 항목을 모두 옮겼습니다. ‘검증’ 화면에서 빠진 파일이 없는지 확인해 보세요.'
  else if (phase === 'finished') headline = `끝났지만 ${formatCount(failed)}개 항목은 옮기지 못했습니다. 아래 목록에서 이유를 확인하세요.`
  else if (phase === 'running') headline = current ? `옮기는 중: ${itemLabel(current)}` : '다음 항목을 준비하는 중…'
  else if (phase === 'paused') headline = '일시정지했습니다. ‘이어서 시작’을 누르면 멈춘 곳부터 계속합니다.'
  else if (phase === 'waiting-quota') headline = '오늘 옮길 수 있는 양을 다 써서 잠시 쉬고 있습니다. 시간이 되면 자동으로 이어집니다.'
  else headline = '‘시작’을 누르면 목록 순서대로 옮기기 시작합니다.'

  return (
    <section className="card">
      <div className="card-head">
        <h2>진행 상황</h2>
        <Badge tone={phase === 'finished' && failed > 0 ? 'warn' : PHASE_BADGE[phase].tone}>
          {phase === 'finished' && failed > 0 ? '끝남 · 실패 있음' : PHASE_BADGE[phase].text}
        </Badge>
      </div>

      <p className="headline">{headline}</p>

      <div className="overall">
        <ProgressBar value={percent(done, total)} tone={failed > 0 ? 'warn' : 'ok'} label="전체 항목 진행률" />
        <div className="overall-text">
          <span>
            전체 항목 <strong>{formatCount(done)}</strong> / {formatCount(total)}개 완료
          </span>
          {waiting > 0 && <span className="muted">남은 항목 {formatCount(waiting)}개</span>}
          {failed > 0 && <span className="text-danger">실패 {formatCount(failed)}개</span>}
        </div>
      </div>

      <div className="row">
        <Button variant="primary" busy={start.busy} disabled={!canStart} onClick={() => void start.run()}>
          {startLabel}
        </Button>
        <Button busy={pause.busy} disabled={!canPause} onClick={() => void pause.run()}>
          {pause.busy ? '멈추는 중…' : '일시정지'}
        </Button>
        <Button busy={retry.busy} disabled={failed === 0} onClick={() => void retry.run()}>
          실패 항목 다시 시도
        </Button>
        <Button busy={recheck.busy} disabled={!canRecheck} onClick={() => void recheck.run()}>
          {recheck.busy ? 'MEGA 목록을 새로 읽는 중…' : '새로 추가된 파일 다시 확인'}
        </Button>
      </div>
      {canPause && (
        <p className="msg msg-warn">
          일시정지하면 지금 올리던 파일은 처음부터 다시 올립니다. 큰 파일이 올라가는 중이라면 그만큼 시간이 버려지니,
          꼭 필요할 때만 눌러 주세요. 이미 다 올라간 파일은 그대로입니다.
        </p>
      )}
      <p className="muted">
        옮기기를 시작한 뒤에 MEGA에 넣은 파일은 그 회차에 포함되지 않습니다. ‘새로 추가된 파일 다시 확인’을 누르면 끝난
        폴더를 처음부터 다시 훑어, 보관함에 아직 없는 파일만 추가로 옮깁니다. (MEGA 목록을 새로 읽느라 1~2분 걸립니다.)
      </p>
      <ErrorText>{recheck.error}</ErrorText>
      <ErrorText>{start.error}</ErrorText>
      <ErrorText>{pause.error}</ErrorText>
      <ErrorText>{retry.error}</ErrorText>
      {retryNote && phase !== 'running' && failed === 0 && (
        <p className="msg">실패했던 항목을 다시 대기 상태로 돌렸습니다. ‘{startLabel}’을 누르면 옮기기 시작합니다.</p>
      )}

      {phase === 'waiting-quota' && <QuotaWait resumeAt={state.resumeAt} reason={state.waitReason} />}

      {phase === 'running' && state.fast && <FastProgressLine fast={state.fast} />}
      {phase === 'running' && (state.stats ? <CurrentTransfer stats={state.stats} /> : <Loading>옮길 파일을 확인하는 중…</Loading>)}
    </section>
  )
}

function FastProgressLine({ fast }: { fast: FastState }) {
  return (
    <Notice tone="info" title="고속 모드로 큰 파일을 옮기는 중 (작은 파일은 동시에 일반 방식으로)">
      <p>
        큰 파일 {formatCount(fast.doneFiles)} / {formatCount(fast.totalFiles)}개 완료 · MEGA에서 받는 중{' '}
        {formatCount(fast.downloading)}개 · Google로 올리는 중 {formatCount(fast.uploading)}개 · 임시 폴더{' '}
        {formatBytes(fast.stagedBytes)} / {formatBytes(fast.capBytes)}
      </p>
      {fast.left > 0 && (
        <p className="muted">
          {formatCount(fast.left)}개는 고속 모드에 맞지 않아(이름, 크기, 디스크 여유) 이어지는 일반 방식으로 옮깁니다.
        </p>
      )}
    </Notice>
  )
}

// ---------------------------------------------------------------------------
// Fast mode
// ---------------------------------------------------------------------------

function FastModeCard({ busy }: { busy: boolean }) {
  const [fast, setFast] = useState<FastSettings | null>(null)
  const [cap, setCap] = useState('')
  // The cap last received from the app: a value in the field that differs from it is being typed.
  const loadedCap = useRef<number | null>(null)
  const apply = (f: FastSettings): void => {
    setFast(f)
    setCap(String(f.capGb))
    loadedCap.current = f.capGb
  }
  const load = useAction(async () => apply(await call('fast:get')))
  useEffect(() => {
    void load.run()
    // Free space and the last problem change while the migration runs.
    const t = setInterval(() => {
      call('fast:get')
        .then((f) => {
          setFast(f)
          setCap((c) => (loadedCap.current !== null && c !== String(loadedCap.current) ? c : String(f.capGb)))
          loadedCap.current = f.capGb
        })
        .catch(() => undefined)
    }, 30000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const toggle = useAction(async (enabled: boolean) => apply(await call('fast:set', { enabled })))
  const pick = useAction(async () => apply(await call('fast:pickFolder')))
  const saveCap = useAction(async () => apply(await call('fast:set', { capGb: Number(cap) })))
  const pickBig = useAction(async () => apply(await call('fast:pickBigFolder')))
  const clearBig = useAction(async () => apply(await call('fast:set', { clearBigDir: true })))

  if (!fast) {
    return (
      <section className="card">
        <div className="card-head">
          <h2>고속 모드</h2>
        </div>
        {load.error ? <ErrorText>{load.error}</ErrorText> : <Loading>설정을 불러오는 중…</Loading>}
      </section>
    )
  }

  const capNumber = Number(cap)
  const capChanged = cap.trim() !== '' && capNumber !== fast.capGb

  return (
    <section className="card">
      <div className="card-head">
        <h2>고속 모드</h2>
        <Badge tone={fast.enabled ? 'ok' : 'neutral'}>{fast.enabled ? '켜짐' : '꺼짐'}</Badge>
      </div>
      <p className="muted">
        8MB가 넘는 파일을 MEGA 공식 프로그램으로 이 PC의 임시 폴더에 먼저 받은 뒤, 암호화해서 Google Drive에 올리고
        임시 파일은 바로 지웁니다. 큰 파일은 일반 방식보다 여러 배 빠르고, MEGA가 받은 파일을 원본과 대조해 확인하며,
        파일의 원래 수정 날짜도 그대로 남습니다. 작은 파일은 그동안 일반 방식으로 동시에 옮기고, 고속 모드에 맞지 않는
        파일은 마지막에 일반 방식으로 옮깁니다.
      </p>

      {!fast.installed && (
        <Notice tone="warn" title="MEGA 공식 도구(MEGAcmd)가 설치되어 있지 않습니다">
          <p>https://mega.io/cmd 에서 설치한 뒤 이 화면을 다시 열어 주세요.</p>
        </Notice>
      )}

      <div className="form">
        <div className="field">
          <span className="field-label">임시 폴더</span>
          <div className="row">
            <span>{fast.stagingDir || '아직 고르지 않았습니다'}</span>
            <Button small busy={pick.busy} disabled={busy} onClick={() => void pick.run()}>
              폴더 선택
            </Button>
          </div>
          <span className="field-hint">
            {fast.freeBytes != null && `이 드라이브의 남은 공간: ${formatBytes(fast.freeBytes)}. `}
            상태가 좋지 않은 드라이브는 고르지 마세요. 폴더 안에 ‘cloudvault-stage’라는 하위 폴더를 만들어 그 안에서만
            씁니다.
          </span>
        </div>
        <label className="field">
          <span className="field-label">임시 폴더 용량 제한 (GB)</span>
          <div className="row">
            <input
              type="number"
              min={2}
              step={1}
              value={cap}
              onChange={(e) => setCap(e.target.value)}
              style={{ width: 110 }}
            />
            <Button small busy={saveCap.busy} disabled={!capChanged} onClick={() => void saveCap.run()}>
              저장
            </Button>
          </div>
          <span className="field-hint">
            임시 폴더에 동시에 쌓아 두는 양의 상한입니다. 이 값보다 큰 파일 하나는, 받고 나서도 드라이브에 8GB 이상
            남을 때에만 혼자 받아 옮기고, 그렇지 않으면 일반 방식으로 옮깁니다.
          </span>
        </label>
        <div className="field">
          <span className="field-label">아주 큰 파일용 폴더 (선택)</span>
          <div className="row">
            <span>{fast.bigDir || '쓰지 않음'}</span>
            <Button small busy={pickBig.busy} disabled={busy} onClick={() => void pickBig.run()}>
              폴더 선택
            </Button>
            {fast.bigDir && (
              <Button small busy={clearBig.busy} disabled={busy} onClick={() => void clearBig.run()}>
                쓰지 않기
              </Button>
            )}
          </div>
          <span className="field-hint">
            {fast.bigFreeBytes != null && `이 드라이브의 남은 공간: ${formatBytes(fast.bigFreeBytes)}. `}
            용량 제한보다 큰 파일 하나만 이 폴더로 받습니다. 위 임시 폴더의 드라이브에 그 파일이 들어갈 자리가 없을 때
            다른 드라이브를 지정하세요. 나머지 파일은 계속 위 임시 폴더를 씁니다.
          </span>
          {(pickBig.error || clearBig.error) && <ErrorText>{pickBig.error || clearBig.error}</ErrorText>}
        </div>
      </div>

      <label className="check">
        <input
          type="checkbox"
          checked={fast.enabled}
          disabled={toggle.busy || (!fast.enabled && (!fast.installed || !fast.stagingDir))}
          onChange={(e) => void toggle.run(e.target.checked)}
        />
        <span>고속 모드 사용</span>
      </label>
      {toggle.busy && <Loading>MEGA 공식 도구의 로그인 상태를 확인하는 중… (처음에는 1~2분 걸릴 수 있습니다)</Loading>}
      <p className="muted small">
        켜거나 끈 내용은 다음 폴더부터 적용됩니다. 지금 옮기는 폴더에 바로 적용하려면 일시정지한 뒤 다시 시작하세요.
        옮기는 동안에는 SSD에 쓰는 양이 늘어납니다(옮기는 큰 파일의 용량만큼).
      </p>
      {fast.lastProblem && (
        <Notice tone="warn" title="지난번에는 고속 모드를 쓰지 못해 일반 방식으로 옮겼습니다">
          <p>{fast.lastProblem}</p>
        </Notice>
      )}
      <ErrorText>{toggle.error}</ErrorText>
      <ErrorText>{pick.error}</ErrorText>
      <ErrorText>{saveCap.error}</ErrorText>
    </section>
  )
}

function QuotaWait({ resumeAt, reason }: { resumeAt?: number; reason?: string }) {
  const now = useNow(true)
  const left = resumeAt != null ? resumeAt - now : null

  return (
    <Notice tone="warn" title="하루 한도에 걸려 잠시 기다리는 중입니다">
      <p>
        Google Drive에는 하루에 750GB까지만 올릴 수 있고, MEGA에도 일정 시간 동안 내려받을 수 있는 양(전송 한도)이 정해져
        있습니다. 둘 중 하나를 다 써서 지금은 더 옮길 수 없습니다. 고장이 아니며, 지금까지 옮긴 파일은 그대로 안전합니다.
      </p>
      <p className="countdown">
        {left == null ? (
          '잠시 뒤 자동으로 다시 시도합니다.'
        ) : left > 0 ? (
          <>
            <strong>{formatCountdown(left)}</strong> 뒤에 자동으로 다시 시도합니다.
            <span className="muted"> (예정 시각 {formatDateTime(resumeAt)})</span>
          </>
        ) : (
          '곧 다시 시도합니다…'
        )}
      </p>
      <p className="muted">
        한도가 이미 풀렸다고 생각되면 위의 ‘지금 다시 시도’를 눌러 보세요. 아직 풀리지 않았다면 다시 기다리게 됩니다.
      </p>
      {reason && (
        <div className="reason">
          <span className="reason-label">서버가 알려 준 사유</span>
          <code>{reason}</code>
        </div>
      )}
    </Notice>
  )
}

function CurrentTransfer({ stats }: { stats: TransferStats }) {
  return (
    <div className="current">
      <h3>지금 옮기는 항목</h3>
      <ProgressBar value={percent(stats.bytes, stats.totalBytes)} label="지금 옮기는 항목 진행률" />
      <dl className="stat-grid">
        <div>
          <dt>옮긴 용량</dt>
          <dd>
            {formatBytes(stats.bytes)} / {formatBytes(stats.totalBytes)}
          </dd>
        </div>
        <div>
          <dt>속도</dt>
          <dd>{formatSpeed(stats.speed)}</dd>
        </div>
        <div>
          <dt>이 항목 남은 시간</dt>
          <dd>{formatEta(stats.eta)}</dd>
        </div>
        <div>
          <dt>파일</dt>
          <dd>
            {formatCount(stats.transfers)} / {formatCount(stats.totalTransfers)}개
          </dd>
        </div>
        {stats.errors > 0 && (
          <div>
            <dt>오류</dt>
            <dd className="text-danger">{formatCount(stats.errors)}건</dd>
          </div>
        )}
      </dl>
      <p className="muted small">용량과 남은 시간은 파일 목록을 다 읽기 전까지 계속 늘어날 수 있습니다.</p>

      <h3>지금 옮기는 파일</h3>
      {stats.transferring.length === 0 ? (
        <Empty>지금 옮기는 파일이 없습니다. 다음 파일을 확인하는 중입니다.</Empty>
      ) : (
        <ul className="file-rows">
          {stats.transferring.map((f) => (
            <li key={f.name} className="file-row">
              <span className="file-name" title={f.name}>
                {f.name}
              </span>
              <span className="file-meta">
                {formatBytes(f.size)} · {formatSpeed(f.speed)}
              </span>
              <ProgressBar value={f.percentage} label={`${f.name} 진행률`} />
              <span className="file-pct">{Math.round(f.percentage)}%</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Item list
// ---------------------------------------------------------------------------

const STATUS_BADGE: Record<ItemStatus, { text: string; tone: Tone }> = {
  pending: { text: '대기', tone: 'neutral' },
  running: { text: '진행 중', tone: 'info' },
  done: { text: '완료', tone: 'ok' },
  error: { text: '실패', tone: 'danger' }
}

function ItemList({ items, currentId }: { items: MigrationItem[]; currentId?: string }) {
  return (
    <section className="card panel">
      <div className="card-head">
        <h2>이전 목록</h2>
        <span className="muted">{formatCount(items.length)}개 항목</span>
      </div>
      {items.length === 0 ? (
        <Empty>아직 이전 목록이 없습니다. 왼쪽에서 폴더를 고른 뒤 ‘목록 적용’을 눌러 주세요.</Empty>
      ) : (
        <ul className="panel-scroll item-list">
          {items.map((item) => {
            const badge = STATUS_BADGE[item.status]
            const meta: string[] = []
            if (item.bytes != null && item.bytes > 0) meta.push(`옮긴 용량 ${formatBytes(item.bytes)}`)
            if (item.finishedAt != null) meta.push(`${formatDateTime(item.finishedAt)} 완료`)
            if (item.attempts > 0 && item.status !== 'done') meta.push(`실패 ${formatCount(item.attempts)}회`)
            return (
              <li key={item.id} className={item.id === currentId ? 'item is-current' : 'item'}>
                <div className="item-main">
                  <span className="item-name" title={itemLabel(item)}>
                    {itemLabel(item)}
                  </span>
                  <Badge tone={badge.tone}>{badge.text}</Badge>
                </div>
                {meta.length > 0 && <div className="item-meta">{meta.join(' · ')}</div>}
                {item.lastError && item.status !== 'done' && (
                  <div className={item.status === 'error' ? 'item-error' : 'item-error is-soft'}>
                    {item.status === 'error' ? '실패 이유: ' : '마지막 오류(자동으로 다시 시도합니다): '}
                    {item.lastError}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Folder picker
// ---------------------------------------------------------------------------

type NodeState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'loaded'; entries: DirEntry[] }

type TreeRow =
  | { kind: 'dir'; key: string; entry: DirEntry; depth: number; inherited: boolean }
  | { kind: 'loading'; key: string; depth: number }
  | { kind: 'empty'; key: string; depth: number }
  | { kind: 'error'; key: string; depth: number; path: string; message: string }

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })
const TREE_ROW_HEIGHT = 30

/** One comparable key per queue entry, used to tell whether the ticked folders differ from the applied list. */
const selectionKey = (src: string, rootFilesOnly: boolean): string => `${rootFilesOnly ? 'files' : 'tree'}:${src}`

function FolderPicker({
  items,
  locked,
  onApplied
}: {
  items: MigrationItem[]
  locked: boolean
  onApplied: (s: MigrationState) => void
}) {
  // Listing of each opened folder, keyed by its path ('' is the top of the MEGA account).
  const [nodes, setNodes] = useState<ReadonlyMap<string, NodeState>>(() => new Map())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  // The ticked folders start out as whatever list is already applied.
  const [checked, setChecked] = useState<ReadonlySet<string>>(
    () => new Set(items.filter((i) => !i.rootFilesOnly && i.src !== '').map((i) => i.src))
  )
  const [rootFiles, setRootFiles] = useState(() => items.some((i) => i.rootFilesOnly && i.src === ''))
  const inFlight = useRef(new Set<string>())

  const load = useCallback(async (path: string) => {
    if (inFlight.current.has(path)) return
    inFlight.current.add(path)
    setNodes((m) => new Map(m).set(path, { status: 'loading' }))
    try {
      const list = await call('fs:list', { remote: 'source', path, dirsOnly: true })
      const entries = list.filter((e) => e.isDir).sort((a, b) => collator.compare(a.name, b.name))
      setNodes((m) => new Map(m).set(path, { status: 'loaded', entries }))
    } catch (e) {
      setNodes((m) => new Map(m).set(path, { status: 'error', message: errorMessage(e) }))
    } finally {
      inFlight.current.delete(path)
    }
  }, [])

  useEffect(() => {
    void load('')
  }, [load])

  const root = nodes.get('')
  const topFolders = root?.status === 'loaded' ? root.entries : null

  // Flatten the opened part of the tree into rows; only the rows in view are rendered.
  const rows = useMemo(() => {
    const out: TreeRow[] = []
    const walk = (path: string, depth: number, inherited: boolean): void => {
      const node = nodes.get(path)
      if (!node || node.status === 'loading') {
        out.push({ kind: 'loading', key: `loading:${path}`, depth })
      } else if (node.status === 'error') {
        out.push({ kind: 'error', key: `error:${path}`, depth, path, message: node.message })
      } else if (node.entries.length === 0) {
        out.push({ kind: 'empty', key: `empty:${path}`, depth })
      } else {
        for (const entry of node.entries) {
          out.push({ kind: 'dir', key: `dir:${entry.path}`, entry, depth, inherited })
          if (expanded.has(entry.path)) walk(entry.path, depth + 1, inherited || checked.has(entry.path))
        }
      }
    }
    if (topFolders && topFolders.length > 0) walk('', 0, false)
    return out
  }, [nodes, expanded, checked, topFolders])

  // Folders that are not ticked themselves but contain a ticked folder somewhere below.
  const partial = useMemo(() => {
    const out = new Set<string>()
    for (const path of checked) {
      let cut = path.lastIndexOf('/')
      while (cut > 0) {
        out.add(path.slice(0, cut))
        cut = path.lastIndexOf('/', cut - 1)
      }
    }
    return out
  }, [checked])

  const dirty = useMemo(() => {
    const applied = new Set(items.map((i) => selectionKey(i.src, i.rootFilesOnly)))
    const selected = checked.size + (rootFiles ? 1 : 0)
    if (applied.size !== selected) return true
    if (rootFiles && !applied.has(selectionKey('', true))) return true
    for (const path of checked) if (!applied.has(selectionKey(path, false))) return true
    return false
  }, [items, checked, rootFiles])

  const toggleExpand = (path: string): void => {
    const opening = !expanded.has(path)
    setExpanded((prev) => {
      const next = new Set(prev)
      if (opening) next.add(path)
      else next.delete(path)
      return next
    })
    if (opening) {
      const node = nodes.get(path)
      if (!node || node.status === 'error') void load(path)
    }
  }

  const toggleCheck = (path: string, on: boolean): void => {
    setChecked((prev) => {
      const next = new Set(prev)
      if (on) {
        // The whole folder is now included, so separate ticks below it are redundant.
        const prefix = path + '/'
        for (const p of prev) if (p.startsWith(prefix)) next.delete(p)
        next.add(path)
      } else {
        next.delete(path)
      }
      return next
    })
  }

  const selectAll = (): void => {
    if (!topFolders) return
    setChecked(new Set(topFolders.map((e) => e.path)))
    setRootFiles(true)
  }

  const clearAll = (): void => {
    setChecked(new Set())
    setRootFiles(false)
  }

  const apply = useAction(async () => {
    const list: { src: string; rootFilesOnly?: boolean }[] = [...checked]
      .sort((a, b) => collator.compare(a, b))
      .map((src) => ({ src }))
    if (rootFiles) list.push({ src: '', rootFilesOnly: true })
    onApplied(await call('migration:setItems', { items: list }))
  })

  const renderRow = (row: TreeRow) => {
    const indent = { paddingLeft: 8 + row.depth * 20 }
    // Notes line up with the folder names, past the arrow button.
    const noteIndent = { paddingLeft: indent.paddingLeft + 26 }
    if (row.kind === 'loading') {
      return (
        <div className="tree-row tree-note" style={noteIndent}>
          불러오는 중…
        </div>
      )
    }
    if (row.kind === 'empty') {
      return (
        <div className="tree-row tree-note" style={noteIndent}>
          하위 폴더 없음
        </div>
      )
    }
    if (row.kind === 'error') {
      return (
        <div className="tree-row tree-note is-error" style={noteIndent}>
          <span className="tree-error-text" title={row.message}>
            불러오지 못했습니다: {row.message}
          </span>
          <Button small variant="link" onClick={() => void load(row.path)}>
            다시 시도
          </Button>
        </div>
      )
    }
    const { path, name } = row.entry
    const open = expanded.has(path)
    const isChecked = row.inherited || checked.has(path)
    const isPartial = !isChecked && partial.has(path)
    return (
      <div className="tree-row" style={indent}>
        <button
          type="button"
          className="tree-toggle"
          aria-expanded={open}
          aria-label={open ? `${name} 접기` : `${name} 펼치기`}
          onClick={() => toggleExpand(path)}
        >
          <ChevronIcon open={open} />
        </button>
        <label className="tree-label" title={row.inherited ? '위 폴더를 통째로 골랐기 때문에 함께 포함됩니다.' : path}>
          <input
            type="checkbox"
            checked={isChecked}
            disabled={row.inherited || locked}
            ref={(el) => {
              if (el) el.indeterminate = isPartial
            }}
            onChange={(e) => toggleCheck(path, e.target.checked)}
          />
          <FolderIcon />
          <span className="tree-name">{name}</span>
        </label>
      </div>
    )
  }

  const selectedText =
    checked.size === 0 && !rootFiles
      ? '고른 항목 없음'
      : `폴더 ${formatCount(checked.size)}개${rootFiles ? ' + 맨 위 파일들' : ''} 선택`

  return (
    <section className="card panel">
      <div className="card-head">
        <h2>옮길 폴더 고르기</h2>
        <div className="row row-tight">
          <Button small disabled={locked || !topFolders} onClick={selectAll}>
            전체 선택
          </Button>
          <Button small disabled={locked || (checked.size === 0 && !rootFiles)} onClick={clearAll}>
            선택 해제
          </Button>
        </div>
      </div>
      <p className="muted small">
        폴더에 표시하면 그 안의 모든 것이 포함됩니다. 화살표를 누르면 안쪽 폴더를 따로 고를 수 있습니다.
      </p>

      {(!root || root.status === 'loading') && <Loading>MEGA의 폴더 목록을 불러오는 중…</Loading>}

      {root?.status === 'error' && (
        <div>
          <ErrorText>MEGA의 폴더 목록을 불러오지 못했습니다: {root.message}</ErrorText>
          <Button small onClick={() => void load('')}>
            다시 시도
          </Button>
        </div>
      )}

      {topFolders && (
        <>
          <label className="check tree-rootfiles">
            <input type="checkbox" checked={rootFiles} disabled={locked} onChange={(e) => setRootFiles(e.target.checked)} />
            <span>
              맨 위에 바로 있는 파일들 <span className="muted">(어느 폴더에도 들어 있지 않은 파일)</span>
            </span>
          </label>
          {topFolders.length === 0 ? (
            <Empty>MEGA에 폴더가 하나도 없습니다.</Empty>
          ) : (
            <VirtualList
              className="panel-scroll tree"
              items={rows}
              rowHeight={TREE_ROW_HEIGHT}
              getKey={(row) => row.key}
              renderRow={renderRow}
            />
          )}
        </>
      )}

      <div className="panel-foot">
        <div className="row">
          <Button variant="primary" busy={apply.busy} disabled={locked || !dirty} onClick={() => void apply.run()}>
            목록 적용
          </Button>
          <span className="muted">{selectedText}</span>
        </div>
        {locked ? (
          <p className="msg">옮기는 중에는 목록을 바꿀 수 없습니다. 바꾸려면 먼저 ‘일시정지’를 눌러 주세요.</p>
        ) : dirty ? (
          <p className="msg msg-warn">
            고른 내용이 아직 이전 목록에 반영되지 않았습니다. ‘목록 적용’을 눌러 주세요.
          </p>
        ) : null}
        <ErrorText>{apply.error}</ErrorText>
      </div>
    </section>
  )
}
