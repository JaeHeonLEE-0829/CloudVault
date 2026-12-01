# 전송 관리자 (PC ↔ 암호화 보관함) 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 보관함 화면의 '시작만 하고 끝' 올리기·내려받기를, 진행·결과·겹침 질문·재개·속도 제한이 있는 전송 관리자 모듈로 바꾼다.

**Architecture:** `src/main/transfer/` 에 별도 모듈을 둔다. 묶음(한 번에 놓은/고른 것) 하나를 rclone `sync/copy` 작업으로 보내되, 보낼 파일은 사전 확인(양쪽 목록 + 필요 시 `cryptcheck` 내용 비교)으로 정한 **정확한 경로 목록**(`FilesFromRaw`)만 보낸다. 올리기 줄과 내려받기 줄이 따로 돌고, 상태는 `%APPDATA%\cloudvault\transfers.json` 에 저장된다.

**Tech Stack:** Electron 45 + React + TypeScript, rclone 1.76 rcd(rc API), vitest(실제 rclone + 로컬 폴더를 클라우드 대역으로).

**Spec:** `docs/superpowers/specs/2026-11-30-transfer-manager-design.md` (구현자는 이 문서와 함께 읽는다)

## Global Constraints

- 쓰기 명령은 모두 `src/main/rclone/commands.ts` 에서 만들고 `assertWritable(dstFs, protectedRemotes)` 를 거친다. 전송 모듈이 쓰는 쓰기 명령은 `sync/copy`·`operations/copyfile`·`operations/mkdir` 뿐이다 — delete/move/`sync/sync` 금지. 어느 쪽 파일도 지우지 않는다.
- 이전 기능(`src/main/migration/*`, `src/main/megacmd.ts`, 이전 화면)은 고치지 않는다. 순수 함수(`classifyError`, `isTransient`)는 import 해서 써도 된다.
- 사용자 파일(로컬)을 볼 때 `node:fs` 를 쓰지 않는다 (Electron 안에서 `*.asar` 를 폴더로 본다). rclone 의 `operations/list`·`operations/stat`, 또는 `src/main/stagefs.ts` 의 `stageFs` 를 쓴다. 앱 자신의 파일(`transfers.json`, 임시 목록 파일)과 테스트 코드는 `node:fs` 로 된다.
- 이름 짝짓기 규칙: 한쪽이 항상 Windows 로컬이라 rclone 은 양쪽 이름을 **NFC 정규화 + 대소문자 무시**로 짝짓는다. 전송 모듈의 짝짓기도 같은 규칙을 쓴다. 정규화나 대소문자만 다른 이름의 두 번째 사본을 받는 쪽에 만들지 않는다 (2026-11-30 `그림/2026-0421티그.psd` NFC/NFD 중복 사고).
- rclone 을 따로 실행할 때(`core/command`)는 반드시 `--config` 를 명시한다. 명시하지 않으면 그 프로세스는 사용자의 실제 `rclone.conf`(실제 보관함)를 읽는다 — 테스트에서도 마찬가지다.
- 화면·알림 글은 모두 한국어. 코드 주석은 영어(기존 코드와 같게).
- git 상태를 바꾸지 않는다 (add/commit/stash/checkout/reset 금지 — 사용자 규칙). 단계별 스냅샷은 진행자가 프로젝트 밖 기록 저장소에 남긴다.
- D: 드라이브가 불안정하다: 대량 읽기·쓰기 금지. 테스트의 임시 파일은 `os.tmpdir()`(C:) 아래에, 설치 파일은 C: 에 만든다.
- 테스트: `npx vitest run <파일>` / 전체 `npx vitest run` / 타입 `npx tsc --noEmit -p tsconfig.json` (작업 폴더 `D:\CloudVault`; npm·npx 는 Git Bash 로 실행하면 출력이 깨끗하다). 테스트 출력에 경고·잡음이 없어야 한다.

## Review Focus

1. 이름에 `[` `]` `{` `}` `*` `?` `#`, 앞 공백이 든 파일과, 받는 쪽 이름과 정규화(NFC/NFD)·대소문자만 다른 파일 — 정확히 그 파일만 보내고, 두 번째 사본이 생기지 않는다. → Task 3·4 테스트.
2. 서로 다른 폴더에서 온 항목이 한 번에 놓인 경우(탐색기 검색 결과에서 끌어 놓기)와, 그중 이름이 같은 항목 — 하나도 조용히 빠지거나 덮어써지지 않는다. → Task 4 테스트.
3. 올리는 중 잠겨 있어 읽을 수 없는 로컬 파일 — 그 파일만 실패로 세고 이름이 결과에 남으며 나머지는 끝난다. → Task 6 테스트.
4. 묻는 중(asking)·진행 중(running)에 앱이 꺼졌다 켜짐 — asking 은 겹침 목록과 함께 그대로, running 은 다시 돌되 이미 보낸 파일은 '보냄'으로 남고 '둘 다 보관'의 새 이름은 재사용된다. → Task 4·5 테스트.
5. 내려받는 PC 폴더의 같은 이름 파일이 잠겨 있음 — 그 파일만 실패, 원래 파일은 깨지지 않는다. → Task 6 테스트.

---

### Task 1: 공유 자료형과 상태 저장

**Files:**
- Modify: `src/shared/types.ts` (전송 자료형 추가 — 기존 자료형은 건드리지 않는다)
- Create: `src/main/transfer/state.ts`
- Test: `tests/transfer-state.test.ts`

**Interfaces:**
- Produces (types.ts):
  - `type TransferDirection = 'up' | 'down'`
  - `type TransferStatus = 'waiting' | 'scanning' | 'asking' | 'running' | 'done' | 'failed' | 'cancelled'`
  - `type ConflictPolicy = 'replace' | 'skip' | 'keepBoth'`
  - `type TransferBatch = { id: string; direction: TransferDirection; sources: string[]; target: string; name: string; status: TransferStatus; policy?: ConflictPolicy; conflicts?: string[]; keepBothNames?: Record<string, string>; scannedAt?: number; plannedFiles: number; plannedBytes: number; doneFiles: number; doneBytes: number; skipped: number; failed: number; failedNames: string[]; speed: number; eta: number | null; checking?: { done: number; total: number }; error?: string; createdAt: number; startedAt?: number; finishedAt?: number }`
    - `sources`: 올리기는 로컬 절대 경로들, 내려받기는 보관함 안 경로들 (`/` 구분, 보관함 뿌리 기준). `target`: 올리기는 보관함 폴더(뿌리는 `''`), 내려받기는 로컬 폴더.
    - `conflicts`·`keepBothNames` 의 키는 묶음 기준 상대 경로 (`/` 구분).
    - 숫자의 뜻 (types.ts 에 주석으로 적는다):
      - `plannedFiles`: 고른 것 안의 파일 수. 첫 사전 확인(`scannedAt`) 때 정해지고 바뀌지 않는다.
      - `plannedBytes`: 이 묶음이 보내야 하는 바이트 = 새 파일 + 겹치는 파일. 사용자가 '건너뛰기'를 고르면 겹치는 파일만큼 줄어든다.
      - `doneFiles`·`doneBytes`: 이 묶음이 지금까지 보낸 것 (재시작을 넘어 이어서 센다).
      - `skipped`: 첫 사전 확인 때 이미 같았던 파일 + 사용자가 건너뛰기로 한 겹침.
      - `failed`: 보내야 했는데 묶음이 끝났을 때 못 보낸 파일.
      - 끝난 묶음에서는 `plannedFiles === doneFiles + skipped + failed`.
  - `type LaneBlock = 'needs-login' | 'waiting-quota'`
  - `type TransferState = { batches: TransferBatch[]; paused: boolean; blocked: { up?: LaneBlock; down?: LaneBlock }; quotaRetryAt?: number; limits: { uploadMBps?: number; downloadMBps?: number } }` — 속도 제한 값은 여기(`transfers.json`) 한 곳에만 둔다 (`settings.json` 에 두지 않는다).
- Produces (state.ts):
  - `emptyTransferState(): TransferState` → `{ batches: [], paused: false, blocked: {}, limits: {} }`
  - `loadTransferState(path: string): TransferState`
  - `saveTransferState(path: string, s: TransferState): void`
  - `resetInterrupted(s: TransferState): TransferState`
  - `nextWaiting(s: TransferState, dir: TransferDirection): TransferBatch | undefined`
  - `moveToFront(s: TransferState, id: string): TransferState`
  - `clearFinished(s: TransferState): TransferState`

- [ ] **Step 1: 실패하는 테스트 작성** — `tests/transfer-state.test.ts`
  - `saves and loads the same state` (임시 폴더에 저장 후 로드 → `toEqual`)
  - `saving leaves only the state file behind` (저장 뒤 그 폴더에 상태 파일 하나뿐 — 임시 파일이 남지 않는다)
  - `a missing or broken file loads as an empty state` → `emptyTransferState()` 와 같다
  - `resetInterrupted turns running and scanning back into waiting (speed 0, eta null, no checking) and keeps asking, done, failed and cancelled as they are`
  - `nextWaiting returns the first waiting batch of that direction only`
  - `moveToFront moves a waiting batch before the other waiting batches of its direction; a running or finished batch does not move`
  - `clearFinished removes done, failed and cancelled batches only`
- [ ] **Step 2: 실행해 실패 확인** — `npx vitest run tests/transfer-state.test.ts` → 모듈이 없어 FAIL
- [ ] **Step 3: 구현** — 저장은 `<path>.tmp` 에 쓰고 `renameSync` 로 바꿔치기 (`src/main/migration/queue.ts` 의 상태 저장과 같은 방식). `resetInterrupted`·`nextWaiting`·`moveToFront`·`clearFinished` 는 순수 함수(입력을 바꾸지 않고 새 객체를 돌려준다).
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS, 전체 `npx vitest run` PASS, `npx tsc --noEmit -p tsconfig.json` 통과

### Task 2: 속도 제한

**Files:**
- Create: `src/main/transfer/bwlimit.ts`
- Test: `tests/transfer-bwlimit.test.ts`

**Interfaces:**
- Consumes: `RcCaller` (`src/main/rclone/client.ts`), `RcloneDaemon` (`src/main/rclone/daemon.ts`, 테스트에서)
- Produces:
  - `bwlimitRate(l: { uploadMBps?: number; downloadMBps?: number }): string`
  - `applyBwLimit(rc: RcCaller, l: { uploadMBps?: number; downloadMBps?: number }): Promise<void>` → `rc('core/bwlimit', { rate: bwlimitRate(l) })`

- [ ] **Step 1: 실패하는 테스트** — `tests/transfer-bwlimit.test.ts`
  - `bwlimitRate`: `{}` → `'off'`, `{ uploadMBps: 5 }` → `'5M:off'`, `{ downloadMBps: 10 }` → `'off:10M'`, `{ uploadMBps: 2.5, downloadMBps: 0 }` → `'2.5M:off'`, `{ uploadMBps: 5, downloadMBps: 10 }` → `'5M:10M'` (0·음수·빈 값·NaN = 제한 없음)
  - `applyBwLimit` (실제 rclone rcd, 빈 설정 파일 — `tests/fast-asar.test.ts` 의 데몬 준비 방식): `{ uploadMBps: 5 }` 적용 후 `rc('core/bwlimit')` 의 `bytesPerSecondTx === 5 * 1024 * 1024` 이고 `bytesPerSecondRx` 는 제한 없음(음수); `{}` 적용 후 둘 다 제한 없음
- [ ] **Step 2: FAIL 확인** — `npx vitest run tests/transfer-bwlimit.test.ts`
- [ ] **Step 3: 구현**
- [ ] **Step 4: PASS 확인** + 전체 `npx vitest run` + tsc. rclone 이 돌려주는 필드 이름이 위와 다르면 실제 응답에 맞춰 테스트의 읽는 쪽만 고친다 (제한 값 자체는 그대로) — 고쳤으면 보고서에 적는다.

### Task 3: 사전 확인 (목록 짝짓기 + 내용 비교)

**Files:**
- Create: `src/main/transfer/scan.ts`
- Modify: `src/main/rclone/daemon.ts` (설정 파일을 지정해 띄운 데몬은 그 경로를 자식 환경의 `RCLONE_CONFIG` 로도 넘긴다 — 데몬이 따로 띄우는 rclone 이 `--config` 없이도 실제 설정으로 떨어지지 않게 하는 안전망. 2026-12-01 시험 중 실제 `rclone.conf` 를 읽은 일의 재발 방지)
- Test: `tests/transfer-scan.test.ts` (실제 rclone rcd + `gdrive` = 로컬 폴더 alias + `setup.createVault` 로 만든 `gcrypt`; `tests/e2e.test.ts` 의 준비 방식 참고)

**Interfaces:**
- Consumes: `TransferBatch`, `TransferDirection` (`src/shared/types.ts`; `direction`·`sources`·`target` 만 쓴다), `RcCaller`, `joinFs` (`src/main/rclone/commands.ts`)
- Produces:
  - `pairKey(rel: string): string` — NFC 정규화 + 소문자 (Global Constraints 의 이름 짝짓기 규칙)
  - `type ScanFile = { rel: string; size: number; modTime: string; dstRel?: string }` — `rel`: 묶음 기준 상대 경로 (`/` 구분). 파일을 고른 것이면 파일 이름, 폴더를 고른 것이면 `폴더이름/하위경로`. 보내는 쪽에 있는 이름 그대로. `dstRel`: 받는 쪽에 써야 할 경로 — 경로의 각 마디(폴더, 파일)에 대해 받는 쪽에 이미 있는 철자(정규화·대소문자)를 따른다. `rel` 과 같으면 생략한다.
  - `type ScanGroup = { srcFs: string; dstFs: string; files: ScanFile[]; emptyDirs: string[] }` — 부모 폴더가 같은 고른 것끼리 한 그룹. 올리기: `srcFs` = 로컬 부모 폴더, `dstFs` = `joinFs(vaultRemote, target)`. 내려받기: `srcFs` = `joinFs(vaultRemote, 보관함 부모 경로)`, `dstFs` = 로컬 `target`. `emptyDirs`: 받는 쪽에 만들어야 할 빈 폴더 경로들 — 고른 폴더 안에서 파일이 (하위까지) 하나도 없는 폴더를, 받는 쪽에 이미 있는 철자를 따라 적은 것. 받는 쪽에 이미 있는 폴더는 뺀다.
  - `type ScanResult = { groups: ScanGroup[]; newFiles: string[]; identical: string[]; conflicts: string[]; existing: string[]; missing: string[]; totalFiles: number; totalBytes: number }` — `newFiles`·`identical`·`conflicts` 는 보내는 쪽 `rel`, 셋을 합치면 모든 파일. `existing`: 사전 확인이 받는 쪽에서 본 파일들의 `rel` (받는 쪽에 있는 이름 그대로). `missing`: 고른 것 중 보내는 쪽에 더는 없는 것 (그 이름) — 예외를 던지지 않고 여기에 적는다; `totalFiles`·`totalBytes` 에는 들어가지 않는다.
  - `type ContentPair = { local: string; vault: string }` — 로컬 쪽·보관함 쪽 경로 (각각 `localRoot`·`vaultRoot` 기준, 그쪽에 있는 이름 그대로)
  - `type ContentChecker = (localRoot: string, vaultRoot: string, pairs: ContentPair[], onProgress?: (done: number) => void) => Promise<Set<string>>` — 내용이 같은 짝의 `local` 경로들을 돌려준다 (`localRoot`·`vaultRoot` 는 그룹의 로컬 쪽·보관함 쪽 fs). 두 이름을 다 받으므로 정규화·대소문자만 다른 짝도 비교한다.
  - `scanBatch(rc: RcCaller, vaultRemote: string, batch: TransferBatch, check: ContentChecker, onChecking?: (done: number, total: number) => void): Promise<ScanResult>`
  - `cryptcheckChecker(rc: RcCaller, tmpDir: string): ContentChecker`

- [ ] **Step 1: 실패하는 테스트** — `tests/transfer-scan.test.ts` (각 테스트는 로컬 폴더에 파일을 만들고, 필요하면 보관함에 `operations/copyfile` 로 미리 넣어 둔다)
  - `a file missing on the other side is new`
  - `same size and same time is identical without a content check` (호출되면 테스트가 실패하는 가짜 checker 를 넘긴다)
  - `same size but a different time: the same content is identical, different content is a conflict` (실제 `cryptcheckChecker`; 보관함에 넣은 뒤 로컬 파일의 수정 시각만 `utimesSync` 로 바꾼다)
  - `a different size is a conflict`
  - `names with [ ] { } # and a leading space are paired exactly` (`[a] {b} #c.txt`, ` leading space.txt` — 이름 그대로 `newFiles`/`identical` 에 나온다)
  - `a name that differs from the vault's only by Unicode normalization or letter case is the same file` (로컬 NFD 이름 ↔ 보관함 NFC 이름, 로컬 `Photo.JPG` ↔ 보관함 `photo.jpg`: 같은 내용이면 `identical`, 다른 크기면 `conflicts` — `newFiles` 에는 없다. 크기가 같고 날짜만 다를 때도 내용이 같으면 `identical`, 다르면 `conflicts`)
  - `a picked item that no longer exists is reported as missing, and the rest is scanned`
  - `two sending files whose names differ only by normalization or case: one is classified normally, the other is a conflict` (보관함의 NFC·NFD `사과.txt` 와 `Photo.JPG`·`PHOTO.jpg` 를 빈 로컬 폴더로 내려받기 → 짝마다 하나만 `newFiles`, 나머지는 `conflicts`)
  - `every receiving folder that pairs with a picked folder is read` (보관함에 `Mixed/a.txt` 와 `mixed/b.txt`, 로컬 `Mixed` 에 두 파일 → 둘 다 `newFiles` 가 아니다)
  - `a new file inside a folder that exists on the receiving side under another spelling gets a dstRel with that spelling` (로컬 `Mixed/new.txt`, 보관함 `mixed/` → `dstRel` 이 `mixed/new.txt`; 빈 폴더도 같은 규칙으로 `emptyDirs` 에 적히고, 이미 있는 폴더는 빠진다)
  - `an unpicked vault file whose name differs only by case does not make a picked download identical` (보관함 폴더에 고른 `x.txt` 와 고르지 않은 `X.TXT`, PC 에 `X.TXT` → `x.txt` 가 비교 없이 `identical` 이 되지 않는다)
  - `a daemon started on its own config makes rclone processes it starts default to that config` (`core/command` 로 `config file` 을 실행 — 어느 설정 파일을 쓰는지 출력만 한다 — 결과가 테스트 설정 파일을 가리킨다)
  - `a file named app.asar is a plain file`
  - `a vault folder that does not exist yet is an empty folder, and scanning it makes no failing rc call` (rc 를 감싸 실패한 호출 수를 센다 → 0; 모든 파일이 `newFiles`)
  - `folders without any file are reported as emptyDirs`
  - `download direction pairs vault files with the local target folder`
  - `sources from two parent folders become two groups`
  - `the content check runs rclone with an explicit --config that is a temporary copy, and removes the copy` (rc 를 감싸 `core/command` 인자를 잡는다: `--config` 뒤의 경로가 `tmpDir` 안이고 데몬의 설정 파일 경로가 아니다; 끝난 뒤 `tmpDir` 가 비어 있다)
- [ ] **Step 2: FAIL 확인** — `npx vitest run tests/transfer-scan.test.ts`
- [ ] **Step 3: 구현**
  - 목록: 고른 것이 폴더면 받는 쪽에 그 폴더가 있는지 먼저 `operations/stat` 으로 본다 (없으면 빈 폴더로 본다 — 실패하는 `operations/list` 는 rclone 로그에 ERROR 줄을 남긴다). 있으면 `operations/list` (`opt: { recurse: true }`). 고른 것이 파일이면 `operations/stat`. 고른 것이 파일인지 폴더인지도 rclone 으로 알아낸다 (`node:fs` 금지). 고른 것이 많을 때는 부모 폴더를 한 번 나열하는 쪽이 싸다 — 구현자 판단.
  - 짝짓기: `pairKey(rel)` 로 `Map` 을 만들어 짝짓는다 (파일 수에 선형).
  - 한쪽에 같은 이름의 두 철자가 이미 있는 경우 (정규화·대소문자만 다른 폴더나 파일 — 보관함에 실제로 있었다):
    - 고른 폴더와 짝이 되는 받는 쪽 폴더가 여럿이면 모두 읽어 합친다.
    - 보내는 파일 둘 이상이 같은 `pairKey` 면 (묶음 전체에서) 하나만(받는 쪽 이름과 정확히 같은 것, 없으면 첫 번째) 평소대로 분류하고 나머지는 `conflicts` 로 한다 — 둘 다 new 로 내면 받는 쪽에 두 철자가 생기거나(NTFS 의 NFC/NFD), 하나가 다른 하나를 덮어쓴다(대소문자). 그렇게 겹침이 된 파일의 `dstRel` 은 평소대로 분류된 그 파일의 받는 쪽 경로다 ('바꾸기'가 그 한 파일을 덮어쓰고, '둘 다 보관'의 새 이름도 그 경로에서 나오게).
    - 내용 비교에서 한 받는 파일이 두 번 쓰이거나 고르지 않은 파일이 대신 비교될 수 있는 짝은 비교 없이 `conflicts` 로 한다 (같지 않은 것을 같다고 하는 일이 없게).
  - 받는 쪽 경로(`dstRel`): 받는 쪽 목록의 폴더·파일 이름으로 각 마디의 철자를 정한다 (정확히 같은 이름이 있으면 그것, 없으면 `pairKey` 가 같은 첫 이름, 그것도 없으면 보내는 쪽 이름). 그래서 받는 쪽 목록은 폴더 항목도 본다.
  - 같은 파일 판정: 크기가 같고 수정 시각 차이가 1초 이하 → identical. 크기가 같고 시각이 다름 → 그룹마다 모아 `check` 를 한 번 부른다 → 같으면 identical, 아니면 conflict. 크기가 다름 → conflict. 받는 쪽에 없음 → new.
  - `cryptcheckChecker`:
    - 설정: `rc('config/paths')` 의 `config` 경로를 `tmpDir` 안 임의 이름으로 복사해 그 사본을 `--config` 로 넘기고 `finally` 에서 지운다. (따로 뜬 rclone 이 실제 설정 파일을 고쳐 쓰는 일 — 토큰 갱신 — 이 없게 한다.)
    - 비교할 경로들을 `tmpDir` 의 UTF-8 파일에 한 줄씩(`\n`) 쓴다. 양쪽 이름이 다른 짝(정규화·대소문자)은 두 이름을 다 적는다.
    - `rc('core/command', { command: 'cryptcheck', arg: [localRoot, vaultRoot, '--one-way', '--files-from-raw', <목록>, '--combined', <결과>, '--config', <사본>, …], returnType: 'COMBINED_OUTPUT' })`. 플래그는 `arg` 에 넣는다 — `opt` 는 `--key value` 쌍이 되어 값 없는 플래그를 깨뜨린다. 이름이 다른 짝을 rclone 이 짝짓게 하는 플래그(`--ignore-case-sync` 등)는 실제 rclone 1.76 으로 시험해 정한다.
    - `--config` 는 어떤 경우에도 빼지 않는다 (검증하려고 빼 보는 것도 금지 — 값만 바꿔서 확인한다).
    - 결과 파일에서 `= ` 로 시작하는 줄의 경로가 같은 내용이다. 그 밖의 줄(`*`, `-`, `+`, `!`)은 같지 않은 것으로 본다. 출력 형식이 다르면 실제 rclone 1.76 출력에 맞춘다 (테스트가 기준) — 맞췄으면 보고서에 적는다.
    - 임시 파일(목록·결과·설정 사본)은 성공·실패와 무관하게 지운다. 진행 보고(`onProgress`)는 덩어리 단위여도 된다.
- [ ] **Step 4: PASS 확인** + 전체 `npx vitest run` + tsc

### Task 4: 큐 — 묶음 넣기, 두 줄, 진행·결과, 재시작

**Files:**
- Modify: `src/main/rclone/commands.ts` (`CopyOptions` 에 `filesFromRaw?: string`, `group?: string`, `ignoreExisting?: boolean`; `buildCopyFile` 에 `group?: string`, `ignoreExisting?: boolean`; 새 `buildMkdir`)
- Create: `src/main/transfer/queue.ts`
- Test: `tests/commands.test.ts`(추가), `tests/transfer-queue.test.ts`

**Interfaces:**
- Consumes: Task 1 의 자료형과 state 함수, Task 3 의 `scanBatch`·`ScanResult`(`groups`·`newFiles`·`identical`·`conflicts`·`existing`·`missing`·`totalFiles`·`totalBytes`)·`ContentChecker`·`cryptcheckChecker(rc, tmpDir)`, `buildCopy`·`buildCopyFile`·`joinFs` (`commands.ts`), `RcCaller`·`JobStatus`·`sleep` (`client.ts`)
- Produces:
  - commands.ts: `buildCopy` 의 `filesFromRaw` → `params._filter.FilesFromRaw = [그 경로]`, `group` → `params._group`. `buildCopyFile` 의 `group` → `params._group`. 둘 다 `ignoreExisting: true` → `params._config.IgnoreExisting = true` (받는 쪽에 이미 있는 이름은 건드리지 않는다). `buildMkdir(o: { fs: string; remote: string; protectedRemotes: string[] }): RcCommand` → `{ path: 'operations/mkdir', params: { fs, remote } }`, `assertWritable(o.fs, o.protectedRemotes)` 를 거친다.
  - `type TransferDeps = { rc: () => RcCaller; statePath: string; tmpDir: string; vaultRemote: string; protectedRemotes: () => Promise<string[]>; check: ContentChecker; pollMs?: number; notify?: (b: TransferBatch) => void }`
  - `class TransferQueue extends EventEmitter` (`'update'` 이벤트에 `TransferState`):
    - `state: TransferState`
    - `start(): void` — 상태 파일 로드 + `resetInterrupted` + `tmpDir` 에 남은 파일 지우기 + 두 줄 시작
    - `enqueueUpload(localPaths: string[], vaultFolder: string): TransferBatch[]`
    - `enqueueDownload(items: { path: string; isDir: boolean }[], localFolder: string): TransferBatch[]`
    - `stop(): Promise<void>` — 앱 종료용: 진행 중 작업을 `job/stop` 하고 줄을 멈춘다. 묶음 상태는 바꾸지 않는다 (다음 시작 때 `resetInterrupted` 가 되돌린다). 진행 중인 사전 확인은 기다리지 않는다 — 결과를 버리고 실패도 삼킨다 (앱이 끝나면 데몬이 사라져 그 rc 호출이 실패한다).
  - `notify(b)` 는 묶음이 `done`·`failed`·`cancelled`·`asking` 이 될 때 한 번씩 부른다.

- [ ] **Step 1: 실패하는 테스트**
  - `tests/commands.test.ts`: `buildCopy passes filesFromRaw and group through, and still refuses a protected destination` · `buildMkdir refuses a protected remote` · `buildCopy and buildCopyFile pass ignoreExisting through`
  - `tests/transfer-queue.test.ts` (실제 rclone rcd, `tests/transfer-scan.test.ts` 와 같은 준비; `check` 는 실제 `cryptcheckChecker`):
    - `uploads a dropped folder and counts what it sent` → `done`, `plannedFiles === doneFiles`, `skipped === 0`, `failed === 0`, 보관함에서 내려받은 내용 = 원본, 빈 하위 폴더도 보관함에 있다
    - `the same folder again is all skipped and no copy job is started` (rc 를 감싸 `sync/copy` 호출 수를 센다 → 0; `skipped === plannedFiles`)
    - `200 loose files dropped at once are one batch named "<첫 이름> 외 199개"`
    - `items from two parent folders in one drop all arrive` (Review Focus 2)
    - `two dropped items with the same name become two batches, so neither is lost` (Review Focus 2 — 두 번째 묶음은 이 Task 에서 `asking` 에 멈춘다)
    - `names with [ ] { } # and a leading space arrive under exactly the same names` (Review Focus 1)
    - `a local file whose name differs from the vault's only by Unicode normalization is not uploaded as a second copy` (Review Focus 1 — 내용이 같으면 건너뜀, 보관함의 그 폴더에 파일은 여전히 하나)
    - `a new file in a folder that the vault has under another letter case goes into that folder, and no second folder appears` (Review Focus 1 — 보관함 `mixed/`, 로컬 `Mixed/new.txt` → 보관함에 `mixed/new.txt`, `Mixed/` 는 없다)
    - `a batch with conflicts stops at asking with the conflicting names and overwrites nothing`
    - `a download lands in the chosen local folder with the same bytes`
    - `downloads run while an upload is still running` (올리기를 느리게 만든 동안 내려받기 묶음이 `done`)
    - `a batch interrupted while running is run again after a restart: no duplicates, and what was sent before counts as sent, not skipped` (Review Focus 4 — 진행 중 `stop()` → 같은 `statePath` 로 새 큐 `start()` → `done`, `doneFiles === plannedFiles`, `skipped === 0`, 보관함 파일 수 = 원본 수; 두 번째 실행의 보낼 목록에는 아직 안 간 파일만 있다)
    - `a file that appears on the receiving side after the pre-check is not overwritten; it is counted as failed and named` (사전 확인과 복사 사이에 받는 쪽에 같은 이름의 파일을 만들어 둔다 → 그 파일 내용은 그대로, 묶음은 `failed`, `failedNames` 에 그 이름)
    - `a failing state save or update listener neither leaves a copy job running unwatched nor stops the lane` (진행 중 `'update'` 리스너가 던지게 한다 → 실행 중인 rclone 작업이 남지 않고(`job/list` 로 확인), 같은 줄의 다음 묶음이 끝난다)
    - `one failed read of the final statistics does not turn a complete batch into a failed one` (rc 를 감싸 작업이 끝난 직후의 `core/stats` 한 번을 실패시킨다 → `done`, `failed === 0`)
    - `a batch of tiny uploads is not shown as fully sent before its files are` (작은 파일 여러 개를 느리게 올리는 중간에 `doneBytes < plannedBytes` 이고, 끝나면 `doneBytes === plannedBytes`)
    - `an NFD-named new file arrives under exactly its NFD name` (Review Focus 1)
    - `a picked folder with one new file and one file in a subfolder the vault spells in another case creates no second spelling` (Review Focus 1 — 보관함 `Top/sub/`, 로컬 `Top/new.txt` 와 `Top/Sub/deep.txt` → 보관함에 `Top/new.txt`, `Top/sub/deep.txt`, 그리고 `Top/Sub/` 는 없다)
    - `start() removes only its own leftover temporary files` (`tmpDir` 에 이 모듈의 임시 파일과 남의 파일·하위 폴더를 둔다 → 이 모듈 것만 사라진다)
    - `a batch that fails keeps the names of the files that failed` (없는 로컬 파일을 고른 것에 섞는다 → `failed`, `failedNames` 에 그 이름, 나머지는 도착)
    - `stop() returns promptly while a pre-check is still running, and the batch is run again after a restart` (끝나지 않는 `check` 를 주입한다; `stop()` 은 곧 끝나고, 나중에 그 확인이 끝나도 아무것도 바뀌지 않으며, 같은 `statePath` 의 새 큐가 묶음을 끝낸다)
- [ ] **Step 2: FAIL 확인**
- [ ] **Step 3: 구현**
  - 묶음 넣기: 고른 것이 하나면 묶음 이름 = 그 이름, 여러 개면 `` `${첫 이름} 외 ${n - 1}개` ``. 고른 것 중 이름(`pairKey`)이 같은 것이 있으면 뒤의 것은 다른 묶음으로 나눈다 (한 묶음 안에서 두 파일이 같은 받는 경로로 가는 일이 없게). 그래서 돌려주는 값이 배열이다 (보통 하나).
  - 줄: 방향마다 `async` 루프 하나. `state.paused` 가 아니고 `state.blocked[dir]` 가 없고 `nextWaiting` 이 있으면 실행한다. 상태가 바뀔 때마다 저장 + `'update'`. rc 는 호출할 때마다 `deps.rc()` 로 얻는다 (데몬이 다시 뜨면 바뀐다).
  - 실행 순서: `scanning` (`scanBatch`, `checking` 갱신) → 첫 사전 확인이면 `scannedAt`·`plannedFiles`·`plannedBytes`·`skipped` 를 적는다 → 겹침이 있고 `policy` 가 없으면 `conflicts` 를 적고 `asking` 으로 두고 끝 (아무것도 덮어쓰지 않는다; 답과 세 가지 선택은 Task 5) → 보낼 파일이 없으면 작업을 띄우지 않고 `done` → `running`.
  - 보내기: 그룹마다 보낼 `rel` 들을 `tmpDir` 의 UTF-8 목록 파일(`\n` 구분)에 쓰고 `buildCopy({ srcFs, dstFs, filesFromRaw: 목록, group: 'transfer-<id>', protectedRemotes })` 로 띄운다. `fastList` 는 주지 않는다 (목록을 주면 rclone 은 관련 폴더만 읽는다; 큰 받는 폴더를 통째로 재귀 나열할 이유가 없다). 작업 따라가기는 `src/main/migration/queue.ts` 의 `copyJob` 과 같은 방식 (`job/status` 폴링, 일시적 폴링 실패 허용, `core/stats { group }`, 작업은 성공인데 `stats.errors > 0` 이면 실패로 본다).
  - 받는 쪽 철자: `dstRel` 이 있는 파일(받는 쪽에 그 폴더나 파일이 다른 철자로 이미 있다)은 목록 복사에 넣지 않고 하나씩 `buildCopyFile({ srcFs, srcRemote: rel, dstFs, dstRemote: dstRel, group, protectedRemotes })` 로 보낸다. 목록 복사는 보내는 쪽 이름 그대로 쓰므로 `Mixed/` 옆에 `mixed/` 같은 두 번째 철자를 만든다.
  - 빈 폴더: 파일을 보낸 뒤 `emptyDirs`(받는 쪽 경로)를 `buildMkdir` 로 받는 쪽에 만든다 (이미 있어도 된다).
  - 없어진 고른 것: 사전 확인의 `missing` 은 실패한 파일로 센다 (하나에 1개씩 `plannedFiles`·`failed` 에 더하고 이름을 `failedNames` 에 넣는다). 나머지는 그대로 보낸다.
  - 숫자: Task 1 의 뜻 그대로. 진행 중 `doneFiles` = (이전 실행까지 보낸 수) + `stats.transfers`, `doneBytes` 도 같은 식, `speed`·`eta` 는 stats 에서. 재시작 뒤 다시 돌 때 사전 확인을 다시 하되, 첫 사전 확인의 `plannedFiles`·`skipped` 는 그대로 두고 이전 실행에서 이미 보낸 파일은 '보냄'으로 센다.
  - 실패한 파일 이름: `core/transferred { group }` 에서 오류가 있는 항목의 이름을 폴링할 때마다 모은다 (rclone 은 그룹마다 최근 끝난 전송 일부만 기억한다 — 끝에 한 번만 읽으면 놓친다). 최대 20개 저장.
  - 덮어쓰지 않기: 이 Task 에서 보내는 것은 모두 새 파일이므로 목록 복사와 `buildCopyFile` 모두 `ignoreExisting: true` 로 보낸다. 사전 확인은 복사가 마지막 파일에 닿을 때쯤 몇 시간 전 것일 수 있다 — 그사이 받는 쪽에 생긴 파일을 묻지 않고 덮어쓰지 않는다. 그렇게 rclone 이 건너뛴 파일은 '보내지 못함'이다: `failed` 로 세고 이름을 `failedNames` 에 남긴다 (`core/transferred` 가 알려 주는 범위에서).
  - 견고함: 상태 저장·`'update'` 리스너·`notify` 가 예외를 던져도 (a) 따라가던 rclone 작업을 멈추지 않은 채 떠나지 않고 (b) 줄이 죽지 않는다 — 그 묶음을 실패로 하고 다음 묶음으로 간다. 진행 숫자의 저장은 최선 노력이다 (실패해도 전송은 계속되고, 너무 자주 쓰지 않는다 — 초당 한 번의 통째 저장을 몇 시간 계속하지 않는다). 상태가 바뀔 때의 저장은 빠뜨리지 않는다.
  - 마지막 통계: 작업이 끝난 뒤의 `core/stats` 읽기가 실패하면 다시 읽는다. 끝내 못 읽으면 '상태를 읽을 수 없음'과 같이 다룬다 — 다 간 묶음을 '못 보냄'으로 보여 주지 않는다.
  - 바이트 진행: 올리기에서 rclone 은 암호화된 바이트를 센다 (파일마다 32바이트 + 64KiB 블록마다 16바이트가 더 붙는다). `doneBytes` 는 평문 기준으로 환산한다 — 이번 실행에서 보낼 파일들의 암호화 크기 합에 대한 `stats.bytes` 의 비율 × 그 파일들의 평문 크기 합. 내려받기는 그대로.
  - 임시 폴더: `start()` 는 `tmpDir` 에서 이 모듈과 내용 비교가 만드는 이름의 파일만 지운다 (하위 폴더로 들어가지 않는다).
  - 사용자에게 보이는 글(`error` 등)은 한국어다 (예: `오류 3개`).
  - 끝: `failed` 가 0 이고 오류가 없으면 `done`, 아니면 `failed` (+ `error` 에 마지막 오류). `finishedAt`, `core/stats-delete { group }`, 목록 파일 삭제, `notify`.
  - 테스트에서 올리기를 느리게 만들려면 `core/bwlimit` 에 값 하나(`rate: '300k'`)를 준다 — `올리기:내려받기` 쌍은 HTTP 전송에만 걸려 로컬↔로컬 복사에는 듣지 않는다. 테스트가 끝나면 `off` 로 되돌린다.
- [ ] **Step 4: PASS 확인** + 전체 `npx vitest run` + tsc

### Task 4b: 테스트 묶음 안정화 (동시에 뜨는 rclone 데몬)

**Files:**
- Create: `vitest.config.ts`
- Modify: `src/main/rclone/daemon.ts` (포트 경합으로 rcd 가 시작 직후 죽으면 다른 포트로 다시 시도)
- Modify (필요할 때만): `tests/fast.test.ts` 의 시간 상수 — `src/main/migration/*` 는 고치지 않는다 (확인된 원인은 그 테스트의 준비 코드였다: `fastMinSize` 를 주지 않아 두 줄이 같은 파일을 다퉜다 → 준비 코드 수정으로 대신함, 승인됨)
- Modify: `src/main/index.ts` (rclone 이 죽었을 때의 재시작을 `keepStarting` 으로 — 아래 Interfaces)
- Test: `tests/e2e.test.ts` 의 `describe('daemon')`

**배경:** 전체 테스트를 돌리면 rclone 데몬을 띄우는 테스트 파일 7개가 4코어 PC 에서 함께 돈다. Task 4 에서 전체 실행 5번 중 2번이 실패했다 — `fast.test.ts > fast path > through the queue: big files by the fast path, the rest by the ordinary copy, item done` (`expected [ '/c.bin' ] to deeply equal [ '/c.bin', '/영상/b.bin', …(1) ]`), 그중 한 번은 `reveal.test.ts` 의 데몬도 `rclone rcd 가 시작 직후 종료되었습니다` 로 뜨지 못했다. 새 테스트 파일(`transfer-queue.test.ts`) 없이는 4번 모두 통과했고, 그 파일만 함께 돌리면 3번 모두 통과했다. Task 3 에서도 전체 실행 한 번에 이름 모를 실패가 하나 있었다. 남은 작업과 마지막 검토가 전체 실행에 기대므로 지금 고친다.

**Interfaces:**
- Produces: `RcloneDaemon.start()` 는 rcd 가 시작 직후 종료하면 새 포트로 다시 시도한다 (모두 3번까지; 그래도 안 되면 지금과 같은 오류). 포트 경합이 이 PC 에서 실제로 일어났다는 증거는 없다 — 원인 수정이 아니라 방어 장치로 둔다 (승인됨). 그 밖의 동작은 그대로다. 검토 뒤 정한 것:
  - `start()` 가 도는 동안 `stop()` 이 불리면 `start()` 는 새 rclone 을 띄우지 않고 실패로 끝난다 (다시 시도가 생기면서 `stop()` 뒤에 rcd 가 하나 더 떠 남을 수 있게 되었다).
  - `onExit` 는 한 번 응답한 뒤 죽은 rcd 에 대해서는 지금처럼 불린다 (앱의 재시작이 여기에 달려 있다). `start()` 가 응답을 기다리는 동안의 종료에는 불리지 않는다.
  - `RcloneDaemon.keepStarting(giveUp: () => boolean, delayMs = 5000): Promise<boolean>` — `start()` 가 실패하면 `delayMs` 뒤 다시 시도하기를, 성공하거나(`true`) `giveUp()` 이 참이 될 때까지(`false`) 되풀이한다. `src/main/index.ts` 의 `onExit` 는 `daemon.start()` 대신 이것을 쓴다 (`void daemon.keepStarting(() => quitting)`). 예전에는 재시작이 간격 없이 끝없이 이어졌고, 다시 시도가 `start()` 안으로 들어온 뒤에는 3번(약 1초) 만에 조용히 포기하게 되었다 — 의도는 '간격을 두고 계속'이다.

- [ ] **Step 1: 원인 확인** — `superpowers:systematic-debugging` 을 따른다. 전체 실행을 여러 번 돌려(출력은 파일로 저장) 실패를 재현하고, 실패한 테스트·메시지를 기록한다. 가설 둘을 근거로 확인한다: (a) `freePort()` 가 고른 포트를 닫은 뒤 rcd 가 잡기 전에 다른 데몬이 그 포트를 잡아 rcd 가 즉시 종료한다; (b) CPU 가 모자라 `fast.test.ts` 의 짧은 시간 상수(`pollMs: 50`, `stallMs: 1500`, `dateGraceMs: 400`)가 버티지 못한다. 근거 없이 고치지 않는다 — 확인한 원인만 고친다.
- [ ] **Step 2: 실패하는 테스트** — `a daemon whose port is taken before rclone can bind it starts on another port` (`tests/e2e.test.ts` 의 `describe('daemon')`; 포트를 미리 잡아 두고 데몬이 그 포트를 먼저 시도하게 만든다 — 방법은 구현자 판단, 테스트만을 위한 옵션을 `DaemonOptions` 에 넣어야 한다면 가장 작게)
- [ ] **Step 3: `daemon.ts` 수정** → 통과
- [ ] **Step 4: `vitest.config.ts`** — 동시에 도는 테스트 파일 수를 제한한다. 값은 측정으로 정하고(전체 실행 시간과 함께 보고서에 적는다), 왜 그 값인지 한 줄 주석을 단다.
- [ ] **Step 5:** 그래도 `fast.test.ts` 의 그 테스트가 불안정하면 그 테스트의 시간 상수만 넉넉하게 한다 (무엇을 왜 바꿨는지 보고서에 적는다)
- [ ] **Step 6: 확인** — 전체 실행 10번 연속 통과 (출력은 파일로 저장해 보고서에 요약), tsc 통과, 출력에 잡음 없음
- [ ] **Step 7: 검토 뒤 추가한 테스트** (`tests/e2e.test.ts` 의 `describe('daemon')`, 각각 먼저 실패를 확인)
  - `stop() during start() does not launch another rclone` (첫 시도가 응답을 기다리는 동안 `stop()` → `start()` 는 실패로 끝나고, 둘 다 끝난 뒤 `running` 이 거짓이다)
  - `a daemon that answered and later dies calls onExit once` (`core/quit` 을 `stop()` 없이 보낸다)
  - `three failed attempts end in the same error and never call onExit` (곧바로 끝나는 실행 파일을 `rclonePath` 로 준다)
  - `keepStarting keeps trying with a delay until rclone is up, and gives up when told`

### Task 5: 겹침 — 답과 세 가지 선택

**Files:**
- Modify: `src/main/transfer/queue.ts`
- Test: `tests/transfer-queue.test.ts` (추가)

**Interfaces:**
- Consumes: Task 4 의 `TransferQueue`, Task 3 의 `ScanResult.existing`·`pairKey`, `buildCopyFile` (`group` 포함)
- Produces: `TransferQueue.answer(id: string, policy: ConflictPolicy): void` — `asking` 묶음에 `policy` 를 적고 `waiting` 으로 되돌려 같은 방향 대기 맨 앞에 둔다. `asking` 이 아닌 묶음이면 아무것도 하지 않는다.

- [ ] **Step 1: 실패하는 테스트** — `tests/transfer-queue.test.ts` 에 추가
  - `a batch waiting for an answer does not hold up the next batch of its lane`
  - `replace overwrites the conflicting files and sends the new ones`
  - `skip leaves the conflicting files as they were and counts them as skipped`
  - `keepBoth sends the new file as "이름 (2).확장자" next to the old one; with (2) taken it uses (3)` (확장자 없는 이름은 `이름 (2)`)
  - `keepBoth run again after a restart reuses the recorded names and makes no (3)` (Review Focus 4)
  - `asking survives a restart with its conflict list` (Review Focus 4)
  - `a download conflict offers the same three choices on the PC side` (PC 폴더에 `이름 (2).확장자`)
  - `keepBoth does not count a recorded name as sent when another file sits under it` (다시 실행하기 전에 적어 둔 새 이름 자리에 다른 크기의 파일을 둔다 → 그 파일은 실패로 세고 이름을 남긴다; 받는 쪽 파일은 그대로)
  - `two batches with the same target never choose the same new name` (같은 이름의 고른 것 둘이 둘 다 keepBoth → 서로 다른 새 이름, 둘 다 받는 쪽에 있다)
  - `under replace a file that starts to conflict after the answer is not overwritten: the rest is sent and the batch asks again about that file` (다시 `asking`, `conflicts` 는 그 파일뿐, `policy` 없음)
  - `under skip and keepBoth a conflict that appears after the answer follows the same choice`
  - `a new name never collides with a new file of the same batch` (`a.txt` 가 겹치고 묶음이 새 `a (2).txt` 도 보낸다 → `a (3).txt`)
  - `replace interrupted while running is finished by a rerun without touching anything else`
  - `answer ignores a policy it does not know`
- [ ] **Step 2: FAIL 확인**
- [ ] **Step 3: 구현**
  - replace: 새 파일은 Task 4 대로(`ignoreExisting: true`) 보내고, 겹치는 파일은 `ignoreExisting` 없이 따로 보낸다 (rclone 이 덮어쓴다). 덮어쓰는 것은 사용자가 답한 그 겹침 목록의 파일뿐이다.
  - skip: 새 파일만 복사하고 `skipped += 겹침 수`, `plannedBytes -= 겹치는 파일 바이트`.
  - keepBoth: 처음 실행할 때 겹침마다 받는 쪽에 없는 새 이름을 정해 (받는 쪽 경로 `dstRel ?? rel` 의 이름 부분에 ` (2)` 를 붙인다) `keepBothNames` 에 **저장한 뒤** 보낸다 — 새 파일은 목록 복사, 겹치는 파일은 하나씩 `buildCopyFile({ srcFs, srcRemote: rel, dstFs, dstRemote: 새 이름, group, ignoreExisting: true, protectedRemotes })`. 다시 실행할 때는 저장된 이름을 그대로 쓴다. '없는 이름'은 `pairKey` 기준으로 받는 쪽에 그 이름이 없고 이 묶음이 이미 정한 새 이름과도 겹치지 않는 것 — 사전 확인의 `existing` 에 있으면 그것으로, 사전 확인이 그 폴더를 나열하지 않았으면(파일 하나를 고른 경우) `operations/stat` 으로 확인한다.
  - 사전 확인을 다시 했을 때 겹침이 달라졌으면(그사이 파일이 바뀜): skip·keepBoth 는 새 겹침에도 같은 `policy` 를 적용한다 (둘 다 덮어쓰지 않는다). replace 는 사용자가 답한 목록의 이름만 덮어쓴다 — 답한 뒤에 새로 겹친 파일은 덮어쓰지 않고, 나머지를 다 보낸 다음 그 파일들만 `conflicts` 에 담아 다시 `asking` 으로 돌아간다 (`policy` 를 비운다; 실패로 끝내지 않는다 — 다시 시도해도 풀리지 않는 막다른 길이 되지 않게).
  - 검토 뒤 정한 것 (2026-12-01):
    - keepBoth 에서 '적어 둔 새 이름이 받는 쪽에 이미 있다'만으로 '보냈다'고 세지 않는다. 그 파일의 크기가 보낼 파일과 같을 때만 보낸 것으로 센다 (`operations/stat` 한 번, 다시 실행할 때만). 다르면 실패로 세고 이름을 남긴다 — ` (3)` 은 만들지 않는다.
    - 새 이름을 고를 때 방향과 `target` 이 같은 다른 묶음들이 적어 둔 `keepBothNames` 도 '이미 쓰인 이름'으로 본다 (같은 이름을 고른 두 묶음이 서로의 파일을 자기 것으로 세는 일을 막는다).
    - `answer()` 는 세 값(`replace`·`skip`·`keepBoth`)이 아니면 아무것도 하지 않는다 (IPC 로 들어오는 값이다). 정책 분기는 빠짐없이 다룬다 — 모르는 값이 '보낸 것'으로 세어지는 일이 없게.
    - 새 이름 만들기(` (2)` 붙이기, 빈 이름 찾기)는 `src/main/transfer/names.ts` 로 옮기고 `tests/transfer-names.test.ts` 에 단위 테스트를 둔다 (확장자 없는 이름, 점으로 시작하는 이름, 점이 든 폴더, 이미 ` (2)` 인 이름).
    - `src/shared/types.ts` 의 `conflicts` 주석에 뜻을 적는다: `asking` 에서는 답을 기다리는 이름, replace 답 뒤에는 덮어써도 되는 이름, skip 답 뒤에는 그 선택으로 건너뛴 이름.
- [ ] **Step 4: PASS 확인** + 전체 `npx vitest run` + tsc

### Task 6: 조작과 오류 — 취소, 다시 시도, 일시정지, 맨 앞으로, 속도 제한, 로그인·한도·데몬 재시작

**Files:**
- Modify: `src/main/transfer/queue.ts`
- Test: `tests/transfer-queue.test.ts` (추가)

**Interfaces:**
- Consumes: Task 4·5 의 `TransferQueue`, Task 1 의 `moveToFront`·`clearFinished`, Task 2 의 `applyBwLimit`, `classifyError` (`src/main/migration/queue.ts`)
- Produces (`TransferQueue`):
  - `cancel(id: string): void` · `retry(id: string): void` · `moveToFront(id: string): void` · `clearFinished(): void`
  - `pause(): void` · `resume(): void` (`resume` 은 `paused` 와 `blocked` 를 모두 지우고 다시 시도한다)
  - `setLimits(l: { uploadMBps?: number; downloadMBps?: number }): Promise<void>` — `applyBwLimit` + `state.limits` 저장
  - `loginRestored(): void` — `needs-login` 을 지운다
  - `TransferDeps` 에 `quotaWaitMs?: number` (기본 `60 * 60 * 1000`) 추가

- [ ] **Step 1: 실패하는 테스트** — `tests/transfer-queue.test.ts` 에 추가
  - `cancel removes a waiting batch; cancelling a running batch stops it, marks it cancelled and keeps the files already sent`
  - `retry runs a failed batch again and only the missing files are sent`
  - `moveToFront changes which waiting batch runs next, and the order survives a restart`
  - `pause stops both lanes and puts the running batch back to waiting; resume continues to completion`
  - `a daily upload limit blocks only the upload lane and is tried again after quotaWaitMs; downloads keep going` (rc 를 감싸 올리기 `sync/copy` 작업이 `googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded` 로 끝나게 한다; 한 번 실패 뒤에는 통과시켜 `quotaWaitMs` 뒤 `done`)
  - `an expired Google sign-in blocks both lanes until loginRestored()` (감싼 rc 가 `invalid_grant` 오류; `loginRestored()` 뒤 `done`)
  - `a full drive fails the batch with a message and does not block the lane` (`storageQuotaExceeded`)
  - `a batch whose job can no longer be followed because rclone restarted is run again, not failed` (진행 중 `daemon.restart()` → `done`)
  - `a locked local file fails alone and its name is in failedNames; the other files arrive` (Review Focus 3)
  - `a locked file in the local download folder fails alone and keeps its old content` (Review Focus 5)
  - `setLimits applies the rate to rclone and keeps it in the state` (올리기와 내려받기에 서로 다른 값을 주고 rclone 에서 둘 다 읽어 확인한다 — 두 값이 뒤바뀌면 드러나게)
  - `moveToFront on the batch that is already first in its lane changes nothing` (`tests/transfer-state.test.ts` — 배열 순서가 그대로다)
  - `a batch still tells the user it ended when saving its final state fails` (마지막 상태 저장이나 `'update'` 리스너가 던져도 `notify` 는 한 번 불린다)
  - `after rclone restarts no job/stop is sent for the old job` (재시작 테스트에서 `job/stop` 호출을 기록한다 → 재시작 뒤에는 0번)
  - `a job of the same number on the restarted rclone is neither followed nor stopped` (데몬을 다시 띄워 작은 번호에서 시작하게 하고, 진행 중 다시 재시작한 뒤 새 데몬에서 느린 다른 `sync/copy` 를 돌린다 → 묶음은 `done`, 그 다른 작업은 성공으로 끝난다)
  - `a file whose name contains the words of a quota error does not block the upload lane` (`tests/transfer-blocks.test.ts`)
  - (바꿈) 일일 한도 테스트는 `resume()` 이 아니라 `quotaWaitMs` 타이머로 `done` 에 이른다
  - `retry starts from clean failure numbers` (다시 시도한 묶음이 사전 확인이나 질문에서 멈춰 있는 동안 지난 실행의 `failed`·`failedNames`·`error` 가 보이지 않는다)
- [ ] **Step 2: FAIL 확인**
- [ ] **Step 3: 구현**
  - 오류 분류는 `classifyError` 를 import 해서 쓴다 (작업의 `error` 와 `core/stats` 의 `lastError` 둘 다 본다 — `copyJob` 과 같은 방식):
    - `auth` → `blocked.up = blocked.down = 'needs-login'`, 진행 중 묶음은 `waiting` 으로 되돌린다.
    - `quota` → 올리기 줄만 `blocked.up = 'waiting-quota'`, `quotaRetryAt = now + quotaWaitMs`, 그때 저절로 풀고 다시 시도한다 (이전 큐와 같은 방식: 한도가 풀릴 때까지 되풀이). 그 묶음은 `waiting` 으로 되돌린다.
    - `full` → 그 묶음을 `failed` 로 하고 `error` 에 "Google Drive 저장 공간이 부족합니다." 를 적는다.
    - 그 밖 → Task 4 대로 (`failed` + [다시 시도]).
  - 작업을 더는 따라갈 수 없으면(`job/status` 가 연달아 실패 — 데몬이 다시 뜸) 그 묶음을 `waiting` 으로 되돌려 다시 돌린다.
  - 취소·일시정지는 작업 폴링의 '멈춰야 하나' 검사로 한다 (`job/stop` 후 작업이 끝날 때까지 기다린다). 취소된 묶음의 숫자는 그때까지 보낸 것을 그대로 둔다.
  - 앞 단계 검토에서 넘어온 것 (이 Task 가 건드리는 자리라 여기서 고친다):
    - `src/main/transfer/state.ts` 의 `moveToFront`: 이미 그 줄의 첫 대기 묶음이면 입력 그대로 돌려준다 (지금은 배열 안에서 자리를 옮겨 화면 목록이 흔들린다).
    - `settle()`: 마지막 상태의 저장이나 리스너가 던져도 `notify` 를 부른다 (`try { changed() } finally { notify }` — 마지막 상태 가지는 `notify` 를 한 번만 부른다).
    - `retry`: `policy` 와 `keepBothNames` 는 그대로 두고, `failed`·`failedNames`·`error`·`finishedAt` 은 비우고 대기로 돌린다.
  - 검토 뒤 정한 것 (2026-12-01):
    - rclone 이 다시 뜨면 작업 번호가 처음부터 다시 매겨진다. 옛 번호로 새 데몬에 묻거나 멈추라고 하면 남의 작업(다른 줄, 이전·검증·로그인 확인)을 따라가거나 멈출 수 있다. 작업을 띄울 때 받은 `executeId` 를 기억하고(`JobStatus` 에 `executeId?: string`), 상태 응답의 `executeId` 가 다르면 그 즉시 '작업을 잃었다'로 본다 — `job/stop` 도, 통계 다시 읽기도 하지 않는다. `job/stop` 은 같은 `executeId` 를 확인한 뒤에만 보낸다.
    - '작업을 잃었다'는 `executeId` 가 달라졌거나, 응답하는 데몬이 '그런 작업 없음'이라고 할 때만이다. 읽기가 그냥 실패할 뿐이면(rclone 이 살아 있는지 모른다) 옛 작업이 끝났음을 확인하기 전에는 다시 돌리지 않는다 — 확인이 안 되면 예전처럼 그 묶음을 실패로 한다 (같은 새 파일이 두 번 올라가 Drive 에 같은 이름이 둘 생기는 일을 막는다).
    - 작업 멈추기는 그 작업이 실제로 끝났는지를 돌려주고, 끝나지 않았으면 그 묶음의 다음 작업을 시작하지 않는다.
    - 일일 한도로 줄을 막는 판단은 올리기에서 Google 의 사유 코드(`userRateLimitExceeded`·`dailyLimitExceeded`)가 있을 때만 한다. 오류 글에는 파일 경로가 들어가므로, 이름에 'over quota' 같은 말이 든 파일 하나가 줄을 끝없이 막을 수 있다.
  - `queue.ts` 가 이미 700줄을 넘는다. 이 Task 에서 더하는 것 중 스스로 완결된 조각(예: rclone 오류 → 줄 막기 판단)은 `src/main/transfer/` 아래 작은 모듈로 두고 보고서에 적는다.
  - 잠긴 파일 테스트: Node 는 파일을 '공유 없이' 열 수 없다. 자식 PowerShell 프로세스가 `[IO.File]::Open($p, 'Open', 'Read', 'None')` 으로 잡고 있게 한다 (테스트가 끝나면 그 프로세스를 죽인다).
- [ ] **Step 4: PASS 확인** + 전체 `npx vitest run` + tsc

### Task 7: 주 프로세스 연결 (IPC, 트레이, 알림, 속도 제한 적용)

**Files:**
- Modify: `src/shared/types.ts` (`Api`, `Events`), `src/main/index.ts`
- Create: `src/main/transfer/notice.ts`
- Test: `tests/transfer-notice.test.ts`

**Interfaces:**
- Consumes: `TransferQueue` 와 그 메서드 (Task 4·5·6), `cryptcheckChecker` (Task 3), `applyBwLimit` (Task 2), `TransferBatch`·`TransferState`·`ConflictPolicy` (Task 1)
- Produces (`Api`):
  - `'transfer:get': [void, TransferState]`
  - `'transfer:enqueueUpload': [{ localPaths: string[]; vaultFolder: string }, TransferState]`
  - `'transfer:enqueueDownload': [{ items: { path: string; isDir: boolean }[] }, TransferState | null]` — main 이 폴더 고르는 창을 띄운다. 취소하면 `null`.
  - `'transfer:answer': [{ id: string; policy: ConflictPolicy }, TransferState]`
  - `'transfer:cancel'`, `'transfer:retry'`, `'transfer:moveToFront'`: `[{ id: string }, TransferState]`
  - `'transfer:clearFinished'`, `'transfer:pause'`, `'transfer:resume'`: `[void, TransferState]`
  - `'transfer:setLimits': [{ uploadMBps?: number; downloadMBps?: number }, TransferState]`
- Produces (`Events`): `'transfer:update': TransferState` · `'app:navigate': { screen: 'setup' | 'migration' | 'verify' | 'vault' | 'transfers' }`
- Produces (notice.ts): `noticeText(b: TransferBatch): { title: string; body: string }`

- [ ] **Step 1: 실패하는 테스트** — `tests/transfer-notice.test.ts` (`noticeText`)
  - 올리기 `done` (이름 `2024 여행`, `doneFiles` 190, `skipped` 3, `failed` 0): title `‘2024 여행’ 올리기 끝`, body `190개 올림, 3개는 이미 있어 건너뜀, 실패 0개`
  - 올리기 `done`, `skipped` 0: body `190개 올림, 실패 0개` (건너뜀이 0 이면 그 부분을 뺀다)
  - 내려받기 `done`: title `‘계약서.pdf’ 내려받기 끝`, body `1개 받음, 실패 0개`
  - `failed` (`failed` 2, `failedNames` 첫 항목 `a.txt`): title `‘2024 여행’ 올리기 — 실패 2개`, body 에 `a.txt` 가 들어 있다
  - `cancelled`: title `‘2024 여행’ 올리기 취소됨`, body `이미 올라간 12개는 그대로 있습니다`
  - `asking` (`conflicts` 4개): title `같은 이름 파일 4개`, body `‘2024 여행’ — 어떻게 할지 골라 주세요`
- [ ] **Step 2: FAIL 확인** → **Step 3: `noticeText` 구현** → **Step 4: PASS 확인**
- [ ] **Step 5: `src/main/index.ts` 연결**
  - `boot()` 에서 `transferQueue = new TransferQueue({ rc: () => daemon.rc, statePath: path.join(userData(), 'transfers.json'), tmpDir: path.join(userData(), 'transfer-tmp'), vaultRemote: settings.vaultRemote, protectedRemotes: protectedNow, check: cryptcheckChecker((p, a) => daemon.rc(p, a), tmpDir), notify })`, `transferQueue.on('update', (s) => send('transfer:update', s))`, `transferQueue.start()`, 이어서 `applyBwLimit(daemon.rc, transferQueue.state.limits)`.
  - 데몬이 죽었다 다시 뜨는 경로(`onExit` 의 `daemon.start()` 뒤)에서도 `applyBwLimit` 을 다시 부른다.
  - `notify`: `Notification.isSupported()` 면 `noticeText` 로 알림을 띄우고, 누르면 `showWindow()` + `send('app:navigate', { screen: 'transfers' })`.
  - 트레이 메뉴: '열기' 다음에 `{ label: '전송 관리자', click: () => { showWindow(); send('app:navigate', { screen: 'transfers' }) } }`.
  - `shutdown()`: `daemon.stop()` 전에 `transferQueue.stop()` 을 기다리되 5초를 넘기지 않는다 (`Promise.race` — rc 호출에는 시간 제한이 없어, 줄이 붙잡고 있는 호출 하나가 종료를 막을 수 있다). 실패는 삼킨다.
  - `'update'` 리스너와 `notify` 는 예외를 밖으로 내지 않는다 (창이 닫힌 뒤의 `webContents.send` 등).
  - Google 다시 로그인이 성공한 뒤(`setup:createDrive` 처리 끝)에 `transferQueue.loginRestored()`.
  - 위 `Api` 채널을 `handle()` 로 등록한다 (각각 큐 메서드를 부르고 `transferQueue.state` 를 돌려준다). `transfer:enqueueDownload` 는 `dialog.showOpenDialog(win!, { title: '내려받을 위치 선택', properties: ['openDirectory', 'createDirectory'] })`. `transfer:get` 은 `handle` 의 조용한 채널 규칙(`:get$`)에 이미 걸린다.
  - 검토 뒤 정한 것 (2026-12-01):
    - **로그인 만료 알림** (설계 5.5 "화면·알림으로 안내" — 계획에서 빠져 있었다): `'update'` 리스너가 직전 `blocked` 를 기억하고, 어느 줄이든 새로 `needs-login` 이 되면 알림을 한 번 띄운다 (두 줄이 함께 막히므로 한 번; 진행 갱신으로 되풀이하지 않는다). 앱을 켰을 때 이미 막힌 상태로 불러왔으면 그때도 한 번. 글은 `notice.ts` 의 `loginNotice(): { title: string; body: string }` — title `Google 로그인이 만료되었습니다`, body `전송을 멈췄습니다. ‘연결 설정’에서 다시 로그인하면 이어집니다.` 누르면 `showWindow()` + `send('app:navigate', { screen: 'setup' })`.
    - **절전 방지**: 이전 큐가 도는 동안처럼, 묶음이 하나라도 `scanning`·`running` 인 동안 `powerSaveBlocker` (`prevent-app-suspension`) 를 잡고 없으면 놓는다 (이전 쪽과 다른 id; 몇 시간 걸리는 올리기가 절전으로 멈추지 않게). 잡을지 말지는 `needsAwake(state: TransferState): boolean` (`notice.ts` 또는 작은 모듈)로 두고 단위 테스트한다.
    - **속도 제한 적용 실패**: 적용이 실패하면 잠시 뒤 한 번 더 시도한다 (화면은 '속도 제한 중'이라고 하는데 rclone 은 제한 없이 도는 일이 없게).
    - **새 모듈이 앱을 막지 않게**: `transferQueue.start()` 와 `loginRestored()` 가 던져도(상태 파일 저장 실패 등) 앱 시작과 Google 로그인 결과에 영향을 주지 않는다 — 잡아서 `appLog` 에 남긴다.
    - **보관함 경로 확인**: 화면에서 온 `vaultFolder` 와 `items[].path` 는 주 프로세스에서 확인한다 — 문자열이고, `/` 로 나눈 마디에 빈 마디·`.`·`..` 가 없고, `\` 와 `:` 가 없다 (`''` 는 보관함 뿌리로 허용). 아니면 한국어 오류로 거절한다. `isVaultPath(p: unknown): p is string` 을 `src/main/transfer/paths.ts` 에 두고 `tests/transfer-paths.test.ts` 로 테스트한다.
    - 추가 테스트 (`tests/transfer-notice.test.ts`): `loginNotice says the sign-in expired and where to fix it` · `needsAwake is true only while a batch is scanning or running`. (`tests/transfer-paths.test.ts`): `isVaultPath accepts the root and plain folder paths` · `isVaultPath rejects dot segments, backslashes, drive letters and non-strings`.
- [ ] **Step 6: 확인** — 전체 `npx vitest run` + tsc + `npx electron-vite build`

### Task 8: 화면 — '전송' 화면, 겹침 창, 속도 제한 창, 보관함 화면 연결

**Files:**
- Create: `src/renderer/src/screens/TransfersScreen.tsx`
- Modify: `src/renderer/src/App.tsx` (메뉴에 '전송' 추가; `subscribe('app:navigate', …)` 로 그 화면을 연다), `src/renderer/src/screens/VaultScreen.tsx` (끌어다 놓기 → `call('transfer:enqueueUpload', { localPaths, vaultFolder: dest })`; [내려받기] → `call('transfer:enqueueDownload', { items: [{ path, isDir }] })`; 넣은 뒤 "전송 목록에 넣었습니다" 와 [전송 보기] 버튼), 필요하면 스타일 파일

**Interfaces:**
- Consumes: Task 7 의 `Api`·`Events`; `useLive('transfer:update', () => call('transfer:get'))` (`src/renderer/src/useLive.ts`); `src/renderer/src/ui.tsx` 의 `Screen`·`Button`·`ProgressBar`·`Badge`·`Notice`·`VirtualList`·`ErrorText`; `src/renderer/src/format.ts` 의 `formatBytes`·`formatSpeed`·`formatEta`·`formatCount`
- 화면 구성 (설계 문서 5.6 의 스케치):
  - 맨 위: [속도 제한…] [일시정지] 또는 [계속] [끝난 항목 지우기]. 속도 제한이 걸려 있으면 "속도 제한 중: 올리기 5MB/s · 내려받기 10MB/s" 를 늘 보인다 (걸린 쪽만).
  - 줄(묶음)마다: ↑/↓, 이름, 진행 막대와 % (`doneBytes / plannedBytes`, `plannedBytes` 가 0 이면 100), `보낸 파일 수/보낼 파일 수` (`doneFiles` / `plannedFiles - skipped`), 속도, 남은 시간, 상태 글, 버튼.
  - 상태 글: `waiting` "대기 중" · `scanning` "같은 파일인지 확인하는 중 (n/N)" (`checking` 이 있을 때) 또는 "확인 중…" · `asking` "답 필요: 같은 이름 N개" · `running` 진행 · `done` "완료" (전부 건너뛴 묶음은 "건너뜀 (이미 있음)") · `failed` "실패 N개: <error 또는 첫 실패 이름>" · `cancelled` "취소됨".
  - 버튼: `waiting` [맨 앞으로] [취소] · `scanning`·`running` [취소] · `asking` [선택하기] [취소] · `failed` [다시 시도]. 같은 글자의 버튼이 줄마다 있으므로 `aria-label` 에 묶음 이름을 넣는다 (예: `aria-label="‘2024 여행’ 취소"`).
  - 줄 위 안내: `blocked` 가 `needs-login` 이면 "Google 로그인이 만료되었습니다 — ‘연결 설정’에서 다시 로그인한 뒤 [계속]을 누르세요." · `waiting-quota` 면 "오늘 올릴 수 있는 양을 다 썼습니다. 한도가 풀리면 저절로 이어집니다 (다음 시도 HH:MM)." · `paused` 면 "일시정지됨".
  - 목록이 비었으면 "전송한 것이 없습니다. ‘보관함’ 화면에 파일을 끌어다 놓거나 [내려받기]를 눌러 보세요."
- 겹침 창: 겹치는 파일 수 + 이름 앞 10개(더 있으면 "외 N개"), 버튼 '새 것으로 바꾸기' / '건너뛰기' / '둘 다 보관' / '나중에'. 설명 한 줄: "크기와 날짜가 같거나 내용이 같은 파일은 이미 건너뛰었습니다. 아래 파일은 이름은 같지만 내용이 다릅니다."
- 속도 제한 창: 올리기·내려받기 MB/s 입력 (비우면 제한 없음), [적용] [닫기], 안내 "이 제한은 X: 드라이브·새 파일 다시 확인·검증에도 함께 걸립니다."

- 앞 단계에서 넘어온 것 (2026-12-01):
  - `app:navigate` 는 `transfers` 뿐 아니라 `setup` 으로도 온다 (로그인 만료 알림을 눌렀을 때). `App.tsx` 는 이벤트의 `screen` 이 무엇이든 그 화면을 연다.
  - 묶음은 `asking` 으로 두 번 이상 올 수 있다 ('바꾸기' 답 뒤에 새로 겹친 파일이 생기면 그 파일만 다시 묻는다). 겹침 창은 그때마다 지금의 `conflicts` 를 보여 준다.
  - 실패한 묶음의 [다시 시도] 옆 안내: `failedNames` 가 있으면 앞 5개(더 있으면 "외 N개")를 보여 준다. '둘 다 보관'에서 새 이름 자리를 다른 파일이 차지해 실패한 파일은 다시 시도로 풀리지 않는다 — 실패 글 아래에 "다시 시도해도 같은 파일이 남으면 그 파일을 다시 넣어 주세요."를 둔다.
  - 속도 제한 입력은 0.1 ~ 1000 MB/s 로 제한한다 (비우면 제한 없음; 범위를 벗어나거나 숫자가 아니면 [적용]을 막고 이유를 보인다).
  - 주 프로세스가 거절한 호출(잘못된 보관함 경로 등)의 한국어 오류는 그대로 화면에 보인다. `transfer:enqueueDownload` 가 `null` 이면(폴더 고르기 취소) "폴더를 고르지 않아 내려받기를 시작하지 않았습니다."
  - 보관함 화면은 더는 `vault:upload`·`vault:download` 를 부르지 않는다 (채널과 주 프로세스 코드는 그대로 둔다).
- [ ] **Step 1: 구현** (이 프로젝트에는 화면 테스트 도구가 없다 — 추가하지 않는다)
- [ ] **Step 2: 확인** — tsc 통과, `npx electron-vite build` 통과, 전체 `npx vitest run` 통과
- [ ] **Step 3 (진행자가 수행): 샌드박스 실행 점검** — 실제 보관함이 아니라 별도 프로필(다른 사용자 데이터 폴더 + 로컬 폴더를 클라우드 대역으로 쓰는 rclone 설정)로 앱을 띄워 확인한다: 폴더 끌어다 놓기 → 목록·진행·완료 알림 / 같은 폴더 다시 → 건너뜀 / 내용 바꾼 파일 → 겹침 창 세 가지 / 내려받기 → 폴더 고르기·완료 / 속도 제한 표시 / 트레이 '전송 관리자' / 앱을 껐다 켠 뒤 이어 하기

### Task 8b: 연결 설정 화면 — Google 연결 상태 표시

**배경 (사용자 요청 2026-12-01):** "UI상으로 클라이언트 ID가 잘 적용되었는지 아닌지 알기 쉽지 않다." 사용자는 Google 다시 로그인을 할 때마다 클라이언트 ID 를 다시 넣었다 — 앱은 저장된 ID 를 재사용하므로 필요 없는데, 화면이 그것을 말해 주지 않는다. 또 처음 요청은 "Google 로그인 갱신일을 알려 주는 기능"이었다. 같은 날 Google 쪽 앱을 '프로덕션'으로 게시해 7일 기한은 없앴지만, 화면이 지금 상태를 Google 의 답으로 보여 주면 다시 테스트 상태가 되더라도 알 수 있다.

**Files:**
- Create: `src/main/google-login.ts`
- Modify: `src/shared/types.ts` (`SetupStatus`), `src/main/setup.ts` (상태에 Google 연결 정보), `src/main/index.ts` (로그인 성공 시각 기록), `src/renderer/src/screens/SetupScreen.tsx`
- Test: `tests/google-login.test.ts`

**Interfaces:**
- Produces (google-login.ts):
  - `maskClientId(id: string): string` — 앞 6자 + `…` + `.apps.googleusercontent.com` 앞의 마지막 4자 (예: `123456…abcd`). 형식이 아니면 `''`.
  - `refreshExpiry(answer: unknown, now: number): { kind: 'none' } | { kind: 'expires'; at: number } | { kind: 'unknown' }` — Google 토큰 주소의 갱신 응답을 읽는다: `refresh_token_expires_in`(초)이 있으면 `expires` (`at = now + 초 * 1000`), 응답이 정상인데 그 항목이 없으면 `none`, 그 밖은 `unknown`.
  - `askRefreshExpiry(creds: { clientId: string; clientSecret: string; refreshToken: string }, now?: () => number): Promise<…>` — `https://oauth2.googleapis.com/token` 에 `grant_type=refresh_token` 으로 묻고 `refreshExpiry` 로 읽는다. 실패하면 `unknown`. 토큰·비밀 값은 기록하지 않는다.
- Produces (`SetupStatus`): `driveClient?: 'own' | 'shared'` · `driveClientMasked?: string` · `driveLoggedInAt?: number` · `driveLoginExpiry?: { kind: 'none' } | { kind: 'expires'; at: number } | { kind: 'unknown' }`

- [ ] **Step 1: 실패하는 테스트** — `tests/google-login.test.ts`
  - `maskClientId shows the first six and last four characters of the id part` · `maskClientId gives nothing for a value that is not a Google client id`
  - `a refresh answer with refresh_token_expires_in gives the expiry time` · `a normal refresh answer without it means no expiry` · `an error answer or a broken value is unknown`
- [ ] **Step 2: FAIL 확인** → **Step 3: 구현** → **Step 4: PASS 확인**
- [ ] **Step 5: 상태와 화면**
  - `setup.ts` 의 상태 계산: Google 연결이 있으면 `driveClient`(자기 클라이언트 ID 면 `own`), `driveClientMasked`, 설정에 적어 둔 `driveLoggedInAt`, 그리고 `askRefreshExpiry` 결과(화면을 열 때마다 묻지 않게 10분쯤 기억한다)를 채운다. 비밀 값은 주 프로세스 밖으로 나가지 않는다 (가린 ID 만 나간다).
  - `index.ts`: `setup:createDrive` 가 성공하면 `settings.driveLoggedInAt = Date.now()` 를 저장한다.
  - 화면 (Google Drive 칸, 연결돼 있을 때 늘 보인다):
    - `내 클라이언트 ID로 연결됨 (123456…abcd)` 또는 `rclone 공용 클라이언트로 연결됨 — 속도 제한이 있어 권하지 않습니다`
    - `마지막 로그인: 12월 1일 22:27`
    - 로그인 유지: `기한 없음` / `12월 8일 22:27 에 만료 — 그 전에 ‘Google 다시 로그인’을 눌러 주세요` (만료 3일 전부터 경고 색) / `확인하지 못했습니다`
    - 다시 로그인 영역의 안내: `클라이언트 ID는 이미 저장되어 있습니다. 바꾸려는 것이 아니면 비워 두고 ‘Google 다시 로그인’만 누르세요.`
    - 로그인이 끝나면: `Google 로그인 완료 — 내 클라이언트 ID로 연결했습니다.`
  - 검토 뒤 정한 것 (2026-12-02):
    - **실패한 물음은 기억하지 않는다.** 10분 기억은 Google 의 '답'에만 쓴다. `unknown` 은 30초만 기억한다 (오프라인에서 누를 때마다 묻지 않게) — '상태 다시 확인'이 네트워크가 돌아온 뒤에도 `확인하지 못했습니다`를 보여 주면 이 화면의 목적이 무너진다. 진행 중인 물음은 지금처럼 함께 쓴다. 테스트: `asks again after a failed question` (처음에 `unknown` 을 주는 가짜 → 30초 뒤 다시 묻는다; 정상 답은 10분 안에 다시 묻지 않는다).
    - **만료된 로그인을 따로 보여 준다.** Google 이 `invalid_grant` 로 답하면 '확인 못 함'이 아니라 로그인이 끝난 것이다: `refreshExpiry` 와 `driveLoginExpiry` 에 `{ kind: 'expired' }` 를 더하고, 화면은 경고 색으로 `로그인이 만료되었습니다 — ‘Google 다시 로그인’을 눌러 주세요`. 테스트: `an invalid_grant answer means the sign-in has expired`.
    - **'기한 없음'의 글을 바꾼다**: `만료 기한 없음 (Google 응답 기준)`. Google 이 갱신 응답에 기한을 넣지 않았다는 뜻이지 영구 보장이 아니다 (테스트 상태 앱의 갱신 응답에 그 항목이 들어오는지는 게시 전에 확인하지 못했다).
    - **첫 화면이 Google 을 오래 기다리지 않는다.** `setup:status` 안에서 이 물음에 쓰는 시간은 5초까지 (지금 15초) — 넘으면 `unknown`.
    - 테스트 추가: 형식은 맞지만 `refresh_token` 이 없는 저장 토큰 → 묻지 않고 `unknown`.
- [ ] **Step 6: 확인** — 전체 `npx vitest run` + tsc + `npx electron-vite build`

### Task 9: 설치와 기록

**Files:**
- Modify: `D:\코덱스 프로젝트\08_클라우드_보관함\HANDOFF.md`

- [ ] **Step 1:** 전체 테스트 + tsc 통과 확인
- [ ] **Step 2:** 소스 백업 `%APPDATA%\cloudvault\source-backup-v5`, 설치 파일은 C: 에 빌드, 앱이 쉬는 중(이전·검증·전송 없음, X: 연결 없음)인지 확인 후 교체 (HANDOFF '교체 절차' 와 같음: 주 프로세스 taskkill → `/S` → `--hidden`)
- [ ] **Step 3:** 교체 뒤 앱·rclone 기동, `transfers.json` 동작 확인
- [ ] **Step 4:** HANDOFF 에 v5 내용·시험 결과·남은 일(다음: 우클릭 업로드) 기록
