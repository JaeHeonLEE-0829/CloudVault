# 전송 관리자 (PC ↔ 암호화 보관함) 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 보관함 화면의 '시작만 하고 끝' 올리기·내려받기를, 진행·결과·겹침 질문·재개·속도 제한이 있는 전송 관리자 모듈로 바꾼다.

**Architecture:** `src/main/transfer/` 에 별도 모듈을 둔다. 묶음(한 번에 놓은/고른 것) 하나를 rclone `sync/copy` 작업으로 보내되, 보낼 파일은 사전 확인(양쪽 목록 + 필요 시 `cryptcheck` 내용 비교)으로 정한 **정확한 경로 목록**(`FilesFromRaw`)만 보낸다. 올리기 줄과 내려받기 줄이 따로 돌고, 상태는 `%APPDATA%\cloudvault\transfers.json` 에 저장된다.

**Tech Stack:** Electron 45 + React + TypeScript, rclone 1.76 rcd(rc API), vitest(실제 rclone + 로컬 폴더를 클라우드 대역으로).

**Spec:** `docs/superpowers/specs/2026-11-30-transfer-manager-design.md` (구현자는 이 문서와 함께 읽는다)

## Global Constraints

- 쓰기 명령은 모두 `src/main/rclone/commands.ts` 에서 만들고 `assertWritable(dstFs, protectedRemotes)` 를 거친다. 전송 모듈은 `sync/copy`·`operations/copyfile` 만 쓴다 — delete/move/sync(sync/sync) 금지. 어느 쪽 파일도 지우지 않는다.
- 이전 기능(`src/main/migration/*`, `megacmd.ts`, 이전 화면)은 고치지 않는다. 순수 함수(`classifyError`, `isTransient`)는 import 해서 써도 된다.
- 사용자 파일(로컬)을 볼 때 `node:fs` 를 쓰지 않는다 (`*.asar` 를 폴더로 봄). rclone 목록/`operations/stat` 또는 `stageFs`(`src/main/stagefs.ts`)를 쓴다. 앱 자신의 파일(`transfers.json`, 임시 목록 파일)은 `node:fs` 로 된다.
- 화면·알림 글은 모두 한국어.
- git 커밋하지 않는다 (사용자 규칙: 요청 없이는 커밋 금지). 각 Task 끝의 확인은 테스트 통과로 대신한다.
- D: 드라이브가 불안정하다: 빌드 산출물(설치 파일)은 C: 에 만든다 (`npx electron-builder --win nsis "-c.directories.output=<C: 폴더>"`).
- 테스트 명령: `npx vitest run <파일>` / 전체 `npx vitest run` / 타입 `npx tsc --noEmit -p tsconfig.json` (작업 폴더 `D:\CloudVault`).

## Review Focus

1. 이름에 `[` `]` `{` `}` `*` `?` `#`, 앞뒤 공백, NFD 한글(자모 분리형)이 든 파일 — 정확히 그 파일만 보내고 정확히 같은 이름으로 도착해야 한다. → Task 3·4 테스트에 이런 이름을 넣는다.
2. 서로 다른 폴더에서 온 항목이 한 번에 놓인 경우(탐색기 검색 결과에서 끌어 놓기) — 부모 폴더별로 나눠 보내고 결과는 한 묶음으로 센다. → Task 4 테스트.
3. 올리는 중 잠겨 있거나 읽을 수 없는 로컬 파일 — 그 파일만 실패로 세고 이름이 결과에 남으며 나머지는 끝난다. → Task 6 테스트 (파일을 배타적으로 열어 둔 채 올리기).
4. 묻는 중(asking)·진행 중(running)에 앱이 꺼졌다 켜짐 — asking 은 겹침 목록과 함께 그대로, running 은 처음부터 다시(끝난 파일 건너뜀, '둘 다 보관'의 새 이름 재사용). → Task 4·5 테스트.
5. 내려받는 PC 폴더의 같은 이름 파일이 잠겨 있음 — 그 파일만 실패, 원래 파일은 깨지지 않음. → Task 6 테스트.

---

### Task 1: 공유 자료형과 상태 저장

**Files:**
- Modify: `src/shared/types.ts` (Settings 에 필드 추가, 전송 자료형 추가)
- Create: `src/main/transfer/state.ts`
- Test: `tests/transfer-state.test.ts`

**Interfaces:**
- Produces (types.ts):
  - `type TransferDirection = 'up' | 'down'`
  - `type TransferStatus = 'waiting' | 'scanning' | 'asking' | 'running' | 'done' | 'failed' | 'cancelled'`
  - `type ConflictPolicy = 'replace' | 'skip' | 'keepBoth'`
  - `type TransferBatch = { id: string; direction: TransferDirection; sources: string[]; target: string; name: string; status: TransferStatus; policy?: ConflictPolicy; conflicts?: string[]; keepBothNames?: Record<string, string>; plannedFiles: number; plannedBytes: number; doneFiles: number; doneBytes: number; skipped: number; failed: number; failedNames: string[]; speed: number; eta: number | null; checking?: { done: number; total: number }; error?: string; createdAt: number; startedAt?: number; finishedAt?: number }` (`conflicts`·`keepBothNames` 의 키는 묶음 기준 상대 경로, `/` 구분)
  - `type LaneBlock = 'paused' | 'needs-login' | 'waiting-quota'`
  - `type TransferState = { batches: TransferBatch[]; paused: boolean; blocked: { up?: LaneBlock; down?: LaneBlock }; quotaRetryAt?: number; limits: { uploadMBps?: number; downloadMBps?: number } }` — 속도 제한 값은 여기(`transfers.json`) 한 곳에만 둔다 (`settings.json` 에 두지 않음)
- Produces (state.ts): `loadTransferState(path: string): TransferState` · `saveTransferState(path: string, s: TransferState): void` · `resetInterrupted(s: TransferState): TransferState` · `nextWaiting(s: TransferState, dir: TransferDirection): TransferBatch | undefined` · `moveToFront(s: TransferState, id: string): TransferState` · `clearFinished(s: TransferState): TransferState`

- [ ] **Step 1: 실패하는 테스트 작성** — `tests/transfer-state.test.ts`
  - `saves and loads the same state` (임시 폴더에 저장 후 로드 → `toEqual`)
  - `a missing or broken file loads as an empty state` → `{ batches: [], paused: false, blocked: {}, limits: {} }`
  - `resetInterrupted turns running and scanning back into waiting, keeps asking/done/failed/cancelled as they are`
  - `nextWaiting returns the first waiting batch of that direction only`
  - `moveToFront moves a waiting batch before the other waiting batches of its direction; a running or finished batch does not move`
  - `clearFinished removes done, failed and cancelled batches only`
- [ ] **Step 2: 실행해 실패 확인** — `npx vitest run tests/transfer-state.test.ts` → 모듈 없음으로 FAIL
- [ ] **Step 3: 구현** — 저장은 `<path>.tmp` 에 쓰고 `renameSync` 로 바꿔치기 (migration/queue.ts 의 저장과 같은 방식). 모든 함수는 순수(새 객체 반환).
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS, `npx tsc --noEmit -p tsconfig.json` 통과

### Task 2: 속도 제한

**Files:**
- Create: `src/main/transfer/bwlimit.ts`
- Test: `tests/transfer-bwlimit.test.ts`

**Interfaces:**
- Produces: `bwlimitRate(l: { uploadMBps?: number; downloadMBps?: number }): string` · `applyBwLimit(rc: RcCaller, l: { uploadMBps?: number; downloadMBps?: number }): Promise<void>` (`rc('core/bwlimit', { rate })`)

- [ ] **Step 1: 실패하는 테스트**
  - `bwlimitRate`: `{}` → `'off'`, `{ uploadMBps: 5 }` → `'5M:off'`, `{ downloadMBps: 10 }` → `'off:10M'`, `{ uploadMBps: 2.5, downloadMBps: 0 }` → `'2.5M:off'` (0·빈 값 = 제한 없음)
  - `applyBwLimit` (실제 rclone rcd, 빈 설정 파일): 적용 후 `rc('core/bwlimit')` 의 `bytesPerSecondTx === 5 * 1024 * 1024` 이고 `bytesPerSecondRx` 가 제한 없음(음수)
- [ ] **Step 2: FAIL 확인** — `npx vitest run tests/transfer-bwlimit.test.ts`
- [ ] **Step 3: 구현**
- [ ] **Step 4: PASS 확인** (rclone 이 돌려주는 필드 이름이 다르면 실제 응답에 맞춰 테스트의 읽는 쪽만 고친다 — 제한 값 자체는 그대로)

### Task 3: 사전 확인 (목록 짝짓기 + 내용 비교)

**Files:**
- Create: `src/main/transfer/scan.ts`
- Test: `tests/transfer-scan.test.ts` (실제 rclone rcd + `gdrive` = 로컬 폴더 alias + `setup.createVault` 로 만든 `gcrypt`; `tests/e2e.test.ts` 의 준비 방식 참고)

**Interfaces:**
- Consumes: `TransferBatch`, `TransferDirection` (Task 1)
- Produces:
  - `type ScanFile = { rel: string; size: number; modTime: string }` (`rel`: 묶음 기준 상대 경로 — 파일 소스면 파일 이름, 폴더 소스면 `폴더이름/하위경로`)
  - `type ScanGroup = { srcFs: string; dstFs: string; files: ScanFile[] }` (부모 폴더가 같은 소스끼리 한 그룹; 올리기는 `srcFs` = 로컬 부모 폴더, `dstFs` = `gcrypt:<target>`; 내려받기는 반대)
  - `type ScanResult = { groups: ScanGroup[]; newFiles: string[]; identical: string[]; conflicts: string[]; totalFiles: number; totalBytes: number }`
  - `type ContentChecker = (localRoot: string, vaultRoot: string, rels: string[], onProgress?: (done: number) => void) => Promise<Set<string>>` — 내용이 같은 `rel` 들을 돌려준다
  - `scanBatch(rc: RcCaller, vaultRemote: string, batch: TransferBatch, check: ContentChecker, onChecking?: (done: number, total: number) => void): Promise<ScanResult>`
  - `cryptcheckChecker(rc: RcCaller, tmpDir: string, configPath?: string): ContentChecker`

- [ ] **Step 1: 실패하는 테스트** (각 테스트는 로컬 폴더에 파일을 만들고 보관함에는 `operations/copyfile` 로 미리 넣어 둔다)
  - `a file missing on the other side is new`
  - `same size and same time is identical without a content check` (checker 를 호출하면 테스트 실패하는 가짜로 넘김)
  - `same size but a different time: same content is identical, different content is a conflict` (실제 `cryptcheckChecker`; 보관함에 넣은 뒤 로컬 파일의 수정 시각만 `utimesSync` 로 바꿔 만든다 — 테스트는 Node 에서 돌므로 `node:fs` 로 된다)
  - `a different size is a conflict`
  - `names with [ ] # { } leading space and NFD Korean are paired correctly` (이름 목록 그대로 `newFiles`/`identical` 에 나옴)
  - `a file named app.asar is a plain file` (Global Constraints)
  - `download direction pairs vault files with the local target folder`
  - `sources from two parent folders become two groups`
- [ ] **Step 2: FAIL 확인** — `npx vitest run tests/transfer-scan.test.ts`
- [ ] **Step 3: 구현**
  - 목록: 폴더는 `operations/list` (`opt: { recurse: true, filesOnly: true }`), 파일 하나는 `operations/stat`. 짝짓기는 `Map<rel, ScanFile>` (파일 수만큼 선형).
  - 같은 파일 판정: 크기 같고 수정 시각 차이 ≤ 1초 → identical. 크기 같고 시각 다름 → `check` 에 모아 한 번에 물어봄 → 같으면 identical, 아니면 conflict. 크기 다름 → conflict.
  - `cryptcheckChecker`: `rels` 를 UTF-8 임시 파일(`tmpDir`)에 한 줄씩 쓰고 `rc('core/command', { command: 'cryptcheck', arg: [localRoot, vaultRoot], opt: { 'files-from-raw': list, 'one-way': 'true', combined: out, ...(configPath ? { config: configPath } : {}) } })` → `out` 의 `= ` 로 시작하는 줄이 같은 파일. 임시 파일은 끝나면 지운다. 출력 형식이 다르면 실제 rclone 1.76 출력에 맞춘다 (테스트가 기준).
- [ ] **Step 4: PASS 확인** + tsc

### Task 4: 큐 — 묶음 넣기, 두 줄, 진행·결과, 재시작

**Files:**
- Modify: `src/main/rclone/commands.ts` (`CopyOptions` 에 `filesFromRaw?: string`, `group?: string`; `buildCopyFile` 에 `group?: string`)
- Create: `src/main/transfer/queue.ts`
- Test: `tests/commands.test.ts`(추가), `tests/transfer-queue.test.ts`

**Interfaces:**
- Consumes: Task 1 의 state 함수들, Task 3 의 `scanBatch`/`ContentChecker`, `buildCopy`/`buildCopyFile`, `waitJob`
- Produces:
  - `type TransferDeps = { rc: () => RcCaller; statePath: string; tmpDir: string; vaultRemote: string; protectedRemotes: () => Promise<string[]>; check: ContentChecker; pollMs?: number; notify?: (b: TransferBatch) => void }`
  - `class TransferQueue extends EventEmitter` ('update' 이벤트에 `TransferState`):
    `state: TransferState` · `start(): void` (로드 + `resetInterrupted` + 두 줄 시작) · `enqueueUpload(localPaths: string[], vaultFolder: string): TransferBatch` · `enqueueDownload(items: { path: string; isDir: boolean }[], localFolder: string): TransferBatch` · `stop(): Promise<void>` (앱 종료용, 진행 작업 job/stop)
  - `notify(b)` 는 묶음이 done/failed/cancelled/asking 이 될 때 한 번씩 부른다.

- [ ] **Step 1: 실패하는 테스트**
  - commands.test.ts: `buildCopy passes filesFromRaw and group through, still refusing a protected destination` (`params._filter.FilesFromRaw` = `[path]`, `params._group` = group)
  - transfer-queue.test.ts:
    - `uploads a dropped folder and counts what it sent` → done, `plannedFiles`=`doneFiles`=N, `skipped`=0, 보관함에서 내려받은 내용 = 원본
    - `the same folder again is all skipped and nothing is uploaded` (rclone 로그 대신 `core/stats` 의 transfers 0 또는 보관함 파일 수정 시각 불변으로 확인)
    - `200 loose files dropped at once are one batch named "<첫 이름> 외 199개"` (이름 규칙 고정)
    - `items from two parent folders in one drop both arrive` (Review Focus 2)
    - `a download lands in the chosen local folder with the same bytes`
    - `downloads run while an upload is still running` (올리기 묶음에 큰 파일 + rclone `core/bwlimit` 로 느리게 → 그동안 내려받기 묶음이 done)
    - `a running batch is run again after a restart, without duplicates` (진행 중 `stop()` → 같은 statePath 로 새 큐 `start()` → done, 보관함 파일 수 = 원본 수)
- [ ] **Step 2: FAIL 확인**
- [ ] **Step 3: 구현**
  - 묶음 이름: 소스가 하나면 그 이름, 여러 개면 `` `${첫 이름} 외 ${n-1}개` ``.
  - 줄마다 `async` 루프 하나: `paused`/`blocked[dir]` 가 없고 `nextWaiting` 이 있으면 실행. 상태가 바뀔 때마다 저장 + 'update'.
  - 실행: `scanning`(Task 3) → 겹침이 있고 `policy` 없으면 `asking`(Task 5 가 채움; 이 Task 에서는 겹침 없는 경로만) → `running`: 그룹마다 `newFiles` 를 `tmpDir` 목록 파일로 써서 `buildCopy({ srcFs, dstFs, filesFromRaw, group: 'transfer-<id>', fastList: true, protectedRemotes })` → `waitJob` 의 `onTick` 에서 `core/stats { group }` 로 `doneBytes/speed/eta/doneFiles` 갱신(전체 수·용량은 사전 확인 값) → 끝나면 `core/transferred { group }` 로 실패 이름(최대 20개) 수집, `core/stats-delete { group }`.
  - 결과: `doneFiles` = stats `transfers`, `failed` = 계획 − 완료(작업이 끝난 뒤), `skipped` = identical 수 (+ Task 5 의 건너뛰기). 실패가 있으면 `failed` 상태, 아니면 `done`.
- [ ] **Step 4: PASS 확인** + 전체 `npx vitest run` + tsc

### Task 5: 겹침 — 묻기와 세 가지 선택

**Files:**
- Modify: `src/main/transfer/queue.ts`
- Test: `tests/transfer-queue.test.ts` (추가)

**Interfaces:**
- Produces: `TransferQueue.answer(id: string, policy: ConflictPolicy): void` — asking 묶음에 정책을 적고 waiting 으로 되돌림(맨 앞으로).

- [ ] **Step 1: 실패하는 테스트**
  - `a conflict stops the batch at asking with the conflicting names, and the lane moves on to the next batch`
  - `replace overwrites the conflicting files`
  - `skip leaves the conflicting files as they were and counts them as skipped`
  - `keepBoth uploads the new file as "이름 (2).확장자" and keeps the old one; with (2) taken it uses (3)`
  - `keepBoth run again after a restart reuses the recorded names and makes no (3)` (Review Focus 4)
  - `asking survives a restart with its conflict list`
  - 내려받기 겹침도 같은 세 가지 (PC 쪽 이름에 (2))
- [ ] **Step 2: FAIL 확인**
- [ ] **Step 3: 구현**
  - replace: `newFiles ∪ conflicts` 를 목록으로 복사 (rclone 이 덮어씀).
  - skip: `newFiles` 만 복사, `skipped += conflicts.length`.
  - keepBoth: 처음 실행 때 겹침마다 빈 이름을 정해 `keepBothNames` 에 **저장한 뒤** 복사 (`newFiles` 는 목록 복사, 겹침은 `buildCopyFile({ srcRemote: rel, dstRemote: 새 이름, group })`). 빈 이름 판단은 사전 확인 목록(+ 이미 정한 새 이름) 기준.
- [ ] **Step 4: PASS 확인** + 전체 + tsc

### Task 6: 조작과 오류 — 취소, 다시 시도, 일시정지, 맨 앞으로, 로그인·한도

**Files:**
- Modify: `src/main/transfer/queue.ts`
- Test: `tests/transfer-queue.test.ts` (추가)

**Interfaces:**
- Produces: `cancel(id)` · `retry(id)` · `moveToFront(id)` · `clearFinished()` · `pause()` · `resume()` · `setLimits(l: { uploadMBps?: number; downloadMBps?: number }): Promise<void>` (Task 2 의 `applyBwLimit` + `state.limits` 저장) · `loginRestored(): void` (needs-login 해제)

- [ ] **Step 1: 실패하는 테스트**
  - `cancel removes a waiting batch; cancelling a running batch stops it and keeps the files already sent`
  - `retry runs a failed batch again and only the missing files are sent`
  - `moveToFront changes which waiting batch runs next, and the order survives a restart`
  - `pause stops both lanes and puts the running batch back to waiting; resume continues`
  - `a daily upload limit blocks only the upload lane until the next day; downloads keep going` (rc 를 감싸 업로드 `sync/copy` 가 `User rate limit exceeded., userRateLimitExceeded` 로 끝나게 하는 가짜)
  - `an expired Google sign-in blocks both lanes until loginRestored()` (가짜 rc 가 `invalid_grant`)
  - `a locked local file fails alone and its name is in failedNames; the other files arrive` (Review Focus 3 — 파일을 배타적으로 열어 둠)
  - `a locked file in the local download folder fails alone and keeps its old content` (Review Focus 5)
  - `setLimits applies the rate to rclone and keeps it in the state`
- [ ] **Step 2: FAIL 확인**
- [ ] **Step 3: 구현** — 오류 분류는 `classifyError`(migration/queue.ts) 를 import: `auth` → `blocked.up = blocked.down = 'needs-login'`; `quota` → `blocked.up = 'waiting-quota'`, `quotaRetryAt` = 다음 날 0시 5분(로컬), 그때 해제; `full` → 묶음 failed + `error` 에 안내문. 취소·일시정지는 `waitJob` 의 `shouldStop`.
- [ ] **Step 4: PASS 확인** + 전체 + tsc

### Task 7: 주 프로세스 연결 (IPC, 트레이, 알림, 속도 제한 적용)

**Files:**
- Modify: `src/shared/types.ts` (`Api`, `Events`), `src/main/index.ts`
- Create: `src/main/transfer/notice.ts`
- Test: `tests/transfer-notice.test.ts`

**Interfaces:**
- Produces (Api): `'transfer:get': [void, TransferState]` · `'transfer:enqueueUpload': [{ localPaths: string[]; vaultFolder: string }, TransferState]` · `'transfer:enqueueDownload': [{ items: { path: string; isDir: boolean }[] }, TransferState | null]` (main 이 폴더 고르는 창을 띄우고, 취소면 null) · `'transfer:answer': [{ id: string; policy: ConflictPolicy }, TransferState]` · `'transfer:cancel' | 'transfer:retry' | 'transfer:moveToFront': [{ id: string }, TransferState]` · `'transfer:clearFinished' | 'transfer:pause' | 'transfer:resume': [void, TransferState]` · `'transfer:setLimits': [{ uploadMBps?: number; downloadMBps?: number }, TransferState]`
- Produces (Events): `'transfer:update': TransferState` · `'app:navigate': { screen: 'setup' | 'migration' | 'verify' | 'vault' | 'transfers' }`
- Produces (notice.ts): `noticeText(b: TransferBatch): { title: string; body: string }`

- [ ] **Step 1: 실패하는 테스트** — `noticeText`:
  - done 올리기: title `‘2024 여행’ 올리기 끝`, body `190개 올림, 3개는 이미 있어 건너뜀, 실패 0개`
  - failed: body 에 `실패 2개` 와 첫 실패 이름
  - asking: title `같은 이름 파일 4개`, body `어떻게 할지 골라 주세요`
  - 내려받기는 `내려받기 끝` / `받음`
- [ ] **Step 2: FAIL 확인** → **Step 3: 구현** → **Step 4: PASS 확인**
- [ ] **Step 5: index.ts 연결** — `boot()` 에서 `TransferQueue` 생성(`statePath = userData()/transfers.json`, `tmpDir = userData()/transfer-tmp`, `check = cryptcheckChecker(daemon.rc, tmpDir)`), `queue.start()` 뒤 `applyBwLimit(daemon.rc, transferQueue.state.limits)` 로 저장된 속도 제한 적용, `'update'` → `send('transfer:update')`, `notify` → `Notification`(누르면 `showWindow()` + `send('app:navigate', { screen: 'transfers' })`). 트레이 메뉴에 `{ label: '전송 관리자', click: () => { showWindow(); send('app:navigate', { screen: 'transfers' }) } }` 를 '열기' 다음에. `shutdown()` 에서 `transferQueue.stop()`. 위 Api 채널을 `handle()` 로 등록 (`transfer:get` 은 조용한 채널 — `handle` 의 quiet 정규식이 `:get$` 을 이미 거름). 데몬이 다시 뜨면 속도 제한을 다시 적용한다.
- [ ] **Step 6: 확인** — 전체 `npx vitest run` + tsc

### Task 8: 화면 — '전송' 화면, 겹침 창, 속도 제한 창, 보관함 화면 연결

**Files:**
- Create: `src/renderer/src/screens/TransfersScreen.tsx`
- Modify: `src/renderer/src/App.tsx` (메뉴에 '전송' 추가, `subscribe('app:navigate', …)` 로 `show(id)`), `src/renderer/src/screens/VaultScreen.tsx` (끌어다 놓기 → `call('transfer:enqueueUpload', { localPaths, vaultFolder: dest })`, [내려받기] → `call('transfer:enqueueDownload', { items: [{ path, isDir }] })`, 넣은 뒤 "전송 목록에 넣었습니다 [전송 보기]")

**Interfaces:**
- Consumes: Task 7 의 Api/Events, `useLive('transfer:update', () => call('transfer:get'))`, `ui.tsx` 의 `Screen`, `Button`, `ProgressBar`, `Badge`, `Notice`, `VirtualList`, `ErrorText`
- 화면 구성은 설계 문서 5.6 의 스케치 그대로: 맨 위 [속도 제한…] [일시정지/계속] [끝난 항목 지우기], 제한 중이면 "속도 제한 중: 올리기 5MB/s" 를 늘 표시; 줄마다 ↑/↓, 이름, 진행 막대, %, `완료/전체개`, 속도, 남은 시간, 상태 글, 버튼([취소] / [다시 시도] / [선택하기] / 대기 중이면 [맨 앞으로]); `scanning` 이면 "같은 파일인지 확인하는 중 (n/N)"; `blocked` 이면 줄 위에 안내 (needs-login: "Google 로그인이 만료되었습니다 — 연결 설정에서 다시 로그인한 뒤 [계속]", waiting-quota: "오늘 올릴 수 있는 양을 다 썼습니다. 내일 자동으로 이어집니다").
- 겹침 창: 겹치는 파일 수 + 이름 앞 10개, 버튼 '새 것으로 바꾸기' / '건너뛰기' / '둘 다 보관' / '나중에'.
- 속도 제한 창: 올리기·내려받기 MB/s 입력(비우면 제한 없음), 아래에 "이 제한은 X: 드라이브·새 파일 다시 확인·검증에도 함께 걸립니다."
- 같은 이름의 버튼이 여러 개면 `aria-label` 에 묶음 이름을 넣는다 (예: `aria-label="‘2024 여행’ 취소"`) — 자동화 클릭이 '이름이 같은 버튼' 으로 막혔던 일(11-30) 재발 방지.

- [ ] **Step 1: 구현** (이 프로젝트에는 화면 테스트 도구가 없다 — 추가하지 않는다)
- [ ] **Step 2: 확인** — tsc 통과, `npx electron-vite build` 통과
- [ ] **Step 3: 개발 실행 점검** (`npm run dev`, 로컬 대역이 아니라 실제 보관함이므로 쓰기는 시험 폴더 `CloudVault 시험` 에만): 작은 폴더 끌어다 놓기 → 목록·진행·완료 알림 / 같은 폴더 다시 → 건너뜀 알림 / 내용 바꾼 파일 → 겹침 창 세 가지 / 내려받기 → 폴더 고르기·완료 / 속도 제한 표시 / 트레이 '전송 관리자'

### Task 9: 설치와 기록

**Files:**
- Modify: `D:\코덱스 프로젝트\08_클라우드_보관함\HANDOFF.md`

- [ ] **Step 1:** 전체 테스트 + tsc 통과 확인
- [ ] **Step 2:** 소스 백업 `%APPDATA%\cloudvault\source-backup-v5`, 설치 파일은 C: 에 빌드, 앱이 쉬는 중(이전·검증·전송 없음, X: 연결 없음)인지 확인 후 교체 (HANDOFF '교체 절차' 와 같음: 주 프로세스 taskkill → `/S` → `--hidden`)
- [ ] **Step 3:** 교체 뒤 앱·rclone 기동, 속도 제한 적용, `transfers.json` 생성 확인
- [ ] **Step 4:** HANDOFF 에 v5 내용·시험 결과·남은 일(다음: 우클릭 업로드) 기록
