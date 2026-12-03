# v10 설정 탭 · 큰 아이콘 · 되돌리기 팝업 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 설계서의 설정 탭 · 큰 아이콘 보기 · 지우기 되돌리기 팝업 · 화살표 키 · 완료 알림 글을 v9 위에 더한다.

**Architecture:** UI 값은 `src/shared/uiPrefs.ts` 의 `UiPrefs` (검증은 순수 함수 `mergeUiPrefs`) 로 `settings.json` 의 `ui` 에 저장하고, 주 프로세스가 테마(`nativeTheme`)·화면 크기(`setZoomFactor`)·되돌리기 시간·받을 곳을 적용하며 `ui:changed` 로 알린다. 화면은 `useUiPrefs()` 로 읽는다. 큰 아이콘은 지금 `VirtualList` 를 '칸 N개짜리 줄'로 묶어 쓰고, 썸네일 서비스에 칸 크기(`tile`)를 더한다.

**Tech Stack:** Electron 45, React, TypeScript, electron-vite, vitest (node 환경, DOM 시험 없음 — 만들지 않는다).

**Spec:** `docs/superpowers/specs/2026-12-04-ui-settings-design.md`

## Global Constraints

- 사용자가 보는 글은 한국어, 설계서 문장 그대로 (설계서에 없는 글은 이 계획에 적은 그대로). 코드 주석은 영어. 소스 파일은 LF.
- 고치지 않는다: `src/main/migration/*`, `src/main/megacmd.ts`, `src/main/verify/*`. 앱 코드는 레지스트리를 건드리지 않는다. 이번에 새 rclone 쓰기 명령은 없다.
- 시험: vitest. 임시 파일은 `os.tmpdir()` 아래. 실제 rclone 은 `tests/transfer-fixture.ts` 의 `openVault(prefix)` 로만. 실제 Google Drive·`%APPDATA%\rclone\rclone.conf`·`%LOCALAPPDATA%\rclone`·실제 보관함·실제 프로필은 건드리지 않는다.
- 과제 실행자는 앱을 띄우지 않고, 레지스트리를 쓰지 않으며, git 을 쓰지 않는다 (진행자가 기록 저장소의 가지 `ui-settings` 에 기록). `npx electron-vite build`, `npm run typecheck`, `npx vitest run …` 는 된다.
- D: 는 고장 나는 중: 필요한 파일만 읽는다. 빌드 결과는 `C:\Users\pllop\dev\cloudvault-dist\v10` (시험용 `…\v10-sandbox`).
- 드물게 실패하는 `tests/e2e.test.ts > requires the per-launch credentials` (`fetch failed … bad port`): 그 파일만 다시 돌리고 보고에 적는다.
- 새 IPC 는 `src/shared/types.ts` 의 `Api`·`Events` 에 적고 `index.ts` 의 `handle()` 로 등록한다.
- 값 (설계서 1절): 화면 크기 90·100·110·125·150 %, 목록 글자 13·14·16 px, 큰 아이콘 96·128·192 px, 미리보기 끄기·256·384 px, 되돌리기 5·10·20·30 초, 기본값은 설계서 표.
- v9 동작은 그대로: 목록 줄 높이 38 px, 고른 것 줄 높이 고정(고를 때 목록이 움직이지 않음), 한 번 = 고름·두 번 = 열기, 메뉴 3가지, 썸네일 2개씩·15초 포기, 목록 썸네일 32 px, 실행 파일은 열지 않음.

## Review Focus

1. 화면 크기 ≠ 100% 에서 우클릭·`올리기 ▾` 메뉴가 누른 곳에 뜨고, 미리보기가 창 안에, 썸네일이 흐리지 않다. → Task 1 `menuPoint` 시험 + Task 8 확인.
2. 보기·아이콘 크기를 썸네일을 만드는 도중에 바꿔도 낡은 요청이 남지 않고 기억 크기가 넘지 않는다 (`tile` 600개). → Task 4 시험.
3. 정해 둔 폴더가 없어졌거나 다른 드라이브가 빠졌을 때는 묻는 창 — 엉뚱한 곳에 받지 않는다. → Task 2 `downloadChoice` 시험.
4. 글 칸(이름 바꾸기·새 폴더·설정 숫자) 안의 Ctrl+Z 는 글자 되돌리기; 시간이 지난 뒤 Ctrl+Z 는 아무 일 없음; 일부만 되돌린 글. → Task 7 시험.
5. 속도 제한을 껐다 켜도 숫자가 남고, v10 전에 제한을 걸어 둔 상태는 켜진 채, 숫자를 비우면 그 방향은 제한 없음. → Task 2 시험.

---

### Task 1: UI 값의 뼈대 — 저장·검증·적용·알림

**Files:** Create `src/shared/uiPrefs.ts`, `src/renderer/src/uiPrefs.ts`, `tests/ui-prefs.test.ts`. Modify `src/shared/types.ts`, `src/main/index.ts`.

**Interfaces — Produces:**
```ts
// src/shared/uiPrefs.ts
export type ThemeChoice = 'system' | 'light' | 'dark'
export type ListFont = 'small' | 'normal' | 'large'
export type ViewMode = 'list' | 'icons'
export type IconSize = 'medium' | 'large' | 'xlarge'
export type PreviewSize = 'off' | 'normal' | 'large'
export type UiPrefs = { theme: ThemeChoice; zoom: number; listFont: ListFont; view: ViewMode; iconSize: IconSize
  preview: PreviewSize; undoSeconds: number; downloadDir: string | null }
export const ZOOM_CHOICES = [90, 100, 110, 125, 150] as const
export const UNDO_CHOICES = [5, 10, 20, 30] as const
export const LIST_FONT_PX: Record<ListFont, number>   // 13 / 14 / 16
export const ICON_SIZE_PX: Record<IconSize, number>   // 96 / 128 / 192
export const PREVIEW_PX: Record<PreviewSize, number>  // 0 / 256 / 384
export const DEFAULT_UI_PREFS: UiPrefs                // system, 100, normal, list, large, normal, 10, null
/** Known keys with allowed values only; anything else keeps `current`. `downloadDir` from a patch may only be null. */
export function mergeUiPrefs(current: UiPrefs, patch: unknown): UiPrefs
/** Prefs as stored (possibly partial or from an older version) → complete prefs (stored downloadDir kept if a non-empty string). */
export function uiPrefsOf(stored: unknown): UiPrefs
/** Native menu point in window DIPs from CSS px at a zoom percent. */
export function menuPoint(x: number, y: number, zoom: number): { x: number; y: number }
// renderer src/renderer/src/uiPrefs.ts
export function useUiPrefs(): UiPrefs          // ui:get once, then ui:changed
export function setUiPrefs(patch: Partial<UiPrefs>): Promise<UiPrefs>
```
Api: `'ui:get': () => UiPrefs`, `'ui:set': (patch) => UiPrefs`, `'ui:pickDownloadDir': () => UiPrefs | null` (dialog title `내려받을 폴더 고르기`; cancel → null; the chosen folder is stored by main). Events: `'ui:changed': UiPrefs` (main and transfer windows). `Settings.ui?: unknown` stored as given.

- [ ] **Step 1: 실패하는 시험** — `mergeUiPrefs(DEFAULT, { zoom: 125 }).zoom === 125`; `{ zoom: 120 }` → 100 (그대로); `{ theme: 'dark', view: 'icons', iconSize: 'xlarge', preview: 'off', undoSeconds: 30, listFont: 'large' }` 모두 반영; 모르는 키·틀린 형은 무시; `{ downloadDir: 'C:\\x' }` 무시, `{ downloadDir: null }` 반영; `uiPrefsOf(undefined)` = DEFAULT, `uiPrefsOf({ zoom: 150, downloadDir: 'D:\\받기' })` 둘 다 반영; `menuPoint(100, 50, 125)` = `{ x: 125, y: 63 }` (반올림), `menuPoint(10, 10, 100)` 그대로.
- [ ] **Step 2: 실패 확인** — `npx vitest run tests/ui-prefs.test.ts` → FAIL (모듈 없음).
- [ ] **Step 3: 구현** — 위 함수들. `index.ts`: `uiPrefs()` = `uiPrefsOf(settings.ui)`; `ui:set` 은 merge → `settings.ui` 저장 → `applyUiPrefs()` → `send('ui:changed', …)`; `ui:pickDownloadDir` 는 `dialog.showOpenDialog(win, { title: '내려받을 폴더 고르기', properties: ['openDirectory','createDirectory'], defaultPath: 지금 값 })`. `applyUiPrefs()`: `nativeTheme.themeSource = theme`; 열린 주 창·전송 창·올릴 곳 창의 `webContents.setZoomFactor(zoom / 100)` — 앱 시작 때, 창을 만들 때(로드 뒤), 값이 바뀔 때. `vault:menu` 의 x·y 는 `menuPoint(x, y, 보낸 창의 getZoomFactor()*100)` 으로.
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS; `npm run typecheck`.
- [ ] **Step 5: 진행자가 기록** (implementer: no git).

### Task 2: 주 프로세스 쪽 — 되돌리는 시간, 바로 받기, 속도 제한 켜기/끄기, 완료 알림 글

**Files:** Modify `src/main/vault/pendingDeletes.ts`, `src/main/index.ts`, `src/main/transfer/queue.ts` (setLimits), `src/main/transfer/bwlimit.ts`, `src/main/transfer/state.ts` (if the state default needs it), `src/main/transfer/notice.ts`, `src/shared/types.ts`, `src/renderer/src/screens/TransfersScreen.tsx` (LimitsDialog), `src/renderer/src/screens/transferView.ts` (limitText). Tests: `tests/pending-deletes.test.ts`, the queue/bwlimit test file that covers `setLimits`, the notice test file, `tests/transfer-view*.test.ts`, new `tests/download-choice.test.ts`.

**Interfaces — Consumes:** Task 1 `uiPrefs()` in main (`undoSeconds`, `downloadDir`). **Produces:**
- `PendingDeletes.add(o, delayMs?)` / `addMany(items, delayMs?)` — the delay of THIS call (default the constructor's). `vault:delete`/`vault:deleteMany` pass `uiPrefs().undoSeconds * 1000`.
- `downloadChoice(dir: string | null, isDir: (p: string) => Promise<boolean>): Promise<{ kind: 'direct'; dir: string } | { kind: 'ask' }>` in a small module (e.g. `src/main/transfer/downloadTarget.ts`). `transfer:enqueueDownload`: direct → enqueue there with no dialog; ask → today's dialog with `defaultPath: settings.lastDownloadFolder`, and the chosen folder is saved as `settings.lastDownloadFolder`.
- `TransferState.limitsOn?: boolean` (absent = on). `transfer:setLimits` arg gains `on?: boolean`; numbers keep today's meaning (blank/≤0 removes that direction); applied rate = on ? numbers : `off`; turning off keeps the numbers. `limitText` (transferView) returns null when off.
- `noticeText`: done body = `<n>개 <sent>` + (skipped ? `, <m>개는 이미 있어 건너뜀` : ``) (no `, 실패 0개`); done with doneFiles 0, skipped > 0, failed 0 → `모두 이미 있어 건너뜀 (<m>개)`; failed/cancelled/asking as today.

- [ ] **Step 1: 실패하는 시험** — pendingDeletes: `add(o, 30_000)` 의 `commitAt` = now + 30 s, `addMany(items, 5_000)` 모두 +5 s, 인자 없으면 생성자 값. downloadChoice: dir null → ask; dir 있고 isDir true → direct; isDir false (없어짐) → ask; isDir 가 던지면 → ask. setLimits: `{ uploadMBps: 5, on: false }` → 적용 `off`, `state.limits.uploadMBps === 5`, `limitsOn === false`; 다시 `{ on: true }` → `5M:off` 형식의 지금 규칙대로 적용; limitsOn 없는 옛 상태에 값이 있으면 켜진 것으로 적용. limitText: 꺼져 있으면 null. noticeText: done 3·2·0 → `3개 올림, 2개는 이미 있어 건너뜀`; done 3·0·0 → `3개 올림`; done 0·16·0 → `모두 이미 있어 건너뜀 (16개)`; 내려받기 0·4·0 → `모두 이미 있어 건너뜀 (4개)`.
- [ ] **Step 2: 실패 확인** — 해당 시험 파일 → FAIL.
- [ ] **Step 3: 구현** — 위 인터페이스. 전송 화면 `LimitsDialog`: 맨 위에 `속도 제한 쓰기` 칸 (끄면 숫자 칸은 흐리게 그대로), 저장 때 `on` 함께. 
- [ ] **Step 4: 통과 확인** — 해당 시험 + `npm run typecheck`.
- [ ] **Step 5: 진행자가 기록.**

### Task 3: 설정 화면

**Files:** Create `src/renderer/src/screens/SettingsScreen.tsx`, `src/renderer/src/screens/settingsView.ts`, `tests/settings-view.test.ts`. Modify `src/renderer/src/nav.ts`, `src/renderer/src/App.tsx`, `src/renderer/src/ui.tsx` (a small `Choice` button group: `role="radiogroup"`, buttons `aria-pressed`), `src/renderer/src/styles.css`, `src/shared/types.ts` (`app:navigate` union).

**Interfaces — Consumes:** Task 1 `useUiPrefs`, `setUiPrefs`, `ui:pickDownloadDir`, the constants; Task 2 `transfer:setLimits({ …, on })`, `TransferState.limitsOn`; the existing `AutoShowCheck` (TransfersScreen) and `parseLimit` (transferView). **Produces:** screen id `'settings'` (nav label `설정`, last of `MAIN_SCREENS`, sidebar hint `화면 · 보관함 · 내려받기 · 전송` — 진행자 Ruling, Task 3 검토 때).

- 화면: 설계서 1절 표 그대로 (묶음 제목 `화면` · `보관함` · `내려받기` · `전송`, 항목·고르는 것·도움말 글 그대로). 고르면 바로 `setUiPrefs`. 받을 곳: `정해 둔 폴더로 바로 받기` 를 누르면 `ui:pickDownloadDir` (null 이면 그대로 `매번 묻기`), 폴더 줄 `아직 고른 폴더가 없습니다` / 경로 + [`폴더 고르기`]; `매번 묻기` 를 누르면 `setUiPrefs({ downloadDir: null })`. 속도 제한: `속도 제한 쓰기` 칸은 바로 적용, 숫자는 [`적용`] 으로 (`parseLimit` 의 오류 글 그대로), 전송 상태가 바뀌면 (`transfer:changed`) 다시 읽음.
- `settingsView.ts`: 화면의 고르는 것 목록(값 ↔ 글)과 `downloadLine(dir)` 같은 순수 함수.
- [ ] **Step 1: 실패하는 시험** — 고르는 것의 글이 설계서 표와 같다 (테마 3·화면 크기 5·목록 글자 3·보기 2·아이콘 3·미리보기 3·시간 4); `downloadLine(null) === '아직 고른 폴더가 없습니다'`; `MAIN_SCREENS` 끝이 `settings`·`설정`.
- [ ] **Step 2: 실패 확인.** **Step 3: 구현.** **Step 4:** 시험 + typecheck + `npx electron-vite build`. **Step 5: 진행자가 기록.**

### Task 4: 썸네일의 칸 크기 · 미리보기 크기 · 목록 글자 크기

**Files:** Modify `src/main/vault/thumbnails.ts`, `src/shared/types.ts` (thumbnail args), `src/main/index.ts` (validation of the new args), `src/renderer/src/screens/useThumbnails.ts`, `src/renderer/src/screens/browserView.ts` (`thumbKey`, `previewPlace`), `src/renderer/src/screens/VaultScreen.tsx`, `src/renderer/src/styles.css`. Tests: `tests/vault-thumbnails.test.ts`, `tests/browser-view.test.ts`.

**Interfaces — Consumes:** Task 1 `useUiPrefs`, `ICON_SIZE_PX`, `PREVIEW_PX`, `LIST_FONT_PX`. **Produces:**
- `vault:wantThumbnails { folder, scale, items, tile?: number }` — `tile` (one of `ICON_SIZE_PX` values) asks for tile-sized thumbnails (else today's 32 px). Main keeps a third LRU `tile` (600 entries); px = tile × clamp(scale, 1, 4); key already holds px. A `tile` not in the allowed set → refused like a bad item.
- `vault:largeThumbnail { …, css?: number }` — `css` one of 256 / 384 (default 256).
- `useThumbnails({ folder, visible, enabled, tile?: number })` — the map is keyed by `thumbKey(path, px, modTime)`; changing `tile` resets what is known and sends the new wants (the waiting queue in main is replaced by the next `want`, as today).
- Preview: `preview === 'off'` → no hover timer, no large requests; else size `PREVIEW_PX[preview]` (`previewPlace` takes the box size).
- List font: `.browser` gets `--list-font: <px>` from `LIST_FONT_PX`; `.browser-name` uses it (row height stays 38).
- [ ] **Step 1: 실패하는 시험** — thumbnails: tile 128 요청은 px 128 (scale 1)·256 (scale 2) 로 만들고 `tile` 기억에 (601번째에 가장 오래된 것이 빠짐), small 기억과 섞이지 않음; tile 100 → 거절; large css 384 → px 384. browserView: `previewPlace` 가 384 상자로 뒤집기 계산; `thumbKey` 가 크기마다 다름.
- [ ] **Step 2–4** 실패 확인 → 구현 → 시험 + typecheck. **Step 5: 진행자가 기록.**

### Task 5: 큰 아이콘 보기와 보기 단추

**Files:** Create `src/renderer/src/screens/BrowserGrid.tsx`, `src/renderer/src/screens/gridLayout.ts`, `tests/grid-layout.test.ts`. Modify `src/renderer/src/screens/VaultScreen.tsx`, `src/renderer/src/styles.css`.

**Interfaces — Consumes:** Task 1 `useUiPrefs`/`setUiPrefs` (`view`, `iconSize`), Task 4 `useThumbnails({ tile })`, `VirtualList` (`ui.tsx`, unchanged). **Produces:**
```ts
// gridLayout.ts
export function tileBox(iconPx: number): { width: number; height: number }   // icon + padding; name 2 lines
export function gridColumns(width: number, tileWidth: number): number          // ≥ 1
export function gridRows<T>(items: readonly T[], columns: number): T[][]
export function itemRange(rowRange: [number, number], columns: number, count: number): [number, number]
```
- 머리 줄에 [`목록`] [`큰 아이콘`] (`aria-pressed`) → `setUiPrefs({ view })`. 큰 아이콘일 때 열 머리 숨김, 목록 자리에 `BrowserGrid` (wrapper 의 `ResizeObserver` 로 너비 → 칸 수, `VirtualList` 에 줄 묶음, `rowHeight = tileBox().height`). 칸: 위 정사각형 (썸네일 또는 큰 아이콘), 아래 이름 두 줄, `title` = 이름·크기·날짜. 칸의 누름·두 번·우클릭·마우스 올리기·고른 색은 목록 줄과 같은 처리기 (VaultScreen 의 것을 넘긴다). 보이는 칸 범위 → `itemRange` → 썸네일 요청 (`tile = ICON_SIZE_PX[iconSize]`).
- 키보드 굴리기(v9 F4)·고른 것 줄·끌어다 놓기는 그대로 동작해야 한다 (굴리는 대상은 지금 보기의 `.vlist`).
- [ ] **Step 1: 실패하는 시험** — `gridColumns(1000, 152) === 6`, `gridColumns(100, 152) === 1`; `gridRows([1..7], 3)` = `[[1,2,3],[4,5,6],[7]]`; `itemRange([1,3], 3, 7)` = `[3,7]`; `tileBox(128).width > 128`.
- [ ] **Step 2–4** + `npx electron-vite build`. **Step 5: 진행자가 기록.**

### Task 6: 화살표 키

**Files:** Modify `src/renderer/src/screens/browserView.ts` (or `selection.ts`), `src/renderer/src/screens/VaultScreen.tsx`. Tests: `tests/browser-view.test.ts` (or `tests/browser-selection.test.ts`).

**Interfaces — Consumes:** Task 5 (columns of the grid; 1 for the list), v9 `selection.ts` (`clickSelect` etc.), v9 F4 `listScrollTarget`. **Produces:**
`arrowTarget(p: { key: string; index: number | null; count: number; columns: number; pageItems: number }): number | null` — ArrowUp/Down ±columns, ArrowLeft/Right ±1 (only when columns > 1), Home 0, End count−1, PageUp/PageDown ±pageItems (at least columns), clamped; `index` null → 0 (End → count−1); unknown key or count 0 → null.
- Browser: plain → that item alone (anchor there), Shift → range from the anchor (as Shift+click); scroll so its row is in view. ArrowUp/Down/Left/Right/Home/End/PageUp/PageDown no longer only scroll (v9 F4) — Space/Shift+Space still scroll. Ctrl/Alt/Meta + those keys → nothing new.
- [ ] **Step 1: 실패하는 시험** — 목록(columns 1): ↓ 3→4, ↑ 0→0, End → count−1, PageDown 2→2+page; 격자(columns 4): ↓ 1→5, → 3→4, ← 0→0, ↓ 마지막 줄에서 그대로 끝 쪽으로 clamp; index null → 0; count 0 → null.
- [ ] **Step 2–4.** **Step 5: 진행자가 기록.**

### Task 7: 지우기 되돌리기 팝업과 Ctrl+Z

**Files:** Create `src/renderer/src/screens/UndoToast.tsx`. Modify `src/main/vault/pendingDeletes.ts`, `src/main/index.ts`, `src/shared/types.ts`, `src/renderer/src/screens/VaultScreen.tsx`, `src/renderer/src/screens/vaultView.ts` (texts), `src/renderer/src/styles.css`. Tests: `tests/pending-deletes.test.ts`, `tests/vault-view.test.ts`.

**Interfaces — Consumes:** v9 `vault:undoDelete`, `pending` state, `applyPending`; Task 1 prefs (nothing else). **Produces:**
- `PendingDeletes.undoMany(ids: readonly string[]): string[]` (the ids undone, in order; one update); `vault:undoDeletes { ids } → { undone: string[]; pending: PendingDelete[] }`.
- Texts (vaultView.ts): `deletedToastText(names: string[])` → one `‘<이름>’을(를) 지웠습니다.` / many `<n>개 항목을 지웠습니다.`; `undoCountdown(seconds)` → `<s>초 안에 되돌릴 수 있습니다`; `undoneText(total, undone)` → all `되돌렸습니다.` / some `<n>개 중 <k>개를 되돌렸습니다. 나머지는 이미 지워졌습니다.`; button `되돌리기`, hint `Ctrl+Z`.
- The latest action = the ids a delete call added (pending after the call minus pending before it), kept in VaultScreen. The toast (fixed, bottom centre of the window, above the list) shows while any id of the action is pending and not sending, counting down to its latest `commitAt`; after an undo it shows the result 2 s then closes; a new delete replaces it.
- Ctrl+Z: a `keydown` on window while the vault screen is shown, no `dialog[open]`, and the target is not an `input`/`textarea`/`select`/contenteditable → undo the latest action's undoable ids (`preventDefault`); nothing undoable → nothing.
- [ ] **Step 1: 실패하는 시험** — undoMany: 3개 중 2개 (하나는 보내는 중) → 2개 id, 남은 목록에 보내는 것 1개; 모르는 id 무시; update 한 번. 글: `deletedToastText(['a.jpg'])`, `(['a','b','c'])`, `undoCountdown(9)`, `undoneText(3,3)`, `undoneText(3,1)` 그대로.
- [ ] **Step 2–4** + build. **Step 5: 진행자가 기록.**

### Task 8: 시험용 프로필(Y:)로 확인 (진행자)

v9 의 시험 도구 (`raw\2026-12-03-vault-browser\evidence\tools\`, 다듬은 것 `C:\Users\pllop\dev\cvsb9-tools`) 와 같은 안전 규칙. 확인: 설정 탭 (모든 고르기가 바로 적용되고 다시 켜도 그대로), 테마 (세 창), 화면 크기 125%·150% 에서 우클릭·올리기 메뉴 위치와 미리보기, 목록 글자 크기, 큰 아이콘 (세 크기, 칸 수가 창 너비에 따라, 썸네일, 고르기·두 번·메뉴·키·끌어다 놓기·고를 때 그대로), 화살표 키 (두 보기), 미리보기 끄기·크게, 지우기 팝업 (하나·여럿, 카운트다운, [되돌리기], Ctrl+Z, 글 칸 안의 Ctrl+Z, 시간이 지난 뒤, 일부만), 되돌리는 시간 5초·30초, 바로 받기 (시험 폴더로, 폴더를 지운 뒤에는 묻는 창), 속도 제한 켜기/끄기 (rclone 로그의 `Bandwidth limit`), 완료 알림 글, v9 의 주요 동작이 그대로.

### Task 9: 전체 검토, 설치, 기록 (진행자)

v9 Task 14 와 같다: 전체 검토 → 한 번 고치기 → 시험·tsc → 설치 파일 (`…\v10`) → 교체 전 확인 (전송 묶음 모두 끝·X: 올리는 중/열린 파일 0·되살리기 없음, 하나라도 아니면 미룸) → 소스 백업 `source-backup-v10` → 교체 → 확인 → `main` 을 `ui-settings` 로 → HANDOFF·NEXT_SESSION_PROMPT.
