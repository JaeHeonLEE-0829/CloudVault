// v13.20: 자동 업데이트의 순수한 부분 — 버전 비교, GitHub Releases 응답 해석, 요청 머리글, 오류 문구, 토큰 검사.
// Electron 이나 디스크를 쓰지 않는다: main 의 Updater(src/main/update/updater.ts)와 설정 화면
// (src/renderer/src/screens/updateView.ts)이 함께 쓴다.
//
// 저장소 JaeHeonLEE-0829/CloudVault 는 비공개(2026-12-21 확인)라 토큰 없이 GitHub API·다운로드 주소가 모두 404 다.
// 그래서 최신 릴리즈는 사용자가 설정에 저장한 GitHub 토큰(저장소 읽기 권한만)으로 읽고, 릴리즈 자산에 GitHub 이
// 붙여 주는 SHA-256 다이제스트(digest: "sha256:…")로 내려받은 설치 파일을 확인한다. latest.yml 은 쓰지 않는다
// (릴리즈는 로컬 빌드로 손수 올리므로 메타파일이 없고, 있다 해도 GitHub API 가 같은 정보를 준다).

import { formatBytes } from './formatBytes'

export const UPDATE_REPO = { owner: 'JaeHeonLEE-0829', name: 'CloudVault' } as const
export const UPDATE_API_LATEST = `https://api.github.com/repos/${UPDATE_REPO.owner}/${UPDATE_REPO.name}/releases/latest`
/** 정식과 시험판(커밋마다)이 함께 든 최근 목록: 시험판 받기와 버전 고르기가 읽는다. */
export const UPDATE_API_LIST = `https://api.github.com/repos/${UPDATE_REPO.owner}/${UPDATE_REPO.name}/releases?per_page=50`
/** 되돌릴 수 있는 가장 낮은 버전: 그 아래는 앱 안 업데이트가 고장 나 있어 스스로 돌아올 수 없다. */
export const UPDATE_OLDEST_PICK = '13.28.0'
/** 앱을 켠 뒤 첫 확인까지 기다리는 시간과, 그 뒤 주기. */
export const UPDATE_FIRST_MS = 15 * 1000
export const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000
/** 내려받는 동안 상태(진행률)를 내보내는 간격. */
export const UPDATE_PROGRESS_MS = 250
/** 설치 도우미가 이 앱의 프로세스가 끝나기를 기다려 주는 최대 시간. */
export const UPDATE_EXIT_WAIT_MS = 60_000

/** GitHub 릴리즈 자산 하나(설치 파일). */
export type UpdateAsset = {
  id: number
  name: string
  /** API 다운로드 주소 (`Accept: application/octet-stream` 으로 받으면 서명된 주소로 넘겨 준다). */
  apiUrl: string
  /** 브라우저용 주소. */
  url: string
  size: number
  /** GitHub 이 붙여 준 파일 다이제스트 (`sha256:<64 hex>`), 없으면 null. */
  digest: string | null
}

/** 받는 방식: 정식만, 또는 커밋마다 만든 시험판도. */
export type UpdateChannel = 'stable' | 'test'

/** GitHub 의 릴리즈 하나에서 읽은 것. 설치 파일(.exe)이 없으면 asset 이 null. */
export type LatestRelease = {
  tag: string
  /** 숫자만: '13.19.0' (v·test- 접두사와 접미사는 떼어 낸다). */
  version: string
  /** 시험판인가(GitHub prerelease). */
  prerelease: boolean
  title: string
  notes: string
  publishedAt: string
  pageUrl: string
  asset: UpdateAsset | null
}

/** 설치 파일까지 있는 릴리즈. */
export type UpdateRelease = LatestRelease & { asset: UpdateAsset }

export type UpdatePhase =
  /** 아직 확인하지 않음. */
  | 'idle'
  | 'checking'
  /** 지금 버전이 최신. */
  | 'up-to-date'
  /** 더 새 버전이 있음(자동 업데이트가 꺼져 있어 아직 안 받음). */
  | 'available'
  | 'downloading'
  /** 받아서 확인까지 마친 설치 파일이 있음. 앱을 끌 때(또는 지금 다시 시작해서) 설치한다. */
  | 'ready'
  | 'installing'
  /** GitHub 토큰이 필요하거나 토큰이 거부됨. */
  | 'auth'
  | 'error'

export type UpdateProgress = { done: number; total: number }

/** 설정 화면이 보는 것 전부. 토큰 값 자체는 절대 들어 있지 않다(있다/없다만). */
export type UpdateState = {
  phase: UpdatePhase
  currentVersion: string
  autoUpdate: boolean
  hasToken: boolean
  channel: UpdateChannel
  /** 사용자가 고른 뒤로 자동 업데이트를 멈추게 한 버전, 없으면 null. */
  pinned: string | null
  /** latest 가 새 버전이 아니라 사용자가 고른 버전인가(낮은 버전일 수 있다). */
  picked: boolean
  latest: UpdateRelease | null
  progress: UpdateProgress | null
  error: string | null
  /** 마지막으로 확인한 때(epoch ms), 없으면 null. */
  checkedAt: number | null
}

// ---------------------------------------------------------------------------
// 버전
// ---------------------------------------------------------------------------

/**
 * 'v13.19' · '13.19.0' · 'v13.8.1' → [13, 19, 0] · [13, 19, 0] · [13, 8, 1]. 세 자리로 맞추고, '-' 나 '+' 뒤의
 * 꼬리표는 버린다. 숫자가 아니거나 네 자리 이상이면 null.
 */
export function parseVersion(text: unknown): [number, number, number] | null {
  if (typeof text !== 'string') return null
  const m = /^[vV]?(\d+(?:\.\d+){0,2})(?:[-+][0-9A-Za-z.-]*)?$/.exec(text.trim())
  if (!m) return null
  const parts = m[1].split('.').map(Number)
  if (parts.some((n) => !Number.isFinite(n))) return null
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
}

/** 세 자리 숫자 버전 문자열('13.19.0'), 읽지 못하면 null. */
export function normalizeVersion(text: unknown): string | null {
  const p = parseVersion(text)
  return p ? p.join('.') : null
}

/** a 가 b 보다 새로우면 1, 같으면 0, 더 오래되었으면 -1. 읽지 못하면 null. */
export function compareVersions(a: unknown, b: unknown): number | null {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1
  }
  return 0
}

/** candidate 가 current 보다 새 버전인가. 어느 쪽이든 읽지 못하면 false. */
export function isNewer(candidate: unknown, current: unknown): boolean {
  return compareVersions(candidate, current) === 1
}

// ---------------------------------------------------------------------------
// GitHub 릴리즈 응답
// ---------------------------------------------------------------------------

/** 릴리즈 자산 목록에서 설치 파일(.exe) 하나를 고른다. 'Setup' 이 든 이름을 먼저, 여럿이면 가장 큰 것. */
export function pickAsset(assets: unknown): UpdateAsset | null {
  if (!Array.isArray(assets)) return null
  const list: UpdateAsset[] = []
  for (const a of assets) {
    const r = a as Record<string, unknown> | null | undefined
    if (!r || typeof r.name !== 'string' || typeof r.size !== 'number' || !Number.isFinite(r.size) || r.size < 0) continue
    if (!/\.exe$/i.test(r.name) || /uninstall/i.test(r.name)) continue
    if (typeof r.id !== 'number' || r.id <= 0) continue
    const apiUrl = typeof r.url === 'string' && r.url.startsWith('https://api.github.com/') ? r.url : null
    const url = typeof r.browser_download_url === 'string' && /^https:\/\//.test(r.browser_download_url) ? r.browser_download_url : null
    if (!apiUrl && !url) continue
    const digest = typeof r.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(r.digest) ? r.digest.toLowerCase() : null
    list.push({ id: r.id, name: r.name, apiUrl: apiUrl ?? url!, url: url ?? apiUrl!, size: r.size, digest })
  }
  if (list.length === 0) return null
  const setup = list.filter((a) => /cloudvault[ ._-]*setup/i.test(a.name))
  const pool = setup.length > 0 ? setup : list
  return pool.sort((a, b) => b.size - a.size || a.name.localeCompare(b.name))[0]
}

/** GitHub `releases/latest` 응답 → LatestRelease. 릴리즈가 아니거나 tag_name 을 버전으로 읽을 수 없으면 null. */
export function parseLatest(raw: unknown): LatestRelease | null {
  const r = raw as Record<string, unknown> | null | undefined
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null
  if (typeof r.tag_name !== 'string') return null
  const version = normalizeVersion(r.tag_name.trim().replace(/^test-/, ''))
  if (version === null) return null
  return {
    tag: r.tag_name.trim(),
    version,
    prerelease: r.prerelease === true,
    title: typeof r.name === 'string' && r.name.trim() !== '' ? r.name.trim() : r.tag_name.trim(),
    notes: typeof r.body === 'string' ? r.body.slice(0, 4000) : '',
    publishedAt: typeof r.published_at === 'string' ? r.published_at : '',
    pageUrl: typeof r.html_url === 'string' && /^https:\/\/github\.com\//.test(r.html_url) ? r.html_url : '',
    asset: pickAsset(r.assets)
  }
}

/** GitHub `releases` 목록 → 설치 파일이 있는 것만, 높은 버전부터. 초안과 읽지 못하는 태그는 뺀다. 목록이 아니면 null. */
export function parseReleases(raw: unknown): UpdateRelease[] | null {
  if (!Array.isArray(raw)) return null
  return raw
    .filter((r) => r?.draft !== true)
    .map(parseLatest)
    .filter((r): r is UpdateRelease => r !== null && r.asset !== null)
    .sort((a, b) => compareVersions(b.version, a.version) ?? 0)
}

/** 화면에 보이는 이름: 정식은 태그('v13.30'), 시험판은 'v13.30.5 시험판'. */
export function releaseName(r: Pick<LatestRelease, 'tag' | 'version' | 'prerelease'>): string {
  return r.prerelease ? `v${r.version} 시험판` : r.tag
}

/** GitHub API 에 보내는 머리글. 토큰이 있을 때만 Authorization 이 붙는다(없으면 공개 저장소만 읽힌다). */
export function githubHeaders(token: string | null, download: boolean): Record<string, string> {
  const h: Record<string, string> = {
    Accept: download ? 'application/octet-stream' : 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'CloudVault-Updater'
  }
  if (typeof token === 'string' && token !== '') h.Authorization = `Bearer ${token}`
  return h
}

/** 내려받은 조각 파일의 이름으로 쓸 수 있게 자산 이름을 다듬는다: 경로 없이, '.exe' 로 끝나게. */
export function safeAssetName(name: unknown): string {
  const base = typeof name === 'string' ? name.split(/[\\/]/).pop() ?? '' : ''
  const clean = base.replace(/[^\w .+-]/g, '_').trim()
  if (/^[A-Za-z0-9][\w .+-]*\.exe$/i.test(clean) && clean.length <= 120) return clean
  return 'CloudVault-Setup.exe'
}

/** GitHub 이 붙인 파일 다이제스트와 내려받으며 계산한 SHA-256(hex)이 같은가. */
export function digestMatches(digest: string, sha256hex: string): boolean {
  return digest.toLowerCase() === `sha256:${sha256hex.toLowerCase()}`
}

// ---------------------------------------------------------------------------
// 문구
// ---------------------------------------------------------------------------

export const UPDATE_TEXT = {
  badAnswer: 'GitHub 응답을 읽지 못했습니다. 잠시 뒤에 다시 확인해 주세요.',
  noAsset: (tag: string): string => `최신 릴리즈(${tag})에 설치 파일(.exe)이 없습니다.`,
  network: 'GitHub에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.',
  sizeMismatch: '내려받은 설치 파일의 크기가 릴리즈와 맞지 않아 지웠습니다. 다시 시도해 주세요.',
  hashMismatch:
    '내려받은 설치 파일의 확인 값(해시)이 릴리즈와 맞지 않아 설치하지 않고 지웠습니다. 다시 시도해 주세요. 계속되면 백신이나 프록시가 파일을 바꾸는지 확인해 주세요.',
  disconnected: '내려받는 중에 GitHub와의 연결이 끊겼습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.',
  stalled: '1분 동안 GitHub에서 아무것도 오지 않아 내려받기를 멈췄습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.',
  noSpace: (bytes: number): string =>
    `디스크 공간이 부족해 설치 파일을 저장하지 못했습니다${bytes > 0 ? `(${formatBytes(bytes)} 필요)` : ''}. 공간을 비운 뒤 다시 시도해 주세요.`,
  saveFailed: '설치 파일을 이 PC에 저장하지 못했습니다. 백신이나 다른 프로그램이 막고 있는지 확인하고 다시 시도해 주세요.',
  noRelease: 'GitHub 릴리즈 목록에 설치 파일이 있는 버전이 없습니다.',
  assetGone: '릴리즈의 설치 파일을 찾지 못했습니다. 다시 시도하면 최신 릴리즈부터 다시 확인합니다.',
  badPick: '고를 수 없는 버전입니다. 목록을 다시 열어 주세요.',
  noBackup: '옛 버전으로 가기 전에 앱 상태를 백업하지 못해 설치하지 않았습니다. 디스크 공간을 확인하고 다시 시도해 주세요.',
  notReady: '받아 둔 설치 파일이 없습니다. 다시 내려받아 주세요.',
  packagedOnly: '설치본에서만 업데이트를 설치할 수 있습니다.'
} as const

/** GitHub API 가 실패한 응답 상태 → 화면이 보일 곳(토큰이 필요한지, 그냥 오류인지)과 문장. */
export function describeHttpFailure(
  status: number,
  hasToken: boolean,
  what: 'check' | 'download' = 'check'
): { phase: 'auth' | 'error'; message: string } {
  if (status === 401) return { phase: 'auth', message: 'GitHub 토큰이 올바르지 않거나 기간이 끝났습니다. 설정에서 토큰을 다시 저장해 주세요.' }
  if (status === 404) {
    return hasToken
      ? { phase: 'auth', message: 'CloudVault 저장소를 찾지 못했습니다. 토큰에 이 저장소의 읽기 권한(Contents: Read)이 있는지 확인해 주세요.' }
      : {
          phase: 'auth',
          message: 'CloudVault 저장소가 비공개라 업데이트를 확인하려면 GitHub 토큰이 필요합니다. 아래에 토큰을 저장해 주세요.'
        }
  }
  if (status === 403) {
    return { phase: 'error', message: 'GitHub가 요청을 거부했습니다(403). 요청 한도일 수 있으니 잠시 뒤에 다시 확인해 주세요.' }
  }
  if (what === 'download') {
    return { phase: 'error', message: `GitHub에서 설치 파일을 내려받지 못했습니다(HTTP ${status}). 잠시 뒤에 다시 시도해 주세요.` }
  }
  return { phase: 'error', message: `GitHub에서 최신 릴리즈를 확인하지 못했습니다(HTTP ${status}). 잠시 뒤에 다시 확인해 주세요.` }
}

export const TOKEN_TEXT = {
  empty: 'GitHub 토큰을 입력해 주세요.',
  long: '토큰은 500자를 넘을 수 없습니다.',
  bad: '토큰에 쓸 수 없는 글자가 있습니다. GitHub 토큰을 그대로 붙여 넣어 주세요.',
  unavailable: '이 PC에서는 토큰을 안전하게 저장할 수 없습니다.',
  failed: '토큰을 저장하지 못했습니다.'
} as const

/** 설정에 넣은 GitHub 토큰을 다듬고 검사한다. GitHub 토큰은 영문·숫자·밑줄만 쓴다. */
export function checkUpdateToken(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error(TOKEN_TEXT.empty)
  const v = raw.trim()
  if (v === '') throw new Error(TOKEN_TEXT.empty)
  if (v.length > 500) throw new Error(TOKEN_TEXT.long)
  if (!/^[A-Za-z0-9_]+$/.test(v)) throw new Error(TOKEN_TEXT.bad)
  return v
}

// ---------------------------------------------------------------------------
// 내려받기
// ---------------------------------------------------------------------------

/** Updater 가 쓰는 fetch 의 최소 모양(테스트가 가짜를 넣는다). */
export type UpdateFetchResponse = {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  body: AsyncIterable<Uint8Array> | null
  json(): Promise<unknown>
}

export type UpdateFetch = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal }
) => Promise<UpdateFetchResponse>
