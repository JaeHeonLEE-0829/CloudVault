import { useState } from 'react'
import type { SetupStatus } from '../../../shared/types'
import { call } from '../api'
import { useAction } from '../useAction'
import { Button, ErrorText, Loading, Notice, Screen, cx } from '../ui'

type Props = {
  status: SetupStatus | null
  /** Why the status could not be read, if it could not. */
  error: string | null
  loading: boolean
  reload: () => Promise<SetupStatus | null>
}

export default function MegaScreen({ status, error, loading, reload }: Props) {
  return (
    <Screen title="MEGA 로그인" lead="옮겨 올 자료가 있는 MEGA 계정입니다. 이 앱은 MEGA에서 파일을 읽기만 합니다.">
      {!status && error && (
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
      {status && <MegaLogin done={status.hasSource} reload={reload} />}
    </Screen>
  )
}

function MegaLogin({ done, reload }: { done: boolean; reload: () => Promise<SetupStatus | null> }) {
  const [reopen, setReopen] = useState(false)
  const [user, setUser] = useState('')
  const [pass, setPass] = useState('')
  const [code, setCode] = useState('')

  const login = useAction(async () => {
    await call('setup:createMega', {
      user: user.trim(),
      pass,
      ...(code ? { twoFactor: code } : {})
    })
    setPass('')
    setCode('')
    setReopen(false)
    await reload()
  })

  const codeValid = code === '' || /^\d{6}$/.test(code)
  const canSubmit = user.trim() !== '' && pass !== '' && codeValid
  const showForm = !done || reopen

  return (
    <section className={cx('card step', done && 'is-done')}>
      <div className="step-body">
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
      </div>
    </section>
  )
}
