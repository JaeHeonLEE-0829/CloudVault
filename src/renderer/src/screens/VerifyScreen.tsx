import { useMemo, useState } from 'react'
import type { SetupStatus, VerifyKind, VerifyResult, VerifyState } from '../../../shared/types'
import { call } from '../api'
import { formatBytes, formatCount, formatDateTime, formatDuration } from '../format'
import { useAction } from '../useAction'
import { useLive } from '../useLive'
import {
  Badge,
  Button,
  ChevronIcon,
  Empty,
  ErrorText,
  Loading,
  MegaRequired,
  Notice,
  ProgressBar,
  Screen,
  SetupRequired,
  StatusUnavailable,
  useNow
} from '../ui'

type Props = {
  status: SetupStatus | null
  statusError: string | null
  goSetup: () => void
  goMega: () => void
}

const KINDS: { kind: VerifyKind; title: string; speed: string; description: string }[] = [
  {
    kind: 'size',
    title: '개수·용량 비교',
    speed: '빠름',
    description: 'MEGA와 암호화 보관함의 파일 개수와 전체 용량이 같은지만 봅니다. 가장 먼저 해 보기 좋습니다.'
  },
  {
    kind: 'quick',
    title: '파일별 존재·크기 비교',
    speed: '보통',
    description:
      '파일을 하나하나 짝지어, 빠진 파일이나 크기가 다른 파일이 있는지 찾습니다. 파일을 내려받지 않으므로 MEGA 전송 한도를 쓰지 않습니다.'
  },
  {
    kind: 'download',
    title: '내용 전수 비교',
    speed: '매우 오래 걸림',
    description: '양쪽의 모든 파일을 다시 내려받아 내용이 한 글자도 다르지 않은지 비교합니다. MEGA 전송 한도를 많이 씁니다.'
  }
]

/**
 * The accessible name of a card's [검사 시작]: three buttons with the same text are told apart by their card
 * ('개수·용량 검사 시작', '파일별 존재·크기 검사 시작', '내용 전수 검사 시작').
 */
const startLabel = (title: string): string => `${title.replace(/ 비교$/, '')} 검사 시작`

const KIND_TITLE: Record<VerifyKind, string> = {
  size: '개수·용량 비교',
  quick: '파일별 존재·크기 비교',
  download: '내용 전수 비교'
}

const pathLabel = (path: string | undefined): string => (path ? path : '전체')

// Stable loader for useLive.
const getVerify = (): Promise<VerifyState> => call('verify:get')

export default function VerifyScreen({ status, statusError, goSetup, goMega }: Props) {
  let body
  if (!status) {
    body = <StatusUnavailable error={statusError} onGoSetup={goSetup} />
  } else if (!status.hasVault) {
    body = (
      <SetupRequired title="먼저 연결 설정을 마쳐 주세요" onGoSetup={goSetup}>
        <p>검증은 MEGA와 암호화 보관함을 서로 비교하는 기능이라, MEGA 로그인과 암호화 보관함 만들기가 끝나 있어야 합니다.</p>
        {!status.hasSource && (
          <p>
            <Button onClick={goMega}>MEGA 로그인으로 가기</Button>
          </p>
        )}
      </SetupRequired>
    )
  } else if (!status.hasSource) {
    body = (
      <MegaRequired onGoMega={goMega}>
        <p>검증은 MEGA와 암호화 보관함을 서로 비교하는 기능이라, MEGA 계정에 로그인해야 할 수 있습니다.</p>
      </MegaRequired>
    )
  } else {
    body = <VerifyBody />
  }

  return (
    <Screen title="옮긴 것 확인 (검증)" lead="MEGA에 있는 파일이 암호화 보관함에 빠짐없이, 똑같이 옮겨졌는지 확인합니다.">
      {body}
    </Screen>
  )
}

function VerifyBody() {
  const live = useLive('verify:update', getVerify)
  const state = live.state
  const setState = live.set
  const load = useAction(live.reload)
  const [path, setPath] = useState('')
  const [confirmDownload, setConfirmDownload] = useState(false)
  const [pending, setPending] = useState<VerifyKind | null>(null)

  const run = useAction(async (kind: VerifyKind) => {
    setPending(kind)
    const target = path.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    setState(await call('verify:run', { kind, path: target }))
    setConfirmDownload(false)
  })
  const stop = useAction(async () => setState(await call('verify:stop')))

  const running = state?.running ?? false
  const disabled = !state || running || run.busy

  const results = useMemo(
    () => (state ? [...state.results].sort((a, b) => b.finishedAt - a.finishedAt) : []),
    [state]
  )

  return (
    <>
      <Notice tone="info">
        <p>검증은 양쪽을 읽어서 비교하기만 합니다. MEGA와 암호화 보관함의 파일은 바뀌지 않습니다.</p>
      </Notice>

      {live.error && (
        <Notice
          tone="danger"
          title="검증 상태를 불러오지 못했습니다."
          action={
            <Button small busy={load.busy} onClick={() => void load.run()}>
              다시 시도
            </Button>
          }
        >
          <p>{live.error}</p>
        </Notice>
      )}

      <section className="card">
        <h2>무엇을 검사할까요?</h2>
        <label className="field">
          <span className="field-label">검사할 폴더</span>
          <input
            type="text"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="비워 두면 전체를 검사합니다"
            spellCheck={false}
            disabled={disabled}
          />
          <span className="field-hint">
            특정 폴더만 검사하려면 MEGA에서의 위치를 적어 주세요. 예: <code>사진/2023</code>
          </span>
        </label>

        <ul className="verify-kinds">
          {KINDS.map((k) => (
            <li key={k.kind} className="verify-kind">
              <div className="verify-kind-text">
                <div className="verify-kind-title">
                  <strong>{k.title}</strong>
                  <Badge tone={k.kind === 'download' ? 'warn' : 'neutral'}>{k.speed}</Badge>
                </div>
                <p className="muted">{k.description}</p>
              </div>
              <Button
                variant={k.kind === 'download' ? 'default' : 'primary'}
                disabled={disabled || (k.kind === 'download' && confirmDownload)}
                busy={run.busy && pending === k.kind && k.kind !== 'download'}
                aria-label={startLabel(k.title)}
                onClick={() => (k.kind === 'download' ? setConfirmDownload(true) : void run.run(k.kind))}
              >
                검사 시작
              </Button>
            </li>
          ))}
        </ul>

        {confirmDownload && !running && (
          <Notice tone="warn" title="내용 전수 비교를 정말 시작할까요?">
            <p>
              <strong>{pathLabel(path.trim())}</strong>의 모든 파일을 MEGA와 Google Drive <strong>양쪽에서 전부 다시
              내려받아</strong> 비교합니다. 옮긴 양만큼 MEGA 전송 한도를 다시 쓰고, 용량이 크면 며칠이 걸릴 수 있으며 중간에
              MEGA 한도에 걸려 멈출 수 있습니다.
            </p>
            <p>보통은 ‘파일별 존재·크기 비교’만으로 충분합니다.</p>
            <div className="row">
              <Button variant="danger" busy={run.busy} onClick={() => void run.run('download')}>
                그래도 시작
              </Button>
              <Button disabled={run.busy} onClick={() => setConfirmDownload(false)}>
                취소
              </Button>
            </div>
          </Notice>
        )}
        <ErrorText>{run.error}</ErrorText>

        {state && running && (
          <RunningPanel state={state} stopping={stop.busy} onStop={() => void stop.run()} />
        )}
        <ErrorText>{stop.error}</ErrorText>
        {state?.error && !running && <ErrorText>마지막 검사가 오류로 끝났습니다: {state.error}</ErrorText>}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>검사 결과</h2>
          {results.length > 0 && <span className="muted">최근 결과가 위에 있습니다 · {formatCount(results.length)}건</span>}
        </div>
        {!state && !live.error && <Loading>검사 결과를 불러오는 중…</Loading>}
        {state && results.length === 0 && (
          <Empty>아직 검사한 적이 없습니다. 이전이 끝나면 ‘개수·용량 비교’부터 해 보세요.</Empty>
        )}
        {results.length > 0 && (
          <ul className="results">
            {results.map((r, i) => (
              <li key={`${r.startedAt}:${r.kind}:${r.path}:${i}`}>
                <ResultCard result={r} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

function RunningPanel({ state, stopping, onStop }: { state: VerifyState; stopping: boolean; onStop: () => void }) {
  const now = useNow(true)
  const elapsed = state.startedAt != null ? Math.max(0, (now - state.startedAt) / 1000) : null

  return (
    <div className="running">
      <div className="running-text">
        <strong>검사하는 중{state.kind ? `: ${KIND_TITLE[state.kind]}` : ''}</strong>
        <span className="muted">
          대상 {pathLabel(state.path)}
          {elapsed != null && ` · ${formatDuration(elapsed)} 지남`}
        </span>
      </div>
      <Button busy={stopping} onClick={onStop}>
        {stopping ? '중지하는 중…' : '중지'}
      </Button>
      <ProgressBar indeterminate label="검사 진행 중" />
    </div>
  )
}

function ResultCard({ result }: { result: VerifyResult }) {
  const { source, dest } = result
  const countDiffers = source != null && dest != null && source.count !== dest.count
  const bytesDiffer = source != null && dest != null && source.bytes !== dest.bytes

  return (
    <article className={result.ok ? 'result is-ok' : 'result is-fail'}>
      <header className="result-head">
        <Badge tone={result.ok ? 'ok' : 'danger'}>{result.ok ? '이상 없음' : '문제 발견'}</Badge>
        <strong>{KIND_TITLE[result.kind]}</strong>
        <span className="muted">
          대상 {pathLabel(result.path)} · {formatDateTime(result.finishedAt)} ·{' '}
          {formatDuration(Math.max(0, (result.finishedAt - result.startedAt) / 1000))} 걸림
        </span>
      </header>

      <p className="result-summary">{result.summary}</p>

      {(source || dest) && (
        <table className="compare">
          <thead>
            <tr>
              <th scope="col">위치</th>
              <th scope="col">파일 수</th>
              <th scope="col">용량</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">MEGA (원본)</th>
              <td>{source ? `${formatCount(source.count)}개` : '-'}</td>
              <td>{source ? formatBytes(source.bytes) : '-'}</td>
            </tr>
            <tr>
              <th scope="row">암호화 보관함</th>
              <td className={countDiffers ? 'text-danger' : undefined}>{dest ? `${formatCount(dest.count)}개` : '-'}</td>
              <td className={bytesDiffer ? 'text-danger' : undefined}>{dest ? formatBytes(dest.bytes) : '-'}</td>
            </tr>
          </tbody>
        </table>
      )}

      <PathList title="보관함에 없는 파일" rows={result.missingOnDst} total={result.missingCount} file={result.listFile} />
      <PathList title="크기나 내용이 다른 파일" rows={result.differ} total={result.differCount} file={result.listFile} />
      <PathList title="검사 중 생긴 오류" rows={result.errors} total={result.errorCount} file={result.listFile} />
    </article>
  )
}

const MAX_ROWS = 500

/** Collapsed by default; the rows only exist in the page while the list is open. */
function PathList({
  title,
  rows,
  total: totalCount,
  file
}: {
  title: string
  rows?: string[]
  total?: number
  file?: string
}) {
  const [open, setOpen] = useState(false)
  if (!rows || rows.length === 0) return null
  const shown = open ? rows.slice(0, MAX_ROWS) : []
  const total = totalCount ?? rows.length

  return (
    <div className="pathlist">
      <button type="button" className="pathlist-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronIcon open={open} />
        <span>{title}</span>
        <Badge tone="danger">{formatCount(total)}건</Badge>
      </button>
      {open && (
        <>
          <ul className="pathlist-rows">
            {shown.map((row, i) => (
              <li key={i}>{row}</li>
            ))}
          </ul>
          {total > shown.length && (
            <p className="muted small">
              전체 {formatCount(total)}건 중 처음 {formatCount(shown.length)}건만 보여 줍니다.
              {file ? ` 전체 목록은 이 파일에 있습니다: ${file}` : ''}
            </p>
          )}
        </>
      )}
    </div>
  )
}
