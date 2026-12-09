import { useEffect, useState } from 'react'
import type { Usage } from '../../../shared/types'
import { call, subscribe } from '../api'
import { formatBytes, percent } from '../format'
import { useAction } from '../useAction'
import { Button, Empty, ErrorText, Loading, ProgressBar } from '../ui'

// ---------------------------------------------------------------------------
// Storage usage
// ---------------------------------------------------------------------------

export default function UsageCard() {
  const [usage, setUsage] = useState<Usage | null>(null)
  const load = useAction(async () => setUsage(await call('vault:usage')))
  const loadRun = load.run
  useEffect(() => {
    void loadRun()
  }, [loadRun])
  // A run of the bin (a delete for good frees space) has ended: the space it freed shows without a press of the button.
  useEffect(
    () =>
      subscribe('bin:running', ({ running }) => {
        if (running === null) void loadRun()
      }),
    [loadRun]
  )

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
