// v13.20: 자동 업데이트의 main 쪽 — GitHub 의 최신 릴리즈를 확인하고(비공개 저장소라 토큰이 있어야 읽힌다),
// 설치 파일을 스트리밍으로 내려받아 SHA-256·크기를 확인한 뒤 `ready` 로 둔다. 설치는 index.ts 가 맡는다(앱을 끈
// 뒤 도우미가 조용히 설치하고, 사용자가 '지금 다시 시작'을 눌렀으면 앱을 다시 띄운다).
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { closeSync, createWriteStream, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  UPDATE_API_LATEST,
  UPDATE_API_LIST,
  UPDATE_FIRST_MS,
  UPDATE_INTERVAL_MS,
  UPDATE_OLDEST_PICK,
  UPDATE_PROGRESS_MS,
  UPDATE_TEXT,
  compareVersions,
  describeHttpFailure,
  digestMatches,
  githubHeaders,
  isNewer,
  parseLatest,
  parseReleases,
  releaseName,
  safeAssetName,
  type UpdateAsset,
  type UpdateChannel,
  type UpdateFetch,
  type UpdateRelease,
  type UpdateState
} from '../../shared/update'

/** GitHub 이 이만큼 아무것도 보내지 않으면 연결이 끊긴 것으로 보고 멈춘다(다시 시도할 수 있게). */
export const UPDATE_STALL_MS = 60_000

export type UpdaterDeps = {
  /** app.getVersion(): 릴리즈 빌드는 release.mjs 가 --config.extraMetadata.version 으로 넣은 '13.19.0'. */
  currentVersion: string
  /** 내려받은 파일을 두는 폴더 (%LOCALAPPDATA%\cloudvault-updater). */
  dir: string
  /** 저장된 GitHub 토큰(없으면 null). 부를 때마다 읽는다: 설정에서 바꾸면 바로 쓰인다. */
  token: () => string | null
  /** 자동 업데이트 설정(없으면 켜짐). */
  autoUpdate: () => boolean
  /** 주기 확인·자동 내려받기를 해도 되는가(기본 true). 개발용 실행에서는 false 로 둔다. */
  canAuto?: () => boolean
  /** 받는 방식(기본 정식만). */
  channel?: () => UpdateChannel
  /** 사용자가 골라 머무는 버전, 없으면 null. */
  pinned?: () => string | null
  /** 고른 버전에 머물게 설정을 저장한다(자동 업데이트를 끈다). 던지면 받지 않는다. */
  pin?: (version: string) => void
  fetch: UpdateFetch
  /** 한 줄 기록(토큰·주소 없이). */
  log: (line: string) => void
  /** 상태가 바뀔 때마다 통째로(진행률은 UPDATE_PROGRESS_MS 마다). */
  onChange: (state: UpdateState) => void
  /** 새 버전을 받아 확인까지 마쳤을 때 한 번. */
  notifyReady?: (release: UpdateRelease) => void
  now?: () => number
  /** 시험용: UPDATE_STALL_MS 대신. */
  stallMs?: number
}

const errorText = (e: unknown): string => String((e as { message?: unknown } | null)?.message ?? e).slice(0, 200)

export class Updater {
  private st: UpdateState
  private firstTimer: NodeJS.Timeout | null = null
  private tickTimer: NodeJS.Timeout | null = null
  private lastProgressAt = -Infinity
  /** 다른 버전을 고르거나 받는 방식을 바꾸면 는다: 그 전에 시작한 확인·내려받기의 결과는 버린다. */
  private turn = 0
  private abort: AbortController | null = null
  private running: Promise<unknown> = Promise.resolve()
  /** 마지막으로 읽은 고를 수 있는 버전들. */
  private listed: UpdateRelease[] = []
  private readonly now: () => number

  constructor(private readonly o: UpdaterDeps) {
    this.now = o.now ?? Date.now
    this.st = {
      phase: 'idle',
      currentVersion: o.currentVersion,
      autoUpdate: o.autoUpdate(),
      hasToken: this.tokenNow() !== null,
      channel: o.channel?.() ?? 'stable',
      pinned: o.pinned?.() ?? null,
      picked: false,
      latest: null,
      progress: null,
      error: null,
      checkedAt: null
    }
  }

  private tokenNow(): string | null {
    try {
      const t = this.o.token()
      return typeof t === 'string' && t !== '' ? t : null
    } catch {
      return null
    }
  }

  state(): UpdateState {
    return {
      ...this.st,
      autoUpdate: this.o.autoUpdate(),
      hasToken: this.tokenNow() !== null,
      channel: this.o.channel?.() ?? 'stable',
      pinned: this.o.pinned?.() ?? null
    }
  }

  private emit(patch: Partial<UpdateState>): UpdateState {
    this.st = { ...this.st, ...patch }
    const snap = this.state()
    try {
      this.o.onChange(snap)
    } catch {
      /* a listener must not break the updater */
    }
    return snap
  }

  /** Setting on and allowed here (a packaged build): periodic checks and automatic downloads happen. */
  private autoOn(): boolean {
    return this.o.autoUpdate() && (this.o.canAuto?.() ?? true)
  }

  /** 주기적 확인(자동 업데이트가 켜져 있을 때): 앱을 켠 뒤 UPDATE_FIRST_MS, 그 뒤 UPDATE_INTERVAL_MS 마다. */
  start(): void {
    this.stopTimers()
    if (!this.autoOn()) return
    this.firstTimer = setTimeout(() => void this.tick(), UPDATE_FIRST_MS)
    this.firstTimer.unref?.()
    this.tickTimer = setInterval(() => void this.tick(), UPDATE_INTERVAL_MS)
    this.tickTimer.unref?.()
  }

  stopTimers(): void {
    if (this.firstTimer) clearTimeout(this.firstTimer)
    if (this.tickTimer) clearInterval(this.tickTimer)
    this.firstTimer = null
    this.tickTimer = null
  }

  /** 자동 업데이트를 켜거나 끈다. 켜면 주기적 확인이 곧(15초 뒤) 시작되고, 고른 버전은 더 설치하지 않는다. */
  setAutoUpdate(on: boolean): UpdateState {
    if (on) this.start()
    else this.stopTimers()
    return on && this.st.picked ? this.reset() : this.emit({})
  }

  /** 받는 방식이 바뀐 뒤: 앞 방식으로 찾거나 받아 둔 것은 버린다(사용자가 고른 버전은 그대로). */
  channelChanged(): UpdateState {
    return this.st.picked ? this.emit({}) : this.reset()
  }

  private reset(): UpdateState {
    if (this.st.phase === 'installing') return this.state()
    this.turn++
    this.abort?.abort()
    return this.emit({ phase: 'idle', latest: null, picked: false, progress: null, error: null })
  }

  /** 토큰이나 설정이 바뀐 뒤: 있다/없다를 새로 읽고, 토큰을 기다리던 상태면 처음으로 돌린다. */
  refresh(): UpdateState {
    if (this.st.phase === 'auth') return this.emit({ phase: 'idle', error: null })
    return this.emit({})
  }

  private async tick(): Promise<void> {
    if (!this.autoOn()) return
    const p = this.st.phase
    if (p === 'checking' || p === 'downloading' || p === 'ready' || p === 'installing') return
    try {
      await this.check()
    } catch {
      /* check() reports its own failures */
    }
  }

  /** GitHub 의 최신 릴리즈를 확인한다. 자동 업데이트가 켜져 있고 새 버전이 있으면 곧바로 내려받기 시작한다. */
  async check(_o: { manual?: boolean } = {}): Promise<UpdateState> {
    const p = this.st.phase
    if (p === 'checking' || p === 'downloading' || p === 'ready' || p === 'installing') return this.state()
    this.emit({ phase: 'checking', error: null, progress: null })
    const turn = this.turn
    const test = this.o.channel?.() === 'test'
    const got = await this.ask(test ? UPDATE_API_LIST : UPDATE_API_LATEST)
    if (turn !== this.turn) return this.state()
    if ('error' in got) return this.emit({ ...got, checkedAt: this.now() })
    const list = test ? parseReleases(got.raw) : null
    const latest = test ? (list?.[0] ?? null) : parseLatest(got.raw)
    if (!latest) {
      this.o.log('업데이트 확인 실패: 응답을 읽지 못함')
      return this.emit({ phase: 'error', error: list ? UPDATE_TEXT.noRelease : UPDATE_TEXT.badAnswer, checkedAt: this.now() })
    }
    if (!latest.asset) {
      this.o.log(`업데이트 확인: ${latest.tag} 에 설치 파일(.exe) 없음`)
      return this.emit({ phase: 'error', error: UPDATE_TEXT.noAsset(latest.tag), latest: null, picked: false, checkedAt: this.now() })
    }
    const release: UpdateRelease = { ...latest, asset: latest.asset }
    if (!isNewer(release.version, this.o.currentVersion)) {
      this.o.log(`업데이트 확인: 최신 (지금 ${this.o.currentVersion}, 최신 ${release.tag})`)
      return this.emit({ phase: 'up-to-date', latest: release, picked: false, error: null, progress: null, checkedAt: this.now() })
    }
    this.o.log(`업데이트 확인: 새 버전 ${release.tag} (지금 ${this.o.currentVersion})`)
    this.emit({ phase: 'available', latest: release, picked: false, error: null, progress: null, checkedAt: this.now() })
    if (this.autoOn()) void this.download()
    return this.state()
  }

  /** GitHub API 하나를 읽는다. 실패하면 화면이 보일 상태와 문장. */
  private async ask(url: string): Promise<{ raw: unknown } | { phase: 'auth' | 'error'; error: string }> {
    const token = this.tokenNow()
    try {
      const res = await this.o.fetch(url, {
        headers: githubHeaders(token, false),
        signal: AbortSignal.timeout(this.o.stallMs ?? UPDATE_STALL_MS)
      })
      if (!res.ok) {
        const f = describeHttpFailure(res.status, token !== null)
        this.o.log(`업데이트 확인 실패: HTTP ${res.status}`)
        return { phase: f.phase, error: f.message }
      }
      return { raw: await res.json() }
    } catch (e) {
      this.o.log(`업데이트 확인 실패: ${errorText(e)}`)
      return { phase: 'error', error: UPDATE_TEXT.network }
    }
  }

  /** [다른 버전 고르기]의 목록: 설치 파일이 있고 스스로 돌아올 수 있는 버전만, 높은 것부터. */
  async list(): Promise<UpdateRelease[]> {
    const got = await this.ask(UPDATE_API_LIST)
    if ('error' in got) throw new Error(got.error)
    const all = parseReleases(got.raw)
    if (!all) throw new Error(UPDATE_TEXT.badAnswer)
    this.listed = all.filter((r) => !isNewer(UPDATE_OLDEST_PICK, r.version))
    return this.listed
  }

  /**
   * 목록에서 고른 버전(낮은 버전도)을 받기 시작한다. 받던 것이나 받아 둔 다른 버전은 버리고, 그 버전에 머물게
   * 설정부터 저장한다. 고를 수 없는 버전이면 아무것도 바꾸지 않고 던진다.
   */
  pick(tag: unknown): Promise<UpdateState> {
    const release = this.listed.find((r) => r.tag === tag)
    if (!release || compareVersions(release.version, this.o.currentVersion) === 0) throw new Error(UPDATE_TEXT.badPick)
    if (this.st.phase === 'installing') return Promise.resolve(this.state())
    this.o.pin?.(release.version)
    this.stopTimers()
    this.turn++
    this.abort?.abort()
    this.o.log(`업데이트: 고른 버전 ${release.tag} (지금 ${this.o.currentVersion})`)
    return this.begin(release, true)
  }

  /** 설치 직전에 부른다: 낮은 버전으로 가면 상태 파일을 백업하고, 백업하지 못하면 false(설치하지 않는다). */
  mayInstall(backup: () => unknown): boolean {
    if (!this.st.latest || !isNewer(this.o.currentVersion, this.st.latest.version) || backup()) return true
    this.o.log('업데이트: 옛 버전으로 가기 전 백업을 만들지 못해 설치하지 않음')
    return false
  }

  /** 받아서 확인까지 마친 설치 파일의 경로. 준비되지 않았으면 null(파일이 사라졌으면 다시 받을 수 있게 error 로 돌린다). */
  installerPath(): string | null {
    if (this.st.phase !== 'ready' || !this.st.latest) return null
    const file = path.join(this.o.dir, 'downloads', safeAssetName(this.st.latest.asset.name))
    try {
      if (statSync(file).isFile()) return file
    } catch {
      /* 아래 */
    }
    this.emit({ phase: 'error', error: UPDATE_TEXT.notReady })
    return null
  }

  /** 앱을 끌 때 설치할 준비가 되었는가. */
  readyToInstallOnQuit(): boolean {
    return this.installerPath() !== null
  }

  markInstalling(): UpdateState {
    return this.emit({ phase: 'installing' })
  }

  /**
   * 새 버전의 설치 파일을 내려받는다. 받는 동안 진행률을 내보내고, 크기와 GitHub 의 SHA-256 다이제스트를 확인한
   * 뒤에만 `ready` 가 된다(맞지 않으면 받은 조각을 지우고 error). 이미 받아 둔 파일이 확인을 통과하면 다시 받지
   * 않는다.
   */
  async download(): Promise<UpdateState> {
    const release = this.st.latest
    if (!release || !(this.st.picked || isNewer(release.version, this.o.currentVersion))) return this.state()
    const p = this.st.phase
    if (p === 'downloading' || p === 'ready' || p === 'installing') return this.state()
    return this.begin(release, this.st.picked)
  }

  private begin(release: UpdateRelease, picked: boolean): Promise<UpdateState> {
    const turn = this.turn
    this.lastProgressAt = -Infinity
    this.emit({ phase: 'downloading', latest: release, picked, error: null, progress: { done: 0, total: release.asset.size } })
    // 멈춘 앞 내려받기가 제 조각 파일을 다 치운 뒤에 시작한다.
    const run = this.running.then(() => this.fetchInstaller(release, turn))
    this.running = run
    return run
  }

  private async fetchInstaller(release: UpdateRelease, turn: number): Promise<UpdateState> {
    const dropped = (): boolean => turn !== this.turn
    if (dropped()) return this.state()
    const asset = release.asset
    const dir = path.join(this.o.dir, 'downloads')
    const target = path.join(dir, safeAssetName(asset.name))
    const part = `${target}.part`
    const stall = new AbortController()
    this.abort = stall
    // Which step a failure belongs to: before GitHub answered, while the bytes came, or on this PC's disk.
    let receiving = false
    let writeError: Error | null = null
    const idle = setTimeout(() => stall.abort(), this.o.stallMs ?? UPDATE_STALL_MS)
    try {
      mkdirSync(dir, { recursive: true })
      // 지난 버전의 설치 파일(하나에 100 MB 넘음)이 업데이트마다 쌓이지 않게 한다.
      for (const name of readdirSync(dir)) {
        if (name === path.basename(target)) continue
        try {
          rmSync(path.join(dir, name), { force: true })
        } catch {
          /* 쓰는 중이면 다음에 */
        }
      }
      if (this.existingOk(target, asset)) {
        this.o.log('업데이트: 이미 받아 둔 설치 파일을 씁니다')
        return this.ready(release)
      }
      rmSync(target, { force: true })
      rmSync(part, { force: true })
      const token = this.tokenNow()
      const res = await this.o.fetch(asset.apiUrl, { headers: githubHeaders(token, true), signal: stall.signal })
      if (dropped()) throw new Error('dropped')
      if (!res.ok) {
        this.o.log(`업데이트 내려받기 실패: HTTP ${res.status}`)
        // 방금 읽힌 릴리즈의 파일이 없다: 릴리즈가 바뀐 것이므로 '다시 시도'가 확인부터 하게 한다.
        if (res.status === 404) return this.emit({ phase: 'error', error: UPDATE_TEXT.assetGone, latest: null, picked: false, progress: null })
        const f = describeHttpFailure(res.status, token !== null, 'download')
        return this.emit({ phase: f.phase, error: f.message, progress: null })
      }
      receiving = true
      if (!res.body) throw new Error('empty body')
      const fromHeader = Number(res.headers.get('content-length') ?? '')
      const total = asset.size > 0 ? asset.size : Number.isFinite(fromHeader) && fromHeader > 0 ? fromHeader : 0
      const hash = createHash('sha256')
      let done = 0
      const out = createWriteStream(part)
      out.on('error', (e) => {
        writeError = e
      })
      try {
        for await (const chunk of res.body) {
          if (writeError) throw writeError
          if (dropped()) throw new Error('dropped')
          idle.refresh()
          const buf = Buffer.from(chunk)
          done += buf.length
          hash.update(buf)
          // once() 는 쓰기 오류(디스크 가득 참)에서 던진다: 오지 않을 'drain' 을 영영 기다리지 않는다.
          if (!out.write(buf)) await once(out, 'drain')
          this.progress(done, total)
        }
      } finally {
        await new Promise<void>((resolve) => out.end(() => resolve()))
      }
      if (writeError) throw writeError
      if (dropped()) throw new Error('dropped')
      const sha = hash.digest('hex')
      if (asset.size > 0 && done !== asset.size) {
        this.o.log(`업데이트 내려받기 확인 실패: 크기 ${done} != ${asset.size}`)
        rmSync(part, { force: true })
        return this.emit({ phase: 'error', error: UPDATE_TEXT.sizeMismatch, progress: null })
      }
      if (asset.digest !== null && !digestMatches(asset.digest, sha)) {
        this.o.log('업데이트 내려받기 확인 실패: 해시가 다름')
        rmSync(part, { force: true })
        return this.emit({ phase: 'error', error: UPDATE_TEXT.hashMismatch, progress: null })
      }
      renameSync(part, target)
      return this.ready(release)
    } catch (e) {
      try {
        rmSync(part, { force: true })
      } catch {
        /* nothing to remove */
      }
      if (dropped()) return this.state()
      const err = e as { code?: unknown; path?: unknown; cause?: { code?: unknown } } | null
      const code = String(err?.code ?? err?.cause?.code ?? '')
      const why =
        code === 'ENOSPC'
          ? UPDATE_TEXT.noSpace(asset.size)
          : writeError !== null || typeof err?.path === 'string'
            ? UPDATE_TEXT.saveFailed
            : stall.signal.aborted
              ? UPDATE_TEXT.stalled
              : receiving
                ? UPDATE_TEXT.disconnected
                : UPDATE_TEXT.network
      // 오류 글에는 파일 경로가 들 수 있어 코드만 남긴다.
      this.o.log(`업데이트 내려받기 실패: ${why}${code ? ` (${code})` : ''}`)
      return this.emit({ phase: 'error', error: why, progress: null })
    } finally {
      clearTimeout(idle)
    }
  }

  private progress(done: number, total: number): void {
    const now = this.now()
    if (done < total && now - this.lastProgressAt < UPDATE_PROGRESS_MS) return
    this.lastProgressAt = now
    this.emit({ progress: { done, total } })
  }

  private ready(release: UpdateRelease): UpdateState {
    const s = this.emit({ phase: 'ready', latest: release, progress: null, error: null })
    this.o.log(`업데이트 준비 완료: ${releaseName(release)}`)
    try {
      this.o.notifyReady?.(release)
    } catch {
      /* a notification must not break it */
    }
    return s
  }

  /** 내려받아 둔 파일이 이 자산의 크기·다이제스트와 맞는가. 다이제스트가 없는 자산은 크기까지 본다. */
  private existingOk(file: string, asset: UpdateAsset): boolean {
    let st
    try {
      st = statSync(file)
    } catch {
      return false
    }
    if (!st.isFile()) return false
    if (asset.size > 0 && st.size !== asset.size) return false
    if (asset.digest === null) return true
    let fd: number | null = null
    try {
      fd = openSync(file, 'r')
      const h = createHash('sha256')
      const buf = Buffer.alloc(1024 * 1024)
      for (;;) {
        const n = readSync(fd, buf, 0, buf.length, null)
        if (n <= 0) break
        h.update(buf.subarray(0, n))
      }
      return digestMatches(asset.digest, h.digest('hex'))
    } catch {
      return false
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd)
        } catch {
          /* already closed */
        }
      }
    }
  }
}

/** 앱 디렉터리 밖에 두는 업데이트 파일 폴더. 2026-12-21 이전부터 시작 점검이 `%LOCALAPPDATA%\cloudvault-updater\pending` 을 본다. */
export function updaterDirOf(localAppData: string | undefined, fallback: string): string {
  return localAppData ? path.join(localAppData, 'cloudvault-updater') : path.join(fallback, 'updater')
}

/**
 * v13.23: `pending` 표시의 내용(JSON)이 지금 설치된 앱 버전의 것인가 — 업데이트가 이미 설치됐는데 옛 도우미(v13.22 이하는
 * 설치본의 종료 코드를 읽지 못해 표시를 못 지웠다)가 표시만 남긴 경우다. 그때는 표시를 지우고 시작 점검이 알리지 않는다.
 * 읽지 못한 내용이나 표시의 버전이 더 새 버전이면 false: 표시를 남겨 시작 점검이 알리게 한다.
 */
export function pendingInstalled(raw: string, currentVersion: string): boolean {
  let info: { version?: unknown } | null = null
  try {
    info = JSON.parse(raw)
  } catch {
    return false
  }
  const v = typeof info?.version === 'string' ? info.version : null
  if (v === null || v.trim() === '') return false
  const cmp = compareVersions(v, currentVersion)
  return cmp !== null && cmp <= 0
}

