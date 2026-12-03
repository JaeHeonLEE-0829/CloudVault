# 보관함 화면 다듬기 (v9) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 보관함 화면에서 여러 개를 고르고 우클릭 메뉴·단추 줄·키로 열기·올리기·내려받기·새 폴더·이름 바꾸기·옮기기·삭제를 하며, 목록의
그림·동영상을 작은 썸네일과 마우스를 올리면 뜨는 큰 썸네일로 알아보게 한다.

**Architecture:** 이름 규칙(실행 파일·썸네일 확장자·X: 경로)은 `src/shared/vaultNames.ts` 하나를 주 프로세스와 화면이 같이 쓴다. 바꾸는 일
(새 폴더·이름 바꾸기·옮기기·여러 개 삭제)의 거절 규칙과 글은 순수 모듈 `vault/changeRules.ts` 가 삭제의 `refusal()` 과 같은 뜻으로 정하고,
rclone 쪽 `vault/move.ts` 는 일마다 새 연결 문자열 하나로 같은 이름을 확인한 뒤 Google 안에서 옮긴다 (파일 `operations/movefile`, 폴더
`sync/move` 의 서버 쪽 `DirMove`; 명령은 `commands.ts` 의 새 빌더 둘). 썸네일은 순수 일정 관리자 `vault/thumbnails.ts` (2개 동시·15초 포기·
큰 것 먼저·보이는 줄만·기억)가 숨은 일꾼 창 2개(`thumbWorkers.ts`, 같은 preload 의 일꾼 모드)에 `nativeImage.createThumbnailFromPath('X:\…')`
를 맡긴다 — 윈도우에서 이 호출은 부른 프로세스의 스레드를 멈춘다 (Ruling 1). 화면은 순수 모듈(`selection.ts`·`browserMenu.ts`·
`browserView.ts`), 대화 창(`BrowserDialogs.tsx`; 폴더 나무는 `FolderTreeView.tsx` 로 빼서 올릴 곳 창과 같이 씀), `VaultScreen.tsx` 의
`Browser` 연결이다.

**Tech Stack:** Electron 45.5 (`Menu`, `dialog`, `shell.openPath`, `nativeImage.createThumbnailFromPath`, 숨은 `BrowserWindow`), electron-vite 6,
React 19, TypeScript 7, vitest 5, rclone v1.76 rc (`operations/movefile`, `sync/move`, `operations/fsinfo`, `vfs/forget`, `fscache/clear`).

**Spec:** `D:/CloudVault/docs/superpowers/specs/2026-12-03-vault-browser-design.md` — 문장·값·규칙은 설계서가 기준이다. 설계서가 비워 둔 것은
맨 끝 `진행자 판단이 필요했던 것` 에 정했다.

## Global Constraints

- 사용자가 보는 글은 한국어, 설계서 문장 그대로 (설계서에 없는 글은 이 계획에 적은 그대로 — Ruling 5). 코드 주석은 영어.
- 고치지 않는다: `src/main/migration/*`, `src/main/megacmd.ts`, `src/main/verify/*`.
- 모든 rclone 쓰기 명령은 `src/main/rclone/commands.ts` 에서만 만든다. 이번에 새로 여는 것은 보관함 안 옮기기 하나뿐: 파일은
  `operations/movefile`, 폴더는 `sync/move` (서버 쪽 `DirMove`). 지킬 것: 양쪽 다 보관함 리모트 안의 한 경로, 맨 위가 아님, 보호 리모트 거절,
  거르기(`_filter`) 없음, 옮길 곳에 같은 이름 없음, 리모트가 `Move`·`DirMove` 를 지원 (`operations/fsinfo`). 파일 머리의 불변식 주석을 이에
  맞게 고친다 (Task 4).
- 사용자 파일은 `node:fs` 로 읽지 않는다 (Electron 이 `*.asar` 를 폴더로 보여 준다) — rclone 으로. 앱이 만든 파일은 `node:fs` 로 된다.
  썸네일은 X: 경로에 대한 Electron `nativeImage.createThumbnailFromPath` (윈도우 셸 API) — 허용, 단 숨은 일꾼 창의 preload 에서만 부른다
  (주 프로세스·주 창에서 부르지 않는다).
- 예외 하나 (진행자 Ruling 13): X: 가 이 앱의 연결이고 두 경로가 X: 에서 그대로 보이면 **폴더**의 이름 바꾸기·옮기기는 X: 를 통해
  `original-fs` 의 `promises.rename` 으로 한다 (내용을 읽지 않음, asar 처리 없는 fs). 그 밖의 옮기기는 `commands.ts` 의 빌더로.
- 앱 코드는 레지스트리와 `%LOCALAPPDATA%\CloudVault\shell` 을 건드리지 않는다.
- 시험: vitest. 임시 파일은 `os.tmpdir()` 아래. 실제 rclone 은 `tests/transfer-fixture.ts` 의 `openVault(prefix)` 로만. 실제 Google Drive·
  실제 `%APPDATA%\rclone\rclone.conf`·실제 `%LOCALAPPDATA%\rclone`·실제 보관함·실제 프로필은 절대 건드리지 않는다. `mount/mount` 를 부르지
  않는다. 소스 파일은 LF (CR 없음).
- 과제 실행자는 앱을 띄우지 않고, 레지스트리를 쓰지 않으며, git 을 쓰지 않는다 — 진행자가 과제마다 별도 기록 저장소의 가지 `vault-browser`
  에 기록한다. 그래서 과제의 마지막 단계는 "진행자가 기록 (implementer: no git)". `npx electron-vite build`, `npm run typecheck`,
  `npx vitest run …` 는 된다.
- D: 는 고장 나는 중: 필요한 파일만 읽고 트리 전체를 훑거나 복사하지 않는다. 빌드 결과는 `C:\Users\pllop\dev\cloudvault-dist\v9`
  (시험용은 `…\v9-sandbox`).
- 드물게 실패하는 `tests/e2e.test.ts > requires the per-launch credentials` (`fetch failed … bad port`): 그 파일만 다시 돌리고 보고에 적는다.
- 새 IPC 는 `src/shared/types.ts` 의 `Api`·`Events` 에 적고 `index.ts` 의 `handle()` 로 등록한다 (preload 는 채널을 그대로 넘기므로 고치지
  않는다 — Task 9 의 일꾼 분기만 예외). rclone·Google 이 준 사유를 던질 때는 `withoutIds` (`src/main/upload/pickerErrors.ts`) 를 거친다
  (`handle()` 이 던진 글을 `app.log` 에 적는다).
- 값 (설계서): 썸네일 32×32 / 약 256 CSS px × `devicePixelRatio` (1~4로 자름), 마우스 올림 400 ms, 동시 2개, 15 s, 그림
  `jpg jpeg jfif png gif bmp webp tif tiff heic`, 동영상 `mp4 m4v mkv avi mov wmv webm`, 실행 파일
  `exe msi msp bat cmd com scr pif ps1 psm1 vbs vbe js jse wsf wsh hta cpl lnk url reg jar appref-ms` (모두 대소문자 무시), 목록 줄 높이
  38 px 그대로.

## Review Focus

1. **X: 에서 이름이 바뀌는 항목** (`a:b.jpg`, `메모.txt.`, `끝 `, `?.png`, `con.txt`, 그런 이름의 폴더 안의 파일) — 썸네일 요청이 일꾼에
   가지 않고 아이콘, 열기는 `이 이름은 X: 에서 다르게 보여 앱에서 열 수 없습니다. 내려받기를 써 주세요.`, 그래도 이름 바꾸기·옮기기·
   내려받기는 된다. → Task 1 `xPathOf` (조각마다), Task 5 `renames and moves names X: shows differently`, Task 7 `openTarget`, Task 8
   `answers what is not a picture or video, or whose X: path is null` 시험.
2. **그림·동영상 수백 개 폴더** — 주 프로세스는 멈추지 않고 (만들기는 일꾼 창에서만), 한 번에 2개, 보이는 줄의 것만, 폴더를 바꾸거나 줄이
   화면을 벗어나면 기다리던 요청을 버리고, 그림·동영상이 아닌 파일은 X: 에서 읽지 않는다. → Task 8 (`at most two`, `want() keeps only what it
   names`, `a want for another folder drops`), Task 12 (`visibleRange`, `thumbWants`) 시험 + Task 13 응답 시간 측정.
3. **폴더를 자기 안으로·같은 이름(대소문자만 다른 것 포함) 위로·전송/되살리기/X: 올리기와 겹친 채 옮기기, 여러 개 중 하나만 걸림** —
   아무것도 옮기지 않고 걸린 항목과 사유를 적는다. → Task 3 `moveProblems` 시험, Task 5 `nothing moves when one of three is refused` (실제 rclone).
4. **목록을 다시 읽은 뒤·삭제 예정이 생긴 뒤의 고르기** — 아직 보이는 경로만 남고, 기준점(anchor)의 줄이 사라지면 Shift+클릭은 누른 줄
   하나로 시작한다. → Task 2 `keepListed` 시험들.
5. **실행 파일과 X: 끊김** — 실행 파일은 메뉴의 `열기` 가 흐리고, 더블클릭·Enter 는 실행 파일 글이며 `shell.openPath` 를 부르지 않는다
   (X: 가 끊겨 있어도 실행 파일 글이 먼저); X: 가 이 앱의 연결이 아니면 열기는 X: 글, 썸네일은 하나도 만들지 않는다 (아이콘만). →
   Task 2 `menuFor`, Task 7 `openTarget`, Task 8 `nothing is made while X: is not usable` 시험.

---

## 1부 — 순수 규칙

### Task 1: 이름 규칙 — `src/shared/vaultNames.ts`

**Files:**
- Create: `src/shared/vaultNames.ts`
- Test: `tests/vault-names.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const THUMB_SMALL_CSS = 32
  export const THUMB_LARGE_CSS = 256
  export const EXECUTABLE_EXTENSIONS: readonly string[]   // Global Constraints 의 실행 파일 목록
  export const IMAGE_EXTENSIONS: readonly string[]
  export const VIDEO_EXTENSIONS: readonly string[]
  /** Lower-cased text after the last '.' ('' when there is none or it ends the name): 'a.JPG' → 'jpg', '.exe' → 'exe'. */
  export function extensionOf(name: string): string
  export function isExecutableName(name: string): boolean
  export function thumbKind(name: string): 'image' | 'video' | null
  /** A segment X: shows under another name or Windows will not open: < > : " | ? * \, U+0000–U+001F or U+007F, a trailing
   *  space or '.', or a device name (CON PRN AUX NUL COM1–COM9 LPT1–LPT9, with or without an extension). */
  export function changesOnX(name: string): boolean
  /** A non-empty vault path whose every segment shows on X: as it is. */
  export function showsOnX(vaultPath: string): boolean
  /** '<letter>:\' + the path with '/' → '\'; null when !showsOnX or mountPoint is no drive letter ('x', 'x:', 'X:\' → 'X:'). */
  export function xPathOf(mountPoint: string, vaultPath: string): string | null
  ```
- [ ] **Step 1: 실패하는 시험** — `extensionOf`: `'a.JPG'→'jpg'`, `'archive.tar.gz'→'gz'`, `'noext'→''`, `'.exe'→'exe'`, `'a.'→''`.
  `isExecutableName`: 목록의 확장자마다 소문자·대문자로 참 (`'x.appref-ms'`, `'SETUP.EXE'`, `'.exe'` 포함), `'a.txt'`·`'exe'`·`'a.exe.txt'`
  는 거짓. `thumbKind`: 목록마다 `'image'`/`'video'` (대문자도), `'a.svg'`·`'a.pdf'`·`'a.mp3'`·`'a'` 는 null. `changesOnX`: `< > : " | ? * \`
  하나씩, `'a\u0001b'`, `'a\u007f'`, `'끝 '`, `'메모.txt.'`, `'CON'`, `'con.txt'`, `'Nul.tar.gz'`, `'COM1'`, `'lpt9.log'` 는 참; `'사진.jpg'`,
  `'a b'`, `'.hidden'`, `'a..b'`, `'console.txt'`, `'COM10'` 은 거짓. `xPathOf('X:', '사진/2024/a.jpg') === 'X:\\사진\\2024\\a.jpg'`,
  `xPathOf('y:\\', 'a.jpg') === 'Y:\\a.jpg'`; `xPathOf('X:', '')`·`xPathOf('X:', 'a:b/c.jpg')`·`xPathOf('X:', '끝 /c.jpg')`·
  `xPathOf('C:\\mnt', 'a.jpg')` 는 null (Review Focus 1).
- [ ] **Step 2: 실패 확인** `npx vitest run tests/vault-names.test.ts` → 모듈 없음으로 FAIL.
- [ ] **Step 3: 구현** — 장치 이름은 첫 마침표 앞 부분이 `/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i` 인 것.
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS, `npm run typecheck`.
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

### Task 2: 고르기와 메뉴 — `selection.ts`, `browserMenu.ts`

**Files:**
- Create: `src/renderer/src/screens/selection.ts`, `src/renderer/src/screens/browserMenu.ts`
- Test: `tests/browser-selection.test.ts`, `tests/browser-menu.test.ts`

**Interfaces:**
- Consumes: `isExecutableName` (Task 1).
- Produces:
  ```ts
  // selection.ts — rows are vault paths; `order` is the rows on display, in order
  export type Selection = { readonly picked: ReadonlySet<string>; readonly anchor: string | null }
  export const NO_SELECTION: Selection
  export function pickOnly(path: string): Selection
  /** Plain: only it (anchor). Ctrl: add or take away (anchor). Shift: the rows from the anchor to it, either way, replacing
   *  what was picked (Ctrl+Shift adds them); the anchor stays. Shift without a listed anchor acts as a plain click. */
  export function clickSelect(sel: Selection, order: readonly string[], path: string, mods: { ctrl: boolean; shift: boolean }): Selection
  /** Right-click (spec 4): a selection that holds the row stays; otherwise only the row. */
  export function contextSelect(sel: Selection, path: string): Selection
  /** Ctrl+A: every row; the anchor stays. */
  export function selectAll(sel: Selection, order: readonly string[]): Selection
  /** Only rows still in `order` stay; an anchor no longer there goes. Returns `sel` itself when nothing changed. */
  export function keepListed(sel: Selection, order: readonly string[]): Selection
  export function pickedInOrder<T extends { path: string }>(sel: Selection, entries: readonly T[]): T[]
  // browserMenu.ts
  export type MenuAction = 'open' | 'download' | 'rename' | 'move' | 'delete' | 'newFolder' | 'uploadFiles' | 'uploadFolders'
  export type MenuEntry = { id: MenuAction; label: string; enabled: boolean }
  /** spec 4: over the picked rows (one or several), or over empty space (null). */
  export function menuFor(picked: readonly { name: string; isDir: boolean }[] | null): MenuEntry[]
  /** 올리기 ▾ (spec 5). */
  export function uploadMenu(): MenuEntry[]
  export type KeyAction = 'open' | 'rename' | 'delete' | 'selectAll' | 'clear'
  /** spec 2: Enter (one picked) open, F2 (one) rename, Delete (any) delete, Ctrl+A select all, Escape clear; Alt and others null. */
  export function keyAction(e: { key: string; ctrlKey: boolean; metaKey?: boolean; altKey?: boolean }, pickedCount: number): KeyAction | null
  ```
- [ ] **Step 1: 실패하는 시험** — `order = ['a','b','c','d','e']`:
  - `a plain click picks only that row and makes it the anchor`
  - `Ctrl+click adds and takes away and moves the anchor`
  - `Shift+click picks from the anchor to the row in either direction and keeps the anchor` (anchor `b`: Shift `d` → `{b,c,d}`, 다시 Shift `a` → `{a,b}`)
  - `Ctrl+Shift+click adds the range to what is picked`
  - `contextSelect keeps a selection that holds the row, else picks only the row`
  - `selectAll picks every row and keeps the anchor`
  - `keepListed drops rows that are gone and an anchor that is gone, and returns the same object when nothing changed` (Review Focus 4)
  - `after a refresh lost the anchor, Shift+click picks only the clicked row and anchors it` (`keepListed` 로 `b` 가 빠진 뒤 Shift `d` → `{d}`, anchor `d`) (Review Focus 4)
  - `pickedInOrder follows the list, not the clicks`
  - 메뉴: 파일 하나 → `열기 · 내려받기 · 이름 바꾸기 · 옮기기 · 삭제` 모두 켜짐; `'SETUP.EXE'`·`'a.appref-ms'` 파일 하나 → `열기` 가 있되
    `enabled: false` (Review Focus 5); 이름이 `tools.exe` 인 폴더 → `열기` 켜짐; 둘 이상 → `내려받기 · 옮기기 · 삭제`; `null` →
    `새 폴더 · 파일 올리기… · 폴더 올리기…`; `uploadMenu()` → `파일… · 폴더…` (id `uploadFiles`/`uploadFolders`).
  - 키: Enter 하나 → `open`, 둘 → null; F2 하나 → `rename`; Delete 0개 → null, 3개 → `delete`; Ctrl+A → `selectAll` (0개여도); Escape →
    `clear`; Alt+Enter → null.
- [ ] **Step 2: 실패 확인** `npx vitest run tests/browser-selection.test.ts tests/browser-menu.test.ts` → FAIL.
- [ ] **Step 3: 구현**.
- [ ] **Step 4: 통과 확인** — PASS, typecheck.
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

### Task 3: 바꾸는 일의 거절 규칙과 글 — `vault/changeRules.ts`

**Files:**
- Create: `src/main/vault/changeRules.ts`
- Modify: `src/main/vault/remove.ts` (`refusalReason` 을 내보내고 `refusal` 은 그것으로 — 결과 그대로), `src/main/vault/pendingDeletes.ts`
  (`ALREADY_PENDING` 내보내기), `src/main/vault/mkdir.ts` (`NAME_*`, `checkName`), `src/shared/types.ts` (`VaultItem`)
- Test: `tests/vault-change-rules.test.ts` (기존 `tests/vault-remove.test.ts`·`tests/pending-deletes.test.ts`·`tests/vault-mkdir.test.ts` 는
  고치지 않고 통과)

**Interfaces:**
- Consumes: `DELETE_REFUSAL`, `overlaps`, `refusal`, `DeleteContext` (remove.ts), `checkFolderName` (mkdir.ts), `pairKey` (`transfer/names`),
  `isVaultPath`.
- Produces:
  ```ts
  // shared/types.ts
  export type VaultItem = { path: string; isDir: boolean }
  // remove.ts
  export type RefusalReason = keyof typeof DELETE_REFUSAL
  export function refusalReason(path: string, ctx: DeleteContext): RefusalReason | null
  // mkdir.ts (changeRules.ts never imports mkdir.ts: no cycle)
  export const NAME_EMPTY = '이름을 입력해 주세요.'
  export const NAME_BAD = '이름에 / 나 \\ 는 쓸 수 없고, . 이나 .. 만으로는 만들 수 없습니다.'
  export const NAME_LONG = '이름은 200자를 넘을 수 없습니다.'
  /** Trimmed name or throws: checkFolderName's texts for a folder, NAME_* for a file (same rules). */
  export function checkName(name: unknown, isDir: boolean): string
  // changeRules.ts
  export type ChangeContext = DeleteContext & { pendingDeletes: readonly { path: string }[] }
  export type Problem = { name: string; reason: string }
  export const sameNameText = (name: string): string => `같은 이름이 이미 있습니다: ${name}`
  export const MOVE_TEXT: { selfInside: string; samePlace: string; sameName: (name: string) => string; noServerMove: string; targetGone: string; itemGone: string }
  export function changeRefusal(path: string, ctx: ChangeContext, verb: 'rename' | 'move'): string | null
  export function placeRefusal(folder: string, ctx: Pick<ChangeContext, 'pendingDeletes' | 'restoring'>, use: 'move' | 'mkdir'): string | null
  /** The listed name that pairs (pairKey) with `name`, leaving out the entry named exactly `except`; null when none. */
  export function sameNameTaken(entries: readonly { name: string }[], name: string, except?: string): string | null
  /** A non-empty list, each a non-root vault path, all in one folder, duplicates dropped; isDir only when true. Else throws DELETE_REFUSAL.badPath. */
  export function vaultItemsOf(raw: unknown): VaultItem[]
  export function moveTargetRefusal(paths: readonly string[], target: string, ctx: ChangeContext): string | null
  export function moveProblems(o: { items: readonly { path: string; isDir: boolean | null }[]; target: string; targetEntries: readonly { name: string }[]; ctx: ChangeContext }): Problem[]
  export function notMovedText(problems: readonly Problem[], total: number): string
  export function manyDeleteProblems(items: readonly { path: string }[], ctx: ChangeContext): Problem[]
  export function notDeletedText(problems: readonly Problem[]): string
  ```
- 글 (설계 11절 "`지울` → `바꿀`/`옮길`"):
  - `changeRefusal` — 삭제의 이유를 그 순서대로 쓰되 `지울` → `바꿀`/`옮길`, `지워` → `바꿔`/`옮겨` (예 `이전이나 검증이 도는 동안에는
    옮길 수 없습니다.`, `전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 바꿔 주세요.`, `X: 드라이브에 아직 올라가지 않은 파일이 있습니다. X: 를
    연결해 다 올린 뒤에 옮겨 주세요.`; `badPath` 는 그대로), 그 뒤 삭제 예정과 겹침(`overlaps`): `삭제 예정이거나 지우는 중인 항목과
    겹칩니다. 끝난 뒤에 바꿔 주세요.` / `… 옮겨 주세요.`
  - `placeRefusal` — 그 폴더가 삭제 예정 경로나 되살리는 경로와 같거나 그 안일 때만 (위는 아님, `''` 는 늘 됨 — Ruling 4): move
    `옮길 곳이 삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.` / `옮길 곳이 되살리는 중인 항목과 겹칩니다. 끝난 뒤에
    옮겨 주세요.`, mkdir `삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 만들어 주세요.` / `되살리는 중인 항목과 겹칩니다. 끝난 뒤에
    만들어 주세요.`
  - `MOVE_TEXT`: selfInside `자기 자신이나 그 안으로는 옮길 수 없습니다.`, samePlace `이미 그 폴더에 있습니다.`, sameName(n)
    `옮길 곳에 같은 이름이 있습니다: ${n}` (n = 이미 있는 쪽의 이름), noServerMove `이 보관함에서는 옮기기를 쓸 수 없습니다 (다시 올리게
    되므로 하지 않습니다).`, targetGone `옮길 폴더를 찾지 못했습니다. 다시 골라 주세요.`, itemGone `보관함에서 찾지 못했습니다. 목록을 새로
    고쳐 주세요.`
  - `notMovedText`: total 1 이면 그 사유만; 아니면 `옮기지 않았습니다. 옮길 수 없는 항목: ${p[0].name} — ${p[0].reason}` + (`p.length > 1` 이면
    ` 외 ${p.length - 1}개`). `notDeletedText`: `삭제하지 않았습니다. 지울 수 없는 항목: …` 같은 틀 (늘 이 꼴).
- 규칙:
  - `moveTargetRefusal`, 이 순서로: target 이 보관함 경로가 아니거나 paths 가 한 폴더가 아님 → `DELETE_REFUSAL.badPath`; 항목들의 폴더 ===
    target (정확히) → samePlace; `placeRefusal(target, ctx, 'move')`.
  - `moveProblems`, 항목마다 이 순서로: `changeRefusal(…, 'move')` → `isDir === null` 이면 itemGone → 폴더이고 target 이 그것이거나 그 안
    (조각을 정확히 견줌) 이면 selfInside → 옮길 곳의 이름이나 이 묶음에서 앞서 통과한 항목의 이름과 짝(`pairKey`)이면 sameName(그 이름).
    `name` 은 경로의 마지막 조각.
  - `sameNameTaken`: `pairKey` 가 같고 이름이 `except` 와 **정확히** 같지 않은 첫 항목의 이름 (대소문자만 바꾸는 것은 되게 — 설계 8절).
  - `manyDeleteProblems`: 항목마다 `refusal(path, ctx)`, 그다음 삭제 예정과 겹치면 `ALREADY_PENDING`.
- [ ] **Step 1: 실패하는 시험**
  - `changeRefusal words each of delete's reasons for renaming and for moving` (root·badPath·busy·transfer·restoring·xdrive·leftover 일곱 경우를 두 동사로 — 기대 글을 모두 적는다)
  - `changeRefusal refuses a pending delete on the item, inside it or above it`
  - `placeRefusal refuses a folder that is or lies inside a pending delete or a restore, not one above it, never ''`
  - `checkName uses the folder texts for a folder and the 이름 texts for a file, and trims`
  - `sameNameTaken pairs another case and NFD spelling, skips the item itself but not another entry differing from it only in case` (`['abc.txt','ABC.txt']`, name `'Abc.txt'`, except `'abc.txt'` → `'ABC.txt'`)
  - `vaultItemsOf refuses a non-array, an empty list, the root, a bad path, items of two folders; drops duplicates`
  - `moveTargetRefusal: samePlace for the items' own folder (exact case), badPath, the place refusals`
  - `moveProblems: a folder into itself or below it is refused, a file named like the target is not` (Review Focus 3)
  - `moveProblems: a same name at the target in another case, and two items whose names pair, are refused by the name already there` (Review Focus 3)
  - `moveProblems: a transfer, a restore or an X: upload overlapping one item refuses only that item; an item not found is itemGone` (Review Focus 3)
  - `notMovedText: one item → its reason alone; three problems → '옮기지 않았습니다. 옮길 수 없는 항목: a.txt — <사유> 외 2개'`; `notDeletedText` 같은 틀
  - `manyDeleteProblems: delete's refusal per item, then 이미 삭제 예정인 항목입니다. under a pending delete`
- [ ] **Step 2: 실패 확인** `npx vitest run tests/vault-change-rules.test.ts` → FAIL.
- [ ] **Step 3: 구현**.
- [ ] **Step 4: 통과 확인** — `npx vitest run tests/vault-change-rules.test.ts tests/vault-remove.test.ts tests/pending-deletes.test.ts tests/vault-mkdir.test.ts`, typecheck.
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

## 2부 — 주 프로세스

### Task 4: 보관함 안 옮기기 빌더 — `commands.ts`

**Files:**
- Modify: `src/main/rclone/commands.ts` (머리 주석 2-8줄, 끝에 새 함수)
- Test: `tests/commands.test.ts` (`describe('vault moves')` 더하기)

**Interfaces:**
- Produces:
  ```ts
  export type FreshVault = { driveRemote: string; vaultFolder: string; nonce: string }
  /** The one top of the vault both sides of a change are named by: freshVaultTopFs's string, or '<vault remote>:' when fresh is null. */
  export function vaultTopFs(vaultRemote: string, fresh: FreshVault | null): string
  export type VaultMove = { vaultRemote: string; fresh: FreshVault | null; from: string; to: string; protectedRemotes: string[]; group?: string }
  export function buildVaultMoveFile(o: VaultMove): RcCommand
  export function buildVaultMoveDir(o: VaultMove): RcCommand
  ```
- 정할 것: 둘 다 `top = vaultTopFs(…)` (null 이면 `plainRemote` 로 이름 확인), `assertWritable(top, protectedRemotes)`, `from`·`to` 는 `innerPath`
  (빈 것·`..`·`.`·`\` 거절), `from !== to`, 한쪽이 다른 쪽과 같거나 그 안이면 (조각을 정확히 견줌) 거절 — 모두 `ProtectedRemoteError`.
  대소문자만 다른 것 (`abc` → `ABC`) 은 된다.
  - 파일: `{ path: 'operations/movefile', params: { srcFs: top, srcRemote: from, dstFs: top, dstRemote: to } }` (+ 있으면 `_group`).
    `_async`·`_config`·`_filter` 없음.
  - 폴더: `{ path: 'sync/move', params: { srcFs: top + from, dstFs: top + to, createEmptySrcDirs: true, deleteEmptySrcDirs: false, _async: true } }`
    (+ 있으면 `_group`). `_filter`·`_config` 없음. 양쪽이 같은 top 에서 나와 설정 이름이 같으므로 rclone 은 서버 쪽 `DirMove` 를 먼저 쓴다;
    옮길 곳이 이미 있으면 rclone 은 파일 하나씩 합치는 길로 가므로 부르는 쪽이 이름을 먼저 확인한다 (주석으로 적음).
  - 머리 주석: 유일한 대량 전송 동사는 `sync/copy` 이고 `sync/move` 는 `buildVaultMoveDir` 안에서만; 옮기기는 `buildStageMove` (앱의 임시
    폴더에서만) 와 `buildVaultMoveFile`/`buildVaultMoveDir` (보관함 안 한 파일·한 폴더를 다른 경로로, 맨 위 아님, 양쪽을 `vaultTopFs` 하나에서
    — rclone 이 Google 안에서 옮김, 거르기 없음; 부르는 `vault/move.ts` 가 같은 이름 없음과 `operations/fsinfo` 의 `Move`·`DirMove` 를 먼저
    확인해 rclone 이 복사+삭제로 대신하지 않음). 삭제·되살리기 줄은 그대로.
- [ ] **Step 1: 실패하는 시험**
  - `vaultTopFs: null → 'gcrypt:', fresh → 'gcrypt,remote="gdrive,description=cv-1:vault":'; refuses 'C', 'g:x' and a bad nonce`
  - `buildVaultMoveFile: one top for both sides, plain and fresh` (params 를 통째로 견줌 — `_async`·`_filter` 없음)
  - `buildVaultMoveDir: sync/move between two paths under one top, as a job, never a filter` (params 통째로, `_group` 은 줄 때만)
  - `refuses the root, '..', '\\', from === to, a move into itself ('a' → 'a/b') or onto its own parent path ('a/b' → 'a'), a protected vault remote` (`protectedRemotes: ['gcrypt']`)
  - `allows a case-only rename (abc → ABC)`
- [ ] **Step 2: 실패 확인** `npx vitest run tests/commands.test.ts` → FAIL.
- [ ] **Step 3: 구현**.
- [ ] **Step 4: 통과 확인** — PASS, typecheck.
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

### Task 5: 이름 바꾸기·옮기기·새 폴더 (rclone) — `vault/move.ts`, `vault/mkdir.ts`

**Files:**
- Create: `src/main/vault/move.ts`
- Modify: `src/main/vault/mkdir.ts` (`makeBrowserFolder`), `src/shared/types.ts` (`MoveResult`)
- Test: `tests/vault-move.test.ts` (`openVault('cloudvault-move-')`), `tests/vault-mkdir.test.ts` (더하기)

**Interfaces:**
- Consumes: Task 3 (`changeRefusal`, `checkName`, `sameNameTaken`, `sameNameText`, `moveTargetRefusal`, `moveProblems`, `notMovedText`,
  `MOVE_TEXT`, `ChangeContext`), Task 4 (`vaultTopFs`, `buildVaultMoveFile`, `buildVaultMoveDir`, `FreshVault`), `listFs`·`forget` (mount.ts),
  `waitJob`, `buildMkdir`, `withoutIds`·`listFailed` (upload/pickerErrors).
- Produces:
  ```ts
  // shared/types.ts
  export type MoveResult = { moved: number; total: number; failed?: { name: string; error: string } }
  // move.ts
  export type MoveDeps = {
    rc: RcCaller; vaultRemote: string; fresh: FreshVault | null; protectedRemotes: string[]; group?: string
    /** Ruling 13: set while X: is this app's mount. `rename` defaults to original-fs promises.rename in index.ts. */
    drive?: { letter: string; rename: (from: string, to: string) => Promise<void> }
  }
  /** operations/fsinfo of `top` lists both Move and DirMove (spec 9). */
  export async function movesInside(rc: RcCaller, top: string): Promise<boolean>
  export async function renameVaultItem(o: MoveDeps & { path: string; isDir: boolean; newName: string; ctx: ChangeContext }): Promise<{ path: string }>
  export async function moveVaultItems(o: MoveDeps & { paths: string[]; target: string; ctx: ChangeContext }): Promise<MoveResult>
  // mkdir.ts
  /** spec 7: the parent listed on `fs` (files and folders; not found counts as empty, as in makeVaultFolder); a pairing name
   *  throws sameNameText(<the listed name>); else buildMkdir. */
  export async function makeBrowserFolder(o: { rc: RcCaller; fs: string; parent: string; name: string; protectedRemotes: string[] }): Promise<{ path: string }>
  ```
- 순서 (모든 rclone 읽기·쓰기는 `top = vaultTopFs(vaultRemote, fresh)` 하나로; 던지는 사유는 `withoutIds`):
  - `renameVaultItem`: `changeRefusal(path, ctx, 'rename')` → `name = checkName(newName, isDir)` (isDir 은 글에만) → `name` 이 옛 이름과 정확히
    같으면 아무것도 하지 않고 `{ path }` → `movesInside` 가 아니면 noServerMove → 부모 목록 (`listFs(rc, top, parent)`, 실패는 `listFailed`) 에서
    옛 이름(정확히)의 항목, 없으면 itemGone; 종류는 그 항목의 `isDir` (Ruling 7) → `sameNameTaken(목록, name, 옛 이름)` 이면 `sameNameText` →
    파일 `buildVaultMoveFile` / 폴더 `buildVaultMoveDir` + `waitJob` (실패는 `이름을 바꾸지 못했습니다: <사유>`) → `forget(부모)`, 폴더였으면
    `rc('fscache/clear')` (실패는 무시) → 새 경로. **폴더이고 `drive` 가 있고 옛·새 경로가 둘 다 `xPathOf` 로 나오면** `buildVaultMoveDir` 대신
    `drive.rename(옛 X: 경로, 새 X: 경로)` (Ruling 13; 실패는 같은 글, OS 사유는 `withoutIds`).
  - 폴더 옮기기도 같다: 폴더 항목 하나하나를, `drive` 가 있고 두 경로가 X: 에서 그대로면 `drive.rename`, 아니면 `buildVaultMoveDir`.
  - `moveVaultItems`: `moveTargetRefusal` → `movesInside` → 원래 폴더와 옮길 곳의 목록 (옮길 곳이 `directory not found` 면 targetGone) → 항목
    종류는 원래 폴더 목록에서 (없으면 null) → `moveProblems` 가 하나라도 있으면 `notMovedText` 로 던짐 (아무것도 옮기지 않음) → 하나씩 옮기다
    실패하면 거기서 멈추고 `{ moved, total, failed: { name, error } }` → 하나라도 옮겼으면 `forget(원래 폴더)`·`forget(옮길 곳)`, 폴더를 옮겼으면
    `fscache/clear` → `{ moved: total, total }`.
  - `fscache/clear` 는 rclone 의 Fs 기억(폴더 경로 → Drive ID 포함)을 버려 앱의 `gcrypt:` 목록과 다음 X: 연결이 옛 경로의 ID 를 쓰지 않게
    한다 (Ruling 2). crypt 의 `Shutdown` 은 감싼 리모트로 넘기는데 Drive·local 에는 없어 연결된 X: 는 깨지지 않는다 — 주석으로 적는다.
- [ ] **Step 1: 실패하는 시험** — 도움 함수: `fileIds()` = `<tmp>/drive/vault` 아래 모든 파일의 `statSync(p, { bigint: true }).ino` 를 정렬한
  목록; `deletes(group)` = `rc('core/stats', { group })` 의 `deletes`. fresh 는 `{ driveRemote: 'gdrive', vaultFolder: 'vault', nonce: 'mv-<n>' }`
  (시험마다 새 nonce), ctx 는 아무것도 걸리지 않는 `ChangeContext`.
  - `renames a file inside the vault: the new name is listed, the encrypted file keeps its file id and nothing is deleted` (설계의 "다시 올리지 않음·휴지통 안 거침")
  - `renames a folder with everything in it: same file ids, nothing deleted, fscache/clear called`
  - `a case-only rename works (abc.txt → ABC.txt); a name another entry has in another case is refused (같은 이름이 이미 있습니다: Photos); the same name writes nothing`
  - `renames and moves names X: shows differently ('a:b.txt' → 'c.txt', 'd?.txt' into another folder)` (Review Focus 1)
  - `moves two files and a folder into another folder: listed there, gone here, same file ids, nothing deleted, vfs/forget for both folders, fscache/clear once`
  - `nothing moves when one of three is refused (a transfer overlaps it); the text names it` (세 경로 그대로, 던진 글 `옮기지 않았습니다. 옮길 수 없는 항목: b.txt — 전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 옮겨 주세요.`) (Review Focus 3)
  - `refuses a folder into itself and a same name at the target in another case, moving nothing` (Review Focus 3)
  - `refuses when operations/fsinfo lacks DirMove or Move, calling no move` (fsinfo 만 가짜로 답하는 rc 감싸기)
  - `stops at the first failure and says how many moved` (둘째 `operations/movefile` 을 실패시키는 rc → `{ moved: 1, total: 3, failed: { name: 'b.txt', error: … } }`, 셋째는 제자리)
  - `refuses a target folder that is gone (targetGone) and an item that is gone (itemGone)`
  - `with drive set, a folder rename and a folder move go through drive.rename with the X: paths and start no sync/move; files still use operations/movefile`
    (가짜 `drive.rename` 이 받은 경로를 적고 시험 폴더에서 실제로 `renameSync` — rc 기록에 `sync/move` 없음) (Ruling 13)
  - `with drive set but a name X: shows differently (a:b), the folder goes by sync/move + fscache/clear` (Ruling 13)
  - mkdir: `makeBrowserFolder makes a folder in the parent and at the top`, `refuses a same name in another case, a file's or a folder's (같은 이름이 이미 있습니다: Photos)`
- [ ] **Step 2: 실패 확인** `npx vitest run tests/vault-move.test.ts tests/vault-mkdir.test.ts` → FAIL.
- [ ] **Step 3: 구현**.
- [ ] **Step 4: 통과 확인** — PASS, typecheck.
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

### Task 6: 바꾸기·여러 개 삭제 연결 — `types.ts`, `index.ts`

**Files:**
- Modify: `src/shared/types.ts` (`Api`), `src/main/index.ts`

**Interfaces:**
- Consumes: Task 3·5; `trashSource`, `freshNonce`, `usesTrash`, `pendingDeletes`, `deleteContext`, `vault.listFs`, `vault.forget`, `mkdirFailed`,
  `listFailed`.
- Produces (`Api`):
  ```ts
  'vault:newFolder': [{ parent: string; name: string }, { path: string }]
  'vault:rename': [{ path: string; isDir: boolean; newName: string }, { path: string }]
  'vault:move': [{ items: VaultItem[]; target: string }, MoveResult]
  'vault:listFolders': [{ dialog: string; path: string }, DirEntry[]]
  'vault:deleteCheck': [{ items: VaultItem[] }, { trash: boolean }]
  'vault:deleteMany': [{ items: VaultItem[] }, PendingDelete[]]
  ```
- index.ts 에서 정할 것:
  - `changeContext = (): ChangeContext => ({ ...deleteContext(), pendingDeletes: pendingDeletes.list() })`.
  - `freshVault(): Promise<FreshVault | null>` — `trashSource` 와 `freshNonce()` 로 만들고 `vaultTopFs` 로 한 번 확인; 무엇이든 실패하면 null
    (`folderFs` 가 평범한 문자열로 물러나는 것과 같음). 일 하나(이름 바꾸기 한 번, 옮기기 한 묶음, 새 폴더 한 번)에 하나.
  - 바꾸는 채널은 모두: `quitting` → `QUITTING`; 경로는 `isVaultPath` (아니면 `BAD_VAULT_PATH`); `protectedRemotes: await protectedNow()`.
  - `vault:newFolder`: `placeRefusal(parent, changeContext(), 'mkdir')` → `checkFolderName(name)` → `makeBrowserFolder({ fs: vaultTopFs(settings.vaultRemote, await freshVault()), … })`
    (`sameNameText` 는 그대로, 그 밖의 실패는 `mkdirFailed`) → `vault.forget(parent)` → `{ path }`.
  - `vault:rename` → `renameVaultItem`; `vault:move` → `vaultItemsOf(items)` 의 경로로 `moveVaultItems` (화면의 `isDir` 은 쓰지 않음).
    둘 다 X: 가 이 앱의 연결일 때 (`isMounted` 와 연결 글자) `drive: { letter, rename: (a, b) => originalFs.promises.rename(a, b) }`
    (`import originalFs from 'original-fs'`) 를 넘긴다 (Ruling 13).
  - `vault:listFolders`: 옮기기 창 하나(`dialog`: 64자 이하 문자열)에 새 연결 문자열 하나 — `let browserDialog: { id: string; top: Promise<string> }
    | undefined`, 다른 id 가 오면 새로 만든다 (창은 한 번에 하나). `vault.listFs(rc, top, path, true)`, 실패는 `listFailed`.
  - `vault:deleteCheck`: `vaultItemsOf` → `manyDeleteProblems` 가 있으면 `notDeletedText` 로 던짐 → `{ trash: await usesTrash(rc, settings.driveRemote) }`.
  - `vault:deleteMany`: 같은 확인을 다시 (창이 열린 사이 바뀌었을 수 있음) → 기다림 없이 항목마다 `pendingDeletes.add({ path, name: <마지막
    조각>, isDir })` (전부 아니면 하나도) → `pendingDeletes.list()`.
  - `appLog`: `보관함 새 폴더: <경로>`, `보관함 이름 바꿈: <옛 경로> → <새 이름>`, `보관함 옮김: <n>개 → <옮길 곳 또는 (맨 위)>` (멈췄으면
    `, <m>개에서 멈춤`), `보관함 여러 개 삭제 예정: <n>개`.
  - `QUIET_CHANNELS` 에 `vault:listFolders`.
- [ ] **Step 1: 구현** (연결만 — 동작은 Task 3·5 시험과 Task 13 에서 본다).
- [ ] **Step 2: 확인** — `npm run typecheck`, `npx electron-vite build`, `npx vitest run tests/vault-*.test.ts tests/commands.test.ts` PASS.
- [ ] **Step 3: 진행자가 기록 (implementer: no git)**

### Task 7: 열기·올리기 창·우클릭 메뉴 — `vault/open.ts`, `index.ts`

**Files:**
- Create: `src/main/vault/open.ts`
- Modify: `src/shared/types.ts` (`MenuChoice`, `Api`), `src/main/index.ts`
- Test: `tests/vault-open.test.ts`

**Interfaces:**
- Consumes: `isExecutableName`, `xPathOf` (Task 1); `checkLocalPaths`, `QUITTING`.
- Produces:
  ```ts
  // open.ts
  export const OPEN_TEXT = {
    executable: '실행 파일은 앱에서 열지 않습니다. 내려받거나 탐색기의 X: 에서 열어 주세요.',
    notConnected: 'X: 가 연결되어 있지 않아 열 수 없습니다. 내려받기를 쓰거나 위에서 X: 를 연결해 주세요.',
    nameDiffers: '이 이름은 X: 에서 다르게 보여 앱에서 열 수 없습니다. 내려받기를 써 주세요.'
  } as const
  export const openFailed = (why: string): string => `열지 못했습니다: ${why}`
  /** spec 3, in this order: an executable name, X: not this app's mount, a path X: shows differently; else its X: path. */
  export function openTarget(o: { path: string; mounted: boolean; mountPoint: string }): { xPath: string } | { refused: string }
  // shared/types.ts
  export type MenuChoice = { id: string; label: string; enabled: boolean }
  'vault:open': [{ path: string }, void]
  'vault:pickUpload': [{ kind: 'files' | 'folders'; vaultFolder: string }, { count: number; state: TransferState } | null]
  'vault:menu': [{ items: MenuChoice[]; x?: number; y?: number }, string | null]
  ```
- index.ts 에서 정할 것:
  - `vault:open`: 맨 위가 아닌 보관함 경로 → `mounted = await vault.isMounted(rc, settings.mountPoint)` (실패는 false) → `openTarget` → 거절이면 그
    글로 던짐 → `const why = await shell.openPath(xPath)`; `why` 가 있으면 `openFailed(why)`.
  - `enqueueUploadChecked(localPaths: unknown, vaultFolder: unknown): { count: number; state: TransferState }` — 지금 `transfer:enqueueUpload`
    처리기의 몸 (`quitting`, `checkLocalPaths`, `isVaultPath`, `transferQueue.enqueueUpload`) 을 뺀 것; 그 처리기는 이것의 `state` 를 돌려준다
    (동작 그대로).
  - `vault:pickUpload`: `quitting`·경로를 먼저 → `dialog.showOpenDialog(win!, { title: files ? '올릴 파일 고르기' : '올릴 폴더 고르기',
    properties: files ? ['openFile', 'multiSelections'] : ['openDirectory', 'multiSelections'] })` → 닫으면 null → `enqueueUploadChecked(filePaths,
    vaultFolder)` (창이 열린 사이 끄기 시작했으면 `QUITTING`; 드라이브 맨 위도 거기서 거절 — 끌어다 놓기와 같은 길).
  - `vault:menu`: 항목 1~12개, `id`·`label` 은 문자열 (40·60자 이하), `enabled` 는 boolean — 아니면 null. `Menu.buildFromTemplate(items.map(i =>
    ({ label: i.label, enabled: i.enabled, click: () => done(i.id) })))`, `menu.popup({ window: win, x, y, callback: () => setTimeout(() =>
    done(null), 50) })` — `x`·`y` 는 유한한 수일 때만 (반올림). 처음 `done` 만 쓴다 (click 이 닫힘 콜백 뒤에 오는 플랫폼이 있다). 주 창이 없으면 null.
  - `QUIET_CHANNELS` 에 `vault:menu`.
- [ ] **Step 1: 실패하는 시험** — `openTarget`:
  - `an executable is refused first, even with X: away` (`'도구/SETUP.EXE'`, mounted false → `OPEN_TEXT.executable`) (Review Focus 5)
  - `X: not this app's mount → notConnected` (Review Focus 5)
  - `a name or a parent folder X: shows differently → nameDiffers` (`'a:b.txt'`, `'x?/a.txt'`, `'con.txt'`) (Review Focus 1)
  - `otherwise the X: path with the configured letter` (mountPoint `'Y:'` → `'Y:\\문서\\a.txt'`)
- [ ] **Step 2: 실패 확인** `npx vitest run tests/vault-open.test.ts` → FAIL.
- [ ] **Step 3: 구현** — open.ts, 타입, index.ts 연결 (위 목록).
- [ ] **Step 4: 확인** — 시험 PASS, `npx vitest run tests/transfer-batches.test.ts`, typecheck, `npx electron-vite build`.
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

### Task 8: 썸네일 일정 — `vault/thumbnails.ts`

**Files:**
- Create: `src/main/vault/thumbnails.ts`
- Modify: `src/shared/types.ts` (`ThumbItem`, `ThumbResult`)
- Test: `tests/vault-thumbnails.test.ts`

**Interfaces:**
- Consumes: `THUMB_SMALL_CSS`, `THUMB_LARGE_CSS`, `thumbKind` (Task 1).
- Produces:
  ```ts
  // shared/types.ts
  export type ThumbItem = { path: string; size: number; modTime: string }
  export type ThumbResult = ThumbItem & { folder: string; url: string | null }
  // thumbnails.ts — no Electron in this module
  export const THUMB_CONCURRENCY = 2
  export const THUMB_GIVE_UP_MS = 15_000
  export const THUMB_CACHE = { small: 4000, large: 100 } as const
  export type ThumbSize = 'small' | 'large'
  /** css (32 / 256) × scale, scale clamped to 1…4 (not finite → 1), rounded. */
  export function thumbPx(size: ThumbSize, scale: number): number
  export type ThumbMaker = {
    /** Windows' thumbnail of `xPath` at `px` on worker `slot` (0 or 1): a PNG data URL, or null when it has none. Rejects when the worker died. */
    make(slot: number, xPath: string, px: number): Promise<string | null>
    /** `slot` was given up on: its worker is replaced; a late answer from it is never used. */
    reset(slot: number): void
  }
  export type ThumbDeps = {
    maker: ThumbMaker
    xPath: (vaultPath: string) => string | null
    /** X: is this app's mount right now. */
    usable: () => boolean
    /** A small one made for the folder on display (not those want() answered itself). */
    onMade: (r: ThumbResult) => void
    giveUpMs?: number
    cache?: { small: number; large: number }
  }
  export class ThumbnailService {
    constructor(deps: ThumbDeps)
    /** The rows in view (spec 1): answers from memory, and null for what can have none, at once; the rest replace the waiting small requests and come through onMade. */
    want(folder: string, scale: number, items: readonly ThumbItem[]): ThumbResult[]
    /** The hover preview's: made before any small one; a newer call answers the waiting older one with null. */
    large(folder: string, scale: number, item: ThumbItem): Promise<string | null>
    /** X: went away or the app quits: what waits is dropped (a waiting large one answered null). */
    dropAll(): void
  }
  ```
- 규칙:
  - 그림·동영상이 아니거나 (`thumbKind`) `xPath` 가 null 이면 곧바로 null, 만들지 않는다. `usable()` 이 거짓이면 `want` 는 `[]`, `large` 는 null,
    만들지 않는다; 일을 시작할 때마다 다시 보고 거짓이면 기다리던 것을 버린다.
  - 다른 `folder` 의 `want`·`large` 가 오면 기다리던 것(작은 것·큰 것)을 모두 버린다 (큰 것은 null). 돌던 것은 끝나면 기억만 한다.
  - `want` 는 기다리는 작은 요청을 이번 목록 중 기억에 없는 것으로 바꾼다 (Ruling 10; 같은 키가 돌고 있으면 다시 넣지 않음). 큰 것은 기다리는
    것 하나뿐, 칸이 비면 큰 것부터.
  - 동시에 `THUMB_CONCURRENCY` 개, 칸(slot)마다 하나. `giveUpMs` 안에 답이 없으면 null, `maker.reset(slot)`, 다음 일 시작; 그 칸의 늦은 답은 버린다.
  - 기억 (Ruling 9): 크기별 LRU (`THUMB_CACHE`), 키 `px|path|size|modTime`. 윈도우가 "없음"(null) 이라 한 것도 기억; 포기·일꾼 죽음(reject)·
    `usable()` 이 거짓일 때 온 답은 기억하지 않는다.
  - `onMade` 는 그때 보이는 폴더의 작은 것만 (폴더가 바뀐 뒤 온 답은 기억만).
- [ ] **Step 1: 실패하는 시험** (가짜 maker — 부를 때마다 밖에서 풀 수 있는 promise; `vi.useFakeTimers()`):
  - `thumbPx: ('small', 1.5) → 48, ('large', 2) → 512, ('small', NaN) → 32, ('large', 10) → 1024`
  - `answers what is not a picture or video, or whose X: path is null, with null at once and never makes it` (Review Focus 1)
  - `makes at most two at a time, in the order asked` (Review Focus 2)
  - `a hover request is made before the waiting small ones, at 256 × scale`
  - `a newer hover request answers the waiting older one with null`
  - `want() keeps only what it names: a waiting item not named again is never made` (Review Focus 2)
  - `a want for another folder drops the old folder's waiting requests (the hover one gets null); what was running is remembered but not sent` (Review Focus 2)
  - `gives up after 15 s: null, the slot reset, the next started; the late answer is ignored`
  - `answers from memory when path, size and modTime match; another modTime or scale makes it again`
  - `remembers Windows' "none" but not a give-up, a dead worker or an answer that came while X: was away`
  - `nothing is made while X: is not usable; when it goes away what waits is dropped` (Review Focus 5)
  - `memory keeps the most recently used` (`cache: { small: 2, large: 1 }`)
  - `dropAll answers the waiting hover with null and starts nothing new`
- [ ] **Step 2: 실패 확인** `npx vitest run tests/vault-thumbnails.test.ts` → FAIL.
- [ ] **Step 3: 구현**.
- [ ] **Step 4: 통과 확인** — PASS, typecheck.
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

### Task 9: 썸네일 일꾼 창과 연결

**Files:**
- Create: `src/shared/thumbContract.ts`, `src/preload/thumbWorker.ts`, `src/main/thumbWorkers.ts`
- Modify: `src/preload/index.ts`, `src/shared/types.ts` (`Api`, `Events`), `src/main/index.ts`
- Test: `tests/thumb-worker.test.ts`

**Interfaces:**
- Consumes: Task 8 (`ThumbnailService`, `ThumbMaker`), Task 1 (`xPathOf`).
- Produces:
  ```ts
  // shared/thumbContract.ts
  export const THUMB_WORKER_ARG = '--cloudvault-thumb-worker'
  export const THUMB_MAKE = 'thumb:make'
  export const THUMB_MADE = 'thumb:made'
  export type ThumbJob = { id: number; path: string; px: number }
  export type ThumbDone = { id: number; url: string | null }
  // preload/thumbWorker.ts — only `import type` from 'electron' (the test passes fakes)
  export function runThumbWorker(deps: {
    ipcRenderer: { on(channel: string, listener: (e: unknown, job: ThumbJob) => void): unknown; send(channel: string, done: ThumbDone): void }
    nativeImage: { createThumbnailFromPath(path: string, size: { width: number; height: number }): Promise<{ isEmpty(): boolean; toDataURL(): string }> }
  }): void
  // main/thumbWorkers.ts
  export const THUMB_IDLE_MS = 60_000
  export function createThumbWorkers(o: { preload: string; idleMs?: number }): ThumbMaker & { closeAll(): void }
  // Api / Events
  'vault:wantThumbnails': [{ folder: string; scale: number; items: ThumbItem[] }, ThumbResult[]]
  'vault:largeThumbnail': [{ folder: string; scale: number; item: ThumbItem }, string | null]
  'vault:thumbnail': ThumbResult   // Events — to the main window only
  ```
- 정할 것:
  - preload `index.ts`: `process.argv.includes(THUMB_WORKER_ARG)` 이면 `runThumbWorker({ ipcRenderer, nativeImage })` 만 하고 `api` 를 내놓지
    않는다; 아니면 지금 그대로.
  - `runThumbWorker`: `THUMB_MAKE` 마다 `createThumbnailFromPath(job.path, { width: job.px, height: job.px })` → 빈 그림이면 null, 아니면
    `toDataURL()`; 실패도 null; `send(THUMB_MADE, { id, url })`. (실측: 이 호출은 동기라 이 렌더러의 스레드를 멈춘다 — 그래서 여기서만, Ruling 1.)
  - `createThumbWorkers`: 칸마다 처음 필요할 때 숨은 창 `new BrowserWindow({ show: false, skipTaskbar: true, focusable: false,
    paintWhenInitiallyHidden: false, webPreferences: { preload: o.preload, partition: 'cv-thumbs', contextIsolation: true, nodeIntegration: false,
    sandbox: false, backgroundThrottling: false, additionalArguments: [THUMB_WORKER_ARG] } })` (따로 된 세션이라 주 창과 렌더러 프로세스를
    나누지 않는다); 새 창·이동은 막고 `loadURL('data:text/html,<!doctype html><title>thumbs</title>')` 의 `did-finish-load` 뒤에 첫 일.
    `ipcMain.on(THUMB_MADE)` 하나로 받아 `e.sender` 가 그 칸의 창이고 id 가 기다리는 것일 때만 쓴다. `render-process-gone` → 그 칸의 일을
    reject 하고 창을 버림. `reset(slot)` → `webContents.forcefullyCrashRenderer()` 뒤 `destroy()`. 일 없이 `idleMs` 지나면 그 칸의 창을 닫는다.
    `closeAll()`.
  - index.ts: `boot()` 에서 `xdrive` 다음에 `thumbWorkers = createThumbWorkers({ preload: path.join(__dirname, '../preload/index.js') })`,
    `thumbs = new ThumbnailService({ maker: thumbWorkers, xPath: (p) => xPathOf(settings.mountPoint, p), usable: () => xdrive.state.mounted,
    onMade: (r) => send('vault:thumbnail', r) })`; `send()` 는 `'vault:thumbnail'` 을 주 창에만. `xdrive` 의 `update` 에서 `!mounted` 면
    `thumbs.dropAll()`. `vault:unmount` 는 `vault.unmount` 앞에서, `shutdown()` 은 맨 앞에서 `thumbs?.dropAll(); thumbWorkers?.closeAll()`.
  - 채널: `folder` 는 보관함 경로; `items` 는 앞의 200개까지, 항목마다 맨 위가 아닌 보관함 경로·유한한 0 이상 `size`·64자 이하 `modTime` 인
    것만. `QUIET_CHANNELS` 에 두 채널.
- [ ] **Step 1: 실패하는 시험** (`tests/thumb-worker.test.ts`, 가짜 ipcRenderer·nativeImage):
  - `answers a job with Windows' thumbnail as a PNG data URL at px × px`
  - `answers null when Windows has none (it rejects) or the image is empty`
  - `answers overlapping jobs each by its own id`
- [ ] **Step 2: 실패 확인** `npx vitest run tests/thumb-worker.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 위 목록 (일꾼 창의 실제 동작은 Task 13).
- [ ] **Step 4: 확인** — 시험 PASS, typecheck, `npx electron-vite build` (preload 출력은 `out/preload/index.js` 하나 그대로).
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

## 3부 — 화면

### Task 10: 대화 창들 — 새 폴더 칸, 이름 바꾸기, 옮기기, 여러 개 삭제

**Files:**
- Create: `src/renderer/src/FolderTreeView.tsx`, `src/renderer/src/screens/BrowserDialogs.tsx`, `src/renderer/src/screens/browserView.ts`
- Modify: `src/renderer/src/folderTree.ts` (`PickRow`, `rowsWithRoot`), `src/renderer/src/PickerWindow.tsx` (나무를 `FolderTreeView` 로 — 그리는
  것·키·흐름은 그대로), `src/renderer/src/screens/vaultView.ts` (`manyDeleteDialog`), `src/renderer/src/styles.css`
- Test: `tests/folder-tree.test.ts`, `tests/browser-view.test.ts` (새로), `tests/vault-view.test.ts`

**Interfaces:**
- Consumes: Task 6 채널, `useFolderTree`, `ROOT_LABEL`·`NO_SUBFOLDERS` (pickerView), `Modal`, `deleteNotes`.
- Produces:
  ```ts
  // folderTree.ts
  export type PickRow = { kind: 'root'; key: string; depth: number } | TreeRow
  /** The root row (depth 0), then the opened tree one level deeper. */
  export function rowsWithRoot(nodes: ReadonlyMap<string, NodeState>, expanded: ReadonlySet<string>): PickRow[]
  // FolderTreeView.tsx — PickerWindow's tree moved here: rows, ↑↓←→, the chosen row kept in view and focused
  export function FolderTreeView(p: { tree: FolderTree; selected: string; onPick: (path: string) => void; label: string; className?: string; rowHeight?: number /* 30 */ }): JSX.Element
  // browserView.ts
  export const RENAME_TITLE = '이름 바꾸기'
  export const MOVE_TITLE = '옮길 곳 고르기'
  export const NEW_FOLDER_NAME = '새 폴더'
  /** What the rename box selects first: a file's name up to its last '.', when that is not the first character; else all. */
  export function stemRange(name: string, isDir: boolean): [number, number]
  /** '‘<folder | 보관함 맨 위>’로 n개를 옮깁니다.' (formatCount). */
  export function moveLine(folder: string, count: number): string
  // vaultView.ts
  export function manyDeleteDialog(count: number, trash: boolean, megaConnected: boolean): { title: string; lines: string[] }
  // BrowserDialogs.tsx
  export function NewFolderBox(p: { parent: string; onMade: (path: string) => void; onClose: () => void }): JSX.Element
  export function RenameDialog(p: { entry: DirEntry; onRenamed: (path: string) => void; onClose: () => void }): JSX.Element
  export function MoveDialog(p: { items: DirEntry[]; onMoved: (r: MoveResult) => void; onClose: () => void }): JSX.Element
  export function ManyDeleteDialog(p: { items: DirEntry[]; trash: boolean; megaConnected: boolean; onScheduled: (pending: PendingDelete[]) => void; onClose: () => void }): JSX.Element
  ```
- 모습과 흐름 (설계 7~10절):
  - `NewFolderBox`: 목록 위 한 줄 — 이름 칸 (처음 `새 폴더`, 전부 선택, 초점) + [만들기] [취소]; Enter = 만들기, Esc = 닫기;
    `vault:newFolder { parent, name }` → `onMade(path)`; 실패 글은 칸 아래, 칸은 열린 채.
  - `RenameDialog`: `Modal` 제목 `이름 바꾸기`, 이름 칸 (지금 이름, 처음 선택 `stemRange`), [바꾸기] (form 제출) [취소]; 다듬은 이름이 그대로면
    그냥 닫기; 아니면 `vault:rename { path, isDir, newName }` → `onRenamed(path)`; 실패 글은 창 안.
  - `MoveDialog`: `Modal` 제목 `옮길 곳 고르기`; 열 때마다 `crypto.randomUUID()` 하나를 `dialog` 로 `useFolderTree(p => call('vault:listFolders',
    { dialog, path: p }))`, 처음 `expandTo('')`·고른 곳 `''`; `FolderTreeView` (`className="move-tree"`, `label` = 제목); `moveLine(고른 곳, n)`;
    [여기로 옮기기] [취소]. `vault:move { items, target }` 가 던지면 그 글을 창에 (아무것도 옮기지 않았음), 답이 오면 `onMoved(r)`. 새 폴더 단추 없음.
  - `ManyDeleteDialog`: `manyDeleteDialog(n, trash, mega)` 의 제목·줄, [지우기] (danger) [취소] (`data-autofocus`); `vault:deleteMany` →
    `onScheduled` → 닫기; 실패 글은 창 안; `DeleteDialog` 처럼 일하는 동안 닫히지 않는다.
  - `PickerWindow`: `renderRow`·`onTreeKey`·고른 줄 보이기/초점 효과·`rows` 를 `FolderTreeView` 로 옮기고 `<FolderTreeView tree={tree}
    selected={selected} onPick={pick} label={PICKER_TITLE} className="pw-tree" />` 로 쓴다. `pick`·`userPicked`·새 폴더·시작 걸음은 그대로.
  - CSS: `FolderTreeView` 바깥 상자에 `tree-view` class; `.pw-tree .tree-row…` 규칙의 선택자를 `.tree-view .tree-row…` 로 (올릴 곳 창은 모양
    그대로); `.move-tree { height: 320px }`; `.browser-new` (새 폴더 줄).
- [ ] **Step 1: 실패하는 시험**
  - folder-tree: `rowsWithRoot puts the root first and the opened tree one level deeper`
  - browser-view: `stemRange('사진.jpg', false) → [0, 2]`, `('archive.tar.gz', false) → [0, 11]`, `('.gitignore', false) → [0, 10]`,
    `('noext', false) → [0, 5]`, `('폴더.v2', true) → [0, 5]`; `moveLine('', 3) === '‘보관함 맨 위’로 3개를 옮깁니다.'`,
    `moveLine('사진/2024', 1200) === '‘사진/2024’로 1,200개를 옮깁니다.'`
  - vault-view: `manyDeleteDialog(3, true, true)` → `{ title: '3개 항목을 삭제할까요?', lines: [TRASH_NOTE, MEGA_NOTE] }`;
    `(1200, false, false)` → title `'1,200개 항목을 삭제할까요?'`, lines `[NO_TRASH_NOTE]`
- [ ] **Step 2: 실패 확인** `npx vitest run tests/folder-tree.test.ts tests/browser-view.test.ts tests/vault-view.test.ts` → FAIL.
- [ ] **Step 3: 구현**.
- [ ] **Step 4: 확인** — 시험 PASS (`tests/picker-view.test.ts` 도), typecheck, `npx electron-vite build`. 올릴 곳 창은 화면 시험이 없으므로 보고에
  '그리는 것 그대로' 를 어떻게 확인했는지 적는다 (옮기기 전후 코드 대조).
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

### Task 11: 목록 — 고르기, 단추 줄, 우클릭, 키, 열기, 올리기, 여러 개 받기·지우기

**Files:**
- Modify: `src/renderer/src/screens/VaultScreen.tsx` (`Browser` 만), `src/renderer/src/screens/browserView.ts`, `src/renderer/src/styles.css`
- Test: `tests/browser-view.test.ts`

**Interfaces:**
- Consumes: Task 2 (전부), Task 6·7 채널, Task 10 (대화 창들).
- Produces (browserView.ts):
  ```ts
  /** 'a.jpg', or 'a.jpg 외 2개'. */
  export function itemsLabel(names: readonly string[]): string
  /** 'n개 고름' (formatCount). */
  export function pickedLine(count: number): string
  /** spec 9: 'n개 중 m개를 옮겼습니다. 옮기지 못한 것: <이름> — <사유>'. */
  export function partialMoveLine(r: Required<MoveResult>): string
  ```
- `Browser` 에서 정할 것 (설계 2~6·10절):
  - 고르기 상태: `path` 가 바뀌면 `NO_SELECTION`; 보이는 목록 (`entries`, 삭제 예정을 뺀 것) 의 경로 순서가 바뀔 때마다 `keepListed`.
  - 줄: 바깥 `div.browser-row` 가 `role="option"`·`aria-selected`, 고르면 `is-selected`; 누름 → `clickSelect` (Ctrl = `ctrlKey || metaKey`);
    더블클릭 → 열기; 우클릭 → `contextSelect` 뒤 메뉴. 폴더 이름은 더는 단추가 아니다 (한 번 = 고름, 두 번 = 들어감 — Ruling 3). 줄의
    [내려받기]·[삭제] 는 그대로, 그 칸의 누름·더블클릭은 줄로 올라가지 않는다.
  - 목록 상자 (`.browser-body`): `tabIndex={0}`, `role="listbox"`, `aria-multiselectable`; `onKeyDown` → `keyAction` (`selectAll` 은 기본 동작을
    막음); 줄이 아닌 곳을 누르면 고르기를 풀고, 줄이 아닌 곳의 우클릭은 `menuFor(null)`.
  - 메뉴: `call('vault:menu', { items: menuFor(…), x: Math.round(e.clientX), y: Math.round(e.clientY) })`; `올리기 ▾` 는 `uploadMenu()` 를 단추의
    왼쪽 아래 (`getBoundingClientRect`) 에. 고른 id 를 아래 일로.
  - 일: `open` — 폴더는 `setPath`, 파일은 `vault:open` (실패 글은 목록 아래 `ErrorText`, 다음 열기·폴더 이동에서 지움); `download` — 지금의
    `startDownload` 를 여러 개로 (`items` 전부, 이름 글은 `itemsLabel`, 줄의 바쁨 표시는 하나일 때만); `rename`·`move` — Task 10 창; `delete` —
    하나면 지금의 `startDelete` (파일은 바로 삭제 예정, 폴더는 `DeleteDialog`), 둘 이상이면 `vault:deleteCheck` → `ManyDeleteDialog` (던진 글은
    `addDeleteError`); `newFolder` — `NewFolderBox`; `uploadFiles`/`uploadFolders` — `vault:pickUpload { kind, vaultFolder: path }` → null 이면
    아무것도, 아니면 `setTransfers(state)` + 끌어다 놓기와 같은 `upload` 글 (`queued`/`error`), 기다리는 동안 `올리기 ▾` 를 막는다.
  - 단추 줄 (머리 줄): 늘 `올리기 ▾`, `새 폴더`, 지금의 `n개 항목`·`새로 고침`·[휴지통 보기]; 고른 것이 있으면 `pickedLine(n)`, `내려받기`,
    `옮기기`, `삭제`.
  - 끝난 뒤: 새 폴더·이름 바꾸기 → `await load(path, true)` 뒤 `pickOnly(새 경로)`; 옮기기 → `await load(path, true)`, `NO_SELECTION`, `failed`
    면 `partialMoveLine` 을 목록 아래 오류 줄로 (Ruling 11); 여러 개 삭제 → `applyPending`.
  - CSS: `.browser-row.is-selected` (올릴 곳 창의 고른 줄과 같은 `--accent-bg`/`--accent-text`), 목록 상자의 `:focus-visible` 테두리.
- [ ] **Step 1: 실패하는 시험** — `itemsLabel(['a.jpg']) === 'a.jpg'`, `itemsLabel(['a.jpg','b','c']) === 'a.jpg 외 2개'`,
  `pickedLine(1200) === '1,200개 고름'`, `partialMoveLine({ moved: 2, total: 5, failed: { name: 'c.txt', error: '없음' } }) ===
  '5개 중 2개를 옮겼습니다. 옮기지 못한 것: c.txt — 없음'`.
- [ ] **Step 2: 실패 확인** `npx vitest run tests/browser-view.test.ts` → FAIL.
- [ ] **Step 3: 구현**.
- [ ] **Step 4: 확인** — `npx vitest run tests/browser-*.test.ts tests/vault-view.test.ts` PASS, typecheck, `npx electron-vite build`.
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

### Task 12: 썸네일과 마우스 올림 미리 보기

**Files:**
- Create: `src/renderer/src/listRange.ts`, `src/renderer/src/screens/useThumbnails.ts`
- Modify: `src/renderer/src/ui.tsx` (`VirtualList` 의 `onRangeChange`), `src/renderer/src/screens/VaultScreen.tsx` (`Browser` 의 줄 아이콘 칸·미리
  보기), `src/renderer/src/screens/browserView.ts`, `src/renderer/src/styles.css`
- Test: `tests/list-range.test.ts`, `tests/browser-view.test.ts`

**Interfaces:**
- Consumes: Task 1 (`thumbKind`, `showsOnX`, `THUMB_LARGE_CSS`), Task 9 채널·이벤트.
- Produces:
  ```ts
  // listRange.ts
  /** The rows in view, without overscan: [first, last) within 0…count. */
  export function visibleRange(scrollTop: number, viewHeight: number, rowHeight: number, count: number): [number, number]
  // ui.tsx — VirtualList gains `onRangeChange?: (first: number, last: number) => void`, called when visibleRange changes (kept in a ref)
  // browserView.ts
  export const HOVER_MS = 400
  export const THUMB_WANT_DELAY_MS = 150
  export const thumbKey = (e: { path: string; size: number; modTime: string }): string => `${e.path}\n${e.size}\n${e.modTime}`
  /** The visible entries to ask a small thumbnail for: files thumbKind knows, that show on X:, not yet answered (by thumbKey). */
  export function thumbWants(visible: readonly DirEntry[], known: ReadonlyMap<string, string | null>): ThumbItem[]
  /** Where the preview box (`box` px square, default THUMB_LARGE_CSS + 8) goes: 16 px right of and below the cursor, flipped left / up when it would leave the window, never nearer than 8 px to an edge. */
  export function previewPlace(cursor: { x: number; y: number }, view: { width: number; height: number }, box?: number): { left: number; top: number }
  // useThumbnails.ts
  export function useThumbnails(o: { folder: string; visible: readonly DirEntry[]; enabled: boolean }): { small: ReadonlyMap<string, string | null>; large: (entry: DirEntry) => Promise<string | null> }
  ```
- 정할 것 (설계 1절):
  - `useThumbnails`: `enabled` = 화면이 보이고 `xdrive?.mounted`. 폴더가 바뀌거나 `enabled` 가 꺼지면 지도를 비우고 `vault:wantThumbnails
    { folder, scale, items: [] }` (기다리던 것 버리기). 보이는 줄이 바뀌면 `THUMB_WANT_DELAY_MS` 뒤 `thumbWants` 를 보낸다 (`scale =
    devicePixelRatio`); 곧바로 온 답과 `vault:thumbnail` 이벤트 (지금 폴더의 것) 를 `thumbKey` 로 넣는다. `large` 는 `vault:largeThumbnail`.
  - 줄: 아이콘 칸 `.browser-icon` (32×32) — 작은 썸네일이 있으면 `<img className="browser-thumb" alt="" draggable={false} />` (`object-fit:
    contain`), 없으면 지금 아이콘. 줄 높이 38 px 그대로. 보이는 줄은 `VirtualList` 의 `onRangeChange` 로.
  - 미리 보기: 작은 썸네일이 있는 줄 위에 마우스가 `HOVER_MS` 머물면 `large` 를 묻고, 답이 왔을 때 아직 그 줄 위면 `position: fixed` 상자
    (`previewPlace`, 그림 최대 256×256 CSS px, `pointer-events: none`) 를 띄운다. 줄을 떠나거나, 목록을 굴리거나 (`.browser-body` 의
    `onScrollCapture`), 키를 누르거나 (window `keydown`), 메뉴를 열거나, 폴더가 바뀌면 숨긴다.
- [ ] **Step 1: 실패하는 시험**
  - list-range: `(0, 380, 38, 100) → [0, 10]`, `(57, 380, 38, 100) → [1, 12]`, `(0, 0, 38, 100) → [0, 0]`, `(5000, 380, 38, 20) → [20, 20]` (Review Focus 2)
  - browser-view: `thumbWants asks only for picture and video files that show on X:, never folders, and not for ones already answered` (Review Focus 1·2);
    `previewPlace`: 자리가 있으면 오른쪽 아래, 오른쪽 끝에서는 왼쪽으로, 아래 끝에서는 위로, 왼쪽·위 8 px 밖으로는 안 나감
- [ ] **Step 2: 실패 확인** `npx vitest run tests/list-range.test.ts tests/browser-view.test.ts` → FAIL.
- [ ] **Step 3: 구현**.
- [ ] **Step 4: 확인** — 시험 PASS, typecheck, `npx electron-vite build`.
- [ ] **Step 5: 진행자가 기록 (implementer: no git)**

## 4부 — 진행자

### Task 13: 시험용 프로필(Y:)로 끝까지 확인 (진행자)

과제 실행자가 아니라 **진행자**가 한다 (앱 실행). 도구: 지난 기능들의 `sandbox-tools\` (`cdp.mjs`, `watch.mjs` 등).

- [ ] **Step 1: 빌드** — `npx electron-vite build` 후 `npx electron-builder --win --dir --config.directories.output=C:\Users\pllop\dev\cloudvault-dist\v9-sandbox`
  (D: 에 쓰지 않음).
- [ ] **Step 2: 시험 프로필** — `C:\Users\pllop\dev\cvsb9`: 시험용 rclone.conf (로컬 alias `gdrive` + `gcrypt`), `settings.json`
  `{"recoveryKitSaved": true, "mountPoint": "Y:"}`, 환경 `RCLONE_CONFIG`·`RCLONE_CACHE_DIR`, 인자 `--user-data-dir=C:\Users\pllop\dev\cvsb9\profile
  --remote-debugging-port=19333`. 실제 `%APPDATA%\cloudvault` 파일 시각이 그대로인지 앞뒤로 확인.
- [ ] **Step 3: 시험 자료** — 시험 보관함에: `사진` (jpg·png·gif·webp, 되면 heic), `영상` (작은 mp4·mkv·mov — ffmpeg 가 있으면 `testsrc` 로),
  `많은 사진` (그림 300개 + 동영상 30개), `이상한 이름` (`a:b.jpg`, `메모.txt.`, `con.txt`, 폴더 `x?` 안의 `c.jpg`), `도구\setup.exe`, 문서
  `메모.txt`.
- [ ] **Step 4: 확인** (Y: 연결):
  - 작은 썸네일 (그림·mp4·mkv), 0.4초 뒤 큰 것; 줄을 떠남·굴림·키에 사라짐; 폴더·다른 파일·`이상한 이름` 은 아이콘.
  - `많은 사진` 을 처음 열고 30초 동안 cdp 로 `vault:mountState` 왕복을 잰다 — 최대 500 ms 아래 (주 프로세스가 멈추지 않음); 곧바로 다른 폴더로
    가면 그 폴더 것을 더 만들지 않음; 1분 쉬면 일꾼 창 프로세스가 사라짐 (`tasklist`); 일꾼 창은 작업 표시줄·Alt+Tab 에 없음.
  - 열기: `메모.txt` 가 Y:\ 경로로 열리고 고쳐 저장하면 전송 창의 X: 구역에 보임; `setup.exe` 더블클릭·Enter → 실행 파일 글, 메뉴의 `열기` 흐림;
    `a:b.jpg` → 이름 글. Y: 끊기 → 아이콘만, 열기 → X: 글; 다시 연결 → 썸네일이 돌아옴.
  - 고르기 (클릭·Ctrl·Shift·Ctrl+A·Esc, 폴더를 바꾸면 풀림), `n개 고름`, 우클릭 메뉴 세 가지, F2·Delete·Enter.
  - 새 폴더 (같은 이름 다른 대소문자 거절), 이름 바꾸기 (파일은 확장자 앞까지 선택, `abc.txt` → `ABC.txt`), 옮기기 (자기 안·같은 곳·같은 이름
    거절, 3개 중 하나가 도는 올리기와 겹치면 아무것도 안 옮김), 지운 폴더 (삭제 예정이 끝난 것) 가 옮길 곳 나무에 안 보임.
  - 여러 개 내려받기 (받을 폴더를 한 번), 여러 개 삭제 (확인 창 → 항목마다 되돌리기; 하나가 전송과 겹치면 `삭제하지 않았습니다…`).
  - `올리기 ▾` → `파일…`/`폴더…` → 지금 폴더로, 끌어다 놓기와 같은 글; 창을 닫으면 아무것도 없음.
  - 올릴 곳 고르기 창 (Task 10 의 나무 빼내기): 시험 inbox 에 목록 파일을 쓰고 `--upload-list` 로 — 펼치기·키·새 폴더·여기에 올리기가 전과 같음.
- [ ] **Step 5: 폴더 ID 기억 확인 (Ruling 13, 그다음 Ruling 2)** — (가) Y: 연결 중 앱에서 폴더 `A` → `A_old` (X: 쪽 rename 길) → 탐색기의 Y:
  에서 새 폴더 `A` 를 만들고 파일 하나 복사 → 새 `A` 에만 들어가고 `A_old` 는 그대로여야 한다; 앱 기록에 `sync/move` 가 없고 Drive 대역 폴더의
  파일 번호(ino)가 그대로 (서버 쪽 옮기기). (나) 아래는 이름이 Y: 에서 바뀌는 폴더(`a:b`)로 `sync/move` 길을 볼 때 —
  Y: 연결 중 앱에서 폴더 `A` → `B` 로 이름 바꿈 → 탐색기의 Y: 에서 새 폴더 `A` 를 만들고 파일 하나
  복사 → 그 파일이 어느 폴더로 올라갔는지 앱에서 확인 → 앱에서 Y: 를 끊었다 다시 연결 → 같은 일을 다시 해 새 `A` 에 들어가는지. 결과를 HANDOFF
  의 남는 한계에 (재현되지 않으면 Ruling 2 의 한계 글을 뺀다).
- [ ] **Step 6: 치우기** — 시험 프로필·`v9-sandbox`. 시험용 사본이 남긴 'Electron Notification Activator' CLSID 가 있으면 **사용자에게 묻고**
  지운다.
- [ ] **Step 7: 기록** (진행자) — 결과를 기록·HANDOFF 초안에.

### Task 14: 전체 검토, 빌드, 설치, 사용자와 함께 (진행자)

- [ ] **Step 1: 전체 검토** — 가지 전체를 새 검토자에게 (이 계획·설계서·diff). 고친 뒤 재검토.
- [ ] **Step 2: 시험** — `npm test` 전체, `npm run typecheck`.
- [ ] **Step 3: 설치 파일** — `node scripts/build-shell.mjs && npx electron-vite build && npx electron-builder --win nsis --config.directories.output=C:\Users\pllop\dev\cloudvault-dist\v9`.
- [ ] **Step 4: 교체 전 확인** (v8 과 같음) — 실행 중인 앱이 설치본, 끝나지 않은 전송 묶음 0, 실제 임시 보관 기록·`Dirty`·임시 파일 0, rclone
  로그 `in use 0, to upload 0, uploading 0`, 되살리기 기록 없음. 하나라도 아니면 미룬다.
- [ ] **Step 5: 교체** — 소스 백업 `%APPDATA%\cloudvault\source-backup-v9` → 주 프로세스 `taskkill /PID <pid> /T /F` →
  `C:\Users\pllop\dev\cloudvault-dist\v9\CloudVault Setup 0.1.0.exe /S` → 설치본 `--hidden` 실행.
- [ ] **Step 6: 설치 확인** — 앱·rclone 자식·X: 다시 연결·설정 파일 그대로; 탐색기 우클릭 올리기 (v8) 가 그대로.
- [ ] **Step 7: 사용자와 함께** (사용자가 마우스로) — 실제 X: 의 사진 폴더 썸네일·마우스 올리기, 문서를 열고 고쳐 저장 (전송 창 X: 구역), 지워도
  되는 시험 폴더로 새 폴더·이름 바꾸기·옮기기·여러 개 지우기. 설계서의 '남는 한계' 와 Ruling 2 의 한계를 알린다.
- [ ] **Step 8: 기록** — 변경 기록 `main` 을 `vault-browser` 로, HANDOFF '현재 상태'·NEXT_SESSION_PROMPT 갱신 (남는 한계·확인하지 못한 것 포함).

## 진행자 판단이 필요했던 것

1. Ruling: 썸네일은 숨은 일꾼 창(렌더러) 2개의 preload 에서 만든다 (주 프로세스에서 부르지 않음) — Electron 45.5.0 실측 (2026-12-03, 캐시된 배포본):
   윈도우에서 `createThumbnailFromPath` 는 동기라 5000×5000 PNG 한 장에 479 ms 동안 부른 스레드가 멈췄고 (그 사이 타이머 0회), `sandbox: false`
   렌더러 preload 에서는 된다 (417 ms), `utilityProcess` 에는 `nativeImage` 가 없다; 주 프로세스에서 부르면 X: 를 읽는 동안 앱 전체가 멈추고
   "2개 동시·15초 포기" 를 지킬 수 없다 — 틀렸다면 렌더러 2개 (일 없으면 1분 뒤 닫힘) 만큼 무거워질 뿐이다.
2. Ruling: 폴더를 옮기거나 이름을 바꾼 뒤 `fscache/clear` 를 부르고, X: 가 연결된 채라면 남는 한계 하나를 사용자에게 알린다 — rclone Drive 백엔드의
   폴더 ID 기억은 옮긴 쪽 Fs 만 비우고 X: 가 쓰는 맨 위 Fs 에는 옛 경로 → ID 가 남으며 rc 로 비울 길이 없다 (`vfs/forget`·`vfs/refresh`·변경 감시
   모두 백엔드 기억을 건드리지 않음 — rclone 소스로 확인); `fscache/clear` 는 앱의 목록과 다음 X: 연결을 바로잡고 X: 를 깨지 않는다 (crypt 의
   `Shutdown` 은 감싼 리모트로 넘기는데 Drive·local 에는 없다) — 같은 X: 연결 동안 탐색기에서 옛 이름으로 폴더를 새로 만들거나 넣으면 옮긴 폴더로
   들어간다 (Task 13 Step 5 에서 확인; 재현되지 않으면 한계 글만 뺀다).
3. Ruling: 줄을 한 번 누르면 고르기, 두 번 누르면 열기·들어가기 — 지금 폴더 이름의 "한 번 누르면 들어감" 단추를 없앤다 — 설계 2·3절이 그렇고,
   남겨 두면 더블클릭의 둘째 누름이 새 목록의 다른 줄에 떨어진다 — 한 번 눌러 들어가던 손에는 처음에 낯설다.
4. Ruling: "겹침" 은 바꾸는 항목 (이름 바꾸기·옮기기의 대상) 에는 위·아래 모두 (`overlaps`), 놓을 곳 (옮길 곳·새 폴더의 부모) 에는 "그것이거나
   그 안" 만 본다 — 보관함 맨 위는 모든 경로의 위라 `overlaps` 로는 무엇 하나라도 삭제 예정이면 맨 위에 만들거나 옮기는 일이 막혀 설계의 "맨 위에
   만드는 것은 된다" 와 어긋난다 — 삭제 예정 폴더의 위 (형제 자리) 로 옮겨 넣는 것은 막지 않는다 (서로 닿지 않음).
5. Ruling: 설계에 글이 없는 거절·제목을 정했다 (삭제 예정과 겹침 `… 끝난 뒤에 바꿔/옮겨/만들어 주세요.`, 옮길 곳의 겹침, 여러 개 옮기기 거절
   `옮기지 않았습니다. 옮길 수 없는 항목: <이름> — <사유>` 외 n개, `옮길 폴더를 찾지 못했습니다. 다시 골라 주세요.`, `보관함에서 찾지 못했습니다.
   목록을 새로 고쳐 주세요.`, `이름을 바꾸지 못했습니다: <사유>`, 파일 이름 글 (`폴더 이름` → `이름`), `올릴 파일 고르기`/`올릴 폴더 고르기`) —
   지금 있는 삭제·되살리기·새 폴더 글의 틀을 따름 — 사용자가 다른 말을 원하면 글만 고친다.
6. Ruling: "X: 에서 다르게 보임" 은 경로의 모든 조각을 보고 윈도우 장치 이름 (CON·PRN·AUX·NUL·COM1–9·LPT1–9, 확장자가 붙어도) 도 넣으며, 실행
   파일은 마지막 마침표 뒤로 판단한다 (`.exe` 하나도) — X: 경로는 위 폴더까지 같아야 열리고 `X:\a\con.txt` 는 윈도우가 장치로 연다 — 그런 항목은
   썸네일·열기가 없다 (이름 바꾸기·옮기기·내려받기는 된다).
7. Ruling: 이름 바꾸기·옮기기는 항목이 파일인지 폴더인지를 화면이 준 값이 아니라 새 연결 문자열로 읽은 원래 폴더의 목록으로 정하고, 여러 개
   옮기기에서는 옮기는 항목끼리 짝이 되는 이름 (대소문자만 다름) 도 같은 이름으로 거절한다 — 파일을 `sync/move` 로 보내거나, 하나씩 옮기다 rclone
   이 "같은 파일" 로 보고 원본을 지우는 일을 막는다 — 일마다 목록을 한 번 더 읽는다.
8. Ruling: 옮기기·이름 바꾸기에는 `Move`·`DirMove` 를 둘 다 요구한다 (파일만 옮겨도) — 설계 문장 그대로 — DirMove 없는 보관함에선 파일 옮기기도
   막힌다 (Drive 는 둘 다 됨).
9. Ruling: 썸네일 기억은 주 프로세스 메모리의 크기별 LRU (작은 것 4,000·큰 것 100, 키 = px·경로·크기·수정 시각), 윈도우가 "없음" 이라 한 것도
   기억하고 15초 포기·일꾼 죽음·X: 가 없을 때 온 답은 기억하지 않는다 — 합쳐 약 70 MB 아래, 망가진 동영상을 굴릴 때마다 수십 MB 를 다시 읽지 않게 —
   그 파일은 바뀌지 않는 한 그 세션 동안 아이콘으로 남는다.
10. Ruling: 보이는 줄이 바뀌면 (150 ms 멈춘 뒤) 기다리던 작은 썸네일 요청을 그 줄들의 것으로 바꾼다 — 설계는 "폴더를 바꾸면 버린다" 만 말했지만
    "보이는 줄의 것만" 과 "목록이 느려지지 않게" 를 지키려면 지나간 줄의 요청 (동영상은 수십 MB 읽기) 이 남으면 안 된다 — 다시 보이면 다시
    요청한다 (만든 것은 기억에서 바로).
11. Ruling: 하나만 지울 때 (파일은 바로 삭제 예정, 폴더는 지금의 확인 창) 는 지금 그대로 두고 2개 이상만 새 확인 창; 여러 개 옮기다 멈춘 글은 창을
    닫고 목록 아래 오류 줄로 — 설계 10절 "파일 하나는 지금처럼", 이미 옮긴 것이 목록에서 빠지니 목록과 함께 보이는 편이 낫다 — 자리만 바꾸면 된다.
12. Ruling: 메뉴 항목은 화면의 순수 함수가 정하고 주 프로세스는 받은 항목으로 Electron `Menu` 를 띄워 고른 id 를 돌려준다 (닫힘 콜백은 50 ms 늦춰
    null — click 이 닫힘 뒤에 오는 플랫폼이 있다); Shift+클릭은 고른 것을 범위로 바꾸고 Ctrl+Shift+클릭은 더하며 Ctrl+A 는 기준점을 그대로 둔다 —
    탐색기와 같은 손, 위치·키보드는 윈도우가 맡는다 — 다르게 원하면 순수 함수만 고친다.
13. Ruling (진행자, 계획 검토 때): Ruling 2 의 한계를 대부분 없앤다 — X: 가 이 앱의 연결이고 두 경로가 X: 에서 그대로 보이면 폴더 이름 바꾸기·옮기기를
    X: 를 통해 한다 (`original-fs` rename → rclone VFS 의 `Dir.Rename` → X: 가 쓰는 바로 그 Fs 의 `DirMove`, 그 Fs 가 옛 경로의 폴더 ID 기억을 스스로
    지운다 — Drive 백엔드 `DirMove` 는 `srcFs.dirCache.FlushDir`). X: 가 끊겼거나 이름이 X: 에서 바뀌면 지금 계획대로 `sync/move` + `fscache/clear`
    (그때 X: 가 연결돼 있으면 Ruling 2 의 한계가 그 경우에만 남는다) — '보관함 정리용으로 옛 이름을 바꾸고 같은 이름으로 새 폴더를 만드는' 흔한 손에서
    파일이 옮긴 폴더로 들어가는 일을 막으려고 — 틀렸다면 (X: 쪽 rename 이 서버 쪽 옮기기가 아니면) Task 13 에서 드러나고, 그때는 Ruling 2 로 돌아간다.
    Task 13 에 확인 하나: Y: 연결 중 앱에서 폴더 `A` → `A_old`, 탐색기에서 `A` 를 새로 만들어 파일 하나 → `A_old` 는 그대로, 새 `A` 에만 그 파일.
