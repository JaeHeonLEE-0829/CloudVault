// Read-only verification of the migrated data. Nothing here writes to either side.
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildCheck, joinFs } from '../rclone/commands'
import { waitJob, type RcCaller } from '../rclone/client'
import type { VerifyKind, VerifyResult, VerifyState } from '../../shared/types'

export const LIST_CAP = 500

/** '3개 적음', '1,200바이트 많음', '같음'. */
const gapText = (n: number, unit: string): string => (n === 0 ? '같음' : `${Math.abs(n).toLocaleString('ko-KR')}${unit} ${n < 0 ? '적음' : '많음'}`)

export type VerifierDeps = {
  rc: () => RcCaller
  sourceRemote: string
  destRemote: string
  reportPath: string
  pollMs?: number
}

export class Verifier extends EventEmitter {
  state: VerifyState = { running: false, results: [] }
  private stopRequested = false
  private done?: Promise<void>

  constructor(private deps: VerifierDeps) {
    super()
    if (existsSync(deps.reportPath)) {
      try {
        const saved = JSON.parse(readFileSync(deps.reportPath, 'utf8')) as VerifyResult[]
        // Reports written before the cap existed can hold hundreds of thousands of paths.
        this.state.results = saved.map((r) => ({
          ...r,
          missingCount: r.missingCount ?? r.missingOnDst?.length,
          differCount: r.differCount ?? r.differ?.length,
          errorCount: r.errorCount ?? r.errors?.length,
          missingOnDst: r.missingOnDst?.slice(0, LIST_CAP),
          differ: r.differ?.slice(0, LIST_CAP),
          errors: r.errors?.slice(0, LIST_CAP)
        }))
      } catch {
        /* unreadable report history is not fatal */
      }
    }
  }

  private update(): void {
    this.emit('update', this.state)
  }

  run(kind: VerifyKind, p: string): VerifyState {
    if (this.state.running) throw new Error('이미 검증이 진행 중입니다.')
    this.stopRequested = false
    this.state = { ...this.state, running: true, kind, path: p, startedAt: Date.now(), error: undefined }
    this.update()
    this.done = this.execute(kind, p)
      .then((result) => {
        this.state.results = [result, ...this.state.results].slice(0, 50)
        try {
          mkdirSync(path.dirname(this.deps.reportPath), { recursive: true })
          writeFileSync(this.deps.reportPath, JSON.stringify(this.state.results, null, 2))
        } catch {
          this.state.error = '검사는 끝났지만 결과를 파일에 저장하지 못했습니다. 앱을 끄면 이 결과는 사라집니다.'
        }
      })
      .catch((e) => {
        this.state.error = this.stopRequested ? '검증을 중지했습니다.' : `마지막 검사가 오류로 끝났습니다: ${String(e?.message ?? e)}`
      })
      .finally(() => {
        this.state.running = false
        this.update()
      })
    return this.state
  }

  async stop(): Promise<VerifyState> {
    this.stopRequested = true
    await this.done
    return this.state
  }

  /** Resolves when the current run has finished (used by tests). */
  async wait(): Promise<VerifyState> {
    await this.done
    return this.state
  }

  private async job(pathName: string, params: Record<string, unknown>): Promise<any> {
    const rc = this.deps.rc()
    const { jobid } = await rc<{ jobid: number }>(pathName, { ...params, _async: true })
    const st = await waitJob(rc, jobid, { pollMs: this.deps.pollMs, shouldStop: () => this.stopRequested })
    if (st.stopped) throw new Error('stopped')
    return st
  }

  private async execute(kind: VerifyKind, p: string): Promise<VerifyResult> {
    const startedAt = Date.now()
    const srcFs = joinFs(this.deps.sourceRemote, p)
    const dstFs = joinFs(this.deps.destRemote, p)
    const base = { kind, path: p, startedAt }

    if (kind === 'size') {
      const [s, d] = await Promise.all([
        this.job('operations/size', { fs: srcFs }),
        this.job('operations/size', { fs: dstFs })
      ])
      if (!s.success) throw new Error(`원본 크기 계산 실패: ${s.error}`)
      if (!d.success) throw new Error(`보관함 크기 계산 실패: ${d.error}`)
      const source = { count: s.output.count, bytes: s.output.bytes }
      const dest = { count: d.output.count, bytes: d.output.bytes }
      const ok = source.count === dest.count && source.bytes === dest.bytes
      return {
        ...base,
        finishedAt: Date.now(),
        ok,
        source,
        dest,
        summary: ok
          ? '파일 개수와 총 용량이 일치합니다.'
          : `일치하지 않습니다. 보관함이 MEGA보다 파일 수 ${gapText(dest.count - source.count, '개')}, 용량 ${gapText(dest.bytes - source.bytes, '바이트')}.`
      }
    }

    const cmd = buildCheck({ srcFs, dstFs, download: kind === 'download' })
    const st = await this.job(cmd.path, cmd.params)
    const out = st.output ?? {}
    const missingOnDst: string[] = out.missingOnDst ?? []
    const differ: string[] = out.differ ?? []
    const errors: string[] = out.error ?? []
    if (!st.success && !missingOnDst.length && !differ.length && !errors.length) {
      // The check itself could not run (login, listing ...), as opposed to finding differences.
      throw new Error(`검증을 실행하지 못했습니다: ${st.error}`)
    }
    const ok = st.success && out.success !== false && !missingOnDst.length && !differ.length && !errors.length
    // A whole-account check can report hundreds of thousands of paths. Keep the
    // state small and put the complete lists in a file instead.
    let listFile: string | undefined
    if (Math.max(missingOnDst.length, differ.length, errors.length) > LIST_CAP) {
      listFile = path.join(path.dirname(this.deps.reportPath), 'verify-lists', `${startedAt}.txt`)
      mkdirSync(path.dirname(listFile), { recursive: true })
      const section = (title: string, rows: string[]): string => `# ${title} (${rows.length})\r\n${rows.join('\r\n')}\r\n\r\n`
      writeFileSync(
        listFile,
        '﻿' + section('보관함에 없는 파일', missingOnDst) + section('크기나 내용이 다른 파일', differ) + section('검사 중 생긴 오류', errors)
      )
    }
    return {
      ...base,
      finishedAt: Date.now(),
      ok,
      missingOnDst: missingOnDst.slice(0, LIST_CAP),
      differ: differ.slice(0, LIST_CAP),
      errors: errors.slice(0, LIST_CAP),
      missingCount: missingOnDst.length,
      differCount: differ.length,
      errorCount: errors.length,
      listFile,
      summary: ok
        ? kind === 'download'
          ? '모든 파일의 내용이 일치합니다.'
          : '모든 파일이 보관함에 있고 크기가 일치합니다.'
        : `누락 ${missingOnDst.length}개, 불일치 ${differ.length}개, 오류 ${errors.length}개`
    }
  }
}
