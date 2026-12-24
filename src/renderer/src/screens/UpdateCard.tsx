// v13.20: 설정 > 업데이트. 지금 버전, 주기적 자동 업데이트, [업데이트 확인] / [지금 업데이트] / [지금 다시 시작해 업데이트],
// GitHub 토큰(비공개 저장소). 상태는 main 이 'update:changed' 로 밀어 준다. 토큰 값은 main 으로만 가고 돌아오지 않는다.
import { useEffect, useState } from 'react'
import { compareVersions, releaseName, type UpdateChannel, type UpdateRelease, type UpdateState } from '../../../shared/update'
import { call } from '../api'
import { useAction } from '../useAction'
import { useLive } from '../useLive'
import { Badge, Button, Choice, Empty, ErrorText, Loading, Modal, Notice, ProgressBar } from '../ui'
import { Row } from './SettingsScreen'
import {
  UPDATE_AUTO_HELP,
  UPDATE_AUTO_LABEL,
  UPDATE_CHANNELS,
  UPDATE_CHANNEL_HELP,
  UPDATE_CHANNEL_LABEL,
  UPDATE_CURRENT_LABEL,
  UPDATE_FOLLOW_BUTTON,
  UPDATE_LEAD,
  UPDATE_LISTS,
  UPDATE_ON_OFF,
  UPDATE_PICK_BUTTON,
  UPDATE_STATUS_LABEL,
  UPDATE_TOKEN_CLEAR,
  UPDATE_TOKEN_HELP,
  UPDATE_TOKEN_LABEL,
  UPDATE_TOKEN_SAVE,
  UPDATE_TOKEN_SAVED,
  UPDATE_TITLE,
  formatPercent,
  lastCheckedLine,
  lastCommit,
  pickNotes,
  pinnedLine,
  primaryAction,
  primaryLabel,
  progressLine,
  releaseMeta,
  updateBadge,
  updateLine,
  versionLine
} from './updateView'

const getUpdate = (): Promise<UpdateState> => call('update:get')

/** [다른 버전 고르기]: 최근 버전 목록, 하나를 누르면 같은 창이 확인을 묻는다. */
function PickDialog(p: { current: string; onPicked: (s: UpdateState) => void; onClose: () => void }) {
  const [list, setList] = useState<UpdateRelease[] | null>(null)
  const [ask, setAsk] = useState<UpdateRelease | null>(null)
  const [kind, setKind] = useState<UpdateChannel>('stable')
  const shown = list?.filter((r) => r.prerelease === (kind === 'test'))
  const load = useAction(async () => setList(await call('update:list')))
  const loadRun = load.run
  useEffect(() => void loadRun(), [loadRun])
  const pick = useAction(async (tag: string) => {
    p.onPicked(await call('update:pick', { tag }))
    p.onClose()
  })

  if (ask) {
    // Esc 는 [취소]와 같다: 목록으로 돌아간다.
    return (
      <Modal title={`${releaseName(ask)}을 설치할까요?`} onClose={() => !pick.busy && setAsk(null)}>
        {pickNotes(ask.version, p.current).map((line) => (
          <p key={line}>{line}</p>
        ))}
        <ErrorText>{pick.error}</ErrorText>
        <div className="row">
          <Button variant="primary" busy={pick.busy} onClick={() => void pick.run(ask.tag)}>
            이 버전 받기
          </Button>
          <Button disabled={pick.busy} onClick={() => setAsk(null)}>
            취소
          </Button>
        </div>
      </Modal>
    )
  }
  return (
    <Modal title={UPDATE_PICK_BUTTON} onClose={p.onClose}>
      {load.busy && <Loading />}
      <ErrorText>{load.error}</ErrorText>
      <Choice label="버전 종류" value={kind} choices={UPDATE_LISTS} onChange={setKind} />
      {shown?.length === 0 && <Empty>고를 수 있는 버전이 없습니다.</Empty>}
      {shown?.map((r) => (
        <Notice
          key={r.tag}
          tone="neutral"
          title={releaseName(r)}
          action={
            compareVersions(r.version, p.current) === 0 ? (
              <Badge tone="ok">지금 버전</Badge>
            ) : (
              <Button small aria-label={`${releaseName(r)} 고르기`} onClick={() => setAsk(r)}>
                고르기
              </Button>
            )
          }
        >
          {lastCommit(r) && <p>{lastCommit(r)}</p>}
          <span className="muted small">{releaseMeta(r)}</span>
          {r.notes.trim() !== '' && (
            <details>
              <summary>바뀐 내용</summary>
              <p className="small" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {r.notes.trim()}
              </p>
            </details>
          )}
        </Notice>
      ))}
      <div className="row">
        <Button onClick={p.onClose}>닫기</Button>
      </div>
    </Modal>
  )
}

export default function UpdateCard({ active }: { active: boolean }) {
  const live = useLive('update:changed', getUpdate)
  const s = live.state
  const reload = live.reload
  useEffect(() => {
    if (active) void reload()
  }, [active, reload])

  const check = useAction(async () => live.set(await call('update:check')))
  const download = useAction(async () => live.set(await call('update:download')))
  const install = useAction(async () => live.set(await call('update:install')))
  const setAuto = useAction(async (on: boolean) => live.set(await call('update:setAuto', { on })))
  const setChannel = useAction(async (channel: UpdateChannel) => live.set(await call('update:setChannel', { channel })))
  const follow = useAction(async () => {
    await call('update:setAuto', { on: true })
    live.set(await call('update:check'))
  })
  const [picking, setPicking] = useState(false)
  const [token, setToken] = useState('')
  const saveToken = useAction(async () => {
    const next = await call('update:setToken', { token })
    setToken('')
    live.set(next)
  })
  const clearToken = useAction(async () => live.set(await call('update:clearToken')))

  const phase = s?.phase ?? null
  const badge = updateBadge(s)
  const action = primaryAction(s)
  const percent = formatPercent(s?.progress ?? null)
  const checked = lastCheckedLine(s?.checkedAt ?? null)
  const pinned = pinnedLine(s)
  const actionError = setChannel.error ?? follow.error ?? check.error ?? download.error ?? install.error ?? setAuto.error ?? clearToken.error

  const onPrimary = (): void => {
    if (action === 'check') void check.run()
    else if (action === 'download') void download.run()
    else if (action === 'install') void install.run()
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>{UPDATE_TITLE}</h2>
        {badge && <Badge tone={badge.tone}>{badge.text}</Badge>}
      </div>
      <p className="muted">{UPDATE_LEAD}</p>

      <Row label={UPDATE_CURRENT_LABEL}>
        <span className="set-text">{s ? versionLine(s.currentVersion) : '…'}</span>
      </Row>

      <Row label={UPDATE_AUTO_LABEL} help={UPDATE_AUTO_HELP}>
        <Choice
          label={UPDATE_AUTO_LABEL}
          value={s?.autoUpdate === false ? 'off' : 'on'}
          choices={UPDATE_ON_OFF}
          disabled={!s || setAuto.busy}
          onChange={(v) => void setAuto.run(v === 'on')}
        />
      </Row>

      {pinned && (
        <div className="row">
          <span className="set-text">{pinned}</span>
          <Button small busy={follow.busy} onClick={() => void follow.run()}>
            {UPDATE_FOLLOW_BUTTON}
          </Button>
        </div>
      )}

      <Row label={UPDATE_CHANNEL_LABEL} help={UPDATE_CHANNEL_HELP}>
        <Choice
          label={UPDATE_CHANNEL_LABEL}
          value={s?.channel ?? 'stable'}
          choices={UPDATE_CHANNELS}
          disabled={!s || setChannel.busy}
          onChange={(v) => void setChannel.run(v)}
        />
      </Row>

      <Row label={UPDATE_STATUS_LABEL}>
        <div className="row">
          <span className="set-text">{updateLine(s)}</span>
          {action !== 'none' && (
            <Button
              variant={action === 'check' ? 'default' : 'primary'}
              small
              busy={action === 'check' ? check.busy : action === 'download' ? download.busy : install.busy}
              onClick={onPrimary}
            >
              {primaryLabel(action, phase)}
            </Button>
          )}
          <Button small disabled={!s || phase === 'installing'} onClick={() => setPicking(true)}>
            {UPDATE_PICK_BUTTON}
          </Button>
        </div>
      </Row>

      {active && picking && s && <PickDialog current={s.currentVersion} onPicked={live.set} onClose={() => setPicking(false)} />}

      {phase === 'downloading' && (
        <>
          <ProgressBar value={percent ?? undefined} indeterminate={percent === null} tone="info" label="업데이트 내려받기" />
          <p className="muted small">{progressLine(s?.progress ?? null)}</p>
        </>
      )}

      {s && (phase === 'auth' || phase === 'error') && s.error && <ErrorText>{s.error}</ErrorText>}

      <p className="muted small">{UPDATE_TOKEN_HELP}</p>
      {s?.hasToken ? (
        <div className="row">
          <span className="set-text">{UPDATE_TOKEN_SAVED}</span>
          <Button small busy={clearToken.busy} onClick={() => void clearToken.run()}>
            {UPDATE_TOKEN_CLEAR}
          </Button>
        </div>
      ) : (
        <div className="form">
          <label className="field">
            <span className="field-label">{UPDATE_TOKEN_LABEL}</span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              placeholder="github_pat_… 또는 ghp_…"
              readOnly={saveToken.busy}
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && token.trim() !== '' && !saveToken.busy) void saveToken.run()
              }}
            />
          </label>
          <div className="row">
            <Button
              variant="primary"
              small
              busy={saveToken.busy}
              disabled={token.trim() === ''}
              onClick={() => void saveToken.run()}
            >
              {UPDATE_TOKEN_SAVE}
            </Button>
          </div>
          <ErrorText>{saveToken.error}</ErrorText>
        </div>
      )}

      {actionError && <ErrorText>{actionError}</ErrorText>}
      {checked && <p className="muted small">{checked}</p>}
    </section>
  )
}
