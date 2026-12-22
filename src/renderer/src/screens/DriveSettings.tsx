import { useEffect, useState } from 'react'
import type { MountState } from '../../../shared/types'
import { call } from '../api'
import { useAction } from '../useAction'
import { Button, ErrorText, Loading, Notice, Spinner } from '../ui'
import { mountExplain, winfspMissingText } from './connectionView'

/** The `연결` group of the settings: what the connection line leaves out. */
export default function DriveSettings({ winfspInstalled, active }: { winfspInstalled: boolean; active: boolean }) {
  const [mount, setMount] = useState<MountState | null>(null)

  const load = useAction(async () => setMount(await call('vault:mountState')))
  const loadRun = load.run
  // Re-check whenever the screen comes back into view.
  useEffect(() => {
    if (active) void loadRun()
  }, [active, loadRun])

  const setAuto = useAction(async (enabled: boolean) => setMount(await call('vault:setAutoMount', { enabled })))
  const open = useAction(() => call('vault:openMount'))

  return (
    <section className="card">
      <h2>연결</h2>
      <Notice tone="info" title="이 파일들은 CloudVault로만 볼 수 있습니다">
        <p>
          보관함의 파일은 암호화되어 있어서 Google Drive 웹사이트나 휴대폰의 Google Drive 앱에서는 이름도 내용도 알아볼 수
          없습니다. 파일을 보거나 꺼내려면 CloudVault(이 앱이나 iOS 앱)를 사용하세요.
        </p>
      </Notice>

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
          <p className="muted">{mountExplain(mount)}</p>

          {!winfspInstalled && !mount.mounted && <p className="msg msg-warn">{winfspMissingText('settings')}</p>}

          {mount.mounted && (
            <div className="row">
              <Button busy={open.busy} onClick={() => void open.run()}>
                탐색기에서 열기
              </Button>
            </div>
          )}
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
          <p className="muted small">켜 두면 Windows에 로그인할 때 앱도 트레이에서 함께 시작합니다.</p>
          <ErrorText>{setAuto.error}</ErrorText>
        </>
      )}
    </section>
  )
}
