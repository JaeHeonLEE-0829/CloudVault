import { useState, type ReactNode } from 'react'
import type { SetupStatus } from '../../../shared/types'
import { call } from '../api'
import { formatMonthDay } from '../format'
import { useAction } from '../useAction'
import { Badge, Button, CheckIcon, ErrorText, Loading, Notice, OkText, Screen, cx } from '../ui'

type Props = {
  status: SetupStatus | null
  loading: boolean
  error: string | null
  reload: () => Promise<SetupStatus | null>
}

export default function SetupScreen({ status, loading, error, reload }: Props) {
  return (
    <Screen
      title="연결 설정"
      lead="아래 네 단계를 위에서부터 차례로 마치면 MEGA의 파일을 Google Drive로 암호화해서 옮길 준비가 끝납니다."
      actions={
        <Button small busy={loading && status !== null} onClick={() => void reload()}>
          상태 다시 확인
        </Button>
      }
    >
      {error && (
        <Notice
          tone="danger"
          title="현재 설정 상태를 불러오지 못했습니다."
          action={
            <Button small busy={loading} onClick={() => void reload()}>
              다시 시도
            </Button>
          }
        >
          <p>{error}</p>
        </Notice>
      )}

      {!status && !error && <Loading>설정 상태를 확인하는 중…</Loading>}

      {status && (
        <>
          <ol className="steps">
            <li>
              <MegaStep done={status.hasSource} reload={reload} />
            </li>
            <li>
              <DriveStep
                done={status.hasDrive}
                sharedClient={status.driveSharedClient}
                connection={status}
                reload={reload}
              />
            </li>
            <li>
              <VaultStep
                done={status.hasVault}
                driveReady={status.hasDrive}
                resettable={status.vaultResettable}
                reload={reload}
              />
            </li>
            <li>
              <RecoveryKitStep done={status.recoveryKitSaved} vaultReady={status.hasVault} reload={reload} />
            </li>
          </ol>
          <SystemInfo status={status} />
        </>
      )}
    </Screen>
  )
}

function Step({
  index,
  title,
  done,
  children
}: {
  index: number
  title: string
  done: boolean
  children: ReactNode
}) {
  return (
    <section className={cx('card step', done && 'is-done')}>
      <header className="step-head">
        <span className="step-mark" aria-hidden="true">
          {done ? <CheckIcon /> : index}
        </span>
        <h2>{title}</h2>
        <Badge tone={done ? 'ok' : 'neutral'}>{done ? '완료' : '아직 안 함'}</Badge>
      </header>
      <div className="step-body">{children}</div>
    </section>
  )
}

type StepProps = { done: boolean; reload: () => Promise<SetupStatus | null> }

function MegaStep({ done, reload }: StepProps) {
  const [reopen, setReopen] = useState(false)
  const [user, setUser] = useState('')
  const [pass, setPass] = useState('')
  const [code, setCode] = useState('')

  const login = useAction(async () => {
    await call('setup:createMega', { user: user.trim(), pass, ...(code ? { twoFactor: code } : {}) })
    setPass('')
    setCode('')
    setReopen(false)
    await reload()
  })

  const codeValid = code === '' || /^\d{6}$/.test(code)
  const canSubmit = user.trim() !== '' && pass !== '' && codeValid
  const showForm = !done || reopen

  return (
    <Step index={1} title="MEGA 로그인" done={done}>
      <p className="muted">
        파일을 가져올 MEGA 계정입니다. 이 앱은 MEGA에서 파일을 <strong>읽기만</strong> 하며, 지우거나 바꾸지 않습니다.
      </p>

      {done && !reopen && (
        <div className="row">
          <span>MEGA 계정이 연결되어 있습니다.</span>
          <Button small onClick={() => setReopen(true)}>
            다시 로그인
          </Button>
        </div>
      )}

      {showForm && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault()
            if (canSubmit) void login.run()
          }}
        >
          <label className="field">
            <span className="field-label">MEGA 이메일</span>
            <input
              type="email"
              value={user}
              onChange={(e) => setUser(e.target.value)}
              autoComplete="username"
              spellCheck={false}
              disabled={login.busy}
              placeholder="name@example.com"
            />
          </label>
          <label className="field">
            <span className="field-label">MEGA 비밀번호</span>
            <input
              type="password"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              autoComplete="current-password"
              disabled={login.busy}
            />
          </label>
          <label className="field">
            <span className="field-label">
              2단계 인증 코드 <span className="optional">선택</span>
            </span>
            <input
              className="input-code"
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              autoComplete="one-time-code"
              disabled={login.busy}
              placeholder="6자리 숫자"
              aria-invalid={!codeValid}
            />
            <span className="field-hint">
              MEGA 계정에 2단계 로그인을 켜 둔 경우에만 필요합니다. 인증 앱에 보이는 6자리 숫자를 넣고, 숫자가 바뀌기
              전에 바로 로그인을 눌러 주세요. 2단계 로그인을 쓰지 않으면 비워 두세요.
            </span>
            {!codeValid && <span className="field-hint field-hint-error">숫자 6자리를 모두 입력해 주세요.</span>}
          </label>

          <div className="row">
            <Button type="submit" variant="primary" busy={login.busy} disabled={!canSubmit}>
              {login.busy ? 'MEGA에 로그인하는 중…' : 'MEGA 로그인'}
            </Button>
            {login.busy && (
              <span className="muted">
                파일이 많은 계정은 전체 목록을 받아오느라 1~2분 넘게 걸립니다. 멈춘 것이 아니니 기다려 주세요.
              </span>
            )}
            {done && !login.busy && (
              <Button variant="link" onClick={() => setReopen(false)}>
                취소
              </Button>
            )}
          </div>
          <ErrorText>{login.error}</ErrorText>
        </form>
      )}
    </Step>
  )
}

type DriveConnection = Pick<SetupStatus, 'driveClient' | 'driveClientMasked' | 'driveLoggedInAt' | 'driveLoginExpiry'>

const DAY_MS = 24 * 60 * 60 * 1000
const pad = (n: number): string => String(n).padStart(2, '0')

/** Epoch ms -> '12월 1일 22:27' (with the year when it is not the current one). */
function formatMonthDayTime(ms: number): string {
  const d = new Date(ms)
  return `${formatMonthDay(ms)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** What Google answered about how long the sign-in lasts. Warns from three days before it runs out. */
function LoginExpiry({ expiry }: { expiry: NonNullable<DriveConnection['driveLoginExpiry']> }) {
  // Google's refresh answer named no expiry: that is what is shown, not a promise that it never runs out.
  if (expiry.kind === 'none') return <>만료 기한 없음 (Google 응답 기준)</>
  if (expiry.kind === 'unknown') return <span className="muted">확인하지 못했습니다</span>
  if (expiry.kind === 'expired') {
    return <span className="msg-warn">로그인이 만료되었습니다 — ‘Google 다시 로그인’을 눌러 주세요</span>
  }
  return (
    <span className={cx(expiry.at - Date.now() <= 3 * DAY_MS && 'msg-warn')}>
      {formatMonthDayTime(expiry.at)} 에 만료 — 그 전에 ‘Google 다시 로그인’을 눌러 주세요
    </span>
  )
}

/** The state of the Google connection: which client it uses, when it was signed in and whether that runs out. */
function DriveConnectionInfo({ connection: c }: { connection: DriveConnection }) {
  if (!c.driveClient) return null
  return (
    <>
      <p>
        {c.driveClient === 'own'
          ? `내 클라이언트 ID로 연결됨${c.driveClientMasked ? ` (${c.driveClientMasked})` : ''}`
          : 'rclone 공용 클라이언트로 연결됨 — 속도 제한이 있어 권하지 않습니다'}
      </p>
      {(c.driveLoggedInAt !== undefined || c.driveLoginExpiry) && (
        <dl className="facts facts-compact">
          {/* Sign-ins made before this was kept have no time: the line is left out rather than guessed. */}
          {c.driveLoggedInAt !== undefined && (
            <div>
              <dt>마지막 로그인</dt>
              <dd>{formatMonthDayTime(c.driveLoggedInAt)}</dd>
            </div>
          )}
          {c.driveLoginExpiry && (
            <div>
              <dt>로그인 유지</dt>
              <dd>
                <LoginExpiry expiry={c.driveLoginExpiry} />
              </dd>
            </div>
          )}
        </dl>
      )}
    </>
  )
}

function DriveStep({
  done,
  sharedClient,
  connection,
  reload
}: StepProps & { sharedClient: boolean; connection: DriveConnection }) {
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [own, setOwn] = useState(false)
  /** Set once a sign-in from this screen has finished: the client the new connection uses, if the status says. */
  const [signedIn, setSignedIn] = useState<{ client?: 'own' | 'shared' } | null>(null)
  const idOk = !own || (clientId.trim() !== '' && clientSecret.trim() !== '')
  const cancel = useAction(async () => {
    await call('setup:cancelDrive')
  })
  const login = useAction(async () => {
    setSignedIn(null)
    await call('setup:createDrive', own ? { clientId: clientId.trim(), clientSecret: clientSecret.trim() } : {})
    setClientId('')
    setClientSecret('')
    setOwn(false)
    const status = await reload()
    setSignedIn({ client: status?.driveClient })
  })

  return (
    <Step index={2} title="Google 로그인" done={done}>
      <p className="muted">
        암호화한 파일을 보관할 Google Drive 계정입니다. 버튼을 누르면 인터넷 브라우저가 열리고, 거기에서 Google
        계정으로 로그인한 뒤 접근을 허용하면 됩니다.
      </p>
      {done && <DriveConnectionInfo connection={connection} />}
      {done && sharedClient && (
        <Notice tone="warn" title="지금은 여러 사람이 함께 쓰는 공용 접속 키로 연결되어 있습니다">
          <p>
            공용 키는 Google이 분당 요청 수를 제한해서 대용량 전송이 느려지거나 실패할 수 있고, 2026년 중 사용이
            중단될 예정입니다. 큰 이전을 시작하기 전에 본인 전용 키(클라이언트 ID)를 만들어 아래에 넣고 다시
            로그인하세요.
          </p>
        </Notice>
      )}
      <label className="check">
        <input type="checkbox" checked={own} onChange={(e) => setOwn(e.target.checked)} disabled={login.busy} />
        <span>
          {done && !sharedClient
            ? '다른 접속 키(클라이언트 ID)로 바꾸기'
            : '내 전용 Google 접속 키(클라이언트 ID) 사용'}
        </span>
      </label>
      {own && (
        <div className="form">
          <label className="field">
            <span className="field-label">클라이언트 ID</span>
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="….apps.googleusercontent.com"
              spellCheck={false}
              disabled={login.busy}
            />
          </label>
          <span className="field-hint">
            Google Cloud Console → API 및 서비스 → 사용자 인증 정보에서 만든 “OAuth 클라이언트 ID”(유형: 데스크톱 앱)의
            값입니다. ID는 “숫자-영문.apps.googleusercontent.com” 꼴의 긴 값이고, 프로젝트 이름이나 프로젝트 ID가
            아닙니다.
          </span>
          <label className="field">
            <span className="field-label">클라이언트 보안 비밀번호</span>
            <input
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              spellCheck={false}
              disabled={login.busy}
            />
          </label>
        </div>
      )}
      <div className="row">
        <Button
          variant={done ? 'default' : 'primary'}
          busy={login.busy}
          disabled={!idOk}
          onClick={() => void login.run()}
        >
          {login.busy ? '로그인을 기다리는 중…' : done ? 'Google 다시 로그인' : 'Google 계정으로 로그인'}
        </Button>
        {/* Unticked, the button signs in again with the stored client id. Not told so, the user typed it in every time. */}
        {done && !login.busy && !own && connection.driveClient === 'own' && (
          <span>
            클라이언트 ID는 이미 저장되어 있습니다. 바꾸려는 것이 아니면 비워 두고 ‘Google 다시 로그인’만 누르세요.
          </span>
        )}
      </div>
      {signedIn && (
        <OkText>
          {signedIn.client === 'own'
            ? 'Google 로그인 완료 — 내 클라이언트 ID로 연결했습니다.'
            : signedIn.client === 'shared'
              ? 'Google 로그인 완료 — rclone 공용 클라이언트로 연결했습니다.'
              : 'Google 로그인 완료.'}
        </OkText>
      )}
      {login.busy && (
        <Notice tone="info" title="브라우저에서 로그인을 마치면 자동으로 넘어갑니다">
          <p>
            몇 분 걸릴 수 있습니다. 브라우저 창이 보이지 않으면 작업 표시줄에서 브라우저를 확인해 주세요. 이 창은 그대로
            두면 됩니다.
          </p>
          <p>
            브라우저에 “액세스 차단됨”이나 오류가 나오면 아래 취소를 누르세요. 기존 Google 연결은 그대로 유지됩니다.
          </p>
          <div className="row">
            <Button busy={cancel.busy} onClick={() => void cancel.run()}>
              로그인 취소
            </Button>
          </div>
        </Notice>
      )}
      <ErrorText>{login.error}</ErrorText>
    </Step>
  )
}

function VaultStep({
  done,
  driveReady,
  resettable,
  reload
}: StepProps & { driveReady: boolean; resettable: boolean }) {
  const [manual, setManual] = useState(false)
  const reset = useAction(async () => {
    await call('setup:resetVault')
    await reload()
  })
  const [password, setPassword] = useState('')
  const [salt, setSalt] = useState('')
  const [reveal, setReveal] = useState(false)

  const create = useAction(async () => {
    await call('setup:createVault', manual ? { password, salt } : {})
    setPassword('')
    setSalt('')
    await reload()
  })

  const canSubmit = !manual || (password !== '' && salt !== '')

  return (
    <Step index={3} title="암호화 보관함 만들기" done={done}>
      <p className="muted">
        Google Drive 안에 암호화 보관함을 만듭니다. 여기에 들어가는 파일은 내용과 이름이 모두 암호화되어, Google을
        포함해 비밀번호 두 개를 모르는 누구도 볼 수 없습니다.
      </p>

      {done ? (
        <>
          <p>
            암호화 보관함이 만들어져 있습니다. 아래 4단계에서 복구 키트를 꼭 저장해 두세요.
          </p>
          {resettable ? (
            <>
              <p className="muted">
                아직 보관함에 올린 파일이 없어서, 지금은 비밀번호를 바꿔 다시 만들 수 있습니다. 파일을 하나라도 올린
                뒤에는 바꿀 수 없습니다. 다시 만들면 전에 저장한 복구 키트는 쓸모가 없어지므로 새로 저장해야 합니다.
              </p>
              <div className="row">
                <Button
                  busy={reset.busy}
                  onClick={() => {
                    if (window.confirm('지금 보관함 설정을 지우고 비밀번호를 새로 정할까요?\n(올린 파일이 없어 잃는 것은 없습니다.)')) {
                      void reset.run()
                    }
                  }}
                >
                  {reset.busy ? '지우는 중…' : '비밀번호를 바꿔 다시 만들기'}
                </Button>
              </div>
              <ErrorText>{reset.error}</ErrorText>
            </>
          ) : (
            <p className="muted">보관함에 이미 파일이 있거나 이전이 진행 중이어서 비밀번호는 더 이상 바꿀 수 없습니다.</p>
          )}
        </>
      ) : !driveReady ? (
        <p className="locked">2단계 Google 로그인을 먼저 마쳐야 만들 수 있습니다.</p>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault()
            if (canSubmit) void create.run()
          }}
        >
          <p>
            파일을 잠그고 여는 열쇠인 비밀번호 두 개를 정하는 단계입니다. MEGA나 Google 계정의 비밀번호·복구 키와는
            별개입니다.
          </p>
          {!manual && (
            <p>
              지금 설정: <strong>앱이 길고 안전한 비밀번호 두 개를 자동으로 만듭니다.</strong>{' '}
              <span className="muted">(권장. 만든 값은 4단계 복구 키트 파일에 적혀 나옵니다.)</span>
            </p>
          )}

          <label className="check">
            <input type="checkbox" checked={manual} onChange={(e) => setManual(e.target.checked)} disabled={create.busy} />
            <span>내가 직접 비밀번호 두 개를 정하기 (각각 12자 이상)</span>
          </label>

          {manual && (
            <>
              <label className="field">
                <span className="field-label">보관함 비밀번호</span>
                <input
                  type={reveal ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={create.busy}
                />
              </label>
              <label className="field">
                <span className="field-label">두 번째 비밀번호 (보조 비밀번호)</span>
                <input
                  type={reveal ? 'text' : 'password'}
                  value={salt}
                  onChange={(e) => setSalt(e.target.value)}
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={create.busy}
                />
                <span className="field-hint">
                  두 개 모두 있어야 파일을 열 수 있습니다. 길고 서로 다른 비밀번호를 쓰고, 입력한 그대로 정확히 보관하세요.
                </span>
              </label>
              <label className="check">
                <input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} />
                <span>입력한 비밀번호 보기</span>
              </label>
            </>
          )}

          <div className="row">
            <Button type="submit" variant="primary" busy={create.busy} disabled={!canSubmit}>
              {create.busy ? '만드는 중…' : '암호화 보관함 만들기'}
            </Button>
          </div>
          <ErrorText>{create.error}</ErrorText>
        </form>
      )}
    </Step>
  )
}

function RecoveryKitStep({ done, vaultReady, reload }: StepProps & { vaultReady: boolean }) {
  const [result, setResult] = useState<{ saved: boolean; path?: string } | null>(null)

  const save = useAction(async () => {
    setResult(null)
    const r = await call('setup:exportRecoveryKit')
    setResult(r)
    await reload()
  })

  return (
    <Step index={4} title="복구 키트 저장" done={done}>
      <Notice tone="danger" title="보관함 비밀번호 두 개를 잃어버리면 모든 파일을 영원히 잃습니다">
        <p>
          암호화 보관함의 파일은 비밀번호 두 개가 있어야만 열 수 있습니다. 이 PC가 고장 나거나 Windows를 다시 설치한 뒤
          비밀번호가 없으면, Google Drive에 파일이 그대로 남아 있어도 <strong>다시는 열 수 없습니다.</strong> Google도,
          이 앱도, 그 누구도 복구해 줄 수 없습니다.
        </p>
        <p>
          복구 키트는 그 비밀번호 두 개를 담은 파일입니다. 저장한 뒤 USB 메모리 같은 <strong>이 PC 밖의 장소</strong>에도
          한 부 더 보관해 두세요. 이 Google Drive에는 올리지 마세요.
        </p>
      </Notice>

      {!vaultReady ? (
        <p className="locked">3단계에서 암호화 보관함을 먼저 만들어야 저장할 수 있습니다.</p>
      ) : (
        <>
          <div className="row">
            <Button variant={done ? 'default' : 'primary'} busy={save.busy} onClick={() => void save.run()}>
              {done ? '복구 키트 한 부 더 저장' : '복구 키트 저장'}
            </Button>
            {!done && <span className="muted">저장을 마쳐야 이전을 시작할 수 있습니다.</span>}
          </div>
          {result?.saved && <OkText>복구 키트를 저장했습니다{result.path ? `: ${result.path}` : '.'}</OkText>}
          {result && !result.saved && (
            <p className="msg msg-warn">저장하지 않고 창을 닫았습니다. 저장할 위치를 고른 뒤 끝까지 저장해 주세요.</p>
          )}
          <ErrorText>{save.error}</ErrorText>
        </>
      )}
    </Step>
  )
}

const ACCOUNT_KIND: Record<string, string> = {
  mega: 'MEGA',
  drive: 'Google Drive',
  crypt: '암호화 보관함'
}

function SystemInfo({ status }: { status: SetupStatus }) {
  const kindOf = (name: string): string | undefined => {
    const type = status.remotes.find((r) => r.name === name)?.type
    return type ? (ACCOUNT_KIND[type] ?? type) : undefined
  }

  return (
    <section className="card">
      <h2>이 PC의 준비 상태</h2>
      <dl className="facts">
        <div>
          <dt>rclone 버전</dt>
          <dd>
            {status.rcloneVersion ? (
              <>
                {status.rcloneVersion}
                {status.rclonePath && <span className="fact-sub">{status.rclonePath}</span>}
              </>
            ) : (
              <Badge tone="danger">찾을 수 없음</Badge>
            )}
          </dd>
        </div>
        <div>
          <dt>WinFsp</dt>
          <dd>
            {status.winfspInstalled ? (
              <Badge tone="ok">설치됨</Badge>
            ) : (
              <>
                <Badge tone="warn">설치 안 됨</Badge>
                <span className="fact-sub">
                  보관함을 내 PC의 드라이브(예: V:)처럼 연결하는 기능에만 필요한 프로그램입니다. 설치하지 않아도 이전, 검증,
                  올리기·내려받기는 그대로 쓸 수 있습니다.
                </span>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>쓰기 금지(읽기 전용) 계정</dt>
          <dd>
            {status.protectedRemotes.length > 0 ? (
              <>
                <span className="chips">
                  {status.protectedRemotes.map((name) => {
                    const kind = kindOf(name)
                    return (
                      <span key={name} className="chip">
                        {name}
                        {kind && <span className="chip-kind">{kind}</span>}
                      </span>
                    )
                  })}
                </span>
                <span className="fact-sub">이 계정에는 앱이 어떤 경우에도 파일을 쓰거나 지우지 않습니다.</span>
              </>
            ) : status.hasSource ? (
              <span className="msg msg-error">
                MEGA 계정이 쓰기 금지 목록에 없습니다. 이전을 시작하지 말고 왼쪽 아래 ‘로그 열기’로 기록을 확인해 주세요.
              </span>
            ) : (
              <span className="muted">아직 없음 — MEGA에 로그인하면 자동으로 등록됩니다.</span>
            )}
          </dd>
        </div>
      </dl>
    </section>
  )
}
