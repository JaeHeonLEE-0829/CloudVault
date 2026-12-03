# 남은 시간 표시 안정화 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 전송 묶음의 남은 시간을 묶음 전체 기준·최근 2분 속도로 앱이 계산하고, 30초에 한 번까지만 바꾸며, 큰 단위로 반올림해 보인다.

**Architecture:** 새 순수 모듈 `src/main/transfer/eta.ts` 가 (시각, 보낸 바이트) 기록으로 남은 시간을 낸다. 상태는 실행(`Run`)마다 새로 만들어 `counting.ts applyProgress` 가 rclone 의 eta 대신 이것을 `batch.eta` 에 넣는다. 화면의 `formatEta` 는 큰 단위 반올림으로 바뀐다 (모든 화면 공통).

**Tech Stack:** TypeScript, Electron main, React renderer, vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-steady-eta-design.md`

## Global Constraints

- 사용자가 보는 글은 설계서 그대로: `계산 중`, `1분 이내`, `약 3분`, `약 25분`, `약 1시간`, `약 2시간 10분`, `약 1일`, `약 1일 3시간`. 코드 주석은 영어.
- 값: 창 `ETA_WINDOW_MS = 120_000`, 처음 값 없음 `ETA_WARMUP_MS = 30_000`, 유지 `ETA_HOLD_MS = 30_000`. 시계는 `performance.now()`.
- 고치지 않는다: `src/main/migration/*`, `src/main/megacmd.ts`, `src/main/verify/*`, `formatDuration`, `formatCountdown`, 속도(`batch.speed`).
- 소스 파일은 LF. 테스트는 vitest, 실제 Drive·실제 설정 파일을 건드리지 않는다.
- 변경 기록은 `%APPDATA%\cloudvault\source-history.git` 의 가지 `steady-eta` (`D:\CloudVault\.git` 에는 기록하지 않는다).

## Review Focus

1. **여러 항목 묶음**: 항목(작업)이 바뀌어도 남은 시간이 0 근처로 떨어지지 않는다 — 남은 양은 묶음의 `plannedBytes − doneBytes`. → Task 1·2 시험.
2. **일시정지 → 계속**: 새 실행은 새 계산 상태로 시작해 30초 동안 `계산 중`. → Task 2 시험 (`Run` 마다 새로).
3. **멈춤**: 2분 동안 보낸 양이 0 이면 유지 시간이 지난 뒤 `계산 중` (무한대·NaN 이 아님). → Task 1 시험.
4. **반올림 경계**: 59/60, 599/600, 3599/3600, 86399/86400초에서 `약 0분`·`약 60분`·`약 24시간` 이 나오지 않는다. → Task 3 시험.
5. **다 보냄**: 남은 양이 0 이면 처음 30초 안에도 곧바로 0 (`1분 이내`). → Task 1 시험.

---

### Task 1: `transfer/eta.ts` — 남은 시간 계산

**Files:**
- Create: `src/main/transfer/eta.ts`
- Test: `tests/transfer-eta.test.ts`

**Interfaces:**
- Produces:
  - `ETA_WINDOW_MS`, `ETA_WARMUP_MS`, `ETA_HOLD_MS` (위 값)
  - `type EtaState = { since?: number; samples: { t: number; bytes: number }[]; shown?: { at: number; eta: number | null } }`
  - `newEta(): EtaState`
  - `nextEta(state: EtaState, now: number, doneBytes: number, plannedBytes: number): number | null` — 초, 값이 없으면 null.

- [ ] **Step 1: 실패하는 시험** — 가짜 시계(ms)로 1초마다 `nextEta` 를 부른다:
  - 처음 30초는 null (계속 일정하게 보내도).
  - 30초에 `plannedBytes 1000, 초당 10` → 300 보냄 → 70.
  - 2분 창: 0~120초 초당 1, 그 뒤 초당 10 → 120초 넘게 지나면 속도는 10 근처 (남은 양 ÷ 10 에 가깝다).
  - 유지: 첫 값 뒤 29초 동안 같은 값, 30초째에 새 값.
  - 멈춤: 보낸 양이 2분 넘게 그대로면 유지 시간이 지난 뒤 null, 그 뒤 다시 늘면 곧바로 값.
  - 다 보냄: `doneBytes === plannedBytes` 면 첫 호출부터 0.
  - 여러 항목: `doneBytes` 가 계속 늘기만 하면 값이 0 근처로 떨어지지 않는다 (항목 경계에서 몇 초 멈춰도).
- [ ] **Step 2: 실패 확인** `npx vitest run tests/transfer-eta.test.ts` → 모듈 없음으로 FAIL.
- [ ] **Step 3: 구현** — 기록을 넣고, 창 시작 시각 이전 기록은 하나만 남긴다 (`while (s.length > 2 && s[1].t <= now - ETA_WINDOW_MS) s.shift()`). 남은 양 0 → 0; `now - since < ETA_WARMUP_MS` → null; 속도 = (지금 − 가장 오래된 기록) 바이트 ÷ 초, 0 이하면 null; 아니면 남은 양 ÷ 속도. 내보내기: 보인 값이 없거나 null 이면 새 값이 null 이 아닐 때 곧바로, 아니면 `ETA_HOLD_MS` 가 지났을 때만 바꾼다.
- [ ] **Step 4: 통과 확인** 같은 명령 → PASS.
- [ ] **Step 5: 기록** `git add src/main/transfer/eta.ts tests/transfer-eta.test.ts && git commit` (GIT_DIR=source-history).

### Task 2: `applyProgress` 가 앱의 계산을 쓴다

**Files:**
- Modify: `src/main/transfer/counting.ts` (`Run` 에 `eta?: EtaState`, `applyProgress(batch, run, stats, now = performance.now())`)
- Test: `tests/transfer-counting.test.ts`

**Interfaces:**
- Consumes: Task 1 의 `newEta`, `nextEta`, `EtaState`.
- Produces: `applyProgress(batch: TransferBatch, run: Run, stats: RcStats, now?: number): void` — `batch.eta` 는 rclone 의 `stats.eta` 를 쓰지 않는다.

- [ ] **Step 1: 시험 고치기·더하기** — 기존 `applyProgress …` 시험의 기대값 `b.eta` 를 `null` 로 (첫 호출은 처음 30초). 새 시험: `plannedBytes 1000`, `sendBytes = countedBytes = 1000` 인 실행에 `now 0` 에서 `bytes 0`, `now 30000` 에서 `bytes 300` → `b.eta === 70` (rclone 의 `eta: 5` 를 무시). 새 `Run` 에는 값이 없다 (실행마다 새로).
- [ ] **Step 2: 실패 확인** `npx vitest run tests/transfer-counting.test.ts` → FAIL.
- [ ] **Step 3: 구현** — `run.eta ??= newEta()`; `batch.eta = nextEta(run.eta, now, batch.doneBytes, batch.plannedBytes)` (doneBytes 를 정한 뒤).
- [ ] **Step 4: 통과 확인** `npx vitest run tests/transfer-*.test.ts` 와 `npm run typecheck` → PASS.
- [ ] **Step 5: 기록** commit.

### Task 3: `formatEta` 반올림

**Files:**
- Modify: `src/renderer/src/format.ts` (`formatEta` 만)
- Test: `tests/format-eta.test.ts`

**Interfaces:**
- Produces: `formatEta(seconds: number | null | undefined): string` — 위 Global Constraints 의 글.

- [ ] **Step 1: 실패하는 시험** — `null`/`-1`/`NaN` → `계산 중`; 0·59 → `1분 이내`; 60·89 → `약 1분`, 90 → `약 2분`, 599 → `약 10분`; 600·749 → `약 10분`, 750 → `약 15분`, 1500 → `약 25분`, 3449 → `약 55분`, 3450·3599 → `약 1시간`; 3600 → `약 1시간`, 4200 → `약 1시간 10분`, 7799·7800 → `약 2시간 10분`, 86399 → `약 1일`; 86400 → `약 1일`, 97200 → `약 1일 3시간`, 172800 → `약 2일`.
- [ ] **Step 2: 실패 확인** `npx vitest run tests/format-eta.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 구간마다 분으로 반올림 (10분 미만 1분, 1시간 미만 5분, 하루 미만 10분, 그 이상 60분) 한 뒤 일·시간·분으로 나눠 쓴다.
- [ ] **Step 4: 통과 확인** → PASS.
- [ ] **Step 5: 기록** commit.

### Task 4: 전체 확인·검토·설치 (진행자)

- [ ] `npm test` (전체), `npm run typecheck`, `npx electron-vite build`.
- [ ] 검토 한 번 (새 검토자, 이 계획·설계서·diff).
- [ ] 설치 파일: `node scripts/build-shell.mjs && npx electron-vite build && npx electron-builder --win nsis --config.directories.output=C:\Users\pllop\dev\cloudvault-dist\v8.1`.
- [ ] 교체 전 확인 (도는 묶음 0, 임시 보관 기록·Dirty·임시 파일 0, rclone `to upload 0, uploading 0`) → 소스 백업 `source-backup-v8.1` → 교체 → 확인.
- [ ] 기록: `main` → `steady-eta`, HANDOFF, NEXT_SESSION_PROMPT.
