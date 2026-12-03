# 탐색기 우클릭 업로드 + 전송 큐 나누기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 탐색기에서 파일·폴더를 몇 개 고르든 우클릭 한 번으로 '올릴 곳 고르기' 창을 띄워 전송 큐로 올리고, 같은 일로
`src/main/transfer/queue.ts` 를 동작 그대로 나누며 사용자가 고른 '나중에 고칠 것'(①~④)을 고친다.

**Architecture:** 1부(A)는 큐의 잎 규칙(작업 따라가기·기다림·줄 차단·길 정하기·세기·보내기·임시 파일·묶음 만들기)을
모듈로 빼고 ①~④ 를 고친다. 2부(B)는 탐색기 동사(`AllFilesystemObjects\shell\CloudVault.Upload`, DropTarget)를 탐색기
안 .NET 4 처리기(`CloudVault.Shell.dll`, mscoree)로 받아 목록 파일 v1 을 쓰고 `CloudVault.exe --upload-list` 를 띄우며,
앱은 단일 실행 잠금의 additionalData 로 요청을 받아 '올릴 곳 고르기' 창(요청마다 하나)을 열고 `enqueueUpload` 로 넘긴다.
등록은 NSIS `build/installer.nsh` 만 한다.

**Tech Stack:** Electron 45, electron-vite 6, React 19, TypeScript 7, vitest 5, rclone v1.76 (`rclone rcd`), C# 5
(`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`, .NET Framework 4.8), electron-builder 26 NSIS.

**Spec:** `D:/CloudVault/docs/superpowers/specs/2026-12-03-right-click-upload-design.md` — 문장·값·규칙은 설계서가 기준이다.
1부만 따로 설치할 수도 있다 (A 가 끝나면 앱은 지금과 똑같이 돈다).

## Global Constraints

- 사용자가 보는 글은 한국어, 설계서 문장 그대로. 코드 주석은 영어.
- 고치지 않는다: `src/main/migration/*`, `src/main/megacmd.ts`, `src/main/verify/*` (`blocks.ts` 가 `classifyError` 를
  가져오는 것도 그대로).
- 쓰기 명령은 `src/main/rclone/commands.ts` 로만 만든다 (새 폴더도 `buildMkdir`).
- 사용자 파일은 `node:fs` 로 보지 않는다 (Electron 이 `*.asar` 를 폴더로 보여 준다) — rclone 으로. 앱이 만든 파일(목록
  파일, 설정, 임시 파일)은 `node:fs` 로 된다.
- **앱 코드는 레지스트리와 `%LOCALAPPDATA%\CloudVault\shell` 을 건드리지 않는다.** 등록은 `build/installer.nsh` 만.
- 처리기 계약 v1 은 바꾸지 않는다: 목록 첫 줄 `cloudvault-upload-list v1`, 인자 `--upload-list "<파일>"`.
- 값: 실제 CLSID `{A845F44F-9CDA-4D69-8B0C-6458DC5C0072}`, 시험 CLSID `{DCF1B229-F261-4662-A658-6CF91AE6FEE8}`, 동사 키
  `CloudVault.Upload` (시험 `CloudVault.UploadTest`), 메뉴 글 `CloudVault로 구글 드라이브에 업로드`, 목록 폴더
  `<userData>\inbox` (설치본 `%APPDATA%\cloudvault\inbox`).
- 테스트: vitest. 임시 파일은 `os.tmpdir()` 아래. 실제 rclone 은 `tests/transfer-fixture.ts` 의 `openVault(prefix)`.
  실제 Google Drive·실제 `%APPDATA%\rclone\rclone.conf`·실제 `%LOCALAPPDATA%\rclone`·실제 보관함·실제 프로필은 절대
  건드리지 않는다. `mount/mount` 를 부르지 않는다. rclone 측정은 한 번 띄운 rcd 안에서.
- 과제 실행자는 앱을 띄우지 않고 레지스트리를 쓰지 않는다 (시험용 프로필 실행·시험 등록은 B7 에서 진행자가 한다).
  `npx electron-vite build`, `npm run typecheck`, `csc` 빌드는 된다.
- git 명령은 쓰지 않는다 (진행자가 `%APPDATA%\cloudvault\source-history.git` 의 가지 `right-click-upload` 에 기록한다;
  `D:\CloudVault\.git` 에는 기록하지 않는다).
- D: 는 고장 나는 중: 필요한 파일만 읽고 트리 전체를 훑거나 복사하지 않는다. 빌드 결과(설치 파일·`win-unpacked`)는
  `C:\Users\pllop\dev\cloudvault-dist\v8` 로.
- 설정 파일의 비밀 값을 출력하지 않는다 (rclone.conf 는 항목 이름만).
- 진행 기록: `D:\코덱스 프로젝트\08_클라우드_보관함\raw\2026-12-03-right-click-upload\ledger.md` (진행자가 대신 정한 것은
  `Ruling:` 줄, 미룬 것은 `minor (deferred)` 줄).
- 드물게 실패하는 `tests/e2e.test.ts > requires the per-launch credentials` (`fetch failed … bad port`): 그 파일만 다시
  돌리고 보고에 적는다.

## Review Focus

1. **X: 항목이 섞인 선택** (예: `X:\사진\a.jpg`, `C:\b.txt`) — X: 것만 빼고 나머지는 올리며 창에 `이미 보관함에 있는 항목
   1개는 뺐습니다.`. X: 가 지금 연결돼 있지 않아도 같은 드라이브 글자면 뺀다. → Task B3 `prepareUploadPaths` 시험.
2. **아주 많은 선택** (수천 개, 긴 한글 경로) — 4MB 를 넘는 목록은 말없이 잘리지 않고 `LIST_TOO_BIG` 로 거절되며 목록
   파일은 지워진다. 그 아래는 전부 받는다. → Task B3 `readUploadList` 시험 + Task B1 처리기 시험(3,000개).
3. **끄는 중·PC 종료 중의 우클릭** — 요청은 버려지고, 올리기 확인은 `CloudVault 를 끄는 중입니다.` 로 거절되며 아무것도
   큐에 들어가지 않는다. 앱이 죽지 않는다. → Task B3 `UploadRequests.dropAll` 시험 + Task B7 수동 확인.
4. **드라이브 맨 위(`F:\`)나 UNC 경로(`\\server\share\x`)가 섞인 선택** — 맨 위는 빼고 창에 적고, UNC 는 절대 경로로 받는다.
   끌어다 놓기(`transfer:enqueueUpload`)도 드라이브 맨 위를 거절한다. → Task A5·B3 시험.
5. **32비트 앱의 파일 열기 창에서 누름** — 처리기가 WOW6432Node 등록으로 똑같이 돈다. → Task B7 (32비트 `wscript`).

---

## 1부 (A) — 전송 큐 나누기 (동작 그대로) + 범위 ①~④

A1~A5 는 **동작을 바꾸지 않는다**: `tests/transfer-queue.test.ts`(84개)·`tests/transfer-scan.test.ts`(30개)를 **고치지
않고** 통과해야 한다. 매 과제 끝에 `npx vitest run tests/transfer-*.test.ts tests/rclone-job.test.ts` 와
`npm run typecheck`. `run()` 의 끝맺음 순서(`queue.ts:741-786`)는 옮기지 않는다. `this.state` 는 통째로 바뀌므로
(`queue.ts:223·260·314·322`) 뺀 모듈은 상태를 자기 필드로 들지 않고 함수(`() => TransferState`)나 인자로 받는다.

### Task A1: `rclone/job.ts` — 작업 상태·멈춤·rclone 식별 한 곳으로 (범위 ①)

**Files:**
- Create: `src/main/rclone/job.ts`
- Modify: `src/main/transfer/queue.ts` (`jobStatus`·`stopJob`·`answeringPid`·`Job` 타입 제거, `MAX_POLL_FAILURES` 이동)
- Modify: `src/main/transfer/scan.ts` (`jobStatus`·`stopJob`·`Job` 제거; `RESTARTED` 는 scan 에 남김)
- Test: `tests/rclone-job.test.ts`

**Interfaces:**
- Produces (`src/main/rclone/job.ts`):
  ```ts
  export type Job = { jobid: number; executeId?: string }
  export const MAX_POLL_FAILURES = 5
  /** 'gone': 'job not found', or the job's executeId differs (a job without executeId is not compared). Other read errors throw. */
  export async function jobStatus(rc: RcCaller, job: Job): Promise<JobStatus | 'gone'>
  /** job/stop only after a read shows the job is this rclone's and running; retried until sent. Defaults waitMs 5000, pollMs 200. */
  export async function stopJob(rc: RcCaller, job: Job, o?: { waitMs?: number; pollMs?: number }): Promise<'ended' | 'gone' | 'unknown'>
  /** Each call reads once: 'retry' for a failed read up to maxFailures-1 in a row, then throws that read's error; a success resets the count. */
  export function statusReader(rc: RcCaller, job: Job, maxFailures?: number): () => Promise<JobStatus | 'gone' | 'retry'>
  /** 'x:<executeId>' from job/list when it has one, else 'pid:<n>' from core/pid; throws when neither answers. */
  export async function rcloneIdentity(rc: RcCaller): Promise<string>
  ```
  기한·간격은 벽시계가 아닌 `performance.now()` 로 잰다 (범위 ④의 '시계').
- queue: `run()` 의 `pid` 는 `rcloneIdentity` 의 문자열이 된다 (`answeringPid` → `answeringRclone(over): Promise<string | undefined>`,
  같은 규칙: 답할 때까지 `rcloneWaitMs` 마다, `over` 면 undefined). 견주기는 문자열 같음.
- scan: `jobStatus(rc, job) === 'gone'` → `throw new Error(RESTARTED)`. 멈춤은 `stopJob(rc, job, { waitMs: 2000, pollMs: 100 })`
  (결과는 버림 — 지금처럼 '기다리기만'). 상태 읽기는 이 과제에서는 `statusReader(rc, job, 1)` (첫 실패에 던짐 = 지금과 같음;
  A6 에서 5 로).

- [ ] **Step 1: 실패하는 시험 쓰기** — 가짜 rc(호출 기록 + 답 대본)로:
  - `jobStatus returns 'gone' for an RcError 'job not found'`, `… for another executeId`, `… compares nothing when the job has no executeId`, `rethrows other read errors`
  - `stopJob returns 'ended' without job/stop when the first read shows it finished`
  - `stopJob sends job/stop once and returns 'ended' when the job then finishes` (호출 순서 `job/status, job/stop, job/status`)
  - `stopJob keeps trying job/stop until it is sent` (첫 `job/stop` 실패 → 다음 바퀴에 다시)
  - `stopJob returns 'unknown' when reads keep failing until waitMs` (`waitMs: 300, pollMs: 50`)
  - `stopJob returns 'gone' when rclone does not have the job`
  - `statusReader returns 'retry' for maxFailures-1 failed reads, then throws` (max 3: retry, retry, throw)
  - `statusReader resets after a good read`
  - `rcloneIdentity prefers job/list executeId` (`{ executeId: 'abc', jobids: [] }` → `'x:abc'`), `falls back to core/pid` (`job/list` 답에 executeId 없음 → `'pid:42'`), `throws when neither answers`
  - 실제 rcd: `openVault('cloudvault-job-')` 의 `fx.daemon.rc` 로 `rcloneIdentity` 가 `/^(x|pid):/` 와 맞고, 같은 rcd 에 두 번 물으면 같은 값.
- [ ] **Step 2: 실패 확인** — `npx vitest run tests/rclone-job.test.ts` → FAIL (모듈 없음).
- [ ] **Step 3: `src/main/rclone/job.ts` 구현** — queue.ts:1116-1148 과 scan.ts:373-401 의 규칙을 위 시그니처로 옮긴다.
- [ ] **Step 4: queue·scan 을 job.ts 로 바꾸기** — 위 Interfaces 대로. 설치된 rclone 의 `job/list` 가 `executeId` 를 주는지
  Step 1 의 실제 rcd 시험 결과를 보고에 적는다 (진행자가 ledger 에 기록).
- [ ] **Step 5: 확인** — `npx vitest run tests/rclone-job.test.ts tests/transfer-queue.test.ts tests/transfer-scan.test.ts` → 모두 PASS (큐·스캔 시험 무수정), `npm run typecheck` → 오류 없음.
- [ ] **Step 6: 기록** (진행자).

### Task A2: `transfer/waits.ts` 와 `LaneBlocks`

**Files:**
- Create: `src/main/transfer/waits.ts`
- Modify: `src/main/transfer/blocks.ts` (클래스 `LaneBlocks` 추가), `src/main/transfer/queue.ts`
- Test: `tests/transfer-waits.test.ts`, `tests/transfer-blocks.test.ts` (추가)

**Interfaces:**
- Produces:
  ```ts
  // waits.ts — queue.ts:586-632 의 끊을 수 있는 기다림
  export class Waits {
    interrupt(): void                                                       // every waiting look checks again
    sleepUntil(ms: number, over: () => boolean): Promise<void>
    unlessHalted<T>(work: Promise<T>, halted: () => boolean): Promise<T | undefined>
    until(over: () => boolean): Promise<void>                               // resolves once over holds (looked at on interrupt)
  }
  // blocks.ts — queue.ts:448-489 의 줄 차단·하루 한도 타이머
  export class LaneBlocks {
    constructor(o: { state: () => TransferState; quotaWaitMs: number; onLifted: () => void; interrupt: () => void })
    block(blocker: 'login' | 'quota'): void   // as queue.block(): sets blocked/quotaRetryAt, arms, interrupts
    arm(): void                               // as armQuotaRetry(): a time beyond one wait counts as one wait
    clear(): void                             // stop(): clears the timer
  }
  ```
  `onLifted` 는 queue 의 `wakeLanes()` + `changed()`(실패 무시). `pause/resume/loginRestored` 는 queue 에 남고 `blocks.arm()` 을 부른다.

- [ ] **Step 1: 실패하는 시험 쓰기**
  - `sleepUntil ends early once over holds and interrupt() is called`, `ends at ms otherwise`, `resolves at once when over already holds`
  - `unlessHalted resolves the work's value`, `resolves undefined as soon as halted holds on interrupt`, `rejects with the work's error`
  - `until resolves on the interrupt after over turns true`
  - (fake timers) `LaneBlocks quota sets waiting-quota and quotaRetryAt = now + quotaWaitMs, lifts after quotaWaitMs and calls onLifted`, `login sets both lanes needs-login and drops quotaRetryAt`, `quota does not override needs-login`, `arm caps a far-future quotaRetryAt at one wait`, `clear stops the lift`
- [ ] **Step 2: 실패 확인** — `npx vitest run tests/transfer-waits.test.ts tests/transfer-blocks.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 두 모듈을 만들고 queue 가 `private waits = new Waits()`, `private blocks = new LaneBlocks({ state: () => this.state, … })` 를 쓴다.
- [ ] **Step 4: 확인** — 1부 공통 명령 → PASS, typecheck 깨끗.
- [ ] **Step 5: 기록** (진행자).

### Task A3: `transfer/route.ts`·`transfer/counting.ts`, `pairKey` 를 `names.ts` 로

**Files:**
- Create: `src/main/transfer/route.ts`, `src/main/transfer/counting.ts`
- Modify: `src/main/transfer/names.ts` (`pairKey` 를 여기로; `scan.ts` 는 `export { pairKey } from './names'` 로 다시 내보냄 — 기존 import 그대로), `queue.ts`, `scan.ts`
- Test: `tests/transfer-route.test.ts`, `tests/transfer-counting.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // route.ts — queue.ts:129-141, 823-923
  export type Send = { g: ScanGroup; f: ScanFile; to?: string; overwrite: boolean }
  export type Routed = { sends: Send[]; unsent: ScanFile[]; ask: ScanFile[] }
  export function sameTarget(a: string, b: string): boolean
  export async function statItem(rc: RcCaller, fs: string, remote: string): Promise<{ Size: number; IsDir: boolean } | null>
  export async function route(batch: TransferBatch, scan: ScanResult, o: {
    others: () => TransferBatch[]
    stat: (fs: string, remote: string) => Promise<{ Size: number; IsDir: boolean } | null>
  }): Promise<Routed>                       // keepBoth stays private inside route.ts
  // counting.ts — queue.ts:92-128, 150-164, 803-813, 926-944, 1150-1180
  export type RcStats = { bytes?: number; transfers?: number; speed?: number; eta?: number | null; errors?: number; lastError?: string; transferring?: unknown[] }
  export type Run = { /* the Run type of queue.ts:103-128, unchanged */ }
  export const MAX_FAILED_NAMES = 20
  export const MAX_CURRENT = 4
  export function encryptedSize(size: number): number
  export function missingError(names: string[]): string
  export function plan(batch: TransferBatch, scan: ScanResult): void
  export function beginSend(batch: TransferBatch, scan: ScanResult, run: Run, routed: Routed): void   // queue.ts:926-944
  export function applyProgress(batch: TransferBatch, run: Run, stats: RcStats): void              // progress() without its emit
  export function addFailedName(run: Run, name: string): void
  export function notSending(batch: TransferBatch): void
  export function failedCount(batch: TransferBatch): number                                        // max(0, planned - done - skipped)
  ```
- [ ] **Step 1: 실패하는 시험 쓰기**
  - route (가짜 `stat`·`others`): `new files go to their receiving path without overwrite`, `skip counts each skipped conflict once across runs and lowers plannedBytes`, `replace sends only the answered conflicts and asks about the rest`, `keepBoth picks "a (2).txt" avoiding names of other batches into the same target`, `a recorded keepBoth name holding a file of the same size counts as sent (not in sends)`, `a recorded name holding another size is unsent`, `an unknown policy asks about every conflict`
  - counting: `encryptedSize(0) === 32`, `encryptedSize(65536) === 32 + 65536 + 16`, `encryptedSize(65537) === 32 + 65537 + 32`, `plan sets plannedFiles to totalFiles + missing and only once`, `beginSend counts what earlier runs sent as base`, `applyProgress shows encrypted bytes as a share of plain bytes and caps at plannedBytes`, `addFailedName keeps at most 20 names`, `missingError` 두 문장 (`보낼 항목을 찾을 수 없습니다: a`, `보낼 항목 2개를 찾을 수 없습니다: a 외`)
- [ ] **Step 2: 실패 확인** → FAIL.
- [ ] **Step 3: 구현** — 규칙을 옮기기만 한다. queue 의 `progress()` 는 `applyProgress` + `progressed()`.
- [ ] **Step 4: 확인** — 1부 공통 명령 → PASS.
- [ ] **Step 5: 기록** (진행자).

### Task A4: `transfer/send.ts` 와 `transfer/tempfiles.ts`

**Files:**
- Create: `src/main/transfer/send.ts`, `src/main/transfer/tempfiles.ts`
- Modify: `queue.ts` (`send`·`follow`·`watch`·`OWN_TEMP_FILE`·`clearOwnTempFiles` 제거), `scan.ts` (cryptcheck 파일 이름을 tempfiles 로)
- Test: `tests/transfer-tempfiles.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // tempfiles.ts
  export const OWN_TEMP_FILE: RegExp                                     // queue.ts:167, unchanged
  export function listFilePath(tmpDir: string, group: string, n: number): string   // <tmpDir>/<group>-<n>.txt
  export function cryptcheckBase(tmpDir: string): string                 // <tmpDir>/cryptcheck-<12 hex>
  export function clearOwnTempFiles(dir: string): void
  // send.ts — queue.ts:925-1109
  export type SendContext = {
    rc: RcCaller; tmpDir: string; pollMs: number
    protectedRemotes: () => Promise<string[]>
    halted: () => boolean; stopping: () => boolean
    nap: (ms: number) => Promise<void>
    changed: () => void; progressed: () => void
  }
  export async function sendRouted(batch: TransferBatch, scan: ScanResult, run: Run, routed: Routed, ctx: SendContext): Promise<void>
  ```
  `follow`·`watch` 는 send.ts 안의 함수. `STOP_UNCONFIRMED` 는 send.ts 로.
- [ ] **Step 1: 실패하는 시험** — `listFilePath and cryptcheckBase names match OWN_TEMP_FILE` (`-files.txt`·`-result.txt`·`.conf` 붙인 것 포함), `clearOwnTempFiles removes only own names` (남의 `x.txt`·폴더는 남음).
- [ ] **Step 2: 실패 확인** → FAIL.
- [ ] **Step 3: 구현**. queue.ts 가 약 550줄 이하가 되는지 본다 (넘으면 보고에 이유).
- [ ] **Step 4: 확인** — 1부 공통 명령 → PASS.
- [ ] **Step 5: 기록** (진행자).

### Task A5: `transfer/batches.ts` — 묶음 만들기와 올릴 경로 확인 (한 입구)

**Files:**
- Create: `src/main/transfer/batches.ts`
- Modify: `queue.ts` (`enqueue` 가 `formBatches` 를 씀), `src/main/index.ts:921-925` (`transfer:enqueueUpload` 가 `checkLocalPaths` 를 쓰고, 끄는 중이면 `QUITTING` 으로 거절)
- Test: `tests/transfer-batches.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const BAD_LOCAL_PATHS = '올릴 항목의 경로가 올바르지 않습니다.'
  export const DRIVE_ROOT_REFUSED = (root: string): string => `드라이브 전체(${root})는 올릴 수 없습니다.`
  export const QUITTING = 'CloudVault 를 끄는 중입니다.'
  export function isDriveRoot(p: string): boolean                    // 'F:\', 'F:', '\\server\share' (+ trailing slash)
  export function isAbsoluteWindowsPath(p: string): boolean           // 'C:\…' or '\\server\share\…', no NUL
  /** For the window's drop: a non-empty array of absolute paths, no drive root; deduped (case-insensitive, first kept). Throws BAD_LOCAL_PATHS / DRIVE_ROOT_REFUSED. */
  export function checkLocalPaths(p: unknown): string[]
  /** queue.ts:395-424 unchanged: one batch per call, picks whose names pair go into separate batches. */
  export function formBatches(direction: TransferDirection, sources: string[], target: string, nameOf: (p: string) => string, now: number, newId: () => string): TransferBatch[]
  ```
- [ ] **Step 1: 실패하는 시험** — `formBatches splits picks whose names pair (a.txt, A.TXT) into two batches`, `names a batch "a.txt 외 2개"`, `checkLocalPaths rejects a string, an empty array, a relative path, a path with NUL`, `accepts C:\a and \\server\share\x`, `drops a duplicate that differs only in case`, `refuses F:\ with 드라이브 전체(F:\)는 올릴 수 없습니다.`
- [ ] **Step 2: 실패 확인** → FAIL.
- [ ] **Step 3: 구현** — index.ts 는 `checkLocalPaths(a?.localPaths)` 의 결과로 `enqueueUpload`, `quitting` 이면 `throw new Error(QUITTING)`.
- [ ] **Step 4: 확인** — 1부 공통 명령 + `npx vitest run tests/transfer-batches.test.ts` → PASS.
- [ ] **Step 5: 기록** (진행자).

### Task A6: 내용 비교가 잠깐의 무응답을 견디게 (범위 ②)

**Files:** Modify `src/main/transfer/scan.ts` (`statusReader(rc, job)` 기본 5번), Test `tests/transfer-scan.test.ts` (추가)

- [ ] **Step 1: 실패하는 시험** (실제 rcd, `job/status` 만 거르는 rc 감싸개):
  - `a content check survives 4 failed status reads in a row` → 결과가 감싸개 없는 비교와 같음
  - `a content check fails on the 5th failed read in a row` → 그 읽기의 오류로 거절
  - `a restarted rclone still ends the check at once` (`job/status` 가 다른 executeId 를 줌 → 첫 바퀴에 `RESTARTED`)
- [ ] **Step 2: 실패 확인** → 첫 시험 FAIL.
- [ ] **Step 3: 구현** — `'retry'` 면 다음 간격까지 기다렸다 다시 (멈춤 확인은 지금처럼 `STOP_LOOK_MS` 마다). `'gone'` 은 견디지 않는다.
- [ ] **Step 4: 확인** — `npx vitest run tests/transfer-scan.test.ts tests/transfer-queue.test.ts` → PASS. 큐 시험 중 '비교 중 rclone 재시작'이 지금처럼 묶음을 다시 돌리는지 (A8 의 시험과 함께).
- [ ] **Step 5: 기록** (진행자).

### Task A7: 남은 내용 비교를 다음 시작 때 끄기 (범위 ③)

**Files:**
- Create: `src/main/transfer/leftoverChecks.ts`
- Modify: `src/main/index.ts` (`boot`: `transferQueue.start()` 앞에서 기다리지 않고 `void stopLeftoverChecks(tmpDir, { log: appLog }).then(() => clearOwnTempFiles(tmpDir))`)
- Test: `tests/transfer-leftover-checks.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ProcessInfo = { pid: number; commandLine: string }
  /** rclone processes whose command line names a cryptcheck-*.conf directly inside tmpDir (case-insensitive, \ or /). */
  export function leftoverCheckPids(processes: ProcessInfo[], tmpDir: string): number[]
  /** rclone.exe processes with their command lines (PowerShell Get-CimInstance Win32_Process, 15 s limit); [] on any failure. */
  export async function listRcloneProcesses(): Promise<ProcessInfo[]>
  /** Kills the matches; logs `남아 있던 내용 비교 n개를 끝냈습니다` when n > 0. Never throws. */
  export async function stopLeftoverChecks(tmpDir: string, o?: { list?: () => Promise<ProcessInfo[]>; kill?: (pid: number) => void; log?: (line: string) => void }): Promise<number>
  ```
- [ ] **Step 1: 실패하는 시험** — `matches rclone cryptcheck with --config <tmpDir>\cryptcheck-ab12cd34ef56.conf`, `ignores the main rclone rcd`, `ignores a cryptcheck of another profile's tmpDir` (`C:\sb\transfer-tmp` vs `C:\Users\x\AppData\Roaming\cloudvault\transfer-tmp`), `matches across letter case and / vs \`, `stopLeftoverChecks kills only matches and logs the count`, `stopLeftoverChecks swallows a failing list or kill`.
- [ ] **Step 2: 실패 확인** → FAIL.
- [ ] **Step 3: 구현** — 프로세스 목록은 `powershell.exe -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process -Filter \"Name='rclone.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"` (`execFile`, 창 없음). 끄기는 `process.kill(pid)`.
- [ ] **Step 4: 확인** — 새 시험 PASS, typecheck. 실제 동작은 B7 에서 진행자가 본다.
- [ ] **Step 5: 기록** (진행자).

### Task A8: 같은 자리의 작은 것들과 시험 (범위 ④)

**Files:** Modify `src/main/transfer/queue.ts` (시작 기다림), `src/main/transfer/scan.ts` (`scanBatch`), Test `tests/transfer-queue.test.ts`·`tests/transfer-scan.test.ts` (추가, 반복 준비 코드를 돕는 함수로)

- [ ] **Step 1: 실패하는 시험**
  - queue `cancel during the start wait ends the batch within 300 ms even while rclone is slow to say who it is` (rc 감싸개가 `job/list`·`core/pid` 를 1초 늦춤; 지금은 최대 1초 늦음)
  - queue `rclone restarting during the content check runs the batch again` (`job/status` 가 다른 executeId → 묶음이 대기로 → 다시 돌아 완료; 로그 줄 `rclone 이 다시 시작되어 이어서 보냅니다 (1번째)`)
  - queue `stop() during the start wait returns at once and leaves the batch as it was`, `a lane block (login) during the start wait sends the batch back to waiting`
  - scan `scanBatch stops between groups once shouldStop holds` (두 번째 묶음 폴더의 `operations/list` 가 불리지 않고 `STOPPED`)
  - 반복 준비 코드: 기존 q75/q76/q78/q80 의 같은 준비를 `startedSlowly(...)` 같은 도움 함수 하나로 (시험 내용·이름은 그대로)
- [ ] **Step 2: 실패 확인** → 첫 시험·scan 시험 FAIL.
- [ ] **Step 3: 구현** — `answeringRclone` 은 `Promise.race([rcloneIdentity(rc), waits.until(over)])` (늦게 온 답은 버림). `scanBatch` 는 묶음(그룹)마다 시작 전에 `shouldStop` 을 본다.
- [ ] **Step 4: 확인** — `npm test` 전체 → PASS (위 e2e 예외만 허용), typecheck.
- [ ] **Step 5: 기록** (진행자) — 1부 끝. 진행자는 여기서 1부 전체 검토를 받을 수 있다.

---

## 2부 (B) — 탐색기 우클릭 올리기

### Task B1: 계약 값, 탐색기 안 처리기(C#), 빌드 스크립트

**Files:**
- Create: `src/shared/shellContract.ts`, `shell/CloudVault.Shell.cs`, `shell/ShellHarness.cs` (시험 전용, 설치하지 않음), `scripts/build-shell.mjs`
- Test: `tests/shell-handler.test.ts`

**Interfaces:**
- Produces (`src/shared/shellContract.ts`):
  ```ts
  export const HANDLER_CLSID = '{A845F44F-9CDA-4D69-8B0C-6458DC5C0072}'
  export const TEST_HANDLER_CLSID = '{DCF1B229-F261-4662-A658-6CF91AE6FEE8}'
  export const VERB_KEY = 'CloudVault.Upload'
  export const TEST_VERB_KEY = 'CloudVault.UploadTest'
  export const MENU_TEXT = 'CloudVault로 구글 드라이브에 업로드'
  export const LIST_HEADER = 'cloudvault-upload-list v1'
  export const UPLOAD_LIST_SWITCH = 'upload-list'
  export const INBOX_DIR = 'inbox'
  export const HANDLER_ASSEMBLY = 'CloudVault.Shell'
  export const HANDLER_CLASS = 'CloudVault.Shell.UploadDropTarget'
  ```
- Produces (C#, `namespace CloudVault.Shell`):
  - `[ComVisible(true), Guid(<HANDLER_CLSID 또는 TEST_HANDLER_CLSID>), ClassInterface(None)] public class UploadDropTarget : IDropTarget` — 빈 생성자. `DragEnter`/`DragOver` → 효과 1, S_OK. `Drop` → CF_HDROP 경로 전부 → `UploadRequest.WriteList` → `Process.Start` → S_OK. 모든 본문 try/catch.
  - 설정은 `HKCU\Software\Classes\CLSID\{자기 GUID}` 의 `Exe`·`Inbox`·`Args` (자기 GUID = `typeof(UploadDropTarget).GUID`).
  - `public static class UploadRequest { public static string WriteList(string inbox, IList<string> paths); public static string CommandLine(string exe, string args, string listFile); }` — 파일 이름 `yyyyMMdd-HHmmss-<8 hex>.txt`, UTF-8 BOM 없음, 첫 줄 `LIST_HEADER`, 줄 끝 `\r\n`. 명령줄 `"<exe>" <args> --upload-list "<listFile>"` (args 가 비면 공백 하나만).
  - 실패: `%APPDATA%\cloudvault\logs\shell.log` 에 `<ISO 시각> 우클릭 요청 실패 (n개): <예외 종류>: <글>` 한 줄, 그리고 배경 스레드에서 `MessageBox` (`CloudVault 를 시작하지 못했습니다: <글>`). `Drop` 은 기다리지 않는다.
  - `#if TEST_HANDLER` 이면 GUID = `TEST_HANDLER_CLSID`, 어셈블리 `CloudVault.Shell.Test` (시험 DLL; 설치되지 않음).
- Produces (`scripts/build-shell.mjs`): `csc.exe -nologo -target:library -platform:anycpu -optimize+` 로 `build/shell-out/CloudVault.Shell.dll`, 어셈블리 버전 `0.1.0.<n>` (`n` = 2026-01-01 부터 분 단위 `% 65000`, 스크립트가 `AssemblyVersion` 특성 파일을 만들어 같이 컴파일), 같은 폴더에 `version.nsh` (`!define SHELL_VERSION "0.1.0.<n>"`). `--test` 인자면 `-define:TEST_HANDLER` 로 `build/shell-test/CloudVault.Shell.Test.dll`. `build/shell-out`·`build/shell-test` 는 `.gitignore`.
- [ ] **Step 1: 실패하는 시험** (`it.skipIf(!csc 있음)`): 시험이 `os.tmpdir()` 에 DLL 과 `ShellHarness.exe` 를 컴파일하고 돌린다.
  - `WriteList writes the v1 header and every path in order as UTF-8 without BOM` (`C:\t\가나 다.txt`, `\\srv\공유\b`, 3개)
  - `WriteList names the file yyyyMMdd-HHmmss-xxxxxxxx.txt inside the inbox`
  - `WriteList takes 3,000 long Korean paths` (각 200자 근처; 줄 수 3,001)
  - `CommandLine quotes the exe and the list file` → `"C:\Program Files\CV\CloudVault.exe" --upload-list "C:\a b\l.txt"`, args `--user-data-dir=C:\sb` 일 때 그 사이에 들어감
  - `the handler class has no static fields` (하네스가 반사로 셈 → 0)
- [ ] **Step 2: 실패 확인** → FAIL.
- [ ] **Step 3: 구현** — IDropTarget·IDataObject 선언과 CF_HDROP 읽기는 시험 코드 `raw\2026-12-03-right-click-upload\spike\spikelib.cs` 와 같다 (`DragQueryFileW`, `ReleaseStgMedium`). C# 5 문법만.
- [ ] **Step 4: 확인** — `npx vitest run tests/shell-handler.test.ts` → PASS, `node scripts/build-shell.mjs` → `build/shell-out` 에 DLL·`version.nsh`.
- [ ] **Step 5: 기록** (진행자).

### Task B2: 설치 프로그램 등록 (`build/installer.nsh`) 과 계약 시험

**Files:**
- Create: `build/installer.nsh` (UTF-8 BOM)
- Modify: `package.json` (`scripts.dist` = `node scripts/build-shell.mjs && electron-vite build && electron-builder --win nsis`; `build.extraResources` = `[{ "from": "build/shell-out/CloudVault.Shell.dll", "to": "shell/CloudVault.Shell.dll" }]`)
- Test: `tests/shell-contract.test.ts`

**Interfaces:**
- Consumes: `shellContract.ts` 값, `build/shell-out/version.nsh` 의 `SHELL_VERSION`.
- `customInstall`:
  1. `$LOCALAPPDATA\CloudVault\shell\${SHELL_VERSION}\CloudVault.Shell.dll` 에 `$INSTDIR\resources\shell\CloudVault.Shell.dll` 을 복사.
  2. `SetRegView 64` 와 `SetRegView 32` 에서 각각 `HKCU\Software\Classes\CLSID\${HANDLER_CLSID}`: 기본값 `CloudVault upload handler`, `Exe`=`$INSTDIR\CloudVault.exe`, `Inbox`=`$APPDATA\cloudvault\inbox`, `Args`=빈 문자열; `\InprocServer32`: 기본값 `mscoree.dll`, `ThreadingModel`=`Apartment`, `Class`=`CloudVault.Shell.UploadDropTarget`, `Assembly`=`CloudVault.Shell, Version=${SHELL_VERSION}, Culture=neutral, PublicKeyToken=null`, `RuntimeVersion`=`v4.0.30319`, `CodeBase`=`file:///` + DLL 경로(`\`→`/`). 끝나면 원래 보기로 (`SetRegView default` 등 — electron-builder 템플릿이 쓰는 보기를 깨지 않게).
  3. `HKCU\Software\Classes\AllFilesystemObjects\shell\CloudVault.Upload`: `MUIVerb`=`CloudVault로 구글 드라이브에 업로드`, `Icon`=`$INSTDIR\CloudVault.exe,0`, `Position`=`Top`; `\DropTarget` 의 `Clsid`=`${HANDLER_CLSID}`.
  4. `$LOCALAPPDATA\CloudVault\shell\` 의 다른 버전 폴더를 `RMDir /r` (잠겨 있으면 남김; `/REBOOTOK` 쓰지 않음; 설치를 실패시키지 않음).
- `customUnInstall`: `${ifNot} ${isUpdated}` 일 때만 3 의 키, 두 보기의 2 의 키, `$LOCALAPPDATA\CloudVault\shell` 을 지운다 (되는 만큼).
- [ ] **Step 1: 실패하는 시험** — `tests/shell-contract.test.ts` 가 `build/installer.nsh` 를 UTF-8 로 읽어 (BOM 확인):
  - `installer.nsh registers the verb with the contract values` (`VERB_KEY`, `MENU_TEXT`, `Position`·`Top`, `DropTarget`, `HANDLER_CLSID`)
  - `installer.nsh writes the CLSID in both registry views` (`SetRegView 64`·`SetRegView 32` 와 `InprocServer32`·`mscoree.dll`·`v4.0.30319`·`HANDLER_CLASS`·`HANDLER_ASSEMBLY`)
  - `the inbox the installer names is the app's userData inbox` (`$APPDATA\cloudvault\inbox` 와 `package.json` 의 `name` === `cloudvault`, `INBOX_DIR`)
  - `uninstall keeps everything on update` (`customUnInstall` 안에 `${isUpdated}`)
  - `no REBOOTOK` (글에 `/REBOOTOK` 없음)
  - `the C# handler carries the same contract` (`shell/CloudVault.Shell.cs` 에 대괄호 없는 `HANDLER_CLSID`·`TEST_HANDLER_CLSID`, `LIST_HEADER`, `--` + `UPLOAD_LIST_SWITCH`)
  - `package.json ships the handler` (`extraResources` 의 `to` = `shell/CloudVault.Shell.dll`, `dist` 가 `build-shell.mjs` 로 시작)
- [ ] **Step 2: 실패 확인** → FAIL.
- [ ] **Step 3: 구현** — `version.nsh` 는 `!include "${BUILD_RESOURCES_DIR}\shell-out\version.nsh"` (electron-builder 가 정의하는 `BUILD_RESOURCES_DIR`; 안 되면 확인한 방법을 보고에).
- [ ] **Step 4: 확인** — 시험 PASS. 실제 설치 결과(한글 `MUIVerb`)는 B8 에서 `reg query` 로.
- [ ] **Step 5: 기록** (진행자).

### Task B3: 앱이 요청을 받는 순수 모듈

**Files:**
- Create: `src/main/upload/launchArgs.ts`, `src/main/upload/listFile.ts`, `src/main/upload/uploadPaths.ts`, `src/main/upload/requests.ts`
- Test: `tests/upload-launch-args.test.ts`, `tests/upload-list-file.test.ts`, `tests/upload-paths.test.ts`, `tests/upload-requests.test.ts`

**Interfaces:**
- Consumes: `LIST_HEADER`, `UPLOAD_LIST_SWITCH`, `INBOX_DIR` (B1), `isDriveRoot`·`isAbsoluteWindowsPath` (A5).
- Produces:
  ```ts
  // launchArgs.ts
  export type LaunchRequest = { uploadList: string }
  /** The value after --upload-list (also --upload-list=<v>); the switch is matched without regard to case (Chromium lowercases switches). */
  export function uploadListOf(argv: readonly string[]): string | undefined
  /** additionalData { uploadList: string } first, then argv. */
  export function launchRequestOf(additionalData: unknown, argv: readonly string[]): LaunchRequest | undefined
  // listFile.ts
  export const MAX_LIST_BYTES = 4 * 1024 * 1024
  export const LIST_TOO_BIG = '고른 항목이 너무 많습니다. 폴더를 골라 올리거나 나눠서 올려 주세요.'
  export const LIST_UNREADABLE = '우클릭으로 고른 항목을 읽지 못했습니다.'
  /** Only a file directly inside inboxDir (by real path), at most MAX_LIST_BYTES, first line LIST_HEADER. Returns the non-empty lines after it. The file is removed whatever the outcome. Throws LIST_TOO_BIG / LIST_UNREADABLE. */
  export function readUploadList(file: string, inboxDir: string): string[]
  /** Removes inbox files older than maxAgeMs (default 24 h); returns how many. */
  export function clearStaleInbox(inboxDir: string, nowMs: number, maxAgeMs?: number): number
  // uploadPaths.ts
  export type Prepared = { paths: string[]; excludedVault: number; excludedRoots: string[] }
  /** Absolute paths only; duplicates (case-insensitive) dropped; drive roots set aside; paths on mountPoint's drive letter counted out. */
  export function prepareUploadPaths(raw: string[], mountPoint: string): Prepared
  /** '이미 보관함에 있는 항목 n개는 뺐습니다.' and/or '드라이브 전체(F:\)는 올릴 수 없어 뺐습니다.' (two sentences joined by a space); undefined when nothing was set aside. */
  export function preparedNote(p: Prepared): string | undefined
  // requests.ts
  export type UploadRequest = { id: string; paths: string[]; note?: string; createdAt: number }
  export class UploadRequests {
    add(paths: string[], note: string | undefined, now: number, newId: () => string): UploadRequest
    get(id: string): UploadRequest | undefined
    take(id: string): UploadRequest | undefined   // get + remove (confirm)
    drop(id: string): void
    dropAll(): void
    ids(): string[]
  }
  ```
- [ ] **Step 1: 실패하는 시험**
  - launchArgs: `reads --upload-list <v>`, `reads --UPLOAD-LIST=<v>`, `ignores a switch without a value`, `prefers additionalData`, `ignores additionalData that is not { uploadList: string }`, `finds it after Chromium's added switches` (`['C:\\…\\CloudVault.exe', '--original-process-start-time=1', '--upload-list', 'C:\\in\\a.txt']`)
  - listFile (`os.tmpdir()`): `reads the lines after the header and removes the file`, `refuses a file outside the inbox (and leaves it)`, `refuses a file in a subfolder of the inbox`, `refuses a wrong header with LIST_UNREADABLE and removes it`, `refuses a list over 4 MB with LIST_TOO_BIG and removes it`, `reads CRLF and LF`, `takes 3,000 Korean paths`, `clearStaleInbox removes only files older than 24 h`
  - uploadPaths (mountPoint `'X:'`): `['X:\\사진\\a.jpg', 'C:\\b.txt'] → paths ['C:\\b.txt'], excludedVault 1`, `x:\\ in lower case counts too`, `F:\\ goes to excludedRoots`, `\\\\srv\\share\\x is kept`, `duplicates differing only in case are dropped, first kept`, `relative paths are dropped`, `preparedNote texts` (`이미 보관함에 있는 항목 1개는 뺐습니다.`, `드라이브 전체(F:\)는 올릴 수 없어 뺐습니다.`, 둘 다면 공백으로 이음)
  - requests: `add/get/take/drop/dropAll/ids`, `take removes`, `dropAll leaves nothing`
- [ ] **Step 2: 실패 확인** → FAIL.
- [ ] **Step 3: 구현**.
- [ ] **Step 4: 확인** — 네 시험 PASS, typecheck.
- [ ] **Step 5: 기록** (진행자).

### Task B4: 주 프로세스 연결 — 단일 실행, 이른 IPC, '올릴 곳 고르기' 창

**Files:**
- Modify: `src/shared/types.ts` (Api·Events·Settings), `src/main/index.ts`
- Create: `src/main/pickerWindow.ts`
- Test: `tests/picker-window.test.ts`

**Interfaces:**
- Produces (`src/shared/types.ts`):
  ```ts
  export type UploadView = {
    id: string
    names: string[]            // first 200 names (basename) of the request
    count: number
    note?: string              // preparedNote
    phase: 'starting' | 'ready'
    problem?: 'no-vault' | 'no-drive' | 'login-expired'
    startFolder: string        // settings.lastUploadFolder when isVaultPath, else ''
  }
  // Api additions
  'upload:get': [{ id: string }, UploadView]
  'upload:cancel': [{ id: string }, void]
  'upload:confirm': [{ id: string; vaultFolder: string }, void]
  'upload:listFolders': [{ id: string; path: string }, DirEntry[]]        // dirs only, through the request's own fresh fs string
  'upload:size': [{ id: string }, { files: number; bytes: number } | 'counting' | null]   // null: could not count
  'vault:mkdir': [{ id: string; parent: string; name: string }, { path: string; existed: boolean }]
  'upload:openSetup': [{ id: string }, void]                               // main window on the 연결 설정 screen (showScreen('setup'))
  // Events addition
  'upload:changed': { id: string }       // sent only to picker windows
  // Settings additions
  lastUploadFolder?: string
  pickerWindow?: { x: number; y: number; width: number; height: number }
  ```
- Produces (`src/main/pickerWindow.ts`): `export const PICKER_WINDOW = { width: 520, height: 600, minWidth: 400, minHeight: 420 } as const` 와 `export function placePickerWindow(saved: Bounds | undefined, displays: Bounds[], openCount: number)` — `placeTransferWindow` 와 같은 규칙에 열린 창 수 × 24px 비켜 놓기 (화면 밖으로 밀리면 비키지 않음). `Bounds` 는 `transferWindow.ts` 의 것을 가져온다.
- index.ts 에서 정할 것 (설계서 4·5·7절):
  - 맨 위(모듈 수준)에서 `const launch = launchRequestOf(undefined, process.argv)`; `requestSingleInstanceLock(launch ? { uploadList: launch.uploadList } : undefined)`.
  - `second-instance (_e, argv, _cwd, data)`: `launchRequestOf(data, argv)` 가 있으면 `receiveUploadList(file)`, 없으면 `booted ? showWindow() : (pendingShow = true)`. 처리기는 곧바로 돌아온다 (일은 `setImmediate` 뒤로).
  - `receiveUploadList(file)`: `readUploadList(file, <userData>\inbox)` → `prepareUploadPaths(raw, settings.mountPoint)` → 남은 게 없고 note 도 없으면 끝; 아니면 `requests.add` → `openPickerWindow(id)`. 읽기 실패는 `void dialog.showMessageBox({ type: 'warning', title: 'CloudVault', message: <글> })` (동기 창 금지).
  - `boot()`: `settings` 를 읽은 **바로 뒤**, `daemon.start()` **앞**에서 `registerUploadIpc()` (위 여섯 채널 전부 — rclone 이 필요한 것은 `booted` 가 아니면 `PREPARING = 'CloudVault 가 아직 준비 중입니다. 잠시 뒤 다시 시도하세요.'` 로 거절) 와 `clearStaleInbox`, 그리고 첫 실행의 `launch` 를 `receiveUploadList`. `createWindow(!hidden && !launch)`. 끝에서 `booted = true`, 열린 창마다 `upload:changed`, `pendingShow` 면 `showWindow()`.
  - boot 실패 창: 요청이 있으면 글 끝에 `\n우클릭한 항목은 올리지 않았습니다.`.
  - `openPickerWindow(id)`: `?window=picker&id=<id>` (dev 는 `url.searchParams`, prod 는 `loadFile` query), `show()`+`focus()`, 100ms 뒤 `!isFocused()` 면 `flashFrame(true)`. `delayShutdownWhileBusy` 는 붙이지 않는다 (일이 아님). 위치 저장은 전송 창처럼 (`settings.pickerWindow`). 닫히면 `requests.drop(id)` 와 그 요청의 fs 문자열·용량 세기 정리.
  - `send()`: `'upload:changed'` 는 고르기 창들에만, `'app:navigate'` 는 주 창에만, 나머지는 지금처럼.
  - `upload:get`: `phase` 는 `booted ? 'ready' : 'starting'`; `problem` 은 ready 뒤 `setup:status` 처리기와 같은 자료(`setup.dumpConfig` + `setup.driveConnection`)로: 보관함 없음 → `'no-vault'`, Google 연결 없음 → `'no-drive'`, `driveLoginExpiry === 'expired'` → `'login-expired'` (앞의 것이 먼저).
  - `upload:listFolders`: 요청마다 한 번 `folderFs()` 로 만든 함수의 `('')` 를 fs 로, `remote: path`, `dirsOnly: true` (정렬은 `vault.list` 와 같게). 실패하면: `blockerOf('up', 오류 글) === 'login'` 이면 그 요청의 `problem` 을 `'login-expired'` 로 바꾸고 `upload:changed` 를 보낸 뒤 `Google 로그인이 만료되었습니다.` 로 던지고, 아니면 `폴더 목록을 읽지 못했습니다: <rclone 글>` 로 던진다.
  - `upload:openSetup`: `showScreen('setup')` (고르기 창은 그대로 둔다).
  - `upload:size`: 첫 호출에 배경에서 센다 (항목마다 rclone: 폴더는 `operations/size {fs: <path>}`, 파일은 `operations/stat` 의 크기), 세는 동안 `'counting'`, 실패 `null`. 창이 닫히면 버림.
  - `upload:confirm`: `quitting` → `QUITTING`; 준비 전 → `PREPARING`; `isVaultPath` 아니면 `BAD_VAULT_PATH`; 보관함·Google 연결이 없으면 `'보관함 설정이 끝나지 않았습니다. ‘연결 설정’에서 마친 뒤 다시 눌러 주세요.'`; `requests.take(id)` 가 없으면 `'이 창의 요청은 이미 끝났습니다.'`; 그다음 `transferQueue.enqueueUpload(req.paths, vaultFolder)`, `settings.lastUploadFolder = vaultFolder` 저장, 창 닫기.
  - `upload:cancel`: 요청을 버리고 창을 닫는다.
  - `shutdown()` 맨 앞: 고르기 창을 모두 닫고 `requests.dropAll()`.
  - `appLog`: `우클릭 요청 n개 받음`, `우클릭 올리기 확인: <첫 이름> 외 n개` (경로·폴더 이름은 적지 않음).
- [ ] **Step 1: 실패하는 시험** — `tests/picker-window.test.ts`: `default size 520x600 without a position`, `keeps a saved place that is on a display`, `offsets the n-th open window by n*24 px`, `does not push a window off the display`, `never smaller than 400x420`.
- [ ] **Step 2: 실패 확인** → FAIL.
- [ ] **Step 3: 구현** — `pickerWindow.ts`, 타입, index.ts 연결 (위 목록).
- [ ] **Step 4: 확인** — 시험 PASS, `npm run typecheck`, `npx electron-vite build` 성공. (동작 확인은 B7.)
- [ ] **Step 5: 기록** (진행자).

### Task B5: 새 폴더 (`vault:mkdir`)

**Files:**
- Create: `src/main/vault/mkdir.ts`
- Modify: `src/main/index.ts` (`vault:mkdir` 처리기: `quitting`·준비 전 거절, 요청의 fs 문자열로 `makeVaultFolder`, 성공하면 `vault.forget(parent)`)
- Test: `tests/vault-mkdir.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const FOLDER_NAME_EMPTY = '폴더 이름을 입력해 주세요.'
  export const FOLDER_NAME_BAD = '폴더 이름에 / 나 \\ 는 쓸 수 없고, . 이나 .. 만으로는 만들 수 없습니다.'
  export const FOLDER_NAME_LONG = '폴더 이름은 200자를 넘을 수 없습니다.'
  /** Trimmed name, or throws one of the three. */
  export function checkFolderName(name: unknown): string
  /** Lists `parent` (dirs only) on `fs`; a folder whose name pairs (pairKey) with `name` is returned as existed; else buildMkdir. */
  export async function makeVaultFolder(o: { rc: RcCaller; fs: string; parent: string; name: string; protectedRemotes: string[] }): Promise<{ path: string; existed: boolean }>
  ```
- [ ] **Step 1: 실패하는 시험** (`openVault('cloudvault-mkdir-')`, fs `gcrypt:`):
  - `makes a new folder under the parent and lists it after`
  - `returns the existing folder for the same name in another case or NFD spelling, making none` (`Photos` 가 있을 때 `photos` → `{ path: 'Photos', existed: true }`, 목록 개수 그대로)
  - `makes a folder at the top ('' parent)`
  - `checkFolderName trims and refuses '', '  ', 'a/b', 'a\\b', '.', '..', 201자`
- [ ] **Step 2: 실패 확인** → FAIL.
- [ ] **Step 3: 구현**.
- [ ] **Step 4: 확인** — 시험 PASS, typecheck.
- [ ] **Step 5: 기록** (진행자).

### Task B6: 화면 — 폴더 나무 빼내기, '올릴 곳 고르기' 창

**Files:**
- Create: `src/renderer/src/folderTree.ts` (`NodeState`·`TreeRow` 타입과 `flattenTree`, `useFolderTree` 훅), `src/renderer/src/PickerWindow.tsx`, `src/renderer/src/screens/pickerView.ts`
- Modify: `src/renderer/src/screens/MigrationScreen.tsx` (`FolderPicker` 가 `folderTree.ts` 의 타입·`flattenTree`·훅을 씀 — 그리는 것은 그대로), `src/renderer/src/main.tsx` (`?window=picker` → `<PickerWindow />`), `src/renderer/src/styles.css` (`.pw` + `body:has(> #root > .pw)` 최소 크기 해제)
- Test: `tests/folder-tree.test.ts`, `tests/picker-view.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // folderTree.ts
  export type NodeState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'loaded'; entries: DirEntry[] }
  export type TreeRow =
    | { kind: 'dir'; key: string; entry: DirEntry; depth: number }
    | { kind: 'loading'; key: string; depth: number }
    | { kind: 'empty'; key: string; depth: number }
    | { kind: 'error'; key: string; depth: number; path: string; message: string }
  export function flattenTree(nodes: ReadonlyMap<string, NodeState>, expanded: ReadonlySet<string>, root: string): TreeRow[]
  export function useFolderTree(list: (path: string) => Promise<DirEntry[]>): { nodes; expanded; load(path): Promise<void>; toggle(path): void; expandTo(path): Promise<boolean> }
  // pickerView.ts — fixed sentences and text builders
  export const PICKER_TITLE = '올릴 곳 고르기'
  export const ROOT_LABEL = '보관함 맨 위'
  export const STARTING = '준비 중…'
  export const NO_SUBFOLDERS = '하위 폴더 없음'
  export const COUNTING = '계산 중…'
  export const START_FOLDER_MISSING = '지난번에 올린 폴더를 찾지 못해 맨 위에서 시작합니다.'
  export const FOLDER_EXISTS = '같은 이름의 폴더가 이미 있습니다.'
  export function itemsLine(names: string[], count: number, size: { files: number; bytes: number } | 'counting' | null): string
  export function targetLine(folder: string, count: number): string
  export function problemText(p: 'no-vault' | 'no-drive' | 'login-expired'): string
  export function ancestorsOf(folder: string): string[]
  ```
  `MigrationScreen` 의 `TreeRow` 에 있던 `inherited` 는 그 화면 쪽에서 계산해 덧붙인다 (공용 타입에 넣지 않음).
- 창의 모습과 흐름 (설계서 5절): 머리 `올릴 곳 고르기` / `itemsLine` (이름 목록은 `<details>` 로 펼침) / note 가 있으면 흐린 글 / 나무 (`ROOT_LABEL` 행 + `upload:listFolders` 로 펼칠 때만 읽음, 한 개 고름 — `aria-selected`, `.is-active`) / [새 폴더] (입력 + [만들기] [취소], 성공하면 그 폴더를 펼쳐 고름, `existed` 면 `FOLDER_EXISTS`) / `targetLine` / [여기에 올리기] [취소]. Esc = [취소]. 첫 초점은 나무의 고른 행. `phase: 'starting'` 이면 `STARTING` 만, `upload:changed` 에 다시 읽음. `problem` 이면 `problemText` 와 [연결 설정 열기] (`upload:openSetup`, B4) [다시 시도] (`upload:get` 을 다시 읽고 문제가 없으면 나무를 읽음). 용량은 `upload:size` 를 1초마다 `'counting'` 이 아닐 때까지.
- [ ] **Step 1: 실패하는 시험**
  - folder-tree: `flattens the open part with depths`, `a loading node shows one loading row`, `an empty loaded node shows one empty row`, `an error node shows one error row with its path`, `closed folders show no children`
  - picker-view: `itemsLine(['메모.txt'], 1, 'counting') === '올릴 것: 메모.txt (계산 중…)'`, `itemsLine(['사진 2024','a','b'], 45, { files: 120, bytes: 12.3*1024**3 }) === '올릴 것: 사진 2024 외 44개 (12.3 GB)'` (크기 글은 `format.ts` 의 `formatBytes` 결과 그대로), `itemsLine(..., null)` 은 괄호 없음, `targetLine('사진/2024', 45) === '‘사진/2024’에 45개를 올립니다.'`, `targetLine('', 1) === '‘보관함 맨 위’에 1개를 올립니다.'`, `ancestorsOf('a/b/c')` → `['', 'a', 'a/b']`, `problemText` 세 문장 (요청은 창이 열려 있는 동안 남아 있으므로 같은 창에서 다시 시도한다: `login-expired` `Google 로그인이 만료되었습니다 — ‘연결 설정’에서 다시 로그인한 뒤 [다시 시도]를 누르세요.`, `no-vault` `보관함이 아직 없습니다 — ‘연결 설정’에서 만든 뒤 [다시 시도]를 누르세요.`, `no-drive` `Google Drive 가 연결되어 있지 않습니다 — ‘연결 설정’에서 연결한 뒤 [다시 시도]를 누르세요.`)
- [ ] **Step 2: 실패 확인** → FAIL.
- [ ] **Step 3: 구현** — `PickerWindow.tsx` 는 `TransfersWindow.tsx` 처럼 `document.title = 'CloudVault — 올릴 곳 고르기'`, `useNoDropNavigation()`, `<div className="pw">`. `ui.tsx` 의 `Button`·`ErrorText`·`Notice`·`Loading`·`VirtualList`·`FolderIcon`·`ChevronIcon` 과 `useAction` 을 쓴다.
- [ ] **Step 4: 확인** — 두 시험 PASS, `npm run typecheck`, `npx electron-vite build`. 이전(MEGA) 화면은 시험이 없으므로 보고에 '그리는 것 그대로'를 어떻게 확인했는지 적는다 (예: 렌더 결과 비교 또는 코드 대조).
- [ ] **Step 5: 기록** (진행자).

### Task B7: 시험용 프로필로 끝까지 확인 (진행자)

과제 실행자가 아니라 **진행자**가 한다 (앱 실행·레지스트리). 도구: 지난 기능들의 `sandbox-tools\` (`cdp.mjs`, `watch.mjs` 등).

- [ ] **Step 1: 빌드** — `npx electron-vite build` 후 `npx electron-builder --win --dir --config.directories.output=C:\Users\pllop\dev\cloudvault-dist\v8-sandbox` (D: 에 쓰지 않음). `node scripts/build-shell.mjs --test` 로 시험 DLL.
- [ ] **Step 2: 시험 프로필** — `C:\Users\pllop\dev\cvsb8`: 시험용 rclone.conf (로컬 alias `gdrive`·`mega` + `gcrypt`), `settings.json` 에 `{"recoveryKitSaved": true, "mountPoint": "Y:"}`, 환경 `RCLONE_CONFIG`·`RCLONE_CACHE_DIR`, 인자 `--user-data-dir=C:\Users\pllop\dev\cvsb8\profile --remote-debugging-port=19333`. 실제 `%APPDATA%\cloudvault` 파일 시각이 그대로인지 앞뒤로 확인.
- [ ] **Step 3: 앱 쪽** (목록 파일을 시험 프로필의 `inbox` 에 손으로 써서):
  - 꺼진 상태에서 `--upload-list` 로 시작 → 주 창 없이 고르기 창, `준비 중…` → 폴더 나무.
  - 켜진 상태에서 두 번째 실행 → 창이 앞으로 (안 되면 작업 표시줄 깜빡임).
  - boot 중에 두 번째 실행 (곧바로 두 번) → 창이 둘, 주 창 둘이 생기지 않음.
  - 새 폴더 (새 이름·같은 이름 다른 대소문자), 지난 위치에서 시작, 확인 → 전송 창이 포커스 없이 뜨고 완료 알림.
  - Y: 항목·`F:\` 가 섞인 목록 → 창의 note, 나머지만 올라감. 4MB 넘는 목록 → `LIST_TOO_BIG` 안내.
  - 창을 연 채 트레이 '종료' → 창이 닫히고 앱이 끝남. 끄는 중 확인 거절 (cdp 로 `upload:confirm`).
- [ ] **Step 4: 처리기** — 시험 등록 (HKCU, `TEST_HANDLER_CLSID`, 64·32 보기, `CloudVault.UploadTest`, `Icon` 값 포함; `Exe` = 시험 환경을 채워 시험 프로필로 띄우는 작은 실행기 `sandbox-tools\launch-sandbox.cmd`, `Inbox` = 시험 프로필 inbox). `explorer.exe run.vbs` (64비트 `wscript`) 와 `C:\Windows\SysWOW64\wscript.exe run.vbs` (32비트)로 `InvokeVerbEx` — 3개 / 파일 40 + 폴더 5 / 150개 → 고르기 창의 개수. **끝나면 등록을 지우고 `reg query` 로 확인.** 사용자의 `explorer.exe` 에는 불러오지 않는다.
- [ ] **Step 5: 남은 내용 비교 끄기 (범위 ③)** — 시험 프로필에서 큰 파일의 내용 비교 중 **시험용 rclone rcd 만**(명령줄에 시험 설정 경로) 강제 종료 → cryptcheck 남음 확인 → 시험 앱을 다시 켬 → cryptcheck 사라짐 + `app.log` 줄. 실제 rclone·cryptcheck 는 건드리지 않는다.
- [ ] **Step 6: 치우기** — 시험 프로필·`v8-sandbox`·시험 등록. 시험용 사본이 남긴 'Electron Notification Activator' CLSID (이번 것, 그리고 v7·v7.1 것 2개)는 **사용자에게 묻고** 지운다.
- [ ] **Step 7: 기록** (진행자) — 결과를 ledger·HANDOFF 초안에.

### Task B8: 전체 검토, 빌드, 설치, 사용자와 함께 (진행자)

- [ ] **Step 1: 전체 검토** — 가지 전체를 새 검토자에게 (모델은 그때의 주간 사용량을 보고 진행자가 고른다). 고친 뒤 재검토.
- [ ] **Step 2: 시험** — `npm test` 전체, `npm run typecheck`.
- [ ] **Step 3: 설치 파일** — `node scripts/build-shell.mjs && npx electron-vite build && npx electron-builder --win nsis --config.directories.output=C:\Users\pllop\dev\cloudvault-dist\v8`.
- [ ] **Step 4: 교체 전 확인** (HANDOFF v7.1 설치 줄과 같음) — 실행 중인 앱이 설치본, 전송 묶음 중 끝나지 않은 것 0, 실제 임시 보관 기록·`Dirty`·임시 파일 0, rclone 로그 `in use 0, to upload 0, uploading 0`, 되살리기 기록 없음. 하나라도 아니면 미룬다.
- [ ] **Step 5: 교체** — 소스 백업 `%APPDATA%\cloudvault\source-backup-v8` → 주 프로세스 `taskkill /PID <pid> /T /F` → `C:\Users\pllop\dev\cloudvault-dist\v8\CloudVault Setup 0.1.0.exe /S` → 설치본 `--hidden` 실행.
- [ ] **Step 6: 설치 확인** — 앱·rclone 자식·X: 다시 연결·설정 파일 그대로; `reg query` 로 동사 키(한글 `MUIVerb` 가 깨지지 않음)·CLSID 두 보기·`CodeBase` 가 `%LOCALAPPDATA%\CloudVault\shell\<버전>\` 을 가리킴; 그 DLL 있음.
- [ ] **Step 7: 사용자와 함께** (사용자가 마우스로; 진행자는 자동 조작하지 않음) — 메뉴의 글·아이콘·위치; 메뉴만 열고 닫은 뒤 `tasklist /m CloudVault.Shell.dll` 로 `explorer.exe` 에 없음; 지워도 되는 시험 폴더 하나를 실제 보관함에 올려 보기 (창이 앞으로, 지난 위치, 새 폴더, 완료 알림); 32비트 앱의 열기 창이 있으면 그 메뉴.
- [ ] **Step 8: 기록** — 변경 기록 `main` 을 이 가지로, HANDOFF '현재 상태'·NEXT_SESSION_PROMPT 갱신 (남는 한계·확인하지 못한 것 포함).
